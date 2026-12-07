import { afterEach, describe, expect, it, vi } from "vitest";
import { generateBlogTranslation } from "@/lib/services/blog-translation";
import { BLOG_CONTENT_MAX_LENGTH, BLOG_TITLE_MAX_LENGTH } from "@/lib/validation";

const draft = { title: "A title", excerpt: null, content: "An article", language: "hi" };

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("generateBlogTranslation", () => {
  it("sends only translatable text and preserves image URLs, marks, and code", async () => {
    vi.stubEnv("GOOGLE_TRANSLATE_API_KEY", process.env.GOOGLE_TRANSLATE_API_KEY || crypto.randomUUID());
    const fetch = vi.fn().mockResolvedValue(Response.json({
      data: { translations: ["शीर्षक", "अंश", "लेख &amp; पाठ", "मंदिर"].map((translatedText) => ({ translatedText })) },
    }));
    vi.stubGlobal("fetch", fetch);
    const image = { type: "image", attrs: { src: "https://media.example/blog/photo.jpg", alt: "Temple", width: 800, height: 600 } };
    const code = { type: "codeBlock", content: [{ type: "text", text: "const answer = 42;" }] };
    const doc = { type: "doc", content: [
      { type: "paragraph", content: [{ type: "text", text: " Article text ", marks: [{ type: "bold" }] }] },
      image,
      code,
    ] };

    const result = await generateBlogTranslation("en", { ...draft, excerpt: "Excerpt", content: JSON.stringify(doc) });

    expect(fetch).toHaveBeenCalledWith("https://translation.googleapis.com/language/translate/v2", expect.objectContaining({
      method: "POST",
      body: JSON.stringify({
        q: ["A title", "Excerpt", "Article text", "Temple"], source: "en", target: "hi", format: "text",
      }),
      headers: expect.objectContaining({ "x-goog-api-key": process.env.GOOGLE_TRANSLATE_API_KEY }),
      signal: expect.any(AbortSignal),
    }));
    expect(result).toEqual({
      status: "translated",
      sourceLanguage: "en",
      draft: {
        title: "शीर्षक",
        excerpt: "अंश",
        content: JSON.stringify({ ...doc, content: [
          { type: "paragraph", content: [{ type: "text", text: " लेख & पाठ ", marks: [{ type: "bold" }] }] },
          { ...image, attrs: { ...image.attrs, alt: "मंदिर" } },
          code,
        ] }),
      },
    });
  });

  it("batches long documents within the provider's limit of 128 strings per request", async () => {
    vi.stubEnv("GOOGLE_TRANSLATE_API_KEY", process.env.GOOGLE_TRANSLATE_API_KEY || crypto.randomUUID());
    const fetch = vi.fn(async (_url: string, options: RequestInit) => {
      const { q } = JSON.parse(String(options.body)) as { q: string[] };
      return Response.json({ data: { translations: q.map((translatedText) => ({ translatedText })) } });
    });
    vi.stubGlobal("fetch", fetch);
    const content = Array.from({ length: 145 }, (_, index) => `Paragraph ${index}`).join("\n\n");
    const result = await generateBlogTranslation("en", { ...draft, content });
    const counts = fetch.mock.calls.map(([, options]) => JSON.parse(String(options.body)).q.length);
    expect(counts).toEqual([128, 18]);
    expect(result.status).toBe("translated");
  });

  it("keeps manual editing available without a configured provider", async () => {
    vi.stubEnv("GOOGLE_TRANSLATE_API_KEY", undefined);
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    await expect(generateBlogTranslation("en", draft)).resolves.toEqual({ status: "unavailable" });
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    { field: "blank paragraph", values: ["Title", "&nbsp;"] },
    { field: "oversized title", values: ["a".repeat(BLOG_TITLE_MAX_LENGTH + 1), "Body"] },
    { field: "oversized body", values: ["Title", "a".repeat(BLOG_CONTENT_MAX_LENGTH + 1)] },
  ])("falls back to manual editing for a $field", async ({ values }) => {
    vi.stubEnv("GOOGLE_TRANSLATE_API_KEY", process.env.GOOGLE_TRANSLATE_API_KEY || crypto.randomUUID());
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({
      data: { translations: values.map((translatedText) => ({ translatedText })) },
    })));

    await expect(generateBlogTranslation("en", draft)).resolves.toEqual({ status: "failed" });
  });

  it("rejects partial or failed provider responses", async () => {
    vi.stubEnv("GOOGLE_TRANSLATE_API_KEY", process.env.GOOGLE_TRANSLATE_API_KEY || crypto.randomUUID());
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json({ data: { translations: [{ translatedText: "Incomplete" }] } }))
      .mockResolvedValueOnce(new Response(null, { status: 403 }));
    vi.stubGlobal("fetch", fetch);
    await expect(generateBlogTranslation("en", draft)).resolves.toEqual({ status: "failed" });
    await expect(generateBlogTranslation("en", draft)).resolves.toEqual({ status: "failed" });
  });
});
