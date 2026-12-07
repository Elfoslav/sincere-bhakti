import { beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/lib/auth", () => ({ auth: vi.fn() }));
vi.mock("@/lib/rate-limit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/rate-limit")>()),
  checkRateLimit: vi.fn(),
}));
vi.mock("@/lib/services/blog", () => ({ createBlogTranslation: vi.fn() }));
vi.mock("@/lib/services/blog-translation", () => ({ generateBlogTranslation: vi.fn() }));
vi.spyOn(console, "error").mockImplementation(() => {});

import { POST } from "@/app/api/blog-posts/[id]/translations/route";
import { auth } from "@/lib/auth";
import { checkRateLimit } from "@/lib/rate-limit";
import { createBlogTranslation } from "@/lib/services/blog";
import { generateBlogTranslation } from "@/lib/services/blog-translation";
import { NotFoundError } from "@/lib/services/errors";

const url = "http://localhost:3000/api/blog-posts/english/translations";
const params = { params: Promise.resolve({ id: "english" }) };

function request(language = "hi", origin = "http://localhost:3000", autoTranslate?: boolean) {
  return new NextRequest(url, {
    method: "POST",
    headers: { origin, host: "localhost:3000" },
    body: JSON.stringify({ language, autoTranslate }),
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(auth).mockResolvedValue({ user: { id: "owner", emailVerifiedAt: new Date() } } as never);
  vi.mocked(checkRateLimit).mockResolvedValue(true);
});

it("creates a Hindi draft and returns 200 when opening it again", async () => {
  const post = { id: "hindi", language: "hi", isPublic: false };
  vi.mocked(createBlogTranslation)
    .mockResolvedValueOnce({ post, created: true, sourceLanguage: "en" } as never)
    .mockResolvedValueOnce({ post, created: false, sourceLanguage: "en" } as never);

  const first = await POST(request(), params);
  expect(first.status).toBe(201);
  expect(await first.json()).toEqual({ post, sourceLanguage: "en" });
  const reopened = await POST(request(), params);
  expect(reopened.status).toBe(200);
  expect(await reopened.json()).toEqual({ post, sourceLanguage: "en" });
  expect(createBlogTranslation).toHaveBeenCalledWith("english", "owner", "hi");
  expect(generateBlogTranslation).not.toHaveBeenCalled();
});

it("requests server translation only when the author opens an untouched draft", async () => {
  const post = { id: "hindi", language: "hi", isPublic: false };
  const translation = { status: "translated" as const, sourceLanguage: "en", draft: { title: "शीर्षक", excerpt: "", content: "" } };
  vi.mocked(createBlogTranslation)
    .mockResolvedValueOnce({ post, created: true, sourceLanguage: "en" } as never)
    .mockResolvedValueOnce({ post, created: false, sourceLanguage: null } as never);
  vi.mocked(generateBlogTranslation).mockResolvedValueOnce(translation);

  const first = await POST(request("hi", undefined, true), params);
  expect(await first.json()).toEqual({ post, sourceLanguage: "en", translation });
  const reopened = await POST(request("hi", undefined, true), params);
  expect(await reopened.json()).toEqual({ post, sourceLanguage: null });
  expect(generateBlogTranslation).toHaveBeenCalledExactlyOnceWith("en", post);
});

it("rejects unknown languages and cross-origin writes", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  expect((await POST(request("fr"), params)).status).toBe(400);
  expect((await POST(request("hi", "https://unrelated.invalid"), params)).status).toBe(403);
  expect(createBlogTranslation).not.toHaveBeenCalled();
});

it("requires verification, rate limits creation, and hides inaccessible posts", async () => {
  vi.mocked(auth).mockResolvedValueOnce({ user: { id: "unverified" } } as never);
  expect((await POST(request(), params)).status).toBe(403);
  vi.mocked(checkRateLimit).mockResolvedValueOnce(false);
  expect((await POST(request(), params)).status).toBe(429);
  vi.mocked(createBlogTranslation).mockRejectedValueOnce(new NotFoundError());
  expect((await POST(request(), params)).status).toBe(404);
  expect(createBlogTranslation).toHaveBeenCalledOnce();
});
