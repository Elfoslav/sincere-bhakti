import { expirePublicQueries } from "@/lib/public-cache";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { auth } from "@/lib/auth";
import { updateNameSchema, normalizeName, isBrandNameBlocked, slugifyName, MAX_RENAME_COUNT } from "@/lib/validation";
import { checkRateLimit, getClientIp, RATE_LIMITS, RATE_LIMIT_PREFIX } from "@/lib/rate-limit";
import { parseBody } from "@/lib/parse-body";
import { requireAuth } from "@/lib/require-auth";
import { serverError } from "@/lib/error-handlers";
import { ERROR_FORBIDDEN, ERROR_NOT_FOUND, ERROR_TOO_MANY_REQUESTS, ERROR_RENAME_LIMIT, ERROR_NAME_TAKEN } from "@/lib/error-messages";
import { HTTP_BAD_REQUEST, HTTP_FORBIDDEN, HTTP_NOT_FOUND, HTTP_CONFLICT, HTTP_TOO_MANY_REQUESTS } from "@/lib/error-codes";
import { getMaxChannelsPerUser } from "@/lib/channel-limit";
import { lockChannelName } from "@/lib/services/channel";
import { resolveTranslation } from "@/lib/channel-translation";
import { parseLanguageParam } from "@/lib/api-helpers";
import type { ChannelMemberRole } from "@/lib/channel-roles";

class NameTakenError extends Error {
  name = "NameTakenError" as const;
}

