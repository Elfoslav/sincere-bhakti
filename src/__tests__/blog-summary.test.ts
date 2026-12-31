import { expect, it } from "vitest";
import { blogSummary } from "@/lib/blog-summary";
import { legacyTextToDocJson } from "@/lib/rich-text";
import { BLOG_EXCERPT_MAX_LENGTH } from "@/lib/validation";

it("derives bounded text and reading time for rich and legacy articles", () => {
  const text = "Daily practice ".repeat(250);
  const summary = blogSummary(legacyTextToDocJson(text), `<p>${text}</p>`);
  expect(summary.previewText).toMatch(/^Daily practice .*\.\.\.$/);
  expect(summary.previewText!.length).toBeLessThanOrEqual(BLOG_EXCERPT_MAX_LENGTH + 3);
  expect(summary.readingMinutes).toBe(3);
  expect(blogSummary("Legacy")).toEqual({ previewText: "Legacy", readingMinutes: 1 });
  expect(blogSummary(null)).toEqual({ previewText: null, readingMinutes: 0 });
});
