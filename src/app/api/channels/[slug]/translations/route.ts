import { expirePublicQueries } from "@/lib/public-cache";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { RATE_LIMITS, RATE_LIMIT_PREFIX } from "@/lib/rate-limit";
import { requireAuth } from "@/lib/require-auth";
import { parseBody } from "@/lib/parse-body";
import { handlePrismaCollision, serverError } from "@/lib/error-handlers";
import { createChannelTranslationSchema, normalizeName, slugifyName, isBrandNameBlocked, isNameUnchanged } from "@/lib/validation";
import { canManageChannelSettings, claimChannelName, findManageableTranslationBySlug, isPerLanguageSlugTaken, renameChannelTranslation, NameTakenError, RenameLimitError, CannotRenamePersonalChannelError } from "@/lib/services/channel";

import { ERROR_NOT_FOUND, ERROR_NAME_TAKEN, ERROR_RENAME_LIMIT } from "@/lib/error-messages";
import { HTTP_BAD_REQUEST, HTTP_CONFLICT, HTTP_CREATED, HTTP_NOT_FOUND } from "@/lib/error-codes";

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ slug: string }> },
) {
  const auth = await requireAuth(request, RATE_LIMIT_PREFIX.updateChannel, RATE_LIMITS.updateChannel);
  if (auth.response) return auth.response;
  const session = auth.session;
  const { slug } = await params;
  // Slugs are unique per-language; the client sends the URL slug's language so
  // the anchor resolves to the exact channel (never a different channel that
  // shares the slug string in another language). `slugLanguage`, not `language`,
  // because the request body's `language` is the NEW translation's language.
  const slugLanguage = new URL(request.url).searchParams.get("slugLanguage") ?? undefined;

  try {
    const translation = await findManageableTranslationBySlug(slug, slugLanguage);
    if (!translation) {
      return NextResponse.json({ error: ERROR_NOT_FOUND }, { status: HTTP_NOT_FOUND });
    }

    const channelId = translation.channel.id;
    if (!await canManageChannelSettings(channelId, session.user.id)) {
      return NextResponse.json({ error: ERROR_NOT_FOUND }, { status: HTTP_NOT_FOUND });
    }

    // Personal channels track the user's own name in their default language
    // (renamed via the profile flow, which propagates to that translation).
    // Only that translation is profile-owned: other languages are freely
    // added and renamed here, so authors can localize a personal channel.
    const body = await request.json();
    const parsed = parseBody(body, createChannelTranslationSchema, "POST /api/channels/[slug]/translations");
    if (parsed.response) return parsed.response;

    const { name, language } = parsed.data;

    if (translation.channel.isPersonal && language === translation.channel.defaultLanguage) {
      return NextResponse.json({ error: "cannot_rename_personal_channel" }, { status: HTTP_BAD_REQUEST });
    }

    if (isBrandNameBlocked(name, session.user.email)) {
      return NextResponse.json({ error: ERROR_NAME_TAKEN }, { status: HTTP_CONFLICT });
    }

    // Global name-ownership is enforced inside the transaction under an advisory
    // lock (claimChannelName / renameChannelTranslation), so it's race-safe.
    const newSlug = slugifyName(name);
    const normalizedTarget = normalizeName(name);

    const existingTranslation = await prisma.channelTranslation.findUnique({
      where: { channelId_language: { channelId, language } },
    });

    const updated = await prisma.$transaction(async (tx) => {
      if (existingTranslation) {
        if (isNameUnchanged(name, existingTranslation.name)) {
          return {
            id: existingTranslation.id,
            language: existingTranslation.language,
            name: existingTranslation.name,
            slug: existingTranslation.slug,
            renameCount: existingTranslation.renameCount,
          };
        }

        const result = await renameChannelTranslation(tx, {
          channelId,
          userId: session.user.id,
          ownerId: translation.channel.ownerId,
          language: existingTranslation.language,
          oldSlug: existingTranslation.slug,
          oldName: existingTranslation.name,
          newName: name,
          newSlug,
          normalizedNewName: normalizedTarget,
          translationId: existingTranslation.id,
          currentRenameCount: existingTranslation.renameCount,
        });

        return {
          ...result,
          language: existingTranslation.language,
        };
      }

      // New-language translation: lock + reject if another channel owns the name
      // (any language), then reject if the derived slug is taken in this language.
      // Name and slug BOTH gate uniqueness — no auto-suffix (see createChannel).
      await claimChannelName(tx, normalizedTarget, channelId);
      if (await isPerLanguageSlugTaken(tx, language, newSlug)) throw new NameTakenError();
      const created = await tx.channelTranslation.create({
        data: { channelId, language, name, normalizedName: normalizedTarget, slug: newSlug },
      });
      return {
        id: created.id,
        language: created.language,
        name: created.name,
        slug: created.slug,
        renameCount: 0,
      };
    });

    expirePublicQueries();
    return NextResponse.json(updated, { status: HTTP_CREATED });
  } catch (error) {
    if (error instanceof NameTakenError) {
      return NextResponse.json({ error: ERROR_NAME_TAKEN }, { status: HTTP_CONFLICT });
    }
    if (error instanceof RenameLimitError) {
      return NextResponse.json({ error: ERROR_RENAME_LIMIT }, { status: HTTP_BAD_REQUEST });
    }
    if (error instanceof CannotRenamePersonalChannelError) {
      return NextResponse.json({ error: "cannot_rename_personal_channel" }, { status: HTTP_BAD_REQUEST });
    }
    const collision = handlePrismaCollision(error, "POST /api/channels/[slug]/translations");
    if (collision) return collision;
    return serverError("POST /api/channels/[slug]/translations", error);
  }
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ slug: string }> },
) {
  const auth = await requireAuth(request, RATE_LIMIT_PREFIX.updateChannel, RATE_LIMITS.updateChannel);
  if (auth.response) return auth.response;
  const session = auth.session;
  const { slug } = await params;
  const searchParams = new URL(request.url).searchParams;
  const language = searchParams.get("language"); // the translation to delete
  const slugLanguage = searchParams.get("slugLanguage") ?? undefined; // the URL slug's language
  if (!language) {
    return NextResponse.json({ error: "validation_error:language:required" }, { status: HTTP_BAD_REQUEST });
  }

  try {
    const translation = await findManageableTranslationBySlug(slug, slugLanguage);
    if (!translation) {
      return NextResponse.json({ error: ERROR_NOT_FOUND }, { status: HTTP_NOT_FOUND });
    }

    const channelId = translation.channel.id;
    if (!await canManageChannelSettings(channelId, session.user.id)) {
      return NextResponse.json({ error: ERROR_NOT_FOUND }, { status: HTTP_NOT_FOUND });
    }

    // The profile-owned default translation of a personal channel cannot be
    // removed (profile renames propagate to it); other languages are free.
    if (translation.channel.isPersonal && language === translation.channel.defaultLanguage) {
      return NextResponse.json({ error: "cannot_remove_default_translation" }, { status: HTTP_BAD_REQUEST });
    }

    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT 1 FROM "Channel" WHERE id = ${channelId} FOR UPDATE`;

      const count = await tx.channelTranslation.count({ where: { channelId } });
      if (count <= 1) {
        throw new Error("cannot_remove_last_translation");
      }

      await tx.channelTranslation.deleteMany({ where: { channelId, language } });
    });

    expirePublicQueries();
    return NextResponse.json({ success: true });
  } catch (error) {
    if (error instanceof Error && error.message === "cannot_remove_last_translation") {
      return NextResponse.json({ error: "cannot_remove_last_translation" }, { status: HTTP_BAD_REQUEST });
    }
    return serverError("DELETE /api/channels/[slug]/translations", error);
  }
}