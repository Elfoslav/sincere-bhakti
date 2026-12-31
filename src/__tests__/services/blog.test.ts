import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/prisma", () => {
  const prisma: any = {
    blogPost: {
      findMany: vi.fn(() => Promise.resolve([])),
      findUnique: vi.fn(),
      findFirst: vi.fn(() => Promise.resolve(null)),
      create: vi.fn(),
      updateMany: vi.fn(),
      deleteMany: vi.fn(),
      count: vi.fn(() => Promise.resolve(1)),
    },
    post: {
      deleteMany: vi.fn(),
    },
    media: {
      // Cross-table orphan checks (shared R2 namespace with posts).
      findMany: vi.fn(() => Promise.resolve([])),
    },
    album: { findMany: vi.fn(() => Promise.resolve([])) },
    albumItem: {
      // Cross-table orphan checks (shared R2 namespace with albums).
      findMany: vi.fn(() => Promise.resolve([])),
    },
    channel: {
      findUnique: vi.fn(),
    },
    channelEditor: {
      findUnique: vi.fn(),
    },
    category: {
      upsert: vi.fn(),
    },
    blogPostCategory: {
      deleteMany: vi.fn(),
      createMany: vi.fn(),
    },
    pendingUpload: {
      count: vi.fn(),
      findMany: vi.fn(() => Promise.resolve([])),
      deleteMany: vi.fn(),
    },
  };
  prisma.blogPost.findUniqueOrThrow = vi.fn((args) => prisma.blogPost.findUnique(args));
  prisma.$queryRaw = vi.fn().mockResolvedValue([]);
  prisma.$transaction = vi.fn((cb: (tx: any) => any) => cb(prisma));
  return { prisma };
});

vi.spyOn(console, "error").mockImplementation(() => {});

import { prisma } from "@/lib/prisma";
import {
  getBlogPosts,
  getBlogPostById,
  createBlogPost,
  updateBlogPost,
  deleteBlogPost,
  isBlogPubliclyVisible,
  UnauthorizedError,
  NotFoundError,
  ForbiddenError,
  ConflictError,
} from "@/lib/services/blog";

const mockBlog = {
  id: "blog-1",
  shortId: "shortid1",
  slug: "my-title",
  title: "My Title",
  excerpt: null,
  content: "Hello",
  coverUrl: null,
  isPublic: true,
  language: "en",
  publishedAt: new Date("2026-09-01"),
  createdAt: new Date("2026-09-01"),
  updatedAt: new Date("2026-09-01"),
  channelId: "channel-1",
  channel: { id: "channel-1", avatarUrl: null, ownerId: "user-1", translations: [{ language: "en", name: "Devotee", slug: "devotee" }] },
};

describe("isBlogPubliclyVisible", () => {
  it("hides private posts", () => {
    expect(isBlogPubliclyVisible({ isPublic: false, publishedAt: null })).toBe(false);
  });

  it("hides scheduled posts with future publish dates", () => {
    const future = new Date(Date.now() + 86_400_000);
    expect(isBlogPubliclyVisible({ isPublic: true, publishedAt: future })).toBe(false);
  });

  it("shows public posts with past publish dates", () => {
    const past = new Date(Date.now() - 1000);
    expect(isBlogPubliclyVisible({ isPublic: true, publishedAt: past })).toBe(true);
  });
});

