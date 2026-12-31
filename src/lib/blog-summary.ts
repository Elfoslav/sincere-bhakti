import { estimateReadingMinutes } from "@/lib/blog";
import { extractPlainText, previewRichText } from "@/lib/rich-text";
import { BLOG_EXCERPT_MAX_LENGTH } from "@/lib/validation";

/** Keep generated text separate so clearing a manually written excerpt works. */
export function blogSummary(content?: string | null, html?: string | null) {
  return {
    previewText: previewRichText(content, BLOG_EXCERPT_MAX_LENGTH) || null,
    readingMinutes: estimateReadingMinutes(html || extractPlainText(content)),
  };
}
