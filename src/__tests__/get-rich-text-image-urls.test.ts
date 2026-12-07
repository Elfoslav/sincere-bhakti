import { expect, it } from "vitest";
import { getRichTextImageUrls, hasRichTextContent } from "@/lib/rich-text";

it("finds unique image sources in order, including nested blocks", () => {
  const first = { type: "image", attrs: { src: "https://media.example/blog/id/first.jpg" } };
  const second = { type: "image", attrs: { src: "https://media.example/blog/id/second.jpg" } };
  const document = JSON.stringify({
    type: "doc",
    content: [first, { type: "blockquote", content: [second, first] }, { type: "image" }],
  });

  expect(getRichTextImageUrls(document)).toEqual([first.attrs.src, second.attrs.src]);
  expect(hasRichTextContent(document)).toBe(true);
  expect(getRichTextImageUrls("Legacy article")).toEqual([]);
});
