import { cache } from "react";
import { prisma } from "@/lib/prisma";
import { isPrismaUniqueConstraintOn } from "@/lib/prisma-errors";
import { deleteMediaFiles, extractKey } from "@/lib/services/upload";
import { filterOrphanedMediaUrls } from "@/lib/services/media-refs";
import { consumePendingUploadKeys } from "@/lib/pending-upload";
import { canonicalizeUrl } from "@/lib/url";
import { isBlogPubliclyVisible } from "@/lib/blog";
import { locales, type Locale } from "@/i18n/routing";
import type { BlogTranslationLink } from "@/types/blog";
import { getRichTextImageUrls } from "@/lib/rich-text";
import { sanitizeRichTextHtml } from "@/lib/rich-text-html";
import { isChannelEditor } from "@/lib/services/channel";
import { CHANNEL_AUTHOR_ROLES } from "@/lib/channel-roles";
import { resolveTranslation, type TranslationInfo } from "@/lib/channel-translation";
import { generateShortId } from "@/lib/id";
import { BLOG_UPLOAD_FOLDER, deriveBlogSlug, normalizeCategoryName } from "@/lib/validation";
import { resolveCategoryIds, setBlogPostCategories } from "@/lib/services/category";
import { andWhere, buildFeedSearchWhere, publicVisibilityFilter, resolveFeedScopeWhere } from "@/lib/services/feed-scope";
import { ERROR_BLOG_EDIT_CONFLICT, ERROR_BLOG_ID_COLLISION, ERROR_BLOG_TRANSLATION_LANGUAGE } from "@/lib/error-messages";
import type { Prisma } from "@prisma/client";
import type { PostChannel } from "@/types/post";
import type { CategoryRef } from "@/types/category";

// Re-exported so existing importers (routes, tests) keep working — the
// canonical classes live in @/lib/services/errors, shared with the post
// service so instanceof checks cross the module boundary.
import {
  UnauthorizedError,
  NotFoundError,
  ForbiddenError,
  ValidationError,
  ConflictError,
} from "@/lib/services/errors";
export { UnauthorizedError, NotFoundError, ForbiddenError, ValidationError, ConflictError };

export interface BlogPostResponse {
  id: string;
  shortId: string;
  slug: string | null;
  title: string;
  excerpt: string | null;
  content: string | null;
  contentHtml: string | null;
  coverUrl: string | null;
  isPublic: boolean;
  language: string;
  translationGroupId?: string | null;
  machineTranslatedFrom?: string | null;
  publishedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  channel: PostChannel;
  categories: CategoryRef[];
}

export interface GetBlogPostsParams {
  scope?: "public" | "private";
  cursor?: string;
  limit?: number;
  channelId?: string;
  language?: string;
  requestLanguage?: string;
  // Canonical UPPERCASE category name; normalized again server-side.
  category?: string;
  // Free-text search over article title and excerpt.
  q?: string;
  excludePostId?: string;
  excludeChannelId?: string;
  /** Compact recommendations do not need article bodies. */
  includeContentHtml?: boolean;
}

export interface GetBlogPostsResult {
  posts: BlogPostResponse[];
  hasMore: boolean;
}

export interface CreateBlogPostData {
  id?: string;
  title: string;
  slug?: string;
  excerpt?: string;
  content?: string;
  coverUrl?: string;
  contentHtml?: string;
  isPublic?: boolean;
  language?: string;
  publishedAt?: Date;
  channelId?: string;
  categories?: string[];
}

export interface UpdateBlogPostData {
  expectedUpdatedAt?: Date;
  title?: string;
  slug?: string | null;
  excerpt?: string | null;
  content?: string | null;
  coverUrl?: string | null;
  contentHtml?: string | null;
  machineTranslatedFrom?: Locale;
  isPublic?: boolean;
  language?: string;
  publishedAt?: Date | null;
  // Undefined leaves categories alone; null or [] clears them.
  categories?: string[] | null;
}

const blogPostInclude = {
  channel: {
    include: {
      translations: { select: { language: true, name: true, slug: true } },
    },
  },
  categories: { include: { category: { select: { id: true, name: true, slug: true, language: true } } } },
};

export const blogPostResponseQuery = {
  include: blogPostInclude,
  omit: { imageUrls: true },
} as const;

export function toBlogPostResponse<
  Raw extends {
    channel: { id: string; avatarUrl: string | null; ownerId: string; translations?: TranslationInfo[] };
    categories?: { category: { id: string; name: string; slug: string; language: string } }[];
  },
