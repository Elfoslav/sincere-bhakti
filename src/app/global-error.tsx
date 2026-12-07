"use client";

import * as Sentry from "@sentry/nextjs";
import { useEffect, useState } from "react";
import { NextIntlClientProvider } from "next-intl";
import ErrorState from "@/components/ErrorState";
import { loadLocaleMessages } from "@/i18n/messages";
import { routing, type Locale } from "@/i18n/routing";
import { getPathLocale } from "@/lib/locale-choice";
import { ErrorPages as defaultErrorMessages } from "../../messages/en.json";
import "./globals.css";

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const [locale, setLocale] = useState<Locale>(routing.defaultLocale);
  const [errorMessages, setErrorMessages] = useState(defaultErrorMessages);

  useEffect(() => {
    Sentry.captureException(error);
  }, [error]);

  useEffect(() => {
    const requested = getPathLocale(window.location.pathname);
    if (!requested) return;
    let mounted = true;
    void loadLocaleMessages(requested).then(({ ErrorPages }) => {
      if (mounted) {
        setErrorMessages(ErrorPages);
        setLocale(requested);
      }
    }).catch(() => {
      // The English recovery screen is available even if the locale chunk fails.
    });
    return () => { mounted = false; };
  }, []);

  return (
    <html lang={locale}>
      <body className="min-h-screen flex flex-col">
        {/* This boundary replaces the root layout, including its providers. */}
        <NextIntlClientProvider locale={locale} messages={{ ErrorPages: errorMessages }}>
          <ErrorState error={error} reset={reset} />
        </NextIntlClientProvider>
      </body>
    </html>
  );
}