describe("getBlogPosts", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("keeps recommendation exclusions inside the public, published, language-scoped query", async () => {
    vi.mocked(prisma.blogPost.findMany).mockResolvedValue([]);
    await getBlogPosts({ scope: "public", language: "sk", excludePostId: "current", excludeChannelId: "channel-1", limit: 3 });
    expect(prisma.blogPost.findMany).toHaveBeenCalledWith(expect.objectContaining({
      take: 4,
      where: expect.objectContaining({
        language: "sk", isPublic: true, id: { not: "current" },
        OR: [{ publishedAt: null }, { publishedAt: { lte: expect.any(Date) } }],
        AND: [{ channelId: { not: "channel-1" } }],
      }),
      select: expect.objectContaining({ previewText: true, readingMinutes: true }),
    }));
  });

  it("limits same-channel recommendations without exposing drafts or scheduled articles", async () => {
    vi.mocked(prisma.blogPost.findMany).mockResolvedValue([]);
    await getBlogPosts({ scope: "public", channelId: "channel-1", language: "en", excludePostId: "current" });
    expect(prisma.blogPost.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ isPublic: true, language: "en", channelId: "channel-1", id: { not: "current" }, OR: [{ publishedAt: null }, { publishedAt: { lte: expect.any(Date) } }] }),
    }));
  });

  it("filters public posts by publish date", async () => {
    vi.mocked(prisma.blogPost.findMany).mockResolvedValue([mockBlog] as never);

    const result = await getBlogPosts({ scope: "public", limit: 10 });

    expect(result.posts).toHaveLength(1);
    expect(prisma.blogPost.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ isPublic: true }),
        take: 11,
      }),
    );
  });

  it("re-sanitizes stored HTML on read (legacy rows can't inject scripts)", async () => {
    vi.mocked(prisma.blogPost.findUnique).mockResolvedValue({
      ...mockBlog, contentHtml: '<p>Hi<script>alert(1)</script> <img src="x" onerror="alert(1)"></p>',
    } as never);
    const post = await getBlogPostById(mockBlog.id);
    expect(post?.contentHtml).not.toContain("<script>");
    expect(post?.contentHtml).not.toContain("onerror");
    expect(post?.contentHtml).toContain("<p>Hi");
  });

  it("uses stored previews without exposing article bodies or replacing author excerpts", async () => {
    const card = { ...mockBlog, previewText: "Summary", readingMinutes: 2 };
    vi.mocked(prisma.blogPost.findMany).mockResolvedValue([card, { ...card, excerpt: "Author" }] as never);
    const { posts } = await getBlogPosts({ scope: "public" });
    const projection = vi.mocked(prisma.blogPost.findMany).mock.calls[0][0]?.select;
    expect(projection).not.toHaveProperty("content");
    expect(projection).not.toHaveProperty("contentHtml");
    expect(posts[0]).toMatchObject({ excerpt: "Summary", content: null, contentHtml: null, readingMinutes: 2 });
    expect(posts[1].excerpt).toBe("Author");
  });

  it("filters by category with the canonical name", async () => {
    vi.mocked(prisma.blogPost.findMany).mockResolvedValue([mockBlog] as never);

    await getBlogPosts({ scope: "public", limit: 10, category: "holy name" });

    expect(prisma.blogPost.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          categories: { some: { category: { name: "Holy Name" } } },
        }),
      }),
    );
  });

  it("scopes the category filter to the feed language", async () => {
    vi.mocked(prisma.blogPost.findMany).mockResolvedValue([mockBlog] as never);

    await getBlogPosts({ scope: "public", limit: 10, language: "cs", category: "bhakti" });

    expect(prisma.blogPost.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          language: "cs",
          categories: { some: { category: { name: "Bhakti", language: "cs" } } },
        }),
      }),
    );
  });

  it("searches article title and excerpt with every term required", async () => {
    vi.mocked(prisma.blogPost.findMany).mockResolvedValue([mockBlog] as never);

    await getBlogPosts({ scope: "public", limit: 10, q: "holy name" });

    const alternatives = (term: string) => ({
      OR: [
        { title: { contains: term, mode: "insensitive" } },
        { excerpt: { contains: term, mode: "insensitive" } },
      ],
    });
    expect(prisma.blogPost.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          AND: [{ AND: [alternatives("holy"), alternatives("name")] }],
        }),
      }),
    );
  });

  it("requires auth for private scope", async () => {
    await expect(getBlogPosts({ scope: "private" })).rejects.toBeInstanceOf(UnauthorizedError);
  });

  it("rejects private scope for non-members", async () => {
    vi.mocked(prisma.channel.findUnique).mockResolvedValue({ ownerId: "other" } as never);
    vi.mocked(prisma.channelEditor.findUnique).mockResolvedValue(null);
    await expect(getBlogPosts({ scope: "private", channelId: "channel-1" }, "user-1")).rejects.toBeInstanceOf(UnauthorizedError);
  });

  it("returns the author's own drafts in private scope", async () => {
    const draft = { ...mockBlog, isPublic: false };
    vi.mocked(prisma.channel.findUnique).mockResolvedValue({ ownerId: "user-1" } as never);
    vi.mocked(prisma.blogPost.findMany).mockResolvedValue([draft] as never);

    const result = await getBlogPosts({ scope: "private", channelId: "channel-1" }, "user-1");

    expect(result.posts).toHaveLength(1);
    expect(result.posts[0].isPublic).toBe(false);
  });
});