>(
  raw: Raw,
  language: string,
): Omit<Raw, "channel" | "categories"> & { channel: PostChannel; categories: CategoryRef[] } {
  const t = raw.channel.translations
    ? resolveTranslation(raw.channel.translations, language)
    : null;
  // Re-sanitize stored HTML on read (idempotent): rows that bypassed the
  // writer must never become stored XSS in feed cards — BlogExcerpt renders
  // contentHtml via dangerouslySetInnerHTML and can't sanitize client-side
  // (sanitize-html is Node-only, never bundled for the browser).
  const storedHtml = (raw as { contentHtml?: unknown }).contentHtml;
  return {
    ...raw,
    ...(typeof storedHtml === "string" ? { contentHtml: sanitizeRichTextHtml(storedHtml) } : {}),
    channel: {
      id: raw.channel.id,
      name: t?.name ?? "",
      slug: t?.slug ?? "",
      avatarUrl: raw.channel.avatarUrl,
      ownerId: raw.channel.ownerId,
    },
    categories: (raw.categories ?? []).map((c) => ({ id: c.category.id, name: c.category.name, slug: c.category.slug, language: c.category.language })),
  };
}

// Re-exported for existing importers; the canonical implementation lives in
// @/lib/blog so client components can use it without pulling in Prisma.
export { isBlogPubliclyVisible };

export async function getBlogPosts(
  params: GetBlogPostsParams,
  currentUserId?: string,
): Promise<GetBlogPostsResult> {
  const { scope, cursor, limit = 10, channelId, language, requestLanguage, category, q, excludePostId, excludeChannelId, includeContentHtml = true } = params;
  const now = new Date();

  const where: Prisma.BlogPostWhereInput = {};
  if (language) where.language = language;
  if (excludePostId) where.id = { not: excludePostId };
  if (category?.trim()) {
    // A category only ever matches its own language: scope to the feed
    // language when the caller filters by one.
    where.categories = {
      some: {
        category: {
          name: normalizeCategoryName(category),
          ...(language ? { language } : {}),
        },
      },
    };
  }

  // Scope/visibility lives in the shared feed-scope helper (same shape as
  // the timeline-post feed) — the keys never overlap the filters above.
  Object.assign(where, await resolveFeedScopeWhere({ scope, channelId, currentUserId }, now));
  andWhere(
    where,
    excludeChannelId ? { channelId: { not: excludeChannelId } } : undefined,
    buildFeedSearchWhere(q, (term) => [
      { title: { contains: term, mode: "insensitive" } },
      { excerpt: { contains: term, mode: "insensitive" } },
    ]),
  );

  // List views (feed, channel lists, link pickers) never need the raw JSON
  // body: project it away so a page of cards doesn't haul up to ~60 KB of
  // markup per row. The rendered HTML stays — cards show formatted excerpts.
  // Single-entity lookups below keep the full include.
  const posts = await prisma.blogPost.findMany({
    take: limit + 1,
    ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}),
    where,
    orderBy: [{ publishedAt: "desc" }, { createdAt: "desc" }, { id: "desc" }],
    select: {
      id: true,
      shortId: true,
      slug: true,
      title: true,
      excerpt: true,
      contentHtml: includeContentHtml,
      coverUrl: true,
      isPublic: true,
      language: true,
      machineTranslatedFrom: true,
      publishedAt: true,
      createdAt: true,
      updatedAt: true,
      channelId: true,
      channel: blogPostInclude.channel,
      categories: { select: { category: { select: { id: true, name: true, slug: true, language: true } } } },
    },
  });

  const hasMore = posts.length > limit;
  if (hasMore) posts.pop();

  const resolvedLanguage = requestLanguage ?? "en";
  return {
    posts: posts.map((p) => toBlogPostResponse({ ...p, content: null, contentHtml: includeContentHtml ? p.contentHtml ?? null : null }, resolvedLanguage)),
    hasMore,
  };
}

export async function getBlogPostById(id: string, language?: string): Promise<BlogPostResponse | null> {
  const post = await prisma.blogPost.findUnique({
    where: { id },
    ...blogPostResponseQuery,
  });

  if (!post) return null;
  return toBlogPostResponse(post, language ?? "en");
}

