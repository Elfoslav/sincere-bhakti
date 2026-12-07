import { cache } from "react";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { slugifyName, normalizeName, MAX_RENAME_COUNT } from "@/lib/validation";
import { getMaxChannelsPerUser } from "@/lib/channel-limit";
import {
  CHANNEL_AUTHOR_ROLES,
  CHANNEL_ROLE_ADMIN,
  CHANNEL_ROLE_OWNER,
  type ChannelMemberRole,
  type ChannelRole,
} from "@/lib/channel-roles";
import type { PostChannel } from "@/types/post";
import type { AuthorableIdentity } from "@/types/identity";
import type { ChannelMember, ChannelSettings, ChannelSettingsTranslation } from "@/types/channel";

import { resolveTranslation, type TranslationInfo } from "@/lib/channel-translation";
import { logServerError } from "@/lib/server-log";

// Shared with the post/blog services so instanceof checks cross the module
// boundary; re-exported for existing importers.
import { NotFoundError } from "@/lib/services/errors";
export { NotFoundError };
export class NameTakenError extends Error {
  name = "NameTakenError" as const;
}
export class ChannelLimitError extends Error {
  name = "ChannelLimitError" as const;
}
export class UserNotFoundError extends Error {
  name = "UserNotFoundError" as const;
}
export class CannotAddChannelOwnerError extends Error {
  name = "CannotAddChannelOwnerError" as const;
}
export class ChannelMemberAlreadyExistsError extends Error {
  name = "ChannelMemberAlreadyExistsError" as const;
}
export class ChannelMemberTransactionConflictError extends Error {
  name = "ChannelMemberTransactionConflictError" as const;
}
export class RenameLimitError extends Error {
  name = "RenameLimitError" as const;
}
export class CannotRenamePersonalChannelError extends Error {
  name = "CannotRenamePersonalChannelError" as const;
}

const CHANNEL_MEMBER_TRANSACTION_MAX_ATTEMPTS = 3;
const PRISMA_TRANSACTION_CONFLICT_CODE = "P2034";

function isPrismaTransactionConflict(error: unknown): boolean {
  return (error as { code?: string })?.code === PRISMA_TRANSACTION_CONFLICT_CODE;
}

async function runChannelMemberTransaction<T>(
  callback: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  for (let attempt = 1; attempt <= CHANNEL_MEMBER_TRANSACTION_MAX_ATTEMPTS; attempt++) {
    try {
      return await prisma.$transaction(callback, {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
      });
    } catch (error) {
      if (!isPrismaTransactionConflict(error)) {
        throw error;
      }
      if (attempt === CHANNEL_MEMBER_TRANSACTION_MAX_ATTEMPTS) {
        throw new ChannelMemberTransactionConflictError();
      }
    }
  }

  throw new Error("unreachable_transaction_retry_state");
}

function toPostChannel(
  channel: { id: string; avatarUrl: string | null; ownerId: string },
  translations: TranslationInfo[],
  language: string,
): PostChannel {
  const t = resolveTranslation(translations, language);
  return {
    id: channel.id,
    name: t?.name ?? "",
    slug: t?.slug ?? "",
    avatarUrl: channel.avatarUrl,
    ownerId: channel.ownerId,
  };
}