describe("createBlogPost", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("creates a post for the channel owner", async () => {
    vi.mocked(prisma.channel.findUnique).mockResolvedValue({ ownerId: "user-1" } as never);
    vi.mocked(prisma.blogPost.create).mockResolvedValue(mockBlog as never);

    const result = await createBlogPost({ title: "My Title", content: "Hello", channelId: "channel-1" }, "user-1");

    expect(result.title).toBe("My Title");
    expect(prisma.blogPost.create).toHaveBeenCalled();
  });

  it("rejects creation by non-members", async () => {
    vi.mocked(prisma.channel.findUnique).mockResolvedValue({ ownerId: "other" } as never);
    vi.mocked(prisma.channelEditor.findUnique).mockResolvedValue(null);

    await expect(
      createBlogPost({ title: "T", content: "x", channelId: "channel-1" }, "user-1"),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("re-sanitizes submitted HTML before storage", async () => {    vi.mocked(prisma.channel.findUnique).mockResolvedValue({ ownerId: "user-1" } as never);
    vi.mocked(prisma.blogPost.create).mockResolvedValue(mockBlog as never);

    await createBlogPost({
      title: "T",
      content: "x",
      contentHtml: '<p>Hi<script>alert(1)</script> <a href="javascript:alert(1)">x</a></p>',
      channelId: "channel-1",
    }, "user-1");

    expect(prisma.blogPost.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          contentHtml: '<p>Hi <a rel="noopener" target="_blank">x</a></p>',
        }),
      }),
    );
  });

  it("stores card metadata separately from a missing author excerpt", async () => {
    vi.mocked(prisma.channel.findUnique).mockResolvedValue({ ownerId: "user-1" } as never);
    vi.mocked(prisma.blogPost.create).mockResolvedValue(mockBlog as never);

    await createBlogPost({ title: "T", content: "Hello world", channelId: "channel-1" }, "user-1");

    expect(prisma.blogPost.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ excerpt: null, previewText: "Hello world", readingMinutes: 1 }),
      }),
    );
  });

  it("keeps an explicit excerpt over the derived one", async () => {
    vi.mocked(prisma.channel.findUnique).mockResolvedValue({ ownerId: "user-1" } as never);
    vi.mocked(prisma.blogPost.create).mockResolvedValue(mockBlog as never);

    await createBlogPost(
      { title: "T", content: "Hello world", excerpt: "Custom", channelId: "channel-1" },
      "user-1",
    );

    expect(prisma.blogPost.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ excerpt: "Custom" }),
      }),
    );
  });

  it("stores a normalized custom slug on create", async () => {
    vi.mocked(prisma.channel.findUnique).mockResolvedValue({ ownerId: "user-1" } as never);
    vi.mocked(prisma.blogPost.create).mockResolvedValue(mockBlog as never);

    await createBlogPost(
      { title: "My Title", slug: "My Custom Slug!", content: "Hello", channelId: "channel-1" },
      "user-1",
    );

    expect(prisma.blogPost.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ slug: "my-custom-slug" }),
      }),
    );
  });

  it("derives the slug from the title when none is supplied", async () => {
    vi.mocked(prisma.channel.findUnique).mockResolvedValue({ ownerId: "user-1" } as never);
    vi.mocked(prisma.blogPost.create).mockResolvedValue(mockBlog as never);

    await createBlogPost({ title: "My Title", content: "Hello", channelId: "channel-1" }, "user-1");

    expect(prisma.blogPost.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ slug: "my-title" }),
      }),
    );
  });
});