type ManagedChannelSelection = {
  role: ChannelMemberRole;
  channel: {
    id: string;
    name: string;
    slug: string;
    avatarUrl: string | null;
    ownerId: string;
    isPersonal: boolean;
    _count: { posts: number };
    translations: { language: string; name: string; slug: string }[];
  };
};

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const ip = getClientIp(request.headers);
    if (!await checkRateLimit(RATE_LIMIT_PREFIX.readProfile, ip, RATE_LIMITS.readProfile.limit, RATE_LIMITS.readProfile.windowMs)) {
      return NextResponse.json({ error: ERROR_TOO_MANY_REQUESTS }, { status: HTTP_TOO_MANY_REQUESTS });
    }

    const { id } = await params;
    const language = parseLanguageParam(request);

    const session = await auth();
    const isOwnProfile = session?.user?.id === id;

    const user = await prisma.user.findUnique({
      where: { id },
      select: {
        id: true,
        name: true,
        image: true,
        createdAt: true,
        ...(isOwnProfile ? { renameCount: true } : {}),
        channels: {
          where: { ownerId: id },
          select: { id: true, avatarUrl: true, ownerId: true, isPersonal: true, _count: { select: { posts: { where: { isPublic: true, language } } } }, translations: { select: { language: true, name: true, slug: true } } },
        },
        ...(isOwnProfile ? {
          email: true,
          editors: {
            where: { channel: { ownerId: { not: id } } },
            select: {
              role: true,
              channel: {
                select: {
                  id: true,
                  avatarUrl: true,
                  ownerId: true,
                  isPersonal: true,
                  _count: { select: { posts: { where: { isPublic: true, language } } } },
                  translations: { select: { language: true, name: true, slug: true } },
                },
              },
            },
            orderBy: [{ channelId: "asc" }],
          },
        } : {}),
      },
    });

    if (!user) {
      return NextResponse.json({ error: ERROR_NOT_FOUND }, { status: HTTP_NOT_FOUND });
    }

    const { channels, editors = [], ...profile } = user;
    const managedEditors = editors as unknown as ManagedChannelSelection[];
    const additionalChannelCount = channels.filter((channel) => !channel.isPersonal).length;

    return NextResponse.json({
      ...profile,
      additionalChannelCount,
      channelLimit: getMaxChannelsPerUser(),
      channels: channels.map(({ _count, translations, ...ch }) => {
        const t = resolveTranslation(translations, language) ?? { name: "", slug: "" };
        return { ...ch, name: t.name, slug: t.slug, postCount: _count.posts };
      }),
      managedChannels: managedEditors.map(({ role, channel }) => {
        const { _count, translations, ...ch } = channel;
        const t = resolveTranslation(translations, language) ?? { name: "", slug: "" };
        return { ...ch, name: t.name, slug: t.slug, role: role as ChannelMemberRole, postCount: _count.posts };
      }),
    });
  } catch (error) {
    return serverError("GET /api/users/[id]", error);
  }
}

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await requireAuth(request, RATE_LIMIT_PREFIX.updateProfile, RATE_LIMITS.updateProfile, { authErrorCode: ERROR_FORBIDDEN, authErrorStatus: HTTP_FORBIDDEN });
  if (auth.response) return auth.response;
  const session = auth.session;
  const { id } = await params;

  if (session.user.id !== id) {
    return NextResponse.json({ error: ERROR_FORBIDDEN }, { status: HTTP_FORBIDDEN });
  }

  try {

    const body = await request.json();
    const parsed = parseBody(body, updateNameSchema, "PATCH /api/users/[id]");
    if (parsed.response) return parsed.response;

    const normalizedTarget = normalizeName(parsed.data.name);

    // Renaming to the same name is a no-op — don't count or write history
    const currentUser = await prisma.user.findUnique({
      where: { id },
      select: { name: true, renameCount: true, email: true, image: true, createdAt: true },
    });
    if (currentUser && normalizeName(currentUser.name) === normalizedTarget) {
      return NextResponse.json({ ...currentUser, id });
    }

    // Only the SINCERE_BHAKTI_EMAIL owner may use the brand name
    if (isBrandNameBlocked(parsed.data.name, session.user.email)) {
      return NextResponse.json({ error: ERROR_NAME_TAKEN }, { status: HTTP_CONFLICT });
    }

    // All name/slug checks and writes happen inside a single transaction so a
    // concurrent rename cannot make the personal-channel snapshot or collision
    // checks stale.
    const updated = await prisma.$transaction(async (tx) => {
      // Serialize concurrent claims of this name across ALL languages so the
      // name-collision checks below are race-safe (the DB only enforces
      // per-language uniqueness). Auto-released at commit/rollback.
      await lockChannelName(tx, normalizedTarget);

      const renameResult = await tx.user.updateMany({
        where: { id, renameCount: { lt: MAX_RENAME_COUNT } },
        data: { name: parsed.data.name, renameCount: { increment: 1 } },
      });
      if (renameResult.count === 0) {
        throw new Error("rename_limit_reached");
      }

      const personalChannel = await tx.channel.findFirst({
        where: { ownerId: id, isPersonal: true },
        select: { id: true, defaultLanguage: true },
      });

      let personalTranslation: { id: string; channelId: string; language: string; name: string; slug: string } | null = null;
      if (personalChannel) {
        // The profile owns the default-language translation (other languages
        // are user-managed in channel settings). Fall back to first-asc for
        // legacy rows whose default translation is missing.
        personalTranslation = await tx.channelTranslation.findFirst({
          where: { channelId: personalChannel.id, language: personalChannel.defaultLanguage },
          select: { id: true, channelId: true, language: true, name: true, slug: true },
        }) ?? await tx.channelTranslation.findFirst({
          where: { channelId: personalChannel.id },
          orderBy: { language: "asc" },
          select: { id: true, channelId: true, language: true, name: true, slug: true },
        });
      }

      // Check normalized-name collision inside the transaction (authoritative).
      const nameCollision = await tx.channelTranslation.findFirst({
        where: { normalizedName: normalizedTarget, channelId: personalChannel ? { not: personalChannel.id } : undefined },
        select: { id: true },
      });
      if (nameCollision) throw new NameTakenError();
      const nameHistoryCollision = await tx.channelSlugHistory.findFirst({
        where: { oldNormalizedName: normalizedTarget, channelId: personalChannel ? { not: personalChannel.id } : undefined },
        select: { id: true },
      });
      if (nameHistoryCollision) throw new NameTakenError();

      const user = await tx.user.findUnique({
        where: { id },
        select: { id: true, name: true, email: true, image: true, createdAt: true, renameCount: true },
      });
      let updatedPersonalChannel: { id: string; name: string; slug: string } | null = null;

      if (personalTranslation) {
        const newSlug = slugifyName(parsed.data.name);
        const oldSlug = personalTranslation.slug;

        if (oldSlug !== newSlug) {
          // Slugs are unique per-language; scope collision checks to the
          // personal channel translation's own language.
          const language = personalTranslation.language;
          const slugTaken = await tx.channelTranslation.findUnique({
            where: { language_slug: { language, slug: newSlug } },
            select: { id: true },
          });
          if (slugTaken) throw new NameTakenError();

          const historySlugTaken = await tx.channelSlugHistory.findFirst({
            where: { language, oldSlug: newSlug, channelId: { not: personalTranslation.channelId } },
            select: { id: true },
          });
          if (historySlugTaken) throw new NameTakenError();

          const oldInHistory = await tx.channelSlugHistory.findFirst({
            where: { language, oldSlug, channelId: personalTranslation.channelId },
            select: { id: true },
          });
          if (!oldInHistory) {
            await tx.channelSlugHistory.create({
              data: { language, oldSlug, oldNormalizedName: normalizeName(personalTranslation.name), channelId: personalTranslation.channelId },
            });
          }
        }

        await tx.channelTranslation.update({
          where: { id: personalTranslation.id },
          data: { name: parsed.data.name, normalizedName: normalizeName(parsed.data.name), slug: newSlug },
        });
        updatedPersonalChannel = { id: personalTranslation.channelId, name: parsed.data.name, slug: newSlug };
      }

      return { ...user, personalChannel: updatedPersonalChannel };
    });

    expirePublicQueries();
    return NextResponse.json(updated);
  } catch (error) {
    if (error instanceof NameTakenError) {
      return NextResponse.json({ error: ERROR_NAME_TAKEN }, { status: HTTP_CONFLICT });
    }
    if (error instanceof Error && error.message === "rename_limit_reached") {
      return NextResponse.json({ error: ERROR_RENAME_LIMIT }, { status: HTTP_BAD_REQUEST });
    }
    return serverError("PATCH /api/users/[id]", error);
  }
}
