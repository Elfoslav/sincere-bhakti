import { describe, it, expect, vi } from "vitest";
import { convertLegacyArticle, resolveArticleHtml, sanitizeRichTextHtml } from "@/lib/rich-text-html";

describe("sanitizeRichTextHtml", () => {
  it("keeps editor formatting and links", () => {
    const html = sanitizeRichTextHtml(
      '<h2>Title</h2><p>Hello <strong>world</strong> <a href="https://example.com">link</a></p><ul><li>one</li></ul><blockquote>quote</blockquote>',
    );
    expect(html).toContain("<h2>Title</h2>");
    expect(html).toContain("<strong>world</strong>");
    expect(html).toContain('<a href="https://example.com" rel="noopener" target="_blank">link</a>');
    expect(html).toContain("<li>one</li>");
  });

  it("collapses stray h1 tags to text (the title owns that level)", () => {
    expect(sanitizeRichTextHtml("<h1>Title</h1>")).toBe("Title");
  });

  it("strips scripts, event handlers, and dangerous schemes", () => {
    const html = sanitizeRichTextHtml(
      '<p onclick="evil()">Hi<script>alert(1)</script> <a href="javascript:alert(1)">x</a> <a href="data:text/html,y">y</a></p><iframe src="https://evil.example"></iframe>',
    );
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("onclick");
    expect(html).not.toContain("javascript:");
    expect(html).not.toContain("data:text");
    expect(html).not.toContain("<iframe");
    expect(html).toContain("Hi");
  });

  it("returns null for empty input", () => {
    expect(sanitizeRichTextHtml(null)).toBeNull();
    expect(sanitizeRichTextHtml("   ")).toBeNull();
  });
});

describe("resolveArticleHtml", () => {
  it("prefers stored sanitized HTML", () => {
    expect(resolveArticleHtml("<p>Rich</p>", "plain")).toBe("<p>Rich</p>");
  });

  it("renders legacy plain text as escaped paragraphs", () => {
    expect(resolveArticleHtml(null, "Hello <b>world</b>\n\nSecond")).toBe(
      "<p>Hello &lt;b&gt;world&lt;/b&gt;</p><p>Second</p>",
    );
  });

  it("returns empty string when there is nothing to show", () => {
    expect(resolveArticleHtml(null, null)).toBe("");
    expect(resolveArticleHtml("  ", "  ")).toBe("");
  });
});

describe("convertLegacyArticle", () => {
  it("converts plain text to JSON plus sanitized HTML", () => {
    const converted = convertLegacyArticle("Hello <b>world</b>\n\nSecond");
    expect(converted).not.toBeNull();
    expect(JSON.parse(converted!.content).type).toBe("doc");
    expect(converted!.contentHtml).toBe("<p>Hello &lt;b&gt;world&lt;/b&gt;</p><p>Second</p>");
  });

  it("round-trips text through the JSON document", async () => {
    const { extractPlainText } = await import("@/lib/rich-text");
    const converted = convertLegacyArticle("Hello world\n\nSecond line");
    expect(extractPlainText(converted!.content).replace(/\s+/g, " ").trim()).toBe(
      "Hello world Second line",
    );
  });

  it("returns null for empty or already-converted bodies", () => {
    expect(convertLegacyArticle(null)).toBeNull();
    expect(convertLegacyArticle("   ")).toBeNull();
    expect(convertLegacyArticle(JSON.stringify({ type: "doc", content: [] }))).toBeNull();
  });
});

describe("YouTube embed sanitization", () => {
  it("keeps only a canonical privacy-enhanced player and safe attributes, idempotently", () => {
    const result = sanitizeRichTextHtml('<iframe src="https://youtube.com/watch?v=dQw4w9WgXcQ&amp;autoplay=1" srcdoc="evil" onload="evil()" title="Video"></iframe>');
    expect(result).toContain('src="https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ"');
    expect(result).toContain('loading="lazy"');
    expect(result).not.toMatch(/srcdoc|onload|autoplay/);
    expect(sanitizeRichTextHtml(result)).toBe(result);
  });
  it.each(["https://evil.test/embed/dQw4w9WgXcQ", "javascript:alert(1)", "//youtube.com/embed/dQw4w9WgXcQ", "https://youtube.com.evil.test/embed/dQw4w9WgXcQ"])("removes unsafe iframe %s", (src) => {
    expect(sanitizeRichTextHtml(`<iframe src="${src}"></iframe>`)).toBeNull();
  });
});

describe("article image sanitization", () => {
  it("keeps trusted images and layout dimensions while stripping unsafe attributes and sources", () => {
    const domain = "https://media.example";
    vi.stubEnv("R2_PUBLIC_URL", domain);
    try {
      const url = `${domain}/blog/id/photo.jpg`;
      const sources = new Set<string>();
      const html = sanitizeRichTextHtml(
        `<p>Before</p><img src="${url}" width="800" height="600" alt="A garden" onerror="bad()" srcset="https://evil.test/photo.jpg"><img src="https://evil.test/photo.jpg"><img src="data:image/png,x"><p>After</p>`,
        sources,
      );

      expect(html).toBe(`<p>Before</p><img src="${url}" alt="A garden" width="800" height="600" loading="lazy" decoding="async" /><p>After</p>`);
      expect(sources).toEqual(new Set([url]));
      expect(sanitizeRichTextHtml(html)).toBe(html);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