export async function createPersonalChannel(
  userId: string,
  userName: string,
  language: string = "en",
): Promise<PostChannel> {
  const existing = await prisma.channel.findFirst({
    where: { ownerId: userId, isPersonal: true },
    include: { translations: { select: { language: true, name: true, slug: true } } },
  });

  if (existing) {
    // Edge case: channel exists but has zero translations (dev/test gap).
    // Create the default-language translation rather than returning empty strings.
    if (existing.translations.length === 0) {
      const slug = slugifyName(userName);
      const t = await prisma.channelTranslation.create({
        data: { channelId: existing.id, language, name: userName, normalizedName: normalizeName(userName), slug },
      });
      return toPostChannel(existing, [t], language);
    }

    const translation = resolveTranslation(existing.translations, language);
    const currentSlug = translation?.slug ?? "";

    // Update legacy bootstrap slug (e.g. "user-cuid") to proper name-based slug.
    if (currentSlug.startsWith("user-")) {
      const properSlug = slugifyName(userName);
      for (let i = 1; i <= 10; i++) {
        const finalSlug = i === 1 ? properSlug : `${properSlug}-${i}`;
        try {
          const slugTaken = await prisma.channelTranslation.findUnique({ where: { language_slug: { language, slug: finalSlug } } });
          if (slugTaken) continue;

          await prisma.channelTranslation.upsert({
            where: { channelId_language: { channelId: existing.id, language } },
            create: { channelId: existing.id, language, name: userName, normalizedName: normalizeName(userName), slug: finalSlug },
            update: { name: userName, normalizedName: normalizeName(userName), slug: finalSlug },
          });
          return toPostChannel(existing, [{ language, name: userName, slug: finalSlug }], language);
        } catch (err) {
          if ((err as { code?: string })?.code !== "P2002") throw err;
          logServerError(
            `[createPersonalChannel] fixup P2002: userId=${userId} userName="${userName}" ` +
            `properSlug="${properSlug}" attempt=${i} finalSlug="${finalSlug}" ` +
            `oldSlug="${currentSlug}"`,
            err,
          );
        }
      }
      logServerError(
        `[createPersonalChannel] fixup exhausted 10 attempts for userId=${userId} ` +
        `userName="${userName}" properSlug="${properSlug}" oldSlug="${currentSlug}" — using UUID fallback`,
        new Error("fixup_retries_exhausted"),
      );
      const uuid = crypto.randomUUID().slice(0, 8);
      await prisma.channelTranslation.upsert({
        where: { channelId_language: { channelId: existing.id, language } },
        create: { channelId: existing.id, language, name: userName, normalizedName: normalizeName(userName), slug: `${properSlug}-${uuid}` },
        update: { name: userName, normalizedName: normalizeName(userName), slug: `${properSlug}-${uuid}` },
      });
      return toPostChannel(existing, [{ language, name: userName, slug: `${properSlug}-${uuid}` }], language);
    }

    return toPostChannel(existing, existing.translations, language);
  }

  console.info(
    `[createPersonalChannel] no existing personal channel for userId=${userId} userName="${userName}" — creating new`,
  );

  const slug = slugifyName(userName);

  for (let i = 1; i <= 10; i++) {
    const finalSlug = i === 1 ? slug : `${slug}-${i}`;
    const name = i === 1 ? userName : `${userName} (${i})`;
    const normalized = normalizeName(name);

    const slugTaken = await prisma.channelTranslation.findUnique({ where: { language_slug: { language, slug: finalSlug } } });
    if (slugTaken) continue;

    // Slug history is scoped per-language (a retired slug only blocks reuse in
    // its own language). Name history stays global — a name belongs to one
    // channel across ALL languages.
    const slugInHistory = await prisma.channelSlugHistory.findFirst({ where: { language, oldSlug: finalSlug }, select: { id: true } });
    if (slugInHistory) continue;

    const nameInHistory = await prisma.channelSlugHistory.findFirst({ where: { oldNormalizedName: normalized }, select: { id: true } });
    if (nameInHistory) continue;

    try {
      const channel = await prisma.channel.create({
        data: {
          ownerId: userId,
          isPersonal: true,
          // The creation language owns the profile link: settings may add and
          // rename other languages, but this one follows the profile name.
          defaultLanguage: language,
          translations: {
            create: { language, name, normalizedName: normalized, slug: finalSlug },
          },
        },
      });
      return toPostChannel(channel, [{ language, name, slug: finalSlug }], language);
    } catch (err) {
      if ((err as { code?: string })?.code !== "P2002") throw err;
      throw err;
    }
  }

  const uuid = crypto.randomUUID().slice(0, 8);
  const channel = await prisma.channel.create({
    data: {
      ownerId: userId,
      isPersonal: true,
      defaultLanguage: language,
      translations: {
        create: { language, name: `${userName} (${uuid})`, normalizedName: normalizeName(`${userName} (${uuid})`), slug: `${slug}-${uuid}` },
      },
    },
  });
  return toPostChannel(channel, [{ language, name: `${userName} (${uuid})`, slug: `${slug}-${uuid}` }], language);
}

