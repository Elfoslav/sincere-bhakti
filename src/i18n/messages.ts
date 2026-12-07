import type { Locale } from "./routing";

const catalogs = {
  en: () => import("../../messages/en.json"),
  cs: () => import("../../messages/cs.json"),
  sk: () => import("../../messages/sk.json"),
  hi: () => import("../../messages/hi.json"),
} satisfies Record<Locale, () => Promise<{ default: unknown }>>;

export async function loadLocaleMessages(locale: Locale) {
  return (await catalogs[locale]()).default;
}