export async function getBlogPostByShortId(shortId: string, language?: string): Promise<BlogPostResponse | null> {
  const post = await prisma.blogPost.findUnique({
    where: { shortId },
    ...blogPostResponseQuery,
  });

  if (!post) return null;
  return toBlogPostResponse(post, language ?? "en");
}

// `generateMetadata` and the page body both need the same post data. React's
// cache memoizes the lookup within a request so we don't double-hit Prisma.
export const getCachedBlogPostById = cache(getBlogPostById);
export const getCachedBlogPostByShortId = cache(getBlogPostByShortId);

// How many times to regenerate a colliding server-generated shortId before
// giving up (a collision on an 8-hex id is already very unlikely).
const MAX_SHORT_ID_ATTEMPTS = 5;

/**
 * Prove the caller uploaded `coverUrl` themselves. Covers must live on the
 * app's storage domain (fail closed without it) and carry a PendingUpload
 * claim by this user — the same ownership model as post media. URLs in
 * `allowedUrls` (e.g. the post's unchanged cover on update) skip the check.
 *
 * Covers never create Media rows (only timeline-post media does), so the
 * PendingUpload claim is the only upload-time proof — and it is deleted on
 * link. Fall back to authorship of an article already referencing the URL so
 * reusing your own already-used cover doesn't throw "cover not owned".
 */
async function claimCover(
  tx: Prisma.TransactionClient,
  coverUrl: string,
  userId: string,
  allowedUrls: string[] = [],
): Promise<void> {
  const storageDomain = process.env.R2_PUBLIC_URL;
  if (!storageDomain) throw new ForbiddenError("cover_not_owned");
  if (allowedUrls.map(canonicalizeUrl).includes(canonicalizeUrl(coverUrl))) return;
  const key = extractKey(coverUrl, storageDomain);
  if (!key) throw new ForbiddenError("cover_not_owned");
  if ((await consumePendingUploadKeys(tx, [key], userId)).length) return;
  const prior = await tx.blogPost.findFirst({
    where: { coverUrl: canonicalizeUrl(coverUrl) },
    select: { channel: { select: { id: true, ownerId: true } } },
  });
  if (prior && (prior.channel.ownerId === userId || await isChannelEditor(prior.channel.id, userId, tx))) return;
  throw new ForbiddenError("cover_not_owned");
}

function prepareArticleBody(
  content: string | null | undefined,
  html: string | null | undefined,
  id: string | undefined,
  previousImages: string[] = [],
) {
  const imageUrls = new Set<string>();
  const contentHtml = sanitizeRichTextHtml(html, imageUrls);
  const sources = getRichTextImageUrls(content);
  if (sources.length !== imageUrls.size || sources.some((url) => !imageUrls.has(url))) {
    throw new ForbiddenError("article_image_not_owned");
  }

  const previous = new Set(previousImages);
  const added = sources.filter((url) => !previous.has(url));
  const domain = process.env.R2_PUBLIC_URL;
  const keys = added.map((url) => domain ? extractKey(url, domain) : null);
  const prefix = `${BLOG_UPLOAD_FOLDER}/${id}/`;
  if ((keys.length > 0 && !id) || !keys.every((key): key is string => key !== null && key.startsWith(prefix))) {
    throw new ForbiddenError("article_image_not_owned");
  }
  return {
    contentHtml,
    added,
    keys,
    removed: previousImages.filter((url) => !imageUrls.has(url)),
  };
}

async function claimArticleMedia(
  tx: Prisma.TransactionClient,
  body: ReturnType<typeof prepareArticleBody> | null,
  coverUrl: string | null | undefined,
  userId: string,
  previousCover?: string | null,
) {
  if (body?.keys.length) {
    const claimed = await consumePendingUploadKeys(tx, body.keys, userId);
    if (claimed.length !== body.keys.length) throw new ForbiddenError("article_image_not_owned");
  }
  if (coverUrl && !body?.added.includes(canonicalizeUrl(coverUrl))) {
    await claimCover(tx, coverUrl, userId, previousCover ? [previousCover] : []);
  }
}

async function deleteOrphanedArticleMedia(urls: string[]): Promise<void> {
  if (urls.length === 0) return;
  await deleteMediaFiles(await filterOrphanedMediaUrls(urls));
}