export async function getPersonalChannel(userId: string, language: string = "en"): Promise<PostChannel | null> {
  const channel = await prisma.channel.findFirst({
    where: { ownerId: userId, isPersonal: true },
    include: { translations: { select: { language: true, name: true, slug: true } } },
  });
  if (!channel) return null;
  return toPostChannel(channel, channel.translations, language);
}

// Select shape reused by both channel-detail and settings lookups.
const TRANSLATION_SELECT = {
  id: true,
  channelId: true,
  language: true,
  name: true,
  slug: true,
} satisfies Prisma.ChannelTranslationSelect;

/**
 * Resolve an active ChannelTranslation from a URL slug, language-aware.
 *
 * Resolution order:
 *  1. Exact match for the requested language   (language_slug composite key)
 *  2. **Locale slug-history check**: if `slug` is a retired slug in `language`,
 *     return `null` so the caller falls through to `resolveSlugRedirect`.
 *     Without this step a cross-locale fallback (step 3) could return a
 *     *different* channel's active translation that happens to share the slug
 *     string, hiding the rename redirect entirely.
 *  3. Cross-locale fallback via `findFirst({ where: { slug } })` so
 *     e.g. `/cs/channels/<en-slug>` still resolves and the page redirects.
 */
async function resolveActiveTranslationBySlug(slug: string, language: string) {
  // Step 1 — exact locale match.
  const exact = await prisma.channelTranslation.findUnique({
    where: { language_slug: { language, slug } },
    select: TRANSLATION_SELECT,
  });
  if (exact) return exact;

  // Step 2 — is this slug retired in the requested language?
  // If yes, return null so the caller reaches resolveSlugRedirect and issues
  // the proper redirect to the channel's current slug, rather than accidentally
  // landing on a different channel that holds the same slug in another language.
  const inHistory = await prisma.channelSlugHistory.findUnique({
    where: { language_oldSlug: { language, oldSlug: slug } },
    select: { id: true },
  });
  if (inHistory) return null;

  // Step 3 — cross-locale fallback: slug exists in another language.
  return prisma.channelTranslation.findFirst({
    where: { slug },
    select: TRANSLATION_SELECT,
  });
}

export async function getChannelBySlug(slug: string, language: string = "en"): Promise<{
  id: string;
  name: string;
  slug: string;
  avatarUrl: string | null;
  createdAt: Date;
  ownerId: string;
  ownerName: string;
  ownerImage: string | null;
  postCount: number;
  isPersonal: boolean;
  renameCount: number;
  defaultLanguage: string;
  availableLanguages: string[];
} | null> {
  // Slugs are unique per-language. resolveActiveTranslationBySlug prefers the
  // requested language, checks locale slug history before doing a cross-locale
  // fallback, and returns null for retired slugs so the caller can redirect.
  const translation = await resolveActiveTranslationBySlug(slug, language);
  if (!translation) return null;

  const channel = await prisma.channel.findUnique({
    where: { id: translation.channelId },
    select: {
      id: true,
      avatarUrl: true,
      createdAt: true,
      ownerId: true,
      isPersonal: true,
      renameCount: true,
      defaultLanguage: true,
      owner: { select: { id: true, name: true, image: true } },
      // Language-specific: the detail header count matches the locale feed.
      _count: { select: { posts: { where: { isPublic: true, language } } } },
      translations: { select: { language: true } },
    },
  });
  if (!channel) return null;

  const availableLanguages = channel.translations.map((t) => t.language);

  if (translation.language === language) {
    return {
      id: channel.id,
      name: translation.name,
      slug: translation.slug,
      avatarUrl: channel.avatarUrl,
      createdAt: channel.createdAt,
      ownerId: channel.ownerId,
      ownerName: channel.owner.name,
      ownerImage: channel.owner.image,
      postCount: channel._count.posts,
      isPersonal: channel.isPersonal,
      renameCount: channel.renameCount,
      defaultLanguage: channel.defaultLanguage,
      availableLanguages,
    };
  }

  const allTranslations = await prisma.channelTranslation.findMany({
    where: { channelId: channel.id },
    select: { language: true, name: true, slug: true },
  });
  const resolved = resolveTranslation(allTranslations, language) ?? translation;
  return {
    id: channel.id,
    name: resolved.name,
    slug: resolved.slug,
    avatarUrl: channel.avatarUrl,
    createdAt: channel.createdAt,
    ownerId: channel.ownerId,
    ownerName: channel.owner.name,
    ownerImage: channel.owner.image,
    postCount: channel._count.posts,
    isPersonal: channel.isPersonal,
    renameCount: channel.renameCount,
    defaultLanguage: channel.defaultLanguage,
    availableLanguages,
  };
}

