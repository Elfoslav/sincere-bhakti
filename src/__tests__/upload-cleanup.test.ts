import { describe, it, expect, vi, beforeEach, afterAll } from "vitest";

vi.mock("@/lib/prisma", () => ({
  prisma: {
    $queryRaw: vi.fn().mockResolvedValue([]),
    media: {
      findMany: vi.fn(),
    },
    pendingUpload: {
      findUnique: vi.fn(),
      findMany: vi.fn().mockResolvedValue([]),
      deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
    },
  },
}));
vi.mock("@/lib/services/media-refs", () => ({
  filterOrphanedMediaUrls: vi.fn(async (urls: string[]) => urls),
}));
vi.mock("@/lib/auth", () => ({ auth: vi.fn() }));
vi.mock("@/lib/csrf", () => ({
  validateOrigin: vi.fn(() => true),
}));
vi.mock("@/lib/services/upload", () => ({
  deleteMediaFiles: vi.fn(),
  extractKey: vi.fn(),
}));

vi.spyOn(console, "error").mockImplementation(() => {});

import { prisma } from "@/lib/prisma";
import { auth } from "@/lib/auth";
import { deleteMediaFiles, extractKey } from "@/lib/services/upload";
import { POST } from "@/app/api/upload/cleanup/route";

function mockRequest(body: unknown) {
  return {
    json: () => Promise.resolve(body),
    headers: new Headers({ host: "localhost:3000", origin: "http://localhost:3000" }),
  } as any;
}

