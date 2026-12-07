import { afterEach, describe, expect, it, vi } from "vitest";
import { supportsBrowserTranslation, translateBlogDraft } from "@/lib/browser-translation";

afterEach(() => vi.unstubAllGlobals());

describe("browser article translation", () => {
  it("translates text and image descriptions while keeping image URLs and formatting", async () => {
    const translate = vi.fn(async (text) => `हिंदी ${text}`);
    const destroy = vi.fn();
    const create = vi.fn().mockResolvedValue({ translate, destroy });
    vi.stubGlobal("Translator", { create });

    const image = { type: "image", attrs: { src: "https://media.example/blog/source/photo.jpg", alt: "Temple", width: 800, height: 600 } };
    const code = { type: "codeBlock", content: [{ type: "text", text: "const answer = 42;" }] };
    const doc = { type: "doc", content: [
      { type: "paragraph", content: [{ type: "text", text: " Article text ", marks: [{ type: "bold" }] }] },
      image,
      code,
    ] };
    const result = await translateBlogDraft("en", "hi", { title: "A title", excerpt: "", content: JSON.stringify(doc) });

    expect(supportsBrowserTranslation()).toBe(true);
    expect(create).toHaveBeenCalledWith({ sourceLanguage: "en", targetLanguage: "hi", signal: expect.any(AbortSignal) });
    expect(result.title).toBe("हिंदी A title");
    expect(result.excerpt).toBe("");
    const body = JSON.parse(result.content);
    expect(body.content[0].content[0]).toEqual({ type: "text", text: " हिंदी Article text ", marks: [{ type: "bold" }] });
    expect(body.content[1]).toEqual({ ...image, attrs: { ...image.attrs, alt: "हिंदी Temple" } });
    expect(body.content[2]).toEqual(code);
    expect(result.contentHtml).toContain(`src="${image.attrs.src}"`);
    expect(destroy).toHaveBeenCalledOnce();
  });

  it("lets the caller fall back to manual editing if translation fails", async () => {
    vi.stubGlobal("Translator", undefined);
    expect(supportsBrowserTranslation()).toBe(false);
    await expect(translateBlogDraft("en", "hi", { title: "Title", excerpt: "", content: "" })).rejects.toThrow();

    const destroy = vi.fn();
    vi.stubGlobal("Translator", { create: async () => ({ destroy, translate: async () => { throw new Error("unavailable"); } }) });
    await expect(translateBlogDraft("en", "hi", { title: "Title", excerpt: "", content: "" })).rejects.toThrow("unavailable");
    expect(destroy).toHaveBeenCalledOnce();
  });
});