// `generateMetadata` and the page body both need channel data. React's
// cache ensures only one Prisma query within the same request.
export const getCachedChannelBySlug = cache(getChannelBySlug);

// Resolve a channel translation from a URL slug for management routes (rename,
// translations, delete). Slugs are unique per-language, so the same slug string
// can belong to more than one language. Prefer the given language, then fall
// back to any language so the lookup still resolves for cross-locale links.
export async function findManageableTranslationBySlug(slug: string, language?: string) {
  const include = {
    channel: {
      select: { id: true, ownerId: true, isPersonal: true, avatarUrl: true, defaultLanguage: true },
    },
  } satisfies Prisma.ChannelTranslationInclude;

  const preferred = language
    ? await prisma.channelTranslation.findUnique({ where: { language_slug: { language, slug } }, include })
    : null;
  return preferred ?? (await prisma.channelTranslation.findFirst({ where: { slug }, include }));
}

// True if `slug` is already used in `language` by an active translation or a
// retired (history) slug. Slugs are unique per-language, so both probes are
// scoped to the language. Callers reject on a hit — creation never auto-suffixes
// a user-chosen slug (see AGENTS.md "Channels & Translations").
export async function isPerLanguageSlugTaken(
  client: Prisma.TransactionClient,
  language: string,
  slug: string,
): Promise<boolean> {
  const active = await client.channelTranslation.findUnique({
    where: { language_slug: { language, slug } },
    select: { id: true },
  });
  if (active) return true;
  const historical = await client.channelSlugHistory.findFirst({
    where: { language, oldSlug: slug },
    select: { id: true },
  });
  return !!historical;
}

// Check if a normalizedName is taken by any active channel or slug history,
// optionally excluding a specific channel (e.g. the one being renamed). Pass the
// transaction client when this runs under a name lock (see claimChannelName) so
// the read happens inside the locked transaction.
export async function isNormalizedNameTaken(
  normalizedName: string,
  excludeChannelId?: string,
  client: Prisma.TransactionClient = prisma,
): Promise<boolean> {
  const existing = await client.channelTranslation.findFirst({
    where: { normalizedName, channelId: excludeChannelId ? { not: excludeChannelId } : undefined },
    select: { id: true },
  });
  if (existing) return true;

  const historical = await client.channelSlugHistory.findFirst({
    where: { oldNormalizedName: normalizedName, channelId: excludeChannelId ? { not: excludeChannelId } : undefined },
    select: { id: true },
  });
  return !!historical;
}

// Advisory-lock namespace for serializing global channel-name ownership claims.
// Any fixed int32 that other advisory-lock users in the app won't reuse.
const CHANNEL_NAME_LOCK_NS = 0x63686e6d | 0; // "chnm"

