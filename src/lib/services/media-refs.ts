import { prisma } from "@/lib/prisma";
import { getRichTextImageUrls } from "@/lib/rich-text";
import { extractKey } from "@/lib/services/upload";
import { BLOG_UPLOAD_FOLDER } from "@/lib/validation";
import { canonicalizeUrl } from "@/lib/url";

/**
 * R2 media URLs live in one shared namespace: a trusted URL from `posts/`,
 * `blog/`, or `gallery/` can be linked from a timeline post, an album item,
 * an album/blog cover, or the body of its article. A file may only be deleted from storage when NO table
 * references it anymore — otherwise deleting an album would break a post
 * reusing the same photo (uploads normally mint fresh keys, but edits and
 * API clients can relink an existing URL). One batched query per table.
 *
 * Idempotent on already-canonical URLs — callers may pass raw or canonical.
 */
export async function filterOrphanedMediaUrls(urls: string[]): Promise<string[]> {
  const canonical = urls.map(canonicalizeUrl);
  if (canonical.length === 0) return [];
  // Body images are bound to the article ID in their R2 key. Read only
  // those articles, so checking references never scans every blog body.
  const domain = process.env.R2_PUBLIC_URL;
  const articleIds = domain ? [...new Set(canonical.flatMap((url) => {
    const [folder, id] = extractKey(url, domain)?.split("/") ?? [];
    return folder === BLOG_UPLOAD_FOLDER && id ? [id] : [];
  }))] : [];
  const [inPosts, inAlbums, inBlogs, inAlbumCovers, inArticleBodies] = await Promise.all([
    prisma.media.findMany({
      where: { url: { in: canonical } },
      select: { url: true },
      distinct: ["url"],
    }),
    prisma.albumItem.findMany({
      where: { url: { in: canonical } },
      select: { url: true },
      distinct: ["url"],
    }),
    prisma.blogPost.findMany({
      where: { coverUrl: { in: canonical } },
      select: { coverUrl: true },
    }),
    prisma.album.findMany({
      where: { coverUrl: { in: canonical } },
      select: { coverUrl: true },
      distinct: ["coverUrl"],
      take: canonical.length,
    }),
    articleIds.length ? prisma.blogPost.findMany({
      where: { id: { in: articleIds } },
      select: { content: true },
      take: articleIds.length,
    }) : [],
  ]);
  const referenced = new Set([
    ...inPosts.map((m) => canonicalizeUrl(m.url)),
    ...inAlbums.map((m) => canonicalizeUrl(m.url)),
    ...inBlogs.map((b) => b.coverUrl).filter((u): u is string => u !== null).map(canonicalizeUrl),
    ...inArticleBodies.flatMap((blog) => getRichTextImageUrls(blog.content)),
    ...inAlbumCovers.map((a) => a.coverUrl).filter((u): u is string => u !== null).map(canonicalizeUrl),
  ]);
  return canonical.filter((url) => !referenced.has(url));
}