describe("updateBlogPost / deleteBlogPost", () => {  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns 404-style NotFoundError for strangers on update", async () => {
    vi.mocked(prisma.blogPost.findUnique).mockResolvedValue({
      id: "blog-1",
      title: "T",
      excerpt: null,
      content: "x",
      channel: { id: "channel-1", ownerId: "other" },
    } as never);
    vi.mocked(prisma.channelEditor.findUnique).mockResolvedValue(null);

    await expect(updateBlogPost("blog-1", "user-1", { title: "New" })).rejects.toBeInstanceOf(NotFoundError);
  });

  it("clears the excerpt without touching the body", async () => {
    vi.mocked(prisma.blogPost.findUnique)
      .mockResolvedValueOnce({
        id: "blog-1",
        title: "T",
        excerpt: "Old",
        content: "Hello world",
        channel: { id: "channel-1", ownerId: "user-1" },
      } as never)
      .mockResolvedValueOnce({ ...mockBlog } as never);
    vi.mocked(prisma.blogPost.updateMany).mockResolvedValue({ count: 1 } as never);

    await updateBlogPost("blog-1", "user-1", { excerpt: null });

    expect(prisma.blogPost.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ excerpt: null }),
      }),
    );
  });

  it("prefers an explicit slug over the title on update", async () => {
    vi.mocked(prisma.blogPost.findUnique)
      .mockResolvedValueOnce({
        id: "blog-1",
        title: "Old",
        excerpt: null,
        content: "Hello world",
        channel: { id: "channel-1", ownerId: "user-1" },
      } as never)
      .mockResolvedValueOnce({ ...mockBlog } as never);
    vi.mocked(prisma.blogPost.updateMany).mockResolvedValue({ count: 1 } as never);

    await updateBlogPost("blog-1", "user-1", { title: "New Title", slug: "Custom Slug!" });

    expect(prisma.blogPost.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ title: "New Title", slug: "custom-slug" }),
      }),
    );
  });

  it("re-derives the slug on retitle when no explicit slug is sent", async () => {
    vi.mocked(prisma.blogPost.findUnique)
      .mockResolvedValueOnce({
        id: "blog-1",
        title: "Old",
        excerpt: null,
        content: "Hello world",
        channel: { id: "channel-1", ownerId: "user-1" },
      } as never)
      .mockResolvedValueOnce({ ...mockBlog } as never);
    vi.mocked(prisma.blogPost.updateMany).mockResolvedValue({ count: 1 } as never);

    await updateBlogPost("blog-1", "user-1", { title: "Brand New Title" });

    expect(prisma.blogPost.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ title: "Brand New Title", slug: "brand-new-title" }),
      }),
    );
  });

  it("replaces categories in the article language and advances the revision", async () => {
    vi.mocked(prisma.blogPost.findUnique)
      .mockResolvedValueOnce({
        id: "blog-1",
        title: "T",
        excerpt: null,
        content: "Hello world",
        coverUrl: null,
        language: "cs",
        channel: { id: "channel-1", ownerId: "user-1" },
      } as never)
      .mockResolvedValueOnce({ ...mockBlog } as never);
    vi.mocked(prisma.category.upsert).mockResolvedValue({ id: "cat-1" });

    await updateBlogPost("blog-1", "user-1", { categories: ["bhakti"] });

    expect(prisma.category.upsert).toHaveBeenCalledWith({
      where: { language_name: { language: "cs", name: "Bhakti" } },
      update: {},
      create: { name: "Bhakti", slug: "bhakti", language: "cs" },
      select: { id: true },
    });
    expect(prisma.blogPostCategory.deleteMany).toHaveBeenCalledWith({ where: { blogPostId: "blog-1" } });
    expect(prisma.blogPostCategory.createMany).toHaveBeenCalledWith({
      data: [{ blogPostId: "blog-1", categoryId: "cat-1" }],
      skipDuplicates: true,
    });
    expect(prisma.blogPost.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: { updatedAt: expect.any(Date) },
    }));
  });

  it("scopes delete by owner in the where clause", async () => {
    vi.mocked(prisma.blogPost.findUnique).mockResolvedValue({
      id: "blog-1",
      channel: { id: "channel-1", ownerId: "user-1" },
    } as never);
    vi.mocked(prisma.blogPost.deleteMany).mockResolvedValue({ count: 1 } as never);

    await deleteBlogPost("blog-1", "user-1");

    expect(prisma.blogPost.deleteMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: "blog-1" }),
      }),
    );
  });

  it("returns NotFoundError (not ForbiddenError) when a stranger deletes", async () => {
    vi.mocked(prisma.blogPost.findUnique).mockResolvedValue({
      id: "blog-1",
      channel: { id: "channel-1", ownerId: "user-1" },
    } as never);
    vi.mocked(prisma.channelEditor.findUnique).mockResolvedValue(null);

    await expect(deleteBlogPost("blog-1", "user-2")).rejects.toBeInstanceOf(NotFoundError);
  });

  it("skips the promo cascade when the scoped delete matches nothing", async () => {
    vi.mocked(prisma.blogPost.findUnique).mockResolvedValue({
      id: "blog-1",
      coverUrl: null,
      channel: { id: "channel-1", ownerId: "user-1" },
    } as never);
    vi.mocked(prisma.blogPost.deleteMany).mockResolvedValue({ count: 0 } as never);

    vi.mocked(prisma.blogPost.count).mockResolvedValueOnce(0);
    await expect(deleteBlogPost("blog-1", "user-1")).rejects.toBeInstanceOf(NotFoundError);
    expect(prisma.post.deleteMany).not.toHaveBeenCalled();
  });

  it("deletes linked timeline promo posts with the article", async () => {
    vi.mocked(prisma.blogPost.findUnique).mockResolvedValue({
      id: "blog-1",
      coverUrl: null,
      channel: { id: "channel-1", ownerId: "user-1" },
    } as never);
    vi.mocked(prisma.blogPost.deleteMany).mockResolvedValue({ count: 1 } as never);
    vi.mocked(prisma.post.deleteMany).mockResolvedValue({ count: 2 } as never);

    await deleteBlogPost("blog-1", "user-1");

    expect(prisma.post.deleteMany).toHaveBeenCalledWith({
      where: { blogPostId: "blog-1" },
    });
  });
});

