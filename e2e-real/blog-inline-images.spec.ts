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
    const presign = page.waitForResponse((response) => response.url().endsWith("/api/upload-url/batch"));
    await chooser.setFiles(["first.png", "second.png"].map((name) => ({ name, mimeType: "image/png", buffer: sample })));
    const signed = await presign;
    expect(signed.ok(), `Upload URL response status: ${signed.status()}`).toBe(true);
    uploadUrls = (await signed.json()).urls.map((item: { publicUrl: string }) => item.publicUrl);
    await expect(editor.locator(":scope > *")).toHaveCount(4, { timeout: 30_000 });
    await expect(editor.locator(":scope > p:first-child")).toHaveText("Before the images");
    await expect(editor.locator(":scope > p:last-child")).toHaveText("After the images");

    const images = editor.locator(":scope > img");
    await expect(images).toHaveCount(2);
    await expect(images.first()).toHaveAttribute("width", "2048");
    await expect(images.last()).toHaveAttribute("height", "1024");
    const urls = await images.evaluateAll((elements) => elements.map((element) => (element as HTMLImageElement).src));

    await dialog.getByRole("button", { name: messages.ContentComposer.publish, exact: true }).click();
    await expect(dialog).toBeHidden();
    const stored = await prisma.blogPost.findFirstOrThrow({ where: { title } });
    expect(urls.every((url) => url.startsWith(`${process.env.R2_PUBLIC_URL}/blog/${stored.id}/`))).toBe(true);
    expect(JSON.parse(stored.content!).content.map((node: { type: string }) => node.type)).toEqual(["paragraph", "image", "image", "paragraph"]);

    await page.getByRole("heading", { name: title, exact: true }).first().click();
    const published = page.locator(".rich-text-article > img");
    await expect(published).toHaveCount(2);
    await expect(published.first()).toHaveAttribute("loading", "lazy");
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
