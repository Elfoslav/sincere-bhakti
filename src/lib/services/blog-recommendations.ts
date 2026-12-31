import type { BlogPostResponse } from "@/lib/services/blog";
import { recommendedArticles } from "@/lib/services/public-articles";
import { LATEST_BLOG_POSTS_LIMIT } from "@/lib/blog";
import type { BlogRecommendations } from "@/types/blog";

/** Independent, bounded public queries: one unavailable group never hides the article. */
export async function getBlogRecommendations(
  post: Pick<BlogPostResponse, "id" | "channel">,
  language: string,
): Promise<BlogRecommendations> {
  const shared = { excludePostId: post.id };
  const [channel, others] = await Promise.allSettled([
    recommendedArticles(language, LATEST_BLOG_POSTS_LIMIT, { ...shared, channelId: post.channel.id }),
    recommendedArticles(language, LATEST_BLOG_POSTS_LIMIT, { ...shared, excludeChannelId: post.channel.id }),
  ]);
  return {
    channelPosts: channel.status === "fulfilled" ? channel.value.posts : [],
    otherPosts: others.status === "fulfilled" ? others.value.posts : [],
  };
}
