import { Geist, Noto_Sans_Devanagari } from "next/font/google";
import localFont from "next/font/local";
import type { Viewport, Metadata } from "next";
import { getLocale } from "next-intl/server";
import { cookies } from "next/headers";
import Script from "next/script";
import { Analytics } from "@vercel/analytics/next";
import Providers from "@/components/Providers";
import { routing } from "@/i18n/routing";
import { auth } from "@/lib/auth";
import { ACTIVE_IDENTITY_COOKIE } from "@/lib/active-identity";
import { EXPLICIT_LOCALE_COOKIE, parseExplicitLocale } from "@/lib/locale-choice";
import { resolveActiveIdentityState } from "@/lib/identity";
import { getAuthorableChannels } from "@/lib/services/channel";
import type { InitialIdentityState } from "@/types/identity";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const devanagari = Noto_Sans_Devanagari({
  variable: "--font-devanagari",
  subsets: ["devanagari"],
  preload: false,
});

// Display serif for headings — the "Dawn Sādhana" voice. This is Marcellus
// patched with the Sanskrit/IAST dotted glyphs it lacked (ṅ ṇ ṛ ṣ ṭ ḍ ṁ ṃ ḥ
// ḷ + capitals), composed from its own base letters and dot, and renamed
// "Sincere Bhakti" per the OFL Reserved Font Name clause. Regenerate via
// scripts/heading-font/. Single weight (400) — heading weight synthesis is
// disabled in globals.css so `font-bold` utilities render at true weight.
const headingFont = localFont({
  src: "./fonts/SincereBhakti-Regular.woff2",
  variable: "--font-heading-face",
  weight: "400",
  display: "swap",
});

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#FFFEFC",
};

export const metadata: Metadata = {
  metadataBase: new URL(process.env.NEXTAUTH_URL || "http://localhost:3000"),
};

async function getInitialIdentityState(userId: string, locale: string, fallbackChannelId?: string): Promise<InitialIdentityState | null> {
  try {
    const [cookieStore, identities] = await Promise.all([
      cookies(),
      getAuthorableChannels(userId, locale),
    ]);

    return resolveActiveIdentityState({
      userId,
      identities,
      preferredChannelId: cookieStore.get(ACTIVE_IDENTITY_COOKIE)?.value,
      fallbackChannelId,
    });
  } catch (error) {
    console.error("Failed to load initial identity state", error);
    return null;
  }
}

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const [session, pageLocale] = await Promise.all([auth(), getLocale()]);
  const cookieStore = await cookies();
  const locale = parseExplicitLocale(cookieStore.get(EXPLICIT_LOCALE_COOKIE)?.value)
    ?? cookieStore.get("NEXT_LOCALE")?.value ?? routing.defaultLocale;

  const initialIdentityState = session?.user?.id
    ? await getInitialIdentityState(session.user.id, locale, session.user.channelId)
    : null;

  return (
    <html lang={pageLocale} className={`${geistSans.variable} ${headingFont.variable} ${devanagari.variable} h-full`}>
      <body className="min-h-full flex flex-col">
        <Providers session={session} initialIdentityState={initialIdentityState}>{children}</Providers>
        {process.env.VERCEL === "1" && <Analytics />}
        {process.env.NODE_ENV === "production" && (
          <Script
            defer
            src="https://cloud.umami.is/script.js"
            data-website-id="a283edc8-5b6d-4030-ae31-a788f4c3beb8"
            strategy="afterInteractive"
          />
        )}
      </body>
    </html>
  );
}
