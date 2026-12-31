import { textOgImage } from "@/lib/text-og-image";
import { headers } from "next/headers";
import { getTranslations } from "next-intl/server";
import { getCachedAlbumByShortId } from "@/lib/services/album";
import { checkRateLimit, getClientIp, RATE_LIMITS, RATE_LIMIT_PREFIX } from "@/lib/rate-limit";
import { TEXT_OG_IMAGE } from "@/lib/seo";

export const runtime = "nodejs";
export const alt = "Sincere Bhakti gallery album image";
export const size = { width: TEXT_OG_IMAGE.width, height: TEXT_OG_IMAGE.height };
export const contentType = TEXT_OG_IMAGE.type;

export default async function Image({
  params,
}: {
  params: Promise<{ locale: string; shortId: string }>;
}) {
  const { locale, shortId } = await params;
  const ip = getClientIp(await headers());
  const t = await getTranslations({ locale, namespace: "Gallery" });

  const limit = RATE_LIMITS.readAlbumOgImage;
  const allowed = await checkRateLimit(RATE_LIMIT_PREFIX.readAlbumOgImage, ip, limit.limit, limit.windowMs);
  return textOgImage(allowed, t("title"), async () => {
    const album = await getCachedAlbumByShortId(shortId, locale);
    return album?.isPublic ? { title: album.title, subtitle: t("itemCount", { count: album.items.length }) } : null;
  });
}