export async function createBlogPost(
  data: CreateBlogPostData,
  userId: string,
  requestLanguage?: string,
): Promise<BlogPostResponse> {
  const { id, title, slug, excerpt, content, coverUrl, contentHtml, isPublic = true, language = "en", publishedAt, channelId, categories } = data;

  if (!title?.trim()) throw new ValidationError("title_required");
  if (!content && !excerpt) throw new ValidationError("blog_must_have_content_or_excerpt");

  if (!channelId) throw new ValidationError("channel_required");

  // Verify the caller owns or edits this channel.
  const channel = await prisma.channel.findUnique({
    where: { id: channelId },
    select: { ownerId: true },
  });
  if (!channel) throw new NotFoundError("channel_not_found");
  if (channel.ownerId !== userId) {
    const editor = await prisma.channelEditor.findUnique({
      where: { channelId_userId: { channelId, userId } },
      select: { role: true },
    });
    if (!editor || !(CHANNEL_AUTHOR_ROLES as readonly string[]).includes(editor.role)) {
      throw new ForbiddenError("not_channel_author");
    }
  }

  const articleBody = prepareArticleBody(content, contentHtml, id);
  const trimmedContent = content?.trim() || null;
  const trimmedExcerpt = excerpt?.trim() || null;
  const categoryIds = categories ? await resolveCategoryIds(prisma, categories, language) : [];

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let rawPost: any;
  for (let attempt = 1; ; attempt++) {
    try {
      rawPost = await prisma.$transaction(async (tx) => {
        await claimArticleMedia(tx, articleBody, coverUrl, userId);
        return tx.blogPost.create({
          data: {
            ...(id ? { id } : {}),
            shortId: generateShortId(),
            // A user-supplied slug wins after normalization; otherwise derive
            // from the title. Garbage that normalizes to nothing falls back to
            // the title so the URL stays useful.
            slug: deriveBlogSlug(slug) ?? deriveBlogSlug(title) ?? null,
            title: title.trim(),
            // No summary is a valid state: cards fall back to the formatted
            // body (or a plain preview for legacy rows).
            excerpt: trimmedExcerpt,
            content: trimmedContent,
            coverUrl: coverUrl?.trim() || null,
            contentHtml: articleBody.contentHtml,
            isPublic,
            language,
            publishedAt: publishedAt ?? new Date(),
            channelId,
            categories: {
              create: categoryIds.map((categoryId) => ({ category: { connect: { id: categoryId } } })),
            },
          },
          ...blogPostResponseQuery,
        });
      });
      break;
    } catch (error) {
      if ((error as { code?: string })?.code === "P2002") {
        if (isPrismaUniqueConstraintOn(error, "shortId") && attempt < MAX_SHORT_ID_ATTEMPTS) continue;
        throw new ConflictError(ERROR_BLOG_ID_COLLISION);
      }
      throw error;
    }
  }

  return toBlogPostResponse(rawPost, requestLanguage ?? "en") as BlogPostResponse;
}

/** Copy from the saved article under a row lock, so cleanup cannot remove its
 * last reference between reading the source and committing the new draft. */
export async function createBlogTranslation(id: string, userId: string, language: Locale) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await prisma.$transaction(async (tx) => {
        const owned = blogPostAuthorFilter(id, userId);
        if (!await tx.blogPost.count({ where: owned })) throw new NotFoundError();
        await tx.$queryRaw`SELECT id FROM "BlogPost" WHERE id = ${id} FOR UPDATE`;
        const source = await tx.blogPost.findFirst({ where: owned });
        if (!source) throw new NotFoundError();
        if (source.language === language) throw new ValidationError(ERROR_BLOG_TRANSLATION_LANGUAGE);

        const translationGroupId = source.translationGroupId ?? source.id;
        const existing = await tx.blogPost.findUnique({
          where: { translationGroupId_language: { translationGroupId, language } },
          ...blogPostResponseQuery,
        });
        if (existing) {
          const isUntouchedDraft = !existing.isPublic && existing.title === source.title &&
            existing.excerpt === source.excerpt && existing.content === source.content;
          return {
            post: toBlogPostResponse(existing, language),
            created: false,
            sourceLanguage: isUntouchedDraft ? source.language : null,
          };
        }

        if (!source.translationGroupId) {
          await tx.blogPost.update({
            where: { id },
            data: { translationGroupId, updatedAt: source.updatedAt },
          });
        }
        const draft = await tx.blogPost.create({
          data: {
            shortId: generateShortId(),
            translationGroupId,
            language,
            channelId: source.channelId,
            title: source.title,
            excerpt: source.excerpt,
            content: source.content,
            contentHtml: source.contentHtml,
            coverUrl: source.coverUrl,
            isPublic: false,
          },
          ...blogPostResponseQuery,
        });
        return { post: toBlogPostResponse(draft, language), created: true, sourceLanguage: source.language };
      });
    } catch (error) {
      // Requests from different versions lock different rows. The unique
      // constraint arbitrates their race, then the retry opens the winner.
      const collision = isPrismaUniqueConstraintOn(error, "translationGroupId") || isPrismaUniqueConstraintOn(error, "shortId");
      if (!collision) throw error;
      if (attempt >= MAX_SHORT_ID_ATTEMPTS) throw new ConflictError(ERROR_BLOG_ID_COLLISION);
    }
  }
}

