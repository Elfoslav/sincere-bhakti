import { createElement } from "react";
import sharp from "sharp";
import { OgImageTemplate } from "@/components/OgImageTemplate";
import { logoFallback } from "@/lib/og-image";
import {
  OG_IMAGE_CACHE_CONTROL, OG_IMAGE_FALLBACK_CACHE_CONTROL, OG_IMAGE_RATE_LIMITED_CACHE_CONTROL,
  OG_IMAGE_TRANSIENT_CACHE_CONTROL, SITE_NAME, TEXT_OG_IMAGE, truncateSeoText,
} from "@/lib/seo";

// Next's image optimizer disables SVG input process-wide in Sharp. Use
// Resvg for these text cards without relaxing that restriction on uploads.
export async function textOgImage(
  allowed: boolean,
  eyebrow: string,
  load: () => Promise<{ title: string; subtitle: string } | null>,
) {
  const { width, height, type } = TEXT_OG_IMAGE;
  let cacheControl = allowed ? OG_IMAGE_TRANSIENT_CACHE_CONTROL : OG_IMAGE_RATE_LIMITED_CACHE_CONTROL;
  let body: ArrayBuffer;
  try {
    // Next aliases @vercel/og to next/og. Load the standalone package only for image requests.
    const { ImageResponse } = await import("resvg-og");
    const card = allowed ? await load() : null;
    const element = createElement(OgImageTemplate, {
      eyebrow, title: card ? truncateSeoText(card.title, 54) : SITE_NAME, subtitle: card?.subtitle,
    });
    // Await the stream here so a rendering failure can still return a valid PNG.
    body = await new ImageResponse(element, { width, height }).arrayBuffer();
    if (allowed) cacheControl = card ? OG_IMAGE_CACHE_CONTROL : OG_IMAGE_FALLBACK_CACHE_CONTROL;
  } catch {
    const fallback = await logoFallback();
    const png = await sharp(await fallback.arrayBuffer()).png().toBuffer();
    body = Uint8Array.from(png).buffer;
  }
  return new Response(body, { headers: { "Content-Type": type, "Cache-Control": cacheControl } });
}
