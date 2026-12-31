// @vitest-environment node
import { expect, it, vi } from "vitest";
import sharp from "sharp";
vi.mock("@/lib/og-image", () => ({
  logoFallback: async () => new Response(new Uint8Array(await sharp({
    create: { width: 1200, height: 630, channels: 3, background: "white" },
  }).jpeg().toBuffer())),
}));
vi.spyOn(console, "error").mockImplementation(() => {});
import { textOgImage } from "@/lib/text-og-image";

it("renders a gallery card and keeps a failed lookup out of shared caches", async () => {
  const card = await textOgImage(true, "Gallery", async () => ({ title: "My album", subtitle: "Two images" }));
  const failed = await textOgImage(true, "Gallery", async () => { throw new Error(); });
  expect(card.headers.get("cache-control")).toContain("public");
  expect(failed.headers.get("cache-control")).toContain("no-store");
  for (const response of [card, failed]) {
    const bytes = await response.arrayBuffer();
    expect(await sharp(bytes).metadata()).toMatchObject({ format: "png", width: 1200, height: 630 });
    expect(bytes.byteLength).toBeLessThan(600 * 1024);
  }
});