export const getPublicBlogTranslations = cache(async (translationGroupId: string | null | undefined): Promise<BlogTranslationLink[]> => {
  if (!translationGroupId) return [];
  const rows = await prisma.blogPost.findMany({
    where: {
      translationGroupId,
      language: { in: [...locales] },
      ...publicVisibilityFilter(new Date()),
    },
    select: { language: true, shortId: true, slug: true },
    take: locales.length,
  });
  return rows.map((row) => ({ ...row, language: row.language as Locale }));
});

function blogPostAuthorFilter(id: string, userId: string): Prisma.BlogPostWhereInput {
  return {
    id,
    OR: [
      { channel: { ownerId: userId } },
      { channel: { editors: { some: { userId, role: { in: [...CHANNEL_AUTHOR_ROLES] } } } } },
    ],
  };
}

async function rejectStaleArticle(
  db: Pick<Prisma.TransactionClient, "blogPost">,
  ownershipFilter: Prisma.BlogPostWhereInput,
): Promise<never> {
  if (await db.blogPost.count({ where: ownershipFilter })) {
    throw new ConflictError(ERROR_BLOG_EDIT_CONFLICT);
  }
  throw new NotFoundError();
}

export async function deleteBlogPost(
  id: string,
  userId: string,
): Promise<void> {
  const post = await prisma.blogPost.findUnique({
    where: { id },
    select: { id: true, content: true, coverUrl: true, channel: { select: { id: true, ownerId: true } } },
  });
  if (!post) throw new NotFoundError();
  // 404 (not 403) for strangers: matches updateBlogPost so delete doesn't
  // oracle private-object existence.
  if (post.channel.ownerId !== userId && !await isChannelEditor(post.channel.id, userId)) {
    throw new NotFoundError();
  }

  // Re-check ownership in the write itself and gate the cascade on it: a
  // revocation between the pre-fetch above and this write must not destroy
  // the article's promo posts while deleting zero article rows.
  const ownershipFilter = blogPostAuthorFilter(id, userId);
  const { count } = await prisma.blogPost.deleteMany({
    where: { ...ownershipFilter, content: post.content, coverUrl: post.coverUrl },
  });
  if (count === 0) await rejectStaleArticle(prisma, ownershipFilter);

  // Remove timeline promo posts: without their article they'd remain as empty
  // feed posts (SetNull only unlinks them).
  await prisma.post.deleteMany({
    where: { blogPostId: id },
  });

  await deleteOrphanedArticleMedia([...getRichTextImageUrls(post.content), ...(post.coverUrl ? [post.coverUrl] : [])]);
}

