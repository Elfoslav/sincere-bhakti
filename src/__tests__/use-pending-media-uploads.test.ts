import { renderHook, act } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("@/lib/client-upload", () => ({ uploadMediaFiles: vi.fn(), cleanupUploadedMedia: vi.fn().mockResolvedValue(undefined) }));
import { uploadMediaFiles, cleanupUploadedMedia } from "@/lib/client-upload";
import { UPLOAD_CLAIM_TTL_MS } from "@/lib/validation";
import { usePendingMediaUploads } from "@/lib/hooks/usePendingMediaUploads";

const media = { url: "https://media.example.test/one.jpg", type: "image" };
describe("usePendingMediaUploads", () => {
  beforeEach(() => { vi.clearAllMocks(); vi.mocked(uploadMediaFiles).mockResolvedValue({ media: [media], error: null }); });
  it("reuses uploads after a failed publish and removes pending uploads on discard", async () => {
    const file = new File(["x"], "one.jpg");
    const { result, unmount } = renderHook(() => usePendingMediaUploads());
    await act(() => result.current.upload("id", [{ file }]));
    await act(() => result.current.upload("id", [{ file }]));
    expect(uploadMediaFiles).toHaveBeenCalledTimes(1);
    unmount();
    expect(cleanupUploadedMedia).toHaveBeenCalledWith([media.url]);
  });
  it("refreshes an aging claim before retrying an interrupted save", async () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(0);
    const file = new File(["x"], "one.jpg");
    const { result } = renderHook(() => usePendingMediaUploads());
    try {
      await act(() => result.current.upload("id", [{ file }]));
      now.mockReturnValue(UPLOAD_CLAIM_TTL_MS / 2);
      const fresh = { ...media, url: "https://media.example.test/fresh.jpg" };
      vi.mocked(uploadMediaFiles).mockResolvedValueOnce({ media: [fresh], error: null });
      const retry = await result.current.upload("id", [{ file }]);

      expect(retry.media).toEqual([fresh]);
      expect(cleanupUploadedMedia).toHaveBeenCalledWith([media.url]);
    } finally {
      now.mockRestore();
    }
  });

  it("never cleans up committed media on close", async () => {
    const file = new File(["x"], "one.jpg");
    const { result, unmount } = renderHook(() => usePendingMediaUploads());
    await act(() => result.current.upload("id", [{ file }]));
    act(() => result.current.commit([media.url]));
    unmount();
    expect(cleanupUploadedMedia).toHaveBeenCalledWith([]);
  });
  it("discards an upload that finishes after unmount", async () => {
    const resultPromise = Promise.withResolvers<Awaited<ReturnType<typeof uploadMediaFiles>>>();
    vi.mocked(uploadMediaFiles).mockReturnValueOnce(resultPromise.promise);
    const { result, unmount } = renderHook(() => usePendingMediaUploads());
    const upload = result.current.upload("id", [{ file: new File(["x"], "one.jpg") }]);

    unmount();
    resultPromise.resolve({ media: [media], error: null });

    await expect(upload).resolves.toEqual({ media: [], error: "upload_failed" });
    expect(cleanupUploadedMedia).toHaveBeenLastCalledWith([media.url]);
  });

  it("cleans partial uploads and keeps them out of the retry cache", async () => {
    vi.mocked(uploadMediaFiles).mockResolvedValue({ media: [media], error: "upload_failed" });
    const file = new File(["x"], "one.jpg");
    const { result } = renderHook(() => usePendingMediaUploads());
    await act(() => result.current.upload("id", [{ file }]));
    await act(() => result.current.upload("id", [{ file }]));
    expect(uploadMediaFiles).toHaveBeenCalledTimes(2);
    expect(cleanupUploadedMedia).toHaveBeenCalledWith([media.url]);
  });
});