// Take a transaction-scoped advisory lock keyed by the normalized name. The DB
// only enforces per-language uniqueness, so the global "one name = one channel"
// ownership rule is a read-before-write that races between concurrent creators
// picking different languages. Serializing on the name makes that check-then-
// insert atomic per name. `_xact_` = auto-released on commit/rollback, which is
// required for safety under transaction connection pooling. Different names
// never block each other; hashtext collisions only add rare, harmless waiting.
export async function lockChannelName(tx: Prisma.TransactionClient, normalizedName: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(${CHANNEL_NAME_LOCK_NS}::int, hashtext(${normalizedName}))`;
}

// Lock the normalized name (globally) and reject if another channel already owns
// it — in ANY language, active or retired. MUST be called inside a transaction,
// before inserting/renaming a translation, so the ownership check is race-safe.
export async function claimChannelName(
  tx: Prisma.TransactionClient,
  normalizedName: string,
  excludeChannelId?: string,
): Promise<void> {
  await lockChannelName(tx, normalizedName);
  if (await isNormalizedNameTaken(normalizedName, excludeChannelId, tx)) {
    throw new NameTakenError();
  }
}

// Resolve an old slug to the channel's current slug, or return null.
export async function resolveSlugRedirect(oldSlug: string, language?: string): Promise<string | null> {
  const historyInclude = { channel: { include: { translations: { select: { language: true, slug: true } } } } };
  // Retired slugs are unique per-language. Prefer the requested language, then
  // fall back to any language so an old slug still redirects regardless of the
  // locale it was originally retired in.
  const entry =
    (language
      ? await prisma.channelSlugHistory.findUnique({
          where: { language_oldSlug: { language, oldSlug } },
          include: historyInclude,
        })
      : null) ??
    (await prisma.channelSlugHistory.findFirst({
      where: { oldSlug },
      include: historyInclude,
    }));
  if (!entry) return null;
  const translations = entry.channel.translations;
  if (language) {
    const t = translations.find((tr) => tr.language === language);
    if (t) return t.slug;
  }
  return translations[0]?.slug ?? null;
}

export async function isChannelEditor(
  channelId: string,
  userId: string,
  client: Pick<Prisma.TransactionClient, "channelEditor"> = prisma,
): Promise<boolean> {
  const editor = await client.channelEditor.findUnique({
    where: { channelId_userId: { channelId, userId } },
    select: { role: true },
  });
  return !!editor && (CHANNEL_AUTHOR_ROLES as readonly string[]).includes(editor.role);
}

export async function canManageChannelSettings(channelId: string, userId: string): Promise<boolean> {
  const channel = await prisma.channel.findUnique({
    where: { id: channelId },
    select: { ownerId: true },
  });
  if (!channel) return false;
  if (channel.ownerId === userId) return true;

  const editor = await prisma.channelEditor.findUnique({
    where: { channelId_userId: { channelId, userId } },
    select: { role: true },
  });
  return editor?.role === CHANNEL_ROLE_ADMIN;
}

export async function getChannelMembers(channelId: string): Promise<ChannelMember[]> {
  const members = await prisma.channelEditor.findMany({
    where: { channelId },
    include: {
      user: { select: { id: true, name: true, email: true, image: true } },
    },
    orderBy: [{ role: "asc" }, { userId: "asc" }],
  });

  return members.map((member) => ({
    id: member.user.id,
    name: member.user.name,
    email: member.user.email,
    image: member.user.image,
    role: member.role as ChannelMemberRole,
  }));
}

export async function getChannelSettingsBySlug(
  slug: string,
  userId: string,
  language: string = "en",
): Promise<ChannelSettings | null> {
  const translation = await resolveActiveTranslationBySlug(slug, language);
  if (!translation) return null;

  const channel = await prisma.channel.findUnique({
    where: { id: translation.channelId },
    select: {
      id: true,
      avatarUrl: true,
      ownerId: true,
      isPersonal: true,
      defaultLanguage: true,
      renameCount: true,
      owner: { select: { id: true, name: true, email: true } },
    },
  });
  if (!channel) return null;

  if (!await canManageChannelSettings(channel.id, userId)) return null;

  const allTranslations = await prisma.channelTranslation.findMany({
    where: { channelId: channel.id },
    select: { id: true, language: true, name: true, slug: true, renameCount: true },
  });

  const resolved = resolveTranslation(allTranslations, language) ?? translation;
  return {
    channel: {
      id: channel.id,
      name: resolved.name,
      slug: resolved.slug,
      avatarUrl: channel.avatarUrl,
      ownerId: channel.ownerId,
      ownerName: channel.owner.name,
      ownerEmail: channel.owner.email,
      isPersonal: channel.isPersonal,
      defaultLanguage: channel.defaultLanguage,
      renameCount: channel.renameCount,
    },
    members: await getChannelMembers(channel.id),
    translations: allTranslations as ChannelSettingsTranslation[],
  };
}

async function getManageableChannelForMemberMutation(
  tx: Prisma.TransactionClient,
  channelId: string,
  actorUserId: string,
) {
  const channel = await tx.channel.findUnique({
    where: { id: channelId },
    select: { ownerId: true },
  });
  if (!channel) throw new NotFoundError();

  if (channel.ownerId !== actorUserId) {
    const actorMember = await tx.channelEditor.findUnique({
      where: { channelId_userId: { channelId, userId: actorUserId } },
      select: { role: true },
    });
    if (actorMember?.role !== CHANNEL_ROLE_ADMIN) {
      throw new NotFoundError();
    }
  }

  return channel;
}

export async function addChannelMemberByEmail({
  channelId,
  email,
  role,
  actorUserId,
}: {
  channelId: string;
  email: string;
  role: ChannelMemberRole;
  actorUserId: string;
}): Promise<ChannelMember> {
  return runChannelMemberTransaction(async (tx) => {
    const channel = await getManageableChannelForMemberMutation(tx, channelId, actorUserId);

    const user = await tx.user.findUnique({
      where: { email },
      select: { id: true, name: true, email: true, image: true },
    });
    if (!user) throw new UserNotFoundError();
    if (user.id === channel.ownerId) throw new CannotAddChannelOwnerError();

    const existingMember = await tx.channelEditor.findUnique({
      where: { channelId_userId: { channelId, userId: user.id } },
      select: { userId: true },
    });
    if (existingMember) throw new ChannelMemberAlreadyExistsError();

    const member = await tx.channelEditor.create({
      data: { channelId, userId: user.id, role },
      include: {
        user: { select: { id: true, name: true, email: true, image: true } },
      },
    });

    return {
      id: member.user.id,
      name: member.user.name,
      email: member.user.email,
      image: member.user.image,
      role: member.role as ChannelMemberRole,
    };
  });
}

export async function updateChannelMemberByEmail({
  channelId,
  email,
  role,
  actorUserId,
}: {
  channelId: string;
  email: string;
  role: ChannelMemberRole;
  actorUserId: string;
}): Promise<ChannelMember> {
  return runChannelMemberTransaction(async (tx) => {
    const channel = await getManageableChannelForMemberMutation(tx, channelId, actorUserId);

    const user = await tx.user.findUnique({
      where: { email },
      select: { id: true, name: true, email: true, image: true },
    });
    if (!user) throw new UserNotFoundError();
    if (user.id === channel.ownerId) throw new CannotAddChannelOwnerError();

    try {
      const member = await tx.channelEditor.update({
        where: { channelId_userId: { channelId, userId: user.id } },
        data: { role },
        include: {
          user: { select: { id: true, name: true, email: true, image: true } },
        },
      });

      return {
        id: member.user.id,
        name: member.user.name,
        email: member.user.email,
        image: member.user.image,
        role: member.role as ChannelMemberRole,
      };
    } catch (error) {
      if ((error as { code?: string })?.code === "P2025") throw new NotFoundError();
      throw error;
    }
  });
}

export async function getAuthorableChannels(userId: string, language: string = "en"): Promise<AuthorableIdentity[]> {
  const [owned, editable] = await Promise.all([
    prisma.channel.findMany({
      where: { ownerId: userId },
      orderBy: [{ isPersonal: "desc" }, { createdAt: "asc" }, { id: "asc" }],
      include: { translations: { select: { language: true, name: true, slug: true } } },
    }),
    prisma.channelEditor.findMany({
      where: { userId },
      include: {
        channel: {
          include: { translations: { select: { language: true, name: true, slug: true } } },
        },
      },
      orderBy: [{ channelId: "asc" }],
    }),
  ]);

  const identities = new Map<string, AuthorableIdentity>();
  for (const channel of owned) {
    const resolved = resolveTranslation(channel.translations, language);
    identities.set(channel.id, {
      id: channel.id,
      name: resolved?.name ?? "",
      slug: resolved?.slug ?? "",
      avatarUrl: channel.avatarUrl,
      ownerId: channel.ownerId,
      isPersonal: channel.isPersonal,
      role: CHANNEL_ROLE_OWNER,
    });
  }
  for (const editor of editable) {
    if (!identities.has(editor.channel.id)) {
      const resolved = resolveTranslation(editor.channel.translations, language);
      identities.set(editor.channel.id, {
        id: editor.channel.id,
        name: resolved?.name ?? "",
        slug: resolved?.slug ?? "",
        avatarUrl: editor.channel.avatarUrl,
        ownerId: editor.channel.ownerId,
        isPersonal: editor.channel.isPersonal,
        role: editor.role as ChannelRole,
      });
    }
  }

  return Array.from(identities.values());
}

export async function canAuthorChannel(channelId: string, userId: string): Promise<boolean> {
  const channel = await prisma.channel.findUnique({
    where: { id: channelId },
    select: { ownerId: true },
  });
  if (!channel) return false;
  if (channel.ownerId === userId) return true;
  return isChannelEditor(channelId, userId);
}

export async function resolveAuthorableChannelId({
  explicitChannelId,
  preferredChannelId,
  fallbackChannelId,
  userId,
}: {
  explicitChannelId?: string;
  preferredChannelId?: string;
  fallbackChannelId?: string;
  userId: string;
}): Promise<{ channelId?: string; shouldRefreshPreference: boolean; explicitForbidden: boolean }> {
  if (explicitChannelId) {
    const allowed = await canAuthorChannel(explicitChannelId, userId);
    return {
      channelId: allowed ? explicitChannelId : undefined,
      shouldRefreshPreference: false,
      explicitForbidden: !allowed,
    };
  }

  if (preferredChannelId && await canAuthorChannel(preferredChannelId, userId)) {
    return {
      channelId: preferredChannelId,
      shouldRefreshPreference: false,
      explicitForbidden: false,
    };
  }

  if (fallbackChannelId && await canAuthorChannel(fallbackChannelId, userId)) {
    return {
      channelId: fallbackChannelId,
      shouldRefreshPreference: preferredChannelId !== undefined && preferredChannelId !== fallbackChannelId,
      explicitForbidden: false,
    };
  }

  return {
    channelId: undefined,
    shouldRefreshPreference: preferredChannelId !== undefined,
    explicitForbidden: false,
  };
}

export async function createChannel(
  userId: string,
  channelName: string,
  language: string = "en",
): Promise<PostChannel & { postCount: number }> {
  const slug = slugifyName(channelName);
  const normalized = normalizeName(channelName);
  const maxChannelsPerUser = getMaxChannelsPerUser();

  return await prisma.$transaction(async (tx) => {
    // A name belongs to one channel across ALL languages. Lock the name and
    // reject if any channel (any language, active or retired) already owns it.
    // The advisory lock closes the race where two creators pick the same name in
    // different languages and both pass a read-before-write check.
    //
    // Lock ORDER matters: name lock FIRST, then the user row — the users rename
    // transaction also takes name-lock-then-user-row, so a consistent order
    // avoids an ABBA deadlock between createChannel and a concurrent self-rename.
    await claimChannelName(tx, normalized);

    await tx.$executeRaw`SELECT 1 FROM "User" WHERE id = ${userId} FOR UPDATE`;

    const additionalChannelCount = await tx.channel.count({
      where: { ownerId: userId, isPersonal: false },
    });
    if (additionalChannelCount >= maxChannelsPerUser) {
      throw new ChannelLimitError();
    }

    // Name and slug BOTH gate uniqueness: reject (no auto-suffix) if the derived
    // slug is already taken in this language — even when the name itself is free.
    // This blocks near-duplicate names that slugify alike (e.g. "Devotees!" vs
    // "Devotees"). A concurrent create that wins the race surfaces as a P2002,
    // which the route maps to the same name_taken conflict.
    if (await isPerLanguageSlugTaken(tx, language, slug)) throw new NameTakenError();

    const channel = await tx.channel.create({
      data: {
        ownerId: userId,
        isPersonal: false,
        defaultLanguage: language,
        translations: {
          create: { language, name: channelName, normalizedName: normalized, slug },
        },
      },
    });
    return { ...toPostChannel(channel, [{ language, name: channelName, slug }], language), postCount: 0 };
  });
}

type RenameTranslationResult = {
  id: string;
  name: string;
  slug: string;
  renameCount: number;
};

export async function renameChannelTranslation(
  tx: Prisma.TransactionClient,
  params: {
    channelId: string;
    userId: string;
    ownerId: string;
    language: string;
    oldSlug: string;
    oldName: string;
    newName: string;
    newSlug: string;
    normalizedNewName: string;
    translationId: string;
    currentRenameCount: number;
  },
): Promise<RenameTranslationResult> {
  const { channelId, userId, ownerId, language, oldSlug, oldName, newName, newSlug, normalizedNewName, translationId, currentRenameCount } = params;

  // Global name ownership is enforced here (inside the txn, under an advisory
  // lock on the name) so every rename caller is race-safe. Excludes this channel
  // so it may rename to / revert a name it already owns in another language.
  await claimChannelName(tx, normalizedNewName, channelId);

  // Slugs are unique per-language: check the new slug isn't taken by another
  // active translation in the SAME language.
  const slugTaken = await tx.channelTranslation.findUnique({
    where: { language_slug: { language, slug: newSlug } },
    select: { id: true },
  });
  if (slugTaken && slugTaken.id !== translationId) throw new NameTakenError();

  // Check the new slug isn't retired in this language for a different channel.
  const historySlugTaken = await tx.channelSlugHistory.findFirst({
    where: { language, oldSlug: newSlug, channelId: { not: channelId } },
    select: { id: true },
  });
  if (historySlugTaken) throw new NameTakenError();

  // Check ownership (caller provides ownerId to avoid a roundtrip)
  const isOwner = ownerId === userId;
  if (!isOwner) {
    const editor = await tx.channelEditor.findUnique({
      where: { channelId_userId: { channelId, userId } },
      select: { role: true },
    });
    if (!editor || editor.role !== CHANNEL_ROLE_ADMIN) throw new RenameLimitError();
  }

  // Check if this normalized name was used before for this translation
  const prev = await tx.channelTranslation.findUnique({
    where: { id: translationId },
    select: { previousNormalizedNames: true, normalizedName: true },
  });
  if (!prev) throw new RenameLimitError();

  const nameWasUsedBefore = prev.previousNormalizedNames.includes(normalizedNewName);

  if (nameWasUsedBefore) {
    // Reverting to a previously used name — don't count the rename
    await tx.channelTranslation.update({
      where: { id: translationId },
      data: {
        name: newName,
        normalizedName: normalizedNewName,
        slug: newSlug,
        previousNormalizedNames: { push: [prev.normalizedName] },
      },
    });
  } else {
    // Genuinely new name — increment rename count (with limit guard)
    const result = await tx.channelTranslation.updateMany({
      where: { id: translationId, renameCount: { lt: MAX_RENAME_COUNT } },
      data: {
        renameCount: { increment: 1 },
        name: newName,
        normalizedName: normalizedNewName,
        slug: newSlug,
        previousNormalizedNames: { push: [prev.normalizedName] },
      },
    });
    if (result.count === 0) throw new RenameLimitError();
  }

  // Record old slug so it cannot be reclaimed by other channels in this language
  if (newSlug !== oldSlug) {
    const oldInHistory = await tx.channelSlugHistory.findFirst({
      where: { language, oldSlug, channelId },
      select: { id: true },
    });
    if (!oldInHistory) {
      await tx.channelSlugHistory.create({
        data: { language, oldSlug, oldNormalizedName: normalizeName(oldName), channelId },
      });
    }
  }

  return {
    id: translationId,
    name: newName,
    slug: newSlug,
    renameCount: nameWasUsedBefore ? currentRenameCount : currentRenameCount + 1,
  };
}
