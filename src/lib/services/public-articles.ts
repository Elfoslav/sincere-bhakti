import { publicQuery } from "@/lib/public-cache";
import { getBlogPosts, type GetBlogPostsParams } from "@/lib/services/blog";
import type { BlogPost } from "@/types/blog";
import { FEED_DEFAULT_LIMIT } from "@/lib/validation";

type Filters = Pick<GetBlogPostsParams, "channelId" | "category" | "excludeChannelId" | "excludePostId">;

async function publicArticles(language: string, limit: number, filters: Filters) {
  const result = await getBlogPosts({ ...filters, scope: "public", language, requestLanguage: language, limit });
  return JSON.parse(JSON.stringify(result)) as { posts: BlogPost[]; hasMore: boolean };
}

const latest = publicQuery("articles", publicArticles);
export const recommendedArticles = publicQuery("recommendations", publicArticles);

export async function initialArticles(language: string, filters: Filters = {}, limit = FEED_DEFAULT_LIMIT) {
  try {
    // Avoid introducing arbitrary search strings or cursor values as cache keys.
    if (filters.category || filters.channelId) return await publicArticles(language, limit, filters);
    return await latest(language, limit, {});
  } catch {
    // The existing feed hook retries via the API if SSR is unavailable.
    return undefined;
  }
}
