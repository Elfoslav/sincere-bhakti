import { decodeHTML } from "entities";
import { z } from "zod";
import type { JSONContent } from "@tiptap/core";
import { toEditorContent } from "@/lib/rich-text";
import { updateBlogPostSchema } from "@/lib/validation";
import type { BlogPost, BlogTranslationResult } from "@/types/blog";

const GOOGLE_TRANSLATION_URL = "https://translation.googleapis.com/language/translate/v2";
const MAX_GOOGLE_QUERIES = 128;
// Leave room for the language and format fields under Google's 100 KB limit.
const MAX_QUERY_BYTES = 95_000;
const GOOGLE_TRANSLATION_TIMEOUT_MS = 12_000;
const responseSchema = z.object({
  data: z.object({ translations: z.array(z.object({ translatedText: z.string() })) }),
});

export async function generateBlogTranslation(
  sourceLanguage: string,
  draft: Pick<BlogPost, "language" | "title" | "excerpt" | "content">,
): Promise<BlogTranslationResult> {
  const key = process.env.GOOGLE_TRANSLATE_API_KEY;
  if (!key) return { status: "unavailable" };

  try {
    const doc = toEditorContent(draft.content);
    const translated = { title: draft.title, excerpt: draft.excerpt ?? "", content: "" };
    const fields: { text: string; apply: (text: string) => void }[] = [];
    const collect = (original: string, apply: (text: string) => void) => {
      const text = original.trim();
      if (text) fields.push({ text, apply: (value) => apply(original.replace(text, () => value)) });
    };
    const visit = (node: JSONContent) => {
      if (node.type === "codeBlock") return;
      if (typeof node.text === "string" && !node.marks?.some((mark) => mark.type === "code")) {
        collect(node.text, (text) => { node.text = text; });
      }
      if (node.type === "image" && typeof node.attrs?.alt === "string") {
        collect(node.attrs.alt, (alt) => { node.attrs = { ...node.attrs, alt }; });
      }
      node.content?.forEach(visit);
    };
    collect(translated.title, (title) => { translated.title = title; });
    collect(translated.excerpt, (excerpt) => { translated.excerpt = excerpt; });
    if (doc) visit(doc);

    const signal = AbortSignal.timeout(GOOGLE_TRANSLATION_TIMEOUT_MS);
    for (let offset = 0; offset < fields.length;) {
      let end = offset;
      let bytes = 2;
      const q: string[] = [];
      while (end < fields.length && q.length < MAX_GOOGLE_QUERIES) {
        const text = fields[end].text;
        bytes += Buffer.byteLength(JSON.stringify(text)) + 1;
        if (bytes > MAX_QUERY_BYTES) break;
        q.push(text);
        end++;
      }
      if (!q.length) return { status: "failed" };
      const response = await fetch(GOOGLE_TRANSLATION_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": key },
        body: JSON.stringify({ q, source: sourceLanguage, target: draft.language, format: "text" }),
        cache: "no-store",
        signal,
      });
      if (!response.ok) return { status: "failed" };
      const { data: { translations } } = responseSchema.parse(await response.json());
      if (translations.length !== q.length) return { status: "failed" };
      for (const [index, { translatedText }] of translations.entries()) {
        const text = decodeHTML(translatedText).trim();
        if (!text) return { status: "failed" };
        fields[offset + index].apply(text);
      }
      offset = end;
    }

    translated.content = doc ? JSON.stringify(doc) : "";
    if (!updateBlogPostSchema.safeParse(translated).success) return { status: "failed" };
    return { status: "translated", draft: translated, sourceLanguage };
  } catch {
    return { status: "failed" };
  }
}
