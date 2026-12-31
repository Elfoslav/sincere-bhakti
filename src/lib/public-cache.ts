import { revalidateTag, unstable_cache } from "next/cache";

// The app uses dynamic route segments without Cache Components. Cache only
// public, JSON-serializable results, never a session or a rate-limit decision.
const lifetime = { articles: 60, recommendations: 300, directory: 300, categories: 900 };
const tag = "public-discovery";

export function publicQuery<A extends unknown[], R>(
  key: keyof typeof lifetime,
  query: (...args: A) => Promise<R>,
) {
  if (process.env.NODE_ENV !== "production") return query;
  return unstable_cache(query, [tag, key], { tags: [tag], revalidate: lifetime[key] });
}

// A single write can change cards, recommendations, category membership
// and linked article titles in the directory. Expire all before the next read.
export function expirePublicQueries() {
  if (process.env.NODE_ENV === "production") revalidateTag(tag, { expire: 0 });
}
