import { textOgImage } from "@/lib/text-og-image";
import { headers } from "next/headers";
import { getTranslations } from "next-intl/server";
import { getCachedChannelBySlug } from "@/lib/services/channel";
import { checkRateLimit, getClientIp, RATE_LIMITS, RATE_LIMIT_PREFIX } from "@/lib/rate-limit";
import { TEXT_OG_IMAGE } from "@/lib/seo";

export const runtime = "nodejs";
export const alt = "Sincere Bhakti channel image";
export const size = { width: TEXT_OG_IMAGE.width, height: TEXT_OG_IMAGE.height };
export const contentType = TEXT_OG_IMAGE.type;

export default async function Image({
  params,
}: {
  params: Promise<{ locale: string; slug: string }>;
}) {
  const { locale, slug } = await params;
  const ip = getClientIp(await headers());
  const t = await getTranslations({ locale, namespace: "ChannelPage" });

  const limit = RATE_LIMITS.readChannelOgImage;
  const allowed = await checkRateLimit(RATE_LIMIT_PREFIX.readChannelOgImage, ip, limit.limit, limit.windowMs);
  return textOgImage(allowed, t("channelLabel"), async () => {
    const channel = await getCachedChannelBySlug(slug, locale);
    return channel ? { title: channel.name, subtitle: t("metaDescription", { name: channel.name }) } : null;
  });
}
