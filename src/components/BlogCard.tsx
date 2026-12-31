"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Link, useRouter } from "@/i18n/navigation";
import { getBlogUrl } from "@/lib/blog-url";
import { estimateReadingMinutes, formatBlogDate, getBlogTextLanguage } from "@/lib/blog";
import { getSettledMediaStatus } from "@/components/ui/loadable-media";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import BlogExcerpt from "@/components/BlogExcerpt";
import CategoryChips from "@/components/CategoryChips";
import BlogPostActions from "@/components/BlogPostActions";
import ChannelAvatar from "@/components/ChannelAvatar";
import GoogleTranslateAttribution from "@/components/GoogleTranslateAttribution";
import type { BlogPost } from "@/types/blog";

export default function BlogCard({ post, currentUserId, manageableChannelIds, onDelete, onEdit, variant = "default", featured = false }: {
  post: BlogPost;
  variant?: "default" | "editorial" | "list" | "compact";
  featured?: boolean;
  currentUserId?: string;
  manageableChannelIds?: string[];
  onDelete?: (id: string) => void;
  onEdit?: (postId: string) => void;
}) {
  const locale = useLocale();
  const router = useRouter();
  const t = useTranslations("BlogPage");
  const postT = useTranslations("PostCard");
  const list = variant === "list";
  const date = formatBlogDate(post.publishedAt ?? post.createdAt, locale, true);
  const isScheduled = post.publishedAt ? new Date(post.publishedAt) > new Date() : false;
  const readingMinutes = post.readingMinutes ?? estimateReadingMinutes(post.contentHtml);
  const [failedCover, setFailedCover] = useState<string | null>(null);
  const cover = post.coverUrl && post.coverUrl !== failedCover ? post.coverUrl : null;
  const Title = list ? "h2" : "h3";
  const textLanguage = getBlogTextLanguage(post);

  if (variant === "compact") return (
    <article className="article-recommendation">
      <Link prefetch={false} href={getBlogUrl(post.shortId, post.slug)} className="article-recommendation-link">
        {/* eslint-disable-next-line @next/next/no-img-element -- compact author-supplied covers can use external storage domains */}
        {cover && <img src={cover} alt="" loading="lazy" onError={() => setFailedCover(cover)} className="article-recommendation-cover" />}
        <div className="min-w-0 flex-1">
          <h3 className="font-heading article-recommendation-title line-clamp-2" lang={textLanguage}>{post.title}</h3>
          <p className="article-recommendation-meta">{post.channel.name}</p>
          <time className="article-recommendation-meta" dateTime={post.publishedAt ?? post.createdAt}>{date}</time>
        </div>
      </Link>
      {post.machineTranslatedFrom && <GoogleTranslateAttribution />}
    </article>
  );

  return (
    <Card data-has-cover={Boolean(cover)} data-featured={featured} variant={variant === "default" ? "default" : "editorial"} className={cn(list ? "article-row" : variant === "editorial" ? "flex h-full flex-col pb-6" : undefined)}>
      {cover && (
        <Link prefetch={false} href={getBlogUrl(post.shortId, post.slug)} aria-label={post.title} className={list ? "article-row-media media-zoom" : "media-zoom mb-5 block overflow-hidden rounded-lg"}>
          {/* eslint-disable-next-line @next/next/no-img-element -- user-provided covers may be hosted outside the image optimizer allowlist */}
          <img src={cover} alt="" loading="lazy" className={list ? "" : "aspect-[8/5] w-full object-cover"}
            onError={() => setFailedCover(cover)}
            ref={(image) => { if (image && getSettledMediaStatus(image) === "error") setFailedCover(cover); }} />
        </Link>
      )}
      <div className={list ? "article-row-copy" : undefined}>
        {list && <CategoryChips categories={post.categories} onSelect={(category) => router.push(`/blog/category/${category.slug}`)} className="article-row-categories" />}
        <div className="flex items-start justify-between gap-3">
          <Link prefetch={false} href={getBlogUrl(post.shortId, post.slug)} className="min-w-0 flex-1 text-foreground underline-offset-4 transition-colors hover:text-primary hover:underline">
            <Title lang={textLanguage} className={list ? cn("font-heading article-row-title", featured ? "line-clamp-3" : "line-clamp-2") : featured ? "font-heading text-3xl leading-tight line-clamp-3 sm:text-4xl" : "font-heading text-xl leading-tight line-clamp-2 sm:text-2xl"}>{post.title}</Title>
          </Link>
          <BlogPostActions post={post} currentUserId={currentUserId} manageableChannelIds={manageableChannelIds} onDelete={onDelete} onEdit={onEdit} />
        </div>
        <BlogExcerpt post={post} lang={textLanguage} plain={list} className={list ? "article-row-excerpt" : "mt-3 text-sm leading-relaxed text-muted-foreground"} clampClassName={list ? "line-clamp-3" : "line-clamp-2"} />
        {post.machineTranslatedFrom && <GoogleTranslateAttribution />}
        <div className={list ? "article-row-byline" : "mt-3 flex flex-col gap-1"}>
          <Link prefetch={false} href={`/blog/channel/${post.channel.slug}`} className={cn("truncate hover:text-primary", list ? "article-row-author" : "text-sm text-muted-foreground")}>
            {list && <ChannelAvatar name={post.channel.name} avatarUrl={post.channel.avatarUrl} size="xs" ariaHidden />}
            <span className="truncate">{t("byAuthor", { author: post.channel.name })}</span>
          </Link>
          <div className={list ? "article-row-meta" : "flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground"}>
            <time dateTime={post.publishedAt ?? post.createdAt}>{date}</time>
            {readingMinutes > 0 && <><span aria-hidden="true">·</span><span>{t("readingTime", { minutes: readingMinutes })}</span></>}
            {(!post.isPublic || isScheduled) && <span className="article-status rounded-full bg-secondary px-2 py-0.5 text-xs font-medium text-primary">{t(!post.isPublic ? "private" : "scheduled")}</span>}
          </div>
        </div>
        {list && <Link prefetch={false} href={getBlogUrl(post.shortId, post.slug)} className="mt-3 inline-flex min-h-11 items-center text-sm font-medium text-primary underline-offset-4 hover:underline">{postT("readArticle")}<span className="sr-only">: {post.title}</span><span aria-hidden="true" className="ml-2">→</span></Link>}
        {!list && <CategoryChips categories={post.categories} onSelect={(category) => router.push(`/blog/category/${category.slug}`)} className="mt-2" />}
      </div>
    </Card>
  );
}