describe("article image ownership", () => {
  const id = "blog-1";
  const domain = "https://cdn.example.com";
  const key = `blog/${id}/one.png`;
  const url = `${domain}/${key}`;
  const content = JSON.stringify({ type: "doc", content: [{ type: "image", attrs: { src: url } }] });
  const contentHtml = `<img src="${url}" width="800" height="400">`;
  const data = { id, channelId: "channel-1", title: "Photos", content, contentHtml };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("R2_PUBLIC_URL", domain);
    vi.mocked(prisma.channel.findUnique).mockResolvedValue({ ownerId: "user-1" } as never);
  });

  afterEach(() => vi.unstubAllEnvs());

  it("stores the uploaded image and consumes its pending ownership claim", async () => {
    vi.mocked(prisma.$queryRaw).mockResolvedValueOnce([{ key }]);
    vi.mocked(prisma.blogPost.create).mockResolvedValue(mockBlog as never);

    await createBlogPost(data, "user-1");

    expect(prisma.$queryRaw).toHaveBeenCalledWith(expect.anything(), "user-1", expect.objectContaining({ values: [key] }));
    expect(prisma.blogPost.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ content, contentHtml: expect.stringContaining('loading="lazy"') }),
    }));
    expect(vi.mocked(prisma.$queryRaw).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(prisma.blogPost.create).mock.invocationCallOrder[0]);
  });

  it("rejects another user's upload even when its URL points to the same article", async () => {
    vi.mocked(prisma.$queryRaw).mockResolvedValueOnce([]);
    await expect(createBlogPost(data, "user-1")).rejects.toBeInstanceOf(ForbiddenError);
    expect(prisma.blogPost.create).not.toHaveBeenCalled();
  });

  it("rejects images scoped to a different article or absent from the editor document", async () => {
    await expect(createBlogPost({ ...data, id: "blog-2" }, "user-1")).rejects.toBeInstanceOf(ForbiddenError);
    await expect(createBlogPost({ ...data, content: "No image" }, "user-1")).rejects.toBeInstanceOf(ForbiddenError);
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });

  it("rejects a stale editor before claiming uploads or changing the body", async () => {
    vi.mocked(prisma.blogPost.findUnique).mockResolvedValue({ ...mockBlog, content, contentHtml } as never);
    await expect(updateBlogPost(id, "user-1", {
      expectedUpdatedAt: new Date(mockBlog.updatedAt.getTime() - 1),
      content: "A stale draft",
    })).rejects.toBeInstanceOf(ConflictError);
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
    expect(prisma.blogPost.updateMany).not.toHaveBeenCalled();
  });

  it("rejects an overlapping edit before cleaning up any image references", async () => {
    vi.mocked(prisma.blogPost.findUnique).mockResolvedValue({ ...mockBlog, content, contentHtml } as never);
    vi.mocked(prisma.blogPost.updateMany).mockResolvedValueOnce({ count: 0 });
    vi.mocked(prisma.blogPost.count).mockResolvedValueOnce(1);

    await expect(updateBlogPost(id, "user-1", {
      content: "Replacement",
      contentHtml: "<p>Replacement</p>",
    })).rejects.toBeInstanceOf(ConflictError);

    expect(prisma.blogPost.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id, content, contentHtml }),
    }));
    expect(prisma.media.findMany).not.toHaveBeenCalled();
  });

  it("skips deletion and cleanup if the article body changes before the delete", async () => {
    vi.mocked(prisma.blogPost.findUnique).mockResolvedValue({ ...mockBlog, content, contentHtml } as never);
    vi.mocked(prisma.blogPost.deleteMany).mockResolvedValueOnce({ count: 0 });
    vi.mocked(prisma.blogPost.count).mockResolvedValueOnce(1);

    await expect(deleteBlogPost(id, "user-1")).rejects.toBeInstanceOf(ConflictError);
    expect(prisma.blogPost.deleteMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id, content, coverUrl: null }),
    }));
    expect(prisma.post.deleteMany).not.toHaveBeenCalled();
    expect(prisma.media.findMany).not.toHaveBeenCalled();
  });

  it("keeps already-saved images on edit without needing a new upload claim", async () => {
    const current = { ...mockBlog, content, contentHtml };
    vi.mocked(prisma.blogPost.findUnique).mockResolvedValue(current as never);
    vi.mocked(prisma.blogPost.updateMany).mockResolvedValue({ count: 1 });

    await updateBlogPost(id, "user-1", { content, contentHtml });

    expect(prisma.$queryRaw).not.toHaveBeenCalled();
    expect(prisma.blogPost.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ content, contentHtml: expect.stringContaining(url) }),
    }));
  });
});

