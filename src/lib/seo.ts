import type { Metadata } from "next";
import { routing } from "@/i18n/routing";
import { getSiteUrl } from "@/lib/url";

export const SITE_NAME = "Sincere Bhakti";

export const OG_IMAGE_SIZE = { width: 1200, height: 630 };

// Post previews embed user photos → JPEG. WhatsApp silently drops preview
// images over ~600 KB and a photo re-encoded as PNG easily exceeds 1.5 MB;
// a quality-80 JPEG of the same frame is ~100–250 KB.
export const POST_OG_IMAGE = {
  ...OG_IMAGE_SIZE,
  type: "image/jpeg",
};

// Satori/ImageResponse text cards (profile, channel) are flat art — those
// PNGs stay small (~40 KB), so PNG is fine there.
export const TEXT_OG_IMAGE = {
  ...OG_IMAGE_SIZE,
  type: "image/png",
};

// Temple sunset preview with the logo, Bhakti education, and site address.
// Never use a transparent PNG as og:image — WhatsApp/Telegram dark mode renders
// transparency as near-black, making dark logo ink invisible.
export const DEFAULT_OG_IMAGE = {
  ...OG_IMAGE_SIZE,
  type: "image/jpeg",
  url: "/images/og-bhakti-education.jpg",
};

// CDN caching for OG image routes. They render dynamically (rate limiting
// reads headers()), so without these every crawler hit pays a DB lookup and
// a full image render.
//
// - Success: stable for an hour.
// - Missing/undecodable entity: this fallback IS the correct response for that
//   URL, so cache it briefly (short TTL lets it self-heal if the entity/image
//   later appears).
// - Rate-limited: transient PER-IP state, NOT a property of the URL. It must
//   never enter a shared cache — otherwise one throttled crawler pins the logo
//   fallback on a real card's URL for other visitors. Hence no-store.
export const OG_IMAGE_CACHE_CONTROL = "public, s-maxage=3600, stale-while-revalidate=86400";
export const OG_IMAGE_FALLBACK_CACHE_CONTROL = "public, max-age=60, s-maxage=300";
export const OG_IMAGE_RATE_LIMITED_CACHE_CONTROL = "private, no-store";

// Transient failure fetching/decoding a post's image (upstream timeout, 5xx,
// truncated or oversized stream, undecodable bytes). The post DOES have an
// image, so this fallback is NOT the correct response for the URL — never
// shared-cache it, or one upstream blip pins the logo on a real post's card.
// no-store lets the next crawler retry and get the real photo.
export const OG_IMAGE_TRANSIENT_CACHE_CONTROL = "private, no-store";

// The post-photo OG response embeds mutable, privacy-sensitive user media: a
// post can be made private or have its media removed/replaced after the image
// is cached, and the edge would keep serving the old photo without re-running
// the isPublic/media checks. Use a short TTL with NO long stale-while-revalidate
// so a visibility/media change propagates within minutes (the route re-checks
// on every revalidation). Shared caching stays safe — the response only ever
// contains what was public at render time. Instant propagation would require
// purging this URL on post update/delete.
export const OG_POST_IMAGE_CACHE_CONTROL = "public, s-maxage=300";

// CDN caching for the link-preview API. The client renders one preview card
// per linked post, so without edge caching a feed of tens of posts would fire
// tens of upstream HTML fetches per viewer per scroll. With s-maxage the edge
// serves the first response for each URL to everyone; the origin and the
// per-IP rate limiter only run on cold misses.
//
// - Success: og data is stable → cache long.
// - No content extracted: this IS the correct response for that URL → brief
//   shared cache so it self-heals if the page later adds og tags.
// - Fetch failed / rate-limited: transient per-request state, NOT a property
//   of the URL → never shared-cache.
export const LINK_PREVIEW_CACHE_CONTROL = "public, s-maxage=86400, stale-while-revalidate=604800";
export const LINK_PREVIEW_FALLBACK_CACHE_CONTROL = "public, max-age=60, s-maxage=300";
export const LINK_PREVIEW_TRANSIENT_CACHE_CONTROL = "private, no-store";
// A per-IP throttle is NOT a property of the URL — never shared-cache it.
export const LINK_PREVIEW_RATE_LIMITED_CACHE_CONTROL = "private, no-store";

// Proxied og:images/favicons are more mutable than og metadata but still
// change rarely; 24h edge cache with SWR keeps the origin cold without
// serving obviously stale art.
export const LINK_PREVIEW_IMAGE_CACHE_CONTROL = "public, max-age=3600, s-maxage=86400, stale-while-revalidate=604800";

const OG_LOCALES: Record<string, string> = {
  en: "en_US",
  cs: "cs_CZ",
  sk: "sk_SK",
  hi: "hi_IN",
};

export function normalizeSeoText(value: string | null | undefined): string {
  return (value ?? "").replace(/\s+/g, " ").trim();
}