export async function updateBlogPost(
  id: string,
  userId: string,
  data: UpdateBlogPostData,
  requestLanguage?: string,
): Promise<BlogPostResponse> {
  const existing = await prisma.blogPost.findUnique({
    where: { id },
    select: { id: true, title: true, excerpt: true, content: true, contentHtml: true, coverUrl: true, updatedAt: true, language: true, translationGroupId: true, channel: { select: { id: true, ownerId: true } } },
  });
  if (!existing) throw new NotFoundError();
  if (existing.channel.ownerId !== userId && !await isChannelEditor(existing.channel.id, userId)) {
    throw new NotFoundError();
  }

  if (data.expectedUpdatedAt && data.expectedUpdatedAt.getTime() !== existing.updatedAt?.getTime()) {
    throw new ConflictError(ERROR_BLOG_EDIT_CONFLICT);
  }

  const postData: Prisma.BlogPostUpdateManyMutationInput = {};
  if (existing.translationGroupId && data.machineTranslatedFrom && data.machineTranslatedFrom !== existing.language) {
    postData.machineTranslatedFrom = data.machineTranslatedFrom;
  }
  if (data.slug !== undefined) {
    if (data.slug === null) {
      postData.slug = null;
    } else {
      postData.slug = deriveBlogSlug(data.slug) ?? (data.title !== undefined ? deriveBlogSlug(data.title) ?? null : null);
    }
  }
  if (data.title !== undefined) {
    if (!data.title.trim()) throw new ValidationError("title_required");
    postData.title = data.title.trim();
    // A retitle re-slugs only when no explicit slug travels with the patch —
    // a custom slug is never clobbered by a title edit.
    if (data.slug === undefined) postData.slug = deriveBlogSlug(data.title) ?? null;
  }
  if (data.excerpt !== undefined) postData.excerpt = data.excerpt?.trim() || null;
  if (data.content !== undefined) postData.content = data.content?.trim() || null;
  if (data.coverUrl !== undefined) postData.coverUrl = data.coverUrl?.trim() || null;
  const articleBody = data.content !== undefined || data.contentHtml !== undefined
    ? prepareArticleBody(
      data.content === undefined ? existing.content : data.content,
      data.contentHtml === undefined ? existing.contentHtml : data.contentHtml,
      id,
      getRichTextImageUrls(existing.content),
    )
    : null;
  if (data.contentHtml !== undefined) postData.contentHtml = articleBody?.contentHtml;
  if (data.isPublic !== undefined) postData.isPublic = data.isPublic;
  if (data.language !== undefined && data.language !== existing.language) {
    if (existing.translationGroupId) throw new ConflictError(ERROR_BLOG_EDIT_CONFLICT);
    postData.language = data.language;
  }
  if (data.publishedAt !== undefined) postData.publishedAt = data.publishedAt;

  const nextExcerpt = (data.excerpt !== undefined ? postData.excerpt : existing.excerpt) as
    | string
    | null
    | undefined;
  const nextContent = (data.content !== undefined ? postData.content : existing.content) as
    | string
    | null
    | undefined;
  if (!nextExcerpt && !nextContent) {
    throw new ValidationError("blog_must_have_content_or_excerpt");
  }

  const ownershipFilter = blogPostAuthorFilter(id, userId);
  // The media diff belongs to the body and cover we read. Recheck that
  // snapshot in the write so concurrent saves cannot replace it underneath us.
  const mediaSnapshot = {
    updatedAt: existing.updatedAt,
    ...(postData.language !== undefined ? { translationGroupId: existing.translationGroupId } : {}),
    ...(articleBody ? { content: existing.content, contentHtml: existing.contentHtml } : {}),
    ...(data.coverUrl !== undefined ? { coverUrl: existing.coverUrl } : {}),
  };

  // Scalar + relation writes share one transaction guarded by the same
  // ownership filter: a role revoked between the pre-fetch above and this
  // write fails closed instead of mutating categories on a row we no longer
  // own. Categories-only writes also advance the article revision.
  const updated = await prisma.$transaction(async (tx) => {
    await claimArticleMedia(tx, articleBody, data.coverUrl, userId, existing.coverUrl);
    if (Object.keys(postData).length > 0 || data.categories !== undefined) {
      postData.updatedAt = new Date(Math.max(Date.now(), (existing.updatedAt?.getTime() ?? 0) + 1));
      const { count } = await tx.blogPost.updateMany({
        where: { ...ownershipFilter, ...mediaSnapshot },
        data: postData,
      });
      if (count === 0) await rejectStaleArticle(tx, ownershipFilter);
    } else {
      const owned = await tx.blogPost.count({ where: ownershipFilter });
      if (owned === 0) throw new NotFoundError();
    }
    if (data.categories !== undefined) {
      // Resolved inside the transaction: a stranger's rejected patch must
      // not create global taxonomy rows as a side effect. Links resolve in
      // the article's (possibly newly patched) language.
      await setBlogPostCategories(tx, id, await resolveCategoryIds(tx, data.categories ?? [], data.language ?? existing.language));
    }
    return tx.blogPost.findUniqueOrThrow({ where: { id }, ...blogPostResponseQuery });
  });

  const removed = articleBody?.removed ?? [];
  if (data.coverUrl !== undefined && existing.coverUrl &&
    canonicalizeUrl(existing.coverUrl) !== canonicalizeUrl(data.coverUrl ?? "")) {
    removed.push(existing.coverUrl);
  }
  await deleteOrphanedArticleMedia(removed);

  return toBlogPostResponse(updated, requestLanguage ?? "en");
}
