import { NextRequest, NextResponse } from "next/server";
import { mutationErrorResponse, requireVerifiedUser } from "@/lib/api-helpers";
import { HTTP_CREATED, HTTP_OK } from "@/lib/error-codes";
import { serverError } from "@/lib/error-handlers";
import { ERROR_BLOG_ID_COLLISION, ERROR_BLOG_TRANSLATION_LANGUAGE, ERROR_SERVER_ERROR } from "@/lib/error-messages";
import { parseBody } from "@/lib/parse-body";
import { RATE_LIMIT_PREFIX, RATE_LIMITS } from "@/lib/rate-limit";
import { createBlogTranslation } from "@/lib/services/blog";
import { generateBlogTranslation } from "@/lib/services/blog-translation";
import { createBlogTranslationSchema, entityIdField } from "@/lib/validation";

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authResult = await requireVerifiedUser(request, RATE_LIMIT_PREFIX.createBlogTranslation, RATE_LIMITS.createBlogTranslation);
  if (authResult.response) return authResult.response;

  try {
    const id = parseBody((await params).id, entityIdField, "POST /api/blog-posts/[id]/translations");
    if (id.response) return id.response;
    const parsed = parseBody(await request.json().catch(() => null), createBlogTranslationSchema, "POST /api/blog-posts/[id]/translations");
    if (parsed.response) return parsed.response;

    const { post, created, sourceLanguage } = await createBlogTranslation(id.data, authResult.session.user.id, parsed.data.language);
    const translation = parsed.data.autoTranslate && sourceLanguage
      ? await generateBlogTranslation(sourceLanguage, post)
      : undefined;
    return NextResponse.json({ post, sourceLanguage, translation }, { status: created ? HTTP_CREATED : HTTP_OK });
  } catch (error) {
    return mutationErrorResponse(error, { empty: ERROR_BLOG_TRANSLATION_LANGUAGE, conflict: ERROR_BLOG_ID_COLLISION })
      ?? serverError("POST /api/blog-posts/[id]/translations", error, ERROR_SERVER_ERROR);
  }
}
