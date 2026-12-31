import { expect, it, vi } from "vitest";
vi.mock("@/lib/services/blog", () => ({ getBlogPosts: vi.fn() }));
vi.spyOn(console, "error").mockImplementation(() => {});
import { getBlogPosts } from "@/lib/services/blog";
import { initialArticles } from "@/lib/services/public-articles";

it("seeds empty public feeds and only falls back to client loading on failure", async () => {
  const empty = { posts: [], hasMore: false };
  vi.mocked(getBlogPosts).mockResolvedValueOnce(empty).mockRejectedValueOnce(new Error());
  expect(await initialArticles("sk")).toEqual(empty);
  expect(await initialArticles("en", { channelId: "channel" })).toBeUndefined();
  expect(getBlogPosts).toHaveBeenLastCalledWith(expect.objectContaining({
    language: "en", requestLanguage: "en", scope: "public", channelId: "channel",
  }));
});