export function truncateSeoText(value: string | null | undefined, maxLength: number): string {
  const normalized = normalizeSeoText(value);
  if (normalized.length <= maxLength) return normalized;

  const sliced = normalized.slice(0, maxLength + 1);
  const lastSpace = sliced.lastIndexOf(" ");
  const trimmed = (lastSpace > Math.floor(maxLength * 0.6) ? sliced.slice(0, lastSpace) : sliced.slice(0, maxLength)).trim();
  return `${trimmed}...`;
}

export function getOpenGraphLocale(locale: string): string {
  return OG_LOCALES[locale] ?? OG_LOCALES.en;
}

export function getLocalizedPath(locale: string, path: string): string {
  const normalizedPath = path === "/" ? "" : path.startsWith("/") ? path : `/${path}`;
  return `${locale === "en" ? "" : `/${locale}`}${normalizedPath || "/"}`;
}

export function getLocalizedUrl(locale: string, path: string): string {
  return `${getSiteUrl()}${getLocalizedPath(locale, path)}`;
}

export function getLanguageAlternates(path: string): Record<string, string> {
  return Object.fromEntries(
    routing.locales.map((locale) => [locale, getLocalizedUrl(locale, path)]),
  );
}

export function getCanonicalAlternates(locale: string, path: string): Metadata["alternates"] {
  return {
    canonical: getLocalizedUrl(locale, path),
    languages: getLanguageAlternates(path),
  };
}

export function getPostSeoTitle(channelName: string, content: string | null | undefined): string {
  const trimmedContent = truncateSeoText(content, 72);
  return trimmedContent ? `${channelName}: ${trimmedContent}` : channelName;
}

export function getPostSeoDescription(channelName: string, content: string | null | undefined): string {
  const trimmedContent = truncateSeoText(content, 155);
  return trimmedContent || `A devotional post from ${channelName}.`;
}

export function getPostOpenGraphImageUrl(locale: string, shortId: string): string {
  return getLocalizedUrl(locale, `/posts/${shortId}/opengraph-image`);
}

export function getBlogOpenGraphImageUrl(locale: string, shortId: string): string {
  return getLocalizedUrl(locale, `/blog/${shortId}/opengraph-image`);
}

export function getChannelOpenGraphImageUrl(locale: string, slug: string): string {
  return getLocalizedUrl(locale, `/channels/${slug}/opengraph-image`);
}

export function getAlbumOpenGraphImageUrl(locale: string, shortId: string): string {
  return getLocalizedUrl(locale, `/gallery/${shortId}/opengraph-image`);
}

export function getAlbumSeoTitle(channelName: string, title: string): string {
  const trimmed = truncateSeoText(title, 72);
  return trimmed ? `${channelName}: ${trimmed}` : channelName;
}

export function getAlbumSeoDescription(channelName: string, description: string | null | undefined): string {
  const trimmed = truncateSeoText(description, 155);
  return trimmed || `A photo album from ${channelName}.`;
}

export function createJsonLdScript(value: Record<string, unknown> | Array<Record<string, unknown>>) {
  return {
    __html: JSON.stringify(value).replace(/</g, "\\u003c"),
  };
}

export function createBreadcrumbJsonLd(items: Array<{ name: string; url: string }>): Record<string, unknown> {
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: items.map((item, index) => ({
      "@type": "ListItem",
      position: index + 1,
      name: item.name,
      item: item.url,
    })),
  };
}

export function createPostJsonLd({
  title,
  description,
  url,
  imageUrl,
  channelName,
  content,
  createdAt,
  language,
}: {
  title: string;
  description: string;
  url: string;
  imageUrl: string;
  channelName: string;
  content: string | null | undefined;
  createdAt: Date | string;
  language: string;
}): Record<string, unknown> {
  const normalizedContent = normalizeSeoText(content);

  return {
    "@context": "https://schema.org",
    "@type": "SocialMediaPosting",
    headline: title,
    description,
    articleBody: normalizedContent || description,
    datePublished: new Date(createdAt).toISOString(),
    inLanguage: language,
    url,
    image: [imageUrl],
    author: {
      "@type": "Organization",
      name: channelName,
    },
    publisher: {
      "@type": "Organization",
      name: SITE_NAME,
    },
  };
}

export function createChannelJsonLd({
  name,
  description,
  url,
  imageUrl,
}: {
  name: string;
  description: string;
  url: string;
  imageUrl: string;
}): Record<string, unknown> {
  return {
    "@context": "https://schema.org",
    "@type": "ProfilePage",
    name,
    description,
    url,
    image: imageUrl,
    mainEntity: {
      "@type": "Organization",
      name,
      url,
      image: imageUrl,
    },
  };
}

export function getNoIndexMetadata(title?: string): Metadata {
  return {
    title,
    robots: {
      index: false,
      follow: false,
      googleBot: {
        index: false,
        follow: false,
      },
    },
  };
}
