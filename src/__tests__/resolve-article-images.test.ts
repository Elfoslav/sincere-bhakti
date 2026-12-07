import { expect, it } from "vitest";
import { resolveArticleImages } from "@/lib/resolve-article-images";

it("replaces local previews in both representations without changing the surrounding body", () => {
  const preview = "blob:https://example.test/photo";
  const stored = "https://media.example.test/blog/article/photo.jpg";
  const content = JSON.stringify({
    type: "doc",
    content: [
      { type: "paragraph", content: [{ type: "text", text: "Before", marks: [{ type: "bold" }] }] },
      { type: "image", attrs: { src: preview, alt: "Portrait" } },
      { type: "paragraph", content: [{ type: "text", text: "After" }] },
    ],
  });

  const result = resolveArticleImages(content, new Map([[preview, { url: stored, width: 400, height: 800 }]]));

  expect(JSON.parse(result.content).content[1].attrs).toEqual({ src: stored, alt: "Portrait", width: 400, height: 800 });
  expect(result.contentHtml).toContain(`<p><strong>Before</strong></p><img src="${stored}"`);
  expect(result.contentHtml).toContain('<p>After</p>');
  expect(result.contentHtml).not.toContain("blob:");
});
