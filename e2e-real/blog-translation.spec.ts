import { expect, test } from "@playwright/test";
import { DeleteObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import sharp from "sharp";
import messages from "../messages/en.json";
import { getBlogUrl } from "../src/lib/blog-url";
import { generateShortId } from "../src/lib/id";
import { cleanupUsersByEmail, createUserWithChannel, loginViaUi, prisma, uniqueE2EEmail } from "./helpers";

test("creates a Hindi draft using the original R2 images and retains them until its final reference is removed", async ({ page, browser }) => {
  test.skip(process.env.PLAYWRIGHT_ARTICLE_R2 !== "1", "Requires the development R2 bucket.");
  test.setTimeout(150_000);

  const bucket = process.env.R2_BUCKET!;
  const publicUrl = process.env.R2_PUBLIC_URL!;
  const s3 = new S3Client({
    region: "auto",
    endpoint: process.env.R2_ENDPOINT,
    credentials: { accessKeyId: process.env.R2_ACCESS_KEY_ID!, secretAccessKey: process.env.R2_SECRET_ACCESS_KEY! },
  });
  const email = uniqueE2EEmail("article-translation");
  const stranger = uniqueE2EEmail("article-stranger");
  const title = `Translation source ${Date.now()}`;
  const id = crypto.randomUUID();
  const shortId = generateShortId();
  const coverKey = `blog/${id}/cover.jpg`;
  const inlineKey = `blog/${id}/inline.jpg`;
  const coverUrl = `${publicUrl}/${coverKey}`;
  const inlineUrl = `${publicUrl}/${inlineKey}`;

  try {
    const { channel } = await createUserWithChannel({ name: title, email, verified: true });
    const jpeg = await sharp({ create: { width: 32, height: 32, channels: 3, background: "#477c54" } }).jpeg().toBuffer();
    await Promise.all([coverKey, inlineKey].map((Key) => s3.send(new PutObjectCommand({ Bucket: bucket, Key, Body: jpeg, ContentType: "image/jpeg" }))));
    const content = JSON.stringify({ type: "doc", content: [
      { type: "paragraph", content: [{ type: "text", text: "Original text" }] },
      { type: "image", attrs: { src: inlineUrl, alt: "Temple", width: 32, height: 32 } },
    ] });
    const original = await prisma.blogPost.create({ data: {
      id, shortId, channelId: channel.id, title, content, coverUrl,
      contentHtml: `<p>Original text</p><img src="${inlineUrl}" alt="Temple" width="32" height="32">`,
    } });
    expect(original.imageUrls).toEqual(expect.arrayContaining([coverUrl, inlineUrl]));

    // Exercise the editor integration independently of browser model downloads.
    await page.addInitScript(() => {
      Object.defineProperty(globalThis, "Translator", {
        configurable: true,
        value: {
          create: async () => ({
            translate: async (text: string) => text === "Original text" ? "मूल पाठ" : "भक्ति का मार्ग",
            destroy: () => {},
          }),
        },
      });
    });
    await loginViaUi(page, email);
    const originalPath = getBlogUrl(shortId);
    await page.goto(originalPath);
    const uploads: string[] = [];
    page.on("request", (request) => {
      if (new URL(request.url()).pathname.startsWith("/api/upload-url") || request.method() === "PUT") uploads.push(request.url());
    });
    await page.getByRole("button", { name: messages.BlogPage.createTranslation }).click();
    const translation = page.getByRole("dialog").filter({ hasText: messages.BlogPage.translationDraftDescription });
    await translation.getByRole("combobox").selectOption("hi");
    await translation.getByRole("button", { name: messages.BlogPage.openTranslationDraft }).click();

    const editor = page.getByRole("dialog").filter({ has: page.getByPlaceholder(messages.BlogPage.titlePlaceholder) });
    await expect(editor.locator(".tiptap img")).toHaveAttribute("src", inlineUrl);
    await expect(editor.locator(`img[src="${coverUrl}"]`)).toBeVisible();
    const draft = await prisma.blogPost.findFirstOrThrow({ where: { channelId: channel.id, language: "hi" } });
    expect(draft.isPublic).toBe(false);
    expect(draft.translationGroupId).toBe(id);
    expect(draft.imageUrls).toEqual(expect.arrayContaining([coverUrl, inlineUrl]));
    await expect(page.locator('a[hreflang="hi"]')).toHaveCount(0);
    const existing = await page.evaluate(async (postId) => {
      const response = await fetch(`/api/blog-posts/${postId}/translations`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ language: "hi" }),
      });
      const { post, sourceLanguage } = await response.json();
      return { id: post.id, sourceLanguage, status: response.status };
    }, original.id);
    expect(existing).toEqual({ id: draft.id, sourceLanguage: "en", status: 200 });

    await editor.getByRole("button", { name: messages.ContentComposer.close }).click();
    await expect(editor).toBeHidden();
    await page.getByRole("button", { name: messages.BlogPage.createTranslation }).click();
    await translation.getByRole("combobox").selectOption("hi");
    await translation.getByRole("button", { name: messages.BlogPage.openTranslationDraft }).click();
    await editor.getByRole("button", { name: messages.BlogPage.browserTranslate }).click();
    await expect(editor.getByPlaceholder(messages.BlogPage.titlePlaceholder)).toHaveValue("भक्ति का मार्ग");
    await expect(editor.locator(".tiptap p")).toHaveText("मूल पाठ");
    await editor.locator(".tiptap img").click();
    await editor.getByRole("textbox", { name: messages.BlogPage.imageAltText }).fill("मंदिर");
    await editor.getByRole("button", { name: messages.BlogPage.saveAndLeave }).click();
    await expect(page).toHaveURL(new RegExp(`/hi/blog/${draft.shortId}/`));
    await expect(page.getByRole("heading", { name: "भक्ति का मार्ग" })).toBeVisible();
    expect(uploads).toEqual([]);
    await expect(page.locator(".rich-text-article img")).toHaveAttribute("alt", "मंदिर");

    const removeSourceImageStatus = await page.evaluate(async (postId) => (await fetch(`/api/blog-posts/${postId}`, {
      method: "PATCH", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: "Updated original", contentHtml: "<p>Updated original</p>" }),
    })).status, original.id);
    expect(removeSourceImageStatus).toBe(200);
    await expect(s3.send(new HeadObjectCommand({ Bucket: bucket, Key: inlineKey }))).resolves.toBeDefined();

    const publishStatus = await page.evaluate(async (postId) => (await fetch(`/api/blog-posts/${postId}`, {
      method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ isPublic: true }),
    })).status, draft.id);
    expect(publishStatus).toBe(200);
    await page.reload();
    const englishLink = page.getByRole("link", { name: "English", exact: true });
    await expect(englishLink).toHaveAttribute("hreflang", "en");
    await expect(page.locator('link[rel="alternate"][hreflang="hi"]')).toHaveCount(1);
    await expect(page.locator("html")).toHaveAttribute("lang", "hi");
    await englishLink.click();
    await expect(page.getByRole("heading", { name: title })).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await page.getByRole("link", { name: "हिंदी", exact: true }).click();
    await expect(page.getByRole("heading", { name: "भक्ति का मार्ग" })).toBeVisible();

    await createUserWithChannel({ name: `${title} reader`, email: stranger, verified: true });
    const otherContext = await browser.newContext({ baseURL: new URL(page.url()).origin });
    try {
      const reader = await otherContext.newPage();
      await loginViaUi(reader, stranger);
      await reader.goto(originalPath);
      await expect(reader.getByRole("button", { name: messages.BlogPage.createTranslation })).toHaveCount(0);
      const status = await reader.evaluate(async (source) => (await fetch(`/api/blog-posts/${source}/translations`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ language: "cs" }),
      })).status, id);
      expect(status).toBe(404);
    } finally {
      await otherContext.close();
    }

    expect(await page.evaluate(async (source) => (await fetch(`/api/blog-posts/${source}`, { method: "DELETE" })).status, id)).toBe(200);
    await page.reload();
    await expect(page.locator(".rich-text-article img")).toHaveAttribute("src", inlineUrl);
    for (const Key of [coverKey, inlineKey]) {
      await expect(s3.send(new HeadObjectCommand({ Bucket: bucket, Key }))).resolves.toBeDefined();
    }

    expect(await page.evaluate(async (source) => (await fetch(`/api/blog-posts/${source}`, { method: "DELETE" })).status, draft.id)).toBe(200);
    for (const Key of [coverKey, inlineKey]) {
      await expect(s3.send(new HeadObjectCommand({ Bucket: bucket, Key }))).rejects.toMatchObject({ $metadata: { httpStatusCode: 404 } });
    }
  } finally {
    await Promise.allSettled([coverKey, inlineKey].map((Key) => s3.send(new DeleteObjectCommand({ Bucket: bucket, Key }))));
    await cleanupUsersByEmail([email, stranger]);
    s3.destroy();
  }
});

test("simultaneous translation requests from different versions open the same draft", async ({ page }) => {
  const email = uniqueE2EEmail("translation-race");
  const title = `Concurrent translation ${Date.now()}`;
  try {
    const { channel } = await createUserWithChannel({ name: title, email, verified: true });
    const translationGroupId = crypto.randomUUID();
    const [english, czech] = await Promise.all(["en", "cs"].map((language) => prisma.blogPost.create({
      data: {
        shortId: generateShortId(), channelId: channel.id, title, content: "Article",
        translationGroupId, language,
      },
    })));
    await loginViaUi(page, email);

    const results = await page.evaluate(async (ids) => Promise.all(ids.map(async (id) => {
      const response = await fetch(`/api/blog-posts/${id}/translations`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ language: "hi" }),
      });
      return { status: response.status, id: (await response.json()).post?.id };
    })), [english.id, czech.id]);

    expect(results.map((result) => result.status).sort()).toEqual([200, 201]);
    expect(results[0].id).toBeTruthy();
    expect(results[0].id).toBe(results[1].id);
    expect(await prisma.blogPost.count({ where: { translationGroupId, language: "hi" } })).toBe(1);
  } finally {
    await cleanupUsersByEmail([email]);
  }
});
