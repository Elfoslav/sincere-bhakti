import type { Locale } from "@/i18n/routing";
import type { PostChannel } from "@/types/post";
import type { CategoryRef } from "@/types/category";

export interface BlogPost {
  id: string;
  shortId: string;
  slug: string | null;
  title: string;
  excerpt: string | null;
  content: string | null;
  contentHtml: string | null;
  readingMinutes?: number | null;
  coverUrl: string | null;
  isPublic: boolean;
  language: string;
  machineTranslatedFrom?: string | null;
  publishedAt: string | null;
  createdAt: string;
  updatedAt: string;
  channel: PostChannel;
  categories: CategoryRef[];
}

export interface BlogRecommendations<T = BlogPost> {
  channelPosts: T[];
  otherPosts: T[];
}

export interface BlogTranslationLink {
  language: Locale;
  shortId: string;
  slug: string | null;
}

export interface BlogTranslationResponse {
  post: BlogPost;
  sourceLanguage: string | null;
  translation?: BlogTranslationResult;
}

export interface BlogDraftTranslation {
  title: string;
  excerpt: string;
  content: string;
}

export type BlogTranslationResult =
  | { status: "translated"; draft: BlogDraftTranslation; sourceLanguage: string }
  | { status: "unavailable" | "failed" };

export type OpenBlogTranslation = (draft: BlogPost, translation?: BlogTranslationResult) => void;
