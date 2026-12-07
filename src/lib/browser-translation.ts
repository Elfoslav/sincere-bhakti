import type { JSONContent } from "@tiptap/core";
import { toEditorContent } from "@/lib/rich-text";

interface LocalTranslator {
  translate(text: string, options: { signal: AbortSignal }): Promise<string>;
  destroy(): void;
}

interface BrowserTranslator {
  create(options: { sourceLanguage: string; targetLanguage: string; signal: AbortSignal }): Promise<LocalTranslator>;
}

function getBrowserTranslator(): BrowserTranslator | undefined {
  return (globalThis as typeof globalThis & { Translator?: BrowserTranslator }).Translator;
}

export function supportsBrowserTranslation(): boolean {
  return typeof getBrowserTranslator()?.create === "function";
}

export async function translateBlogDraft(
  sourceLanguage: string,
  targetLanguage: string,
  draft: { title: string; excerpt: string; content: string },
) {
  const api = getBrowserTranslator();
  if (!api) throw new Error("Browser translation is unavailable");

  // Start from the button click so the browser can request its model download.
  const signal = AbortSignal.timeout(90_000);
  const translator = await api.create({ sourceLanguage, targetLanguage, signal });
  try {
    const translateText = async (value: string) => {
      const text = value.trim();
      if (!text) return value;
      const translated = await translator.translate(text, { signal });
      return value.replace(text, () => translated);
    };
    const translateNode = async (node: JSONContent): Promise<JSONContent> => {
      if (node.type === "codeBlock") return node;
      const result = { ...node };
      if (node.text && !node.marks?.some((mark) => mark.type === "code")) {
        result.text = await translateText(node.text);
      }
      if (node.type === "image" && typeof node.attrs?.alt === "string") {
        result.attrs = { ...node.attrs, alt: await translateText(node.attrs.alt) };
      }
      if (node.content) {
        result.content = [];
        for (const child of node.content) result.content.push(await translateNode(child));
      }
      return result;
    };

    const title = await translateText(draft.title);
    const excerpt = await translateText(draft.excerpt);
    const doc = toEditorContent(draft.content);
    const translated = doc ? await translateNode(doc) : null;

    const contentHtml = translated
      ? await Promise.all([import("@tiptap/core"), import("@/lib/rich-text-extensions")])
        .then(([{ generateHTML }, { createBlogEditorExtensions }]) => generateHTML(translated, createBlogEditorExtensions()))
      : undefined;

    return {
      title,
      excerpt,
      content: translated ? JSON.stringify(translated) : "",
      contentHtml,
    };
  } finally {
    translator.destroy();
  }
}
