import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}));

vi.mock("@/i18n/navigation", () => ({
  Link: "a",
}));

vi.spyOn(console, "error").mockImplementation(() => {});

import BlogTranslationDialog from "@/components/BlogTranslationDialog";
import type { BlogPost } from "@/types/blog";

const source: BlogPost = {
  id: "source",
  shortId: "source",
  slug: null,
  title: "Original title",
  excerpt: null,
  content: "Original body",
  contentHtml: null,
  coverUrl: null,
  isPublic: true,
  language: "en",
  publishedAt: null,
  createdAt: "2026-12-07",
  updatedAt: "2026-12-07",
  channel: { id: "channel", name: "Channel", slug: "channel", avatarUrl: null, ownerId: "owner" },
  categories: [],
};
const draft: BlogPost = { ...source, id: "draft", title: "Saved source title", language: "cs", isPublic: false };

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

function openTranslationDialog() {
  const onOpenTranslation = vi.fn();
  render(<BlogTranslationDialog post={source} onOpenTranslation={onOpenTranslation} />);
  fireEvent.click(screen.getByRole("button", { name: "createTranslation" }));
  return onOpenTranslation;
}

describe("BlogTranslationDialog", () => {
  it("requests automatic translation and opens the draft with the server's result", async () => {
    const translation = { status: "translated", sourceLanguage: "en", draft: { title: "Přeložený článek", excerpt: "", content: "" } };
    const fetch = vi.fn().mockResolvedValue(Response.json({ post: draft, sourceLanguage: "en", translation }));
    vi.stubGlobal("fetch", fetch);
    const onOpenTranslation = openTranslationDialog();

    fireEvent.click(screen.getByRole("button", { name: "openTranslationDraft" }));
    expect(fetch).toHaveBeenCalledWith("/api/blog-posts/source/translations", expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ language: "cs", autoTranslate: true }),
    }));
    await waitFor(() => expect(onOpenTranslation).toHaveBeenCalledWith(draft, translation));
  });

  it("opens an existing edited version without translating its text", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ post: draft, sourceLanguage: null })));
    const onOpenTranslation = openTranslationDialog();

    fireEvent.click(screen.getByRole("button", { name: "openTranslationDraft" }));
    await waitFor(() => expect(onOpenTranslation).toHaveBeenCalledWith(draft, undefined));
  });

  it.each(["unavailable", "failed"])("opens the draft for manual editing when translation is %s", async (status) => {
    const translation = { status };
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ post: draft, sourceLanguage: "en", translation })));
    const onOpenTranslation = openTranslationDialog();

    fireEvent.click(screen.getByRole("button", { name: "openTranslationDraft" }));
    await waitFor(() => expect(onOpenTranslation).toHaveBeenCalledWith(draft, translation));
  });
});