describe("blog cover ownership", () => {
  const OLD_ENV = process.env.R2_PUBLIC_URL;
  const coverUrl = "https://cdn.example.com/uploads/cover.jpg";

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.R2_PUBLIC_URL = "https://cdn.example.com";
    vi.mocked(prisma.channel.findUnique).mockResolvedValue({ ownerId: "user-1" } as never);
  });

  afterEach(() => {
    if (OLD_ENV === undefined) delete process.env.R2_PUBLIC_URL;
    else process.env.R2_PUBLIC_URL = OLD_ENV;
  });

  it("accepts a cover the caller uploaded (pending claim)", async () => {
    vi.mocked(prisma.$queryRaw).mockResolvedValueOnce([{ key: "uploads/cover.jpg" }]);
    vi.mocked(prisma.blogPost.create).mockResolvedValue({ ...mockBlog, coverUrl } as never);

    const result = await createBlogPost(
      { title: "T", content: "x", coverUrl, channelId: "channel-1" },
      "user-1",
    );

    expect(result.coverUrl).toBe(coverUrl);
    expect(prisma.$queryRaw).toHaveBeenCalled();
  });

  it("rejects a cover owned by someone else", async () => {
    vi.mocked(prisma.$queryRaw).mockResolvedValueOnce([]);

    await expect(
      createBlogPost({ title: "T", content: "x", coverUrl, channelId: "channel-1" }, "user-1"),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("allows reusing your own already-linked cover (claim deleted on link)", async () => {
    vi.mocked(prisma.$queryRaw).mockResolvedValueOnce([]);
    vi.mocked(prisma.blogPost.findFirst).mockResolvedValue({
      channel: { id: "channel-1", ownerId: "user-1" },
    } as never);
    vi.mocked(prisma.blogPost.create).mockResolvedValue({ ...mockBlog, coverUrl } as never);

    const result = await createBlogPost(
      { title: "T", content: "x", coverUrl, channelId: "channel-1" },
      "user-1",
    );

    expect(result.coverUrl).toBe(coverUrl);
  });

  it("rejects reusing another author's already-linked cover", async () => {
    vi.mocked(prisma.$queryRaw).mockResolvedValueOnce([]);
    vi.mocked(prisma.blogPost.findFirst).mockResolvedValue({
      channel: { id: "channel-1", ownerId: "other" },
    } as never);

    await expect(
      createBlogPost({ title: "T", content: "x", coverUrl, channelId: "channel-1" }, "user-1"),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("rejects foreign (non-storage) covers", async () => {
    await expect(
      createBlogPost(
        { title: "T", content: "x", coverUrl: "https://evil.example/cover.jpg", channelId: "channel-1" },
        "user-1",
      ),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("fails closed without a storage domain", async () => {
    delete process.env.R2_PUBLIC_URL;

    await expect(
      createBlogPost({ title: "T", content: "x", coverUrl, channelId: "channel-1" }, "user-1"),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("deletes the orphaned old cover file on replace", async () => {
    const oldCover = "https://cdn.example.com/uploads/old.jpg";
    vi.mocked(prisma.blogPost.findUnique)
      .mockResolvedValueOnce({
        id: "blog-1",
        title: "T",
        excerpt: null,
        content: "x",
        coverUrl: oldCover,
        channel: { id: "channel-1", ownerId: "user-1" },
      } as never)
      .mockResolvedValueOnce({ ...mockBlog, coverUrl } as never);
    vi.mocked(prisma.$queryRaw).mockResolvedValueOnce([{ key: "uploads/cover.jpg" }]);
    vi.mocked(prisma.blogPost.updateMany).mockResolvedValue({ count: 1 } as never);
    vi.mocked(prisma.blogPost.findMany).mockResolvedValue([]);

    await updateBlogPost("blog-1", "user-1", { coverUrl });

    // findMany doubles as the orphan check: no remaining references.
    expect(prisma.blogPost.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { imageUrls: { hasSome: [oldCover] } } }),
    );
  });
});
