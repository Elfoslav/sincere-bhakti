"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import { useTranslations, useLocale } from "next-intl";
import { Card } from "@/components/ui/card";
import { Hash, FileText } from "lucide-react";
import { Link } from "@/i18n/navigation";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import SearchInput from "@/components/SearchInput";
import ChannelAvatar from "@/components/ChannelAvatar";
import { useFeedSearch } from "@/lib/hooks/useFeedSearch";
import type { ChannelDirectoryItem, ChannelDirectorySort } from "@/types/channel-directory";
import { localeNames, type Locale } from "@/i18n/routing";
import { formatBlogDate } from "@/lib/blog";
import PageHeader from "@/components/PageHeader";

interface ChannelsResponse {
  items: ChannelDirectoryItem[];
  nextCursor: string | null;
}

export default function ChannelsPageClient() {
  const t = useTranslations("ChannelsPage");
  const locale = useLocale();
  const [sort, setSort] = useState<ChannelDirectorySort>("newest");
  const [moreError, setMoreError] = useState(false);
  const [channels, setChannels] = useState<ChannelDirectoryItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState(false);
  const [cursor, setCursor] = useState<string | null>(null);
  const { searchInput: query, setSearchInput: setQuery, search } = useFeedSearch();
  // Guards against out-of-order responses: rapid search input or a locale change
  // can leave multiple fetches in flight, and the last one to resolve must not
  // overwrite the newest request's results. Every load captures an id and only
  // applies its result if it is still the latest.
  const requestIdRef = useRef(0);

  const fetchChannels = useCallback(async (q: string, c?: string) => {
    const params = new URLSearchParams();
    if (q) params.set("q", q);
    if (c) params.set("cursor", c);
    params.set("language", locale);
    params.set("sort", sort);
    try {
      const res = await fetch(`/api/channels?${params}`);
      if (!res.ok) return null;
      return await res.json() as ChannelsResponse;
    } catch { return null; }
  }, [locale, sort]);

  const loadChannels = useCallback(() => {
    const requestId = ++requestIdRef.current;
    Promise.resolve().then(() => {
      setLoading(true);
      setError(false);
      setMoreError(false);
    });
    fetchChannels(search).then((data) => {
      if (requestId !== requestIdRef.current) return;
      if (data) {
        setChannels(data.items);
        setCursor(data.nextCursor);
        setError(false);
      } else {
        setError(true);
      }
      setLoading(false);
    });
  }, [search, fetchChannels]);

  useEffect(() => {
    loadChannels();
  }, [loadChannels]);

  async function handleLoadMore() {
    if (!cursor || loadingMore) return;
    const requestId = ++requestIdRef.current;
    setLoadingMore(true);
    setMoreError(false);
    const data = await fetchChannels(search, cursor);
    if (requestId === requestIdRef.current && data) {
      setChannels((prev) => [...prev, ...data.items]);
      setCursor(data.nextCursor);
    }
    if (requestId === requestIdRef.current) setMoreError(!data);
    setLoadingMore(false);
  }

return (
    <div className="site-container page-space flex flex-col flex-1">
      <PageHeader title={t("title")} description={t("subtitle")} />

      <div className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-end">
      <SearchInput
        value={query}
        onChange={setQuery}
        placeholder={t("searchPlaceholder")}
        loading={loading}
        className="flex-1"
      />
      <label className="flex flex-col gap-1 text-xs text-muted-foreground">
        {t("sortLabel")}
        <select value={sort} onChange={(event) => setSort(event.target.value as ChannelDirectorySort)} className="h-11 rounded-lg border border-input bg-card px-3 text-sm text-foreground">
          <option value="newest">{t("newest")}</option>
          <option value="active">{t("recentlyActive")}</option>
        </select>
      </label>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 flex-1 auto-rows-min">
        {loading ? (
          <>
            <Skeleton className="h-24 w-full rounded-lg" />
            <Skeleton className="h-24 w-full rounded-lg" />
            <Skeleton className="h-24 w-full rounded-lg hidden sm:block" />
            <Skeleton className="h-24 w-full rounded-lg hidden sm:block" />
          </>
      ) : error ? (
          <div className="col-span-full flex flex-col items-center justify-center py-16 text-center">
            <Hash className="w-12 h-12 text-deep/20 mx-auto mb-4" />
            <p className="text-muted-foreground text-lg mb-4">{t("loadError")}</p>
            <Button variant="outline" onClick={loadChannels}>{t("retry")}</Button>
          </div>
      ) : channels.length === 0 ? (
          <div className="col-span-full flex flex-col items-center justify-center py-16 text-center">
            <Hash className="w-12 h-12 text-deep/20 mx-auto mb-4" />
            <p className="text-muted-foreground text-lg">
              {search ? t("noChannelsQuery") : t("noChannels")}
            </p>
          </div>
      ) : (
        <>
          {channels.map((ch) => (
            <Link
              prefetch={false}
              key={ch.id}
              href={`/channels/${ch.slug}`}
              // min-w-0: grid items default to min-width:auto, which sizes the
              // track to the longest (even unbreakable) channel name and breaks
              // responsiveness. Clamping the item lets the inner truncate work.
              className="block min-w-0"
            >
              <Card variant="hover" className="h-full">
                <div className="flex items-center gap-3">
                <ChannelAvatar name={ch.name} avatarUrl={ch.avatarUrl} size="md" fallback="hash" />
                <div className="flex-1 min-w-0">
                  <p className="font-medium text-deep truncate" title={ch.name}>{ch.name}</p>
                  <p className="text-xs text-muted-foreground flex items-center gap-1 mt-0.5">
                    <FileText className="w-3 h-3" />
                    {t("postCount", { count: ch.postCount })}
                  </p>
                </div>
              </div>
                <p className="mt-4 line-clamp-2 text-sm leading-relaxed text-muted-foreground">{ch.latestPostPreview || t(ch.postCount > 0 ? "viewChannel" : "noRecentPosts")}</p>
                <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                  <span>{(ch.languages ?? [locale]).map((language) => localeNames[language as Locale] ?? language).join(" · ")}</span>
                  {ch.latestPostAt && <time dateTime={ch.latestPostAt}>{formatBlogDate(ch.latestPostAt, locale, true)}</time>}
                </div>
              </Card>
            </Link>
          ))}
          {cursor && (
            <div className="col-span-full text-center mt-6">
              {moreError && <p role="alert" className="mb-3 text-destructive">{t("loadMoreError")}</p>}
              <Button
                variant="outline"
                onClick={handleLoadMore}
                disabled={loadingMore}
              >
                {loadingMore ? t("loading") : t("loadMore")}
              </Button>
            </div>
          )}
        </>
      )}
      </div>
    </div>
  );
}
