import { generateHTML } from "@tiptap/core";
import type { JSONContent } from "@tiptap/core";
import { parseRichTextDoc } from "@/lib/rich-text";
import { createBlogEditorExtensions } from "@/lib/rich-text-extensions";

/** Replace local previews with storage URLs before sending either article body to the API. */
export function resolveArticleImages(
  content: string,
  images: Map<string, { url: string; width?: number; height?: number }>,
): { content: string; contentHtml: string } {
  const doc = parseRichTextDoc(content);
  if (!doc) throw new Error("upload_failed");
  const replaceImages = (node: JSONContent): void => {
    if (node.type === "image" && typeof node.attrs?.src === "string") {
      const image = images.get(node.attrs.src);
      if (image) {
        node.attrs = {
          ...node.attrs,
          src: image.url,
          width: image.width ?? null,
          height: image.height ?? null,
        };
      }
    }
    node.content?.forEach(replaceImages);
  };
  replaceImages(doc);
  return { content: JSON.stringify(doc), contentHtml: generateHTML(doc, createBlogEditorExtensions()) };
}