describe("POST /api/upload/cleanup", () => {
  const previousR2 = process.env.R2_PUBLIC_URL;
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.R2_PUBLIC_URL = "https://pub.r2.dev";
    vi.mocked(prisma.$queryRaw).mockResolvedValue([]);
    vi.mocked(extractKey).mockImplementation((url: string) => {
      const prefix = "https://pub.r2.dev/";
      return url.startsWith(prefix) ? url.slice(prefix.length) : null;
    });
  });
  afterAll(() => {
    process.env.R2_PUBLIC_URL = previousR2;
  });

  it("returns 401 when not authenticated", async () => {
    vi.mocked(auth).mockResolvedValue(null as unknown as never);

    const res = await POST(mockRequest({ urls: ["https://pub.r2.dev/posts/post-1/file.jpg"] }));
    const json = await res.json();

    expect(res.status).toBe(401);
    expect(json.error).toBe("unauthorized");
  });

  it("returns 400 for invalid body", async () => {
    vi.mocked(auth).mockResolvedValue({ user: { id: "user-1" } } as any);

    const res = await POST(mockRequest({}));
    const json = await res.json();

    expect(res.status).toBe(400);
    expect(json.error).toContain("validation_error");
  });

  it("returns 403 when a URL belongs to another user", async () => {
    vi.mocked(auth).mockResolvedValue({ user: { id: "user-1" } } as any);
    vi.mocked(prisma.media.findMany).mockResolvedValue([
      { id: "media-2", url: "https://pub.r2.dev/posts/post-2/file.jpg", type: "image", position: 0, width: null, height: null, createdAt: new Date(), postId: "post-2", userId: "user-2" },
    ]);

    const res = await POST(
      mockRequest({ urls: ["https://pub.r2.dev/posts/post-2/file.jpg"] }),
    );
    const json = await res.json();

    expect(res.status).toBe(403);
    expect(json.error).toBe("forbidden");
    expect(deleteMediaFiles).not.toHaveBeenCalled();
  });

  it("deletes an orphaned URL the caller owns via a PendingUpload record", async () => {
    vi.mocked(auth).mockResolvedValue({ user: { id: "user-1" } } as any);
    vi.mocked(prisma.media.findMany).mockResolvedValue([]);
    vi.mocked(prisma.$queryRaw).mockResolvedValue([{ key: "posts/post-1/orphan.jpg" }] as any);

    const res = await POST(
      mockRequest({ urls: ["https://pub.r2.dev/posts/post-1/orphan.jpg"] }),
    );
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.success).toBe(true);
    expect(deleteMediaFiles).toHaveBeenCalledWith(["https://pub.r2.dev/posts/post-1/orphan.jpg"]);
    // Ownership query is scoped to the caller.
    expect(prisma.$queryRaw).toHaveBeenCalledWith(
      expect.anything(), "user-1", expect.objectContaining({ values: ["posts/post-1/orphan.jpg"] }),
    );
  });

  it("does NOT delete an orphan URL with no owning PendingUpload record (deny by default)", async () => {
    vi.mocked(auth).mockResolvedValue({ user: { id: "user-1" } } as any);
    vi.mocked(prisma.media.findMany).mockResolvedValue([]);
    vi.mocked(prisma.$queryRaw).mockResolvedValue([]); // no record owned by caller

    const res = await POST(
      mockRequest({ urls: ["https://pub.r2.dev/posts/other/legacy.jpg"] }),
    );
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.deleted).toBe(0);
    expect(deleteMediaFiles).not.toHaveBeenCalled();
  });

  it("skips deletion when URL has an existing Media record", async () => {
    vi.mocked(auth).mockResolvedValue({ user: { id: "user-1" } } as any);
    vi.mocked(prisma.media.findMany).mockResolvedValue([
      { id: "media-1", url: "https://pub.r2.dev/posts/post-1/file.jpg", type: "image", position: 0, width: null, height: null, createdAt: new Date(), postId: "post-1", userId: "user-1" },
    ]);

    const res = await POST(
      mockRequest({ urls: ["https://pub.r2.dev/posts/post-1/file.jpg"] }),
    );
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.deleted).toBe(0);
    expect(deleteMediaFiles).not.toHaveBeenCalled();
  });

  it("only deletes the subset of URLs that have no Media record", async () => {
    vi.mocked(auth).mockResolvedValue({ user: { id: "user-1" } } as any);
    vi.mocked(prisma.media.findMany).mockResolvedValue([
      { id: "media-3", url: "https://pub.r2.dev/posts/post-1/attached.jpg", type: "image", position: 0, width: null, height: null, createdAt: new Date(), postId: "post-1", userId: "user-1" },
    ]);
    vi.mocked(prisma.$queryRaw).mockResolvedValue([{ key: "posts/post-1/orphan.jpg" }] as any);

    const res = await POST(
      mockRequest({
        urls: [
          "https://pub.r2.dev/posts/post-1/attached.jpg",
          "https://pub.r2.dev/posts/post-1/orphan.jpg",
        ],
      }),
    );
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.deleted).toBe(1);
    expect(deleteMediaFiles).toHaveBeenCalledWith(["https://pub.r2.dev/posts/post-1/orphan.jpg"]);
  });

  it("canonicalizes URLs before ownership check", async () => {
    vi.mocked(auth).mockResolvedValue({ user: { id: "user-1" } } as any);
    vi.mocked(prisma.media.findMany).mockResolvedValue([
      { id: "media-4", url: "https://pub.r2.dev/posts/post-2/file.jpg", type: "image", position: 0, width: null, height: null, createdAt: new Date(), postId: "post-2", userId: "user-2" },
    ]);

    // Append ?x=1 to bypass the exact URL match
    const res = await POST(
      mockRequest({ urls: ["https://pub.r2.dev/posts/post-2/file.jpg?x=1"] }),
    );
    const json = await res.json();

    expect(res.status).toBe(403);
    expect(json.error).toBe("forbidden");
    expect(deleteMediaFiles).not.toHaveBeenCalled();
  });

  it("returns 500 on server error", async () => {
    vi.mocked(auth).mockResolvedValue({ user: { id: "user-1" } } as any);
    vi.mocked(prisma.media.findMany).mockRejectedValue(new Error("DB failure"));

    const res = await POST(mockRequest({ urls: ["https://pub.r2.dev/posts/post-1/file.jpg"] }));
    const json = await res.json();

    expect(res.status).toBe(500);
    expect(json.error).toBe("cleanup_failed");
  });
});
