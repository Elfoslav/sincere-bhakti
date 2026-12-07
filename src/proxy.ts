import createMiddleware from "next-intl/middleware";
import { getToken } from "next-auth/jwt";
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { routing } from "@/i18n/routing";
import {
  EXPLICIT_LOCALE_COOKIE,
  explicitRedirectPath,
  getPathLocale,
  parseExplicitLocale,
} from "@/lib/locale-choice";

const handleI18n = createMiddleware(routing);
// Detection-disabled instance for visitors who already picked a language:
// the explicit choice (or the default) decides, never Accept-Language.
const handleI18nNoDetection = createMiddleware({ ...routing, localeDetection: false });

export default async function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;

  const locale = getPathLocale(pathname);
  const normalized = (locale ? pathname.slice(locale.length + 1) : pathname) || "/";
  const isAuthPage =
    normalized === "/login" || normalized === "/register";

  if (isAuthPage) {
    const token = await getToken({ req, secret: process.env.AUTH_SECRET ?? process.env.NEXTAUTH_SECRET });

    if (token) {
      return NextResponse.redirect(
        new URL(locale ? `/${locale}` : "/", req.url),
      );
    }
  }

  // An explicit switcher pick freezes locale resolution: Accept-Language is
  // only consulted on the first (choice-less) load. Only the switcher writes
  // this cookie — auto-detected visits never do.
  const explicit = parseExplicitLocale(req.cookies.get(EXPLICIT_LOCALE_COOKIE)?.value);
  if (explicit) {
    const redirectPath = explicitRedirectPath(pathname, explicit);
    if (redirectPath) {
      const url = req.nextUrl.clone();
      url.pathname = redirectPath;
      return NextResponse.redirect(url);
    }
  }

  const response = (explicit ? handleI18nNoDetection : handleI18n)(req);
  // Each article translation has its own short ID. The page supplies its
  // actual alternates after checking publication state.
  if (/^\/blog\/[0-9a-f]{8}(?:\/|$)/i.test(normalized)) response.headers.delete("link");
  return response;
}

export const config = {
  matcher: "/((?!api|trpc|_next|_vercel|.*\\..*).*)",
};
