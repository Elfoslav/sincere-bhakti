import { expect, test } from "@playwright/test";
import sharp from "sharp";
import messages from "../messages/en.json";
import { cleanupUsersByEmail, createUserWithChannel, loginViaUi, openComposer, prisma, uniqueE2EEmail } from "./helpers";

test.use({ trace: "off" });

test("uploads two photos to R2 between article paragraphs and keeps them when reopened", async ({ page }) => {
  test.skip(process.env.PLAYWRIGHT_ARTICLE_R2 !== "1", "Requires the development R2 bucket and an allowed browser origin.");
  const email = uniqueE2EEmail("article-images");
  const title = `Article images ${Date.now()}`;
  await createUserWithChannel({ name: title, email, verified: true });

  let uploadUrls: string[] = [];
  try {
    await loginViaUi(page, email);
    await page.goto("/blog");
    const dialog = await openComposer(page, "article");
    await dialog.getByPlaceholder(messages.BlogPage.titlePlaceholder).fill(title);
    const editor = dialog.locator(".tiptap");
    await editor.click();
    await editor.pressSequentially("Before the images");
    await editor.press("Enter");
    const after = "After the images";
    await editor.pressSequentially(after);
    for (let position = after.length; position > 0; position--) await editor.press("ArrowLeft");

    const chooserEvent = page.waitForEvent("filechooser");
    await dialog.getByRole("button", { name: messages.BlogPage.insertArticleImages }).click();
    const chooser = await chooserEvent;
    expect(chooser.isMultiple()).toBe(true);

    const sample = await sharp({ create: { width: 2600, height: 1300, channels: 3, background: "#477c54" } }).png().toBuffer();
    let uploadRequests = 0;
    page.on("request", (request) => {
      if (request.url().endsWith("/api/upload-url/batch")) uploadRequests++;
    });
    await chooser.setFiles(["first.png", "second.png"].map((name) => ({ name, mimeType: "image/png", buffer: sample })));
    await expect(editor.locator(":scope > *")).toHaveCount(4, { timeout: 30_000 });
    await expect(editor.locator(":scope > p:first-child")).toHaveText("Before the images");
    await expect(editor.locator(":scope > p:last-child")).toHaveText("After the images");

    const images = editor.locator(":scope > img");
    await expect(images).toHaveCount(2);
    await expect(images.first()).toHaveAttribute("src", /^blob:/);
    await expect(images.last()).toHaveAttribute("src", /^blob:/);
    expect(uploadRequests).toBe(0);
    const presign = page.waitForResponse((response) => response.url().endsWith("/api/upload-url/batch"));
    const publish = page.waitForResponse((response) =>
      new URL(response.url()).pathname === "/api/blog-posts" && response.request().method() === "POST",
    { timeout: 60_000 });

    await dialog.getByRole("button", { name: messages.ContentComposer.publish, exact: true }).click();
    const signed = await presign;
    expect(signed.ok(), `Upload URL response status: ${signed.status()}`).toBe(true);
    const uploads: { key: string; publicUrl: string }[] = (await signed.json()).urls;
    uploadUrls = uploads.map((item) => item.publicUrl);
    const urls = uploadUrls;
    const saved = await publish;
    expect(saved.ok(), `Article save status: ${saved.status()}`).toBe(true);
    await expect(dialog).toBeHidden();
    const stored = await prisma.blogPost.findFirstOrThrow({ where: { title } });
    expect(urls.every((url) => url.startsWith(`${process.env.R2_PUBLIC_URL}/blog/${stored.id}/`))).toBe(true);
    expect(JSON.parse(stored.content!).content.map((node: { type: string }) => node.type)).toEqual(["paragraph", "image", "image", "paragraph"]);

    expect(await prisma.pendingUpload.count({ where: { key: { in: uploads.map(({ key }) => key) } } })).toBe(0);
    const savedRevision = stored.updatedAt.toISOString();
    const statuses = await page.evaluate(async ({ id, urls, savedRevision }) => {
      const patch = (body: Record<string, unknown>) => fetch(`/api/blog-posts/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const [edit, cleanup] = await Promise.all([
        patch({ excerpt: "A newer edit", expectedUpdatedAt: savedRevision }),
        fetch("/api/upload/cleanup", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ urls }),
        }),
      ]);
      const stale = await patch({ content: "A stale editor", expectedUpdatedAt: savedRevision });
      return { edited: edit.status, deleted: (await cleanup.json()).deleted, stale: stale.status };
    }, { id: stored.id, urls, savedRevision });
    expect(statuses).toEqual({ edited: 200, deleted: 0, stale: 409 });

    await page.getByRole("heading", { name: title, exact: true }).first().click();
    const published = page.locator(".rich-text-article > img");
    await expect(published).toHaveCount(2);
    await expect(published.first()).toHaveAttribute("loading", "lazy");
    await expect(published.first()).toHaveAttribute("width", "2048");
    await expect(published.last()).toHaveAttribute("height", "1024");
    for (const [index, url] of urls.entries()) {
      const image = published.nth(index);
      await expect(image).toHaveAttribute("src", url);
      await image.scrollIntoViewIfNeeded();
      await expect.poll(() => image.evaluate((element: HTMLImageElement) => element.naturalWidth)).toBe(2048);
      const object = await page.request.get(url);
      expect(object.headers()["content-type"]).toBe("image/webp");
      expect((await object.body()).length).toBeLessThan(sample.length);
    }

    await page.getByRole("button", { name: messages.BlogPage.editPost }).first().click();
    const reopened = page.getByRole("dialog").locator(".tiptap img");
    await expect(reopened).toHaveCount(2);
    await expect(reopened.last()).toHaveAttribute("src", urls[1]);
  } finally {
    const article = await prisma.blogPost.findFirst({ where: { title }, select: { id: true } });
    if (article) await page.evaluate((id) => fetch(`/api/blog-posts/${id}`, { method: "DELETE" }), article.id);
    if (uploadUrls.length > 0) {
      await page.evaluate((urls) => fetch("/api/upload/cleanup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ urls }),
      }), uploadUrls);
    }
    await cleanupUsersByEmail([email]);
  }
});
