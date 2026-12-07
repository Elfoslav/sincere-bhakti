"use client";

import Image from "next/image";
import { useTranslations } from "next-intl";

export default function GoogleTranslateAttribution() {
  const t = useTranslations("BlogPage");
  return (
    <a href="https://translate.google.com/" className="inline-block rounded bg-white px-1 py-0.5">
      <Image src="/images/google-translate-attribution.png" alt={t("googleTranslateAttribution")} width={176} height={16} style={{ width: 176, height: 16 }} />
    </a>
  );
}
