import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, act, waitFor } from "@testing-library/react";
import { useInfiniteFeed } from "@/lib/hooks/useInfiniteFeed";

const item = (id: string) => ({ id }) as { id: string };

class MockIntersectionObserver {
  constructor(_cb: (entries: { isIntersecting: boolean }[]) => void) {}
  observe() {}
  disconnect() {}
}

describe("useInfiniteFeed", () => {
  it("reports a failed first page and retries the current query", async () => {
    vi.mocked(fetch).mockResolvedValueOnce({ ok: false } as Response).mockResolvedValueOnce({ ok: true, json: async () => ({ posts: [item("recovered")], hasMore: false }) } as Response);
    const { result } = renderHook(() => useInfiniteFeed("/api/posts", { search: "krishna" }));
    await waitFor(() => expect(result.current.error).toBe(true));
    act(() => result.current.retry());
    await waitFor(() => expect(result.current.posts).toEqual([item("recovered")]));
    expect(result.current.error).toBe(false);
    expect(fetch).toHaveBeenLastCalledWith(expect.stringContaining("q=krishna"));
  });
  it("keeps a successful empty result distinct from an error", async () => {
    vi.mocked(fetch).mockResolvedValue({ ok: true, json: async () => ({ posts: [], hasMore: false }) } as Response);
    const { result } = renderHook(() => useInfiniteFeed("/api/posts"));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.error).toBe(false);
  });
  it("retains loaded rows when the next page fails and recovers in place", async () => {
    vi.mocked(fetch).mockResolvedValueOnce({ ok: false } as Response).mockResolvedValueOnce({ ok: true, json: async () => ({ posts: [item("b")], hasMore: false }) } as Response);
    const { result } = renderHook(() => useInfiniteFeed("/api/posts", { initialData: { posts: [item("a")], hasMore: true } }));
    await act(async () => { await result.current.retryLoadMore(); });
    expect(result.current.loadMoreError).toBe(true);
    expect(result.current.posts).toEqual([item("a")]);
    await act(async () => { await result.current.retryLoadMore(); });
    expect(result.current.loadMoreError).toBe(false);
    expect(result.current.posts).toEqual([item("a"), item("b")]);
  });
  beforeEach(() => {
    vi.clearAllMocks();
    globalThis.IntersectionObserver = MockIntersectionObserver as any;
    global.fetch = vi.fn();
  });

  it("loads the first page from the given endpoint", async () => {
    const page1 = { posts: [item("a"), item("b")], hasMore: true };
    (global.fetch as any).mockResolvedValue({
      ok: true,
      json: () => Promise.resolve(page1),
    });

    const { result } = renderHook(() =>
      useInfiniteFeed("/api/blog-posts", { scope: "public", language: "en" }),
    );

    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });

    expect(result.current.posts.map((p) => p.id)).toEqual(["a", "b"]);
    expect(result.current.hasMore).toBe(true);
    expect(global.fetch).toHaveBeenCalledWith(expect.stringContaining("/api/blog-posts?"));
  });

  it("sends the search query as q and refetches when it changes", async () => {
    (global.fetch as any).mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ posts: [item("a")], hasMore: false }),
    });

    const { rerender } = renderHook(
      ({ search }: { search?: string }) => useInfiniteFeed("/api/posts", { scope: "public", search }),
      { initialProps: { search: undefined as string | undefined } },
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    expect((global.fetch as any).mock.calls[0][0]).not.toContain("q=");

    rerender({ search: "holy name" });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    expect((global.fetch as any).mock.calls[1][0]).toContain("q=holy+name");
  });

  it("drops a loadMore page that started under a previous query", async () => {
    let fireIntersect!: () => void;
    globalThis.IntersectionObserver = class {
      constructor(cb: (entries: { isIntersecting: boolean }[]) => void) {
        fireIntersect = () => cb([{ isIntersecting: true }]);
      }
      observe() {}
      disconnect() {}
    } as any;
    let resolveStale!: (v: unknown) => void;
    (global.fetch as any)
      .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ posts: [item("a")], hasMore: true }) })
      .mockReturnValueOnce(new Promise((r) => { resolveStale = r; }))
      .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ posts: [item("match")], hasMore: false }) });

    const { result, rerender } = renderHook(
      ({ search }: { search?: string }) => useInfiniteFeed<{ id: string }>("/api/posts", { scope: "public", search }),
      { initialProps: { search: undefined as string | undefined } },
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });

    // The sentinel scrolls into view: loadMore starts under the unfiltered
    // query and stays in flight...
    act(() => { result.current.sentinelRef(document.createElement("div")); });
    await act(async () => { fireIntersect(); });
    rerender({ search: "krishna" });
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(result.current.posts.map((p) => p.id)).toEqual(["match"]);

    // ...then resolves late: its page must not be appended.
    await act(async () => {
      resolveStale({ ok: true, json: () => Promise.resolve({ posts: [item("stale")], hasMore: false }) });
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(result.current.posts.map((p) => p.id)).toEqual(["match"]);
  });

  it("seeds state from initialData and skips the initial fetch", async () => {
    (global.fetch as any).mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ posts: [], hasMore: false }),
    });

    const { result } = renderHook(() =>
      useInfiniteFeed("/api/posts", {
        scope: "public",
        language: "en",
        initialData: { posts: [item("seed")], hasMore: false },
      }),
      { reactStrictMode: true },
    );

    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });

    expect(result.current.posts.map((p) => p.id)).toEqual(["seed"]);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it("does not fetch when disabled", async () => {
    const { result } = renderHook(() => useInfiniteFeed("/api/posts", { disabled: true }));

    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });

    expect(global.fetch).not.toHaveBeenCalled();
    expect(result.current.loading).toBe(false);
  });

  it("dedupes overlapping pages and paginates from the last id", async () => {
    let observerCb: ((entries: { isIntersecting: boolean }[]) => void) | null = null;
    globalThis.IntersectionObserver = class {
      constructor(cb: (entries: { isIntersecting: boolean }[]) => void) {
        observerCb = cb;
      }
      observe() {}
      disconnect() {}
    } as any;
    (global.fetch as any)
      .mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ posts: [item("a"), item("b")], hasMore: true }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ posts: [item("b"), item("c")], hasMore: false }),
      });

    const { result } = renderHook(() =>
      useInfiniteFeed("/api/posts", { scope: "public", language: "en" }),
    );

    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(result.current.posts.map((p) => p.id)).toEqual(["a", "b"]);

    await act(async () => {
      result.current.sentinelRef(document.createElement("div"));
      await new Promise((r) => setTimeout(r, 0));
    });
    await act(async () => {
      observerCb?.([{ isIntersecting: true }]);
      await new Promise((r) => setTimeout(r, 10));
    });

    // "b" arrived twice (observer double-fire shape) but appears once.
    expect(result.current.posts.map((p) => p.id)).toEqual(["a", "b", "c"]);
    expect(result.current.hasMore).toBe(false);
    const lastCall = (global.fetch as any).mock.calls.at(-1)[0] as string;
    expect(lastCall).toContain("cursor=b");
  });
});
