import { prisma } from "@/lib/prisma";

const memStore = new Map<string, { count: number; resetAt: number }>();

export const RATE_LIMITS = {
  // Analytics ingestion: 120 events per 60s per IP
  writeAnalytics: { limit: 120, windowMs: 60_000 },
  // Public aggregate counts: 120 requests per 60s per IP
  readAnalytics: { limit: 120, windowMs: 60_000 },
  // Registration: 20 attempts per hour per IP
  register: { limit: 20, windowMs: 3_600_000 },
  // Login: 15 attempts per 15 minutes per IP
  login: { limit: 15, windowMs: 900_000 },
  // Post creation: 30 per hour per user
  createPost: { limit: 30, windowMs: 3_600_000 },
  // Post update: 60 per hour per user
  updatePost: { limit: 60, windowMs: 3_600_000 },
  // Post deletion: 40 per hour per user
  deletePost: { limit: 40, windowMs: 3_600_000 },
  // Blog creation: 20 per hour per user
  createBlog: { limit: 20, windowMs: 3_600_000 },
  // Blog translation draft: 20 per hour per user
  createBlogTranslation: { limit: 20, windowMs: 3_600_000 },
  // Blog update: 30 per hour per user
  updateBlog: { limit: 30, windowMs: 3_600_000 },
  // Blog deletion: 30 per hour per user
  deleteBlog: { limit: 30, windowMs: 3_600_000 },
  // File upload (and cleanup): 60 per hour per user (production only)
  upload: { limit: 60, windowMs: 3_600_000 },
  // Presigned upload URL generation: 40 per hour per user
  uploadUrl: { limit: 40, windowMs: 3_600_000 },
  // Profile update: 20 per hour per user
  updateProfile: { limit: 20, windowMs: 3_600_000 },
  // Read posts: 120 requests per 60s per IP (2 req/s average)
  readPosts: { limit: 120, windowMs: 60_000 },
  // Read privacy policy pages: 120 requests per 60s per IP
  readPrivacy: { limit: 120, windowMs: 60_000 },
  // Read post Open Graph images: 240 requests per 60s per IP
  readPostOgImage: { limit: 240, windowMs: 60_000 },
  // Read channel by slug: 60 requests per 60s per IP
  readChannel: { limit: 60, windowMs: 60_000 },
  // Read channel Open Graph images: 240 requests per 60s per IP
  readChannelOgImage: { limit: 240, windowMs: 60_000 },
  // Search channels: 30 requests per 60s per IP
  searchChannels: { limit: 30, windowMs: 60_000 },
  // Channel creation: 20 per hour per user
  createChannel: { limit: 20, windowMs: 3_600_000 },
  // Channel rename: 20 per hour per user
  updateChannel: { limit: 20, windowMs: 3_600_000 },
  // Read channel members/settings: 60 requests per 60s per user
  readChannelMembers: { limit: 60, windowMs: 60_000 },
  // Channel member management: 30 requests per hour per user
  updateChannelMembers: { limit: 30, windowMs: 3_600_000 },
  // Read single post by id: 120 requests per 60s per IP
  readPostDetail: { limit: 120, windowMs: 60_000 },
  // Read blog feed: 120 requests per 60s per IP (2 req/s average)
  readBlogs: { limit: 120, windowMs: 60_000 },
  // Read single blog post by id: 120 requests per 60s per IP
  readBlogDetail: { limit: 120, windowMs: 60_000 },
  // Read blog Open Graph images: 240 requests per 60s per IP
  readBlogOgImage: { limit: 240, windowMs: 60_000 },
  // Read user profile: 60 requests per 60s per IP
  readProfile: { limit: 60, windowMs: 60_000 },
  // Password change: 5 per hour per user
  changePassword: { limit: 5, windowMs: 3_600_000 },
  // Read active identity: 120 requests per 60s per user
  readIdentity: { limit: 120, windowMs: 60_000 },
  // Switch active identity: 60 requests per hour per user
  updateIdentity: { limit: 60, windowMs: 3_600_000 },
  // Email verification: 10 attempts per 15 minutes per IP
  verifyEmail: { limit: 10, windowMs: 900_000 },
  // Forgot password: 3 attempts per 15 minutes per IP
  forgotPassword: { limit: 3, windowMs: 900_000 },
  // Reset password: 10 attempts per 15 minutes per IP
  resetPassword: { limit: 10, windowMs: 900_000 },
  // Resend verification: 3 attempts per 15 minutes per user
  resendVerification: { limit: 3, windowMs: 900_000 },
  // Link preview fetch: 120 requests per 60s per IP. Responses are edge-cached
  // by URL, so this only guards origin cold-misses (a feed of linked posts
  // fires one request per unique URL, all otherwise served from the CDN).
  readLinkPreview: { limit: 120, windowMs: 60_000 },
  // Link preview image proxy: 240 requests per 60s per IP. Each card can fetch
  // up to two images (og:image + favicon); edge caching serves repeat URLs, so
  // this only bounds cold-miss upstream fetches.
  readLinkPreviewImage: { limit: 240, windowMs: 60_000 },
  // Category search for the picker combobox: 30 requests per 60s per IP
  searchCategories: { limit: 30, windowMs: 60_000 },
  // Category creation: 20 per hour per user
  createCategory: { limit: 20, windowMs: 3_600_000 },
  // Album creation: 20 per hour per user
  createAlbum: { limit: 20, windowMs: 3_600_000 },
  // Album update: 30 per hour per user
  updateAlbum: { limit: 30, windowMs: 3_600_000 },
  // Album deletion: 30 per hour per user
  deleteAlbum: { limit: 30, windowMs: 3_600_000 },
  // Read albums: 120 requests per 60s per IP (2 req/s average)
  readAlbums: { limit: 120, windowMs: 60_000 },
  // Read single album by id: 120 requests per 60s per IP
  readAlbumDetail: { limit: 120, windowMs: 60_000 },
  // Read album Open Graph images: 240 requests per 60s per IP
  readAlbumOgImage: { limit: 240, windowMs: 60_000 },
} as const;

// Rate-limit key prefixes — shared across API routes and SSR pages so every
// caller uses the same string.  These double as the `route` value in the
// rate_limited warning log.
export const RATE_LIMIT_PREFIX = {
  writeAnalytics: "write-analytics",
  readAnalytics: "read-analytics",
  register: "register",
  login: "login",
  readPosts: "read-posts",
  readPrivacy: "read-privacy",
  readPostOgImage: "read-post-og-image",
  createPost: "create-post",
  updatePost: "update-post",
  deletePost: "delete-post",
  createBlog: "create-blog",
  createBlogTranslation: "create-blog-translation",
  updateBlog: "update-blog",
  deleteBlog: "delete-blog",
  upload: "upload",
  uploadUrl: "upload-url",
  updateProfile: "update-profile",
  readChannel: "read-channel",
  readChannelOgImage: "read-channel-og-image",
  searchChannels: "search-channels",
  createChannel: "create-channel",
  updateChannel: "update-channel",
  readChannelMembers: "read-channel-members",
  updateChannelMembers: "update-channel-members",
  readPostDetail: "read-post-detail",
  readBlogs: "read-blogs",
  readBlogDetail: "read-blog-detail",
  readBlogOgImage: "read-blog-og-image",
  readProfile: "read-profile",
  changePassword: "change-password",
  readIdentity: "read-identity",
  updateIdentity: "update-identity",
  verifyEmail: "verify-email",
  forgotPassword: "forgot-password",
  resetPassword: "reset-password",
  resendVerification: "resend-verification",
  readLinkPreview: "read-link-preview",
  readLinkPreviewImage: "read-link-preview-image",
  searchCategories: "search-categories",
  createCategory: "create-category",
  createAlbum: "create-album",
  updateAlbum: "update-album",
  deleteAlbum: "delete-album",
  readAlbums: "read-albums",
  readAlbumDetail: "read-album-detail",
  readAlbumOgImage: "read-album-og-image",
} as const;

const CLEANUP_INTERVAL = 60_000;
let lastCleanup = Date.now();

function memCleanup() {
  const now = Date.now();
  if (now - lastCleanup < CLEANUP_INTERVAL) return;
  lastCleanup = now;
  for (const [key, entry] of memStore) {
    if (now > entry.resetAt) memStore.delete(key);
  }
}

function memRateLimit(
  key: string,
  limit: number,
  windowMs: number,
): { allowed: boolean; remaining: number; resetIn: number } {
  memCleanup();
  const now = Date.now();
  const entry = memStore.get(key);

  if (!entry || now > entry.resetAt) {
    memStore.set(key, { count: 1, resetAt: now + windowMs });
    return { allowed: true, remaining: limit - 1, resetIn: windowMs };
  }

  if (entry.count >= limit) {
    return { allowed: false, remaining: 0, resetIn: entry.resetAt - now };
  }
  entry.count++;

  return { allowed: true, remaining: limit - entry.count, resetIn: entry.resetAt - now };
}

// Fraction of DB rate-limit writes that trigger an expired-row sweep. ~1%
// keeps the table bounded (at 120 req/min that's a sweep every ~min per
// instance) without adding a query to most requests.
export const RATE_LIMIT_REAP_PROBABILITY = 0.01;

// Delete expired RateLimit rows. Exported for direct testing. Fire-and-forget
// from the hot path (errors swallowed so cleanup never breaks a request).
export function reapExpiredRateLimits(now: Date = new Date()): Promise<unknown> {
  return prisma.rateLimit.deleteMany({ where: { expiresAt: { lt: now } } }).catch(() => undefined);
}

function maybeReapExpiredRateLimits(now: Date): void {
  if (Math.random() < RATE_LIMIT_REAP_PROBABILITY) {
    void reapExpiredRateLimits(now);
  }
}

async function dbRateLimit(
  key: string,
  limit: number,
  windowMs: number,
): Promise<{ allowed: boolean; remaining: number; resetIn: number }> {
  const now = new Date();
  const expiresAt = new Date(now.getTime() + windowMs);

  // Single atomic upsert instead of a read-then-write transaction: rate
  // limiting runs on every request, so this halves the DB round trips per
  // request. An expired window resets the counter; otherwise it increments.
  // Once the limit is exceeded, the WHERE clause prevents further writes
  // (the row is read-only until the window expires), keeping hot keys from
  // repeatedly locking and rewriting the same row under abusive traffic.
  const rows = await prisma.$queryRaw<{ count: number; expiresAt: Date }[]>`
    INSERT INTO "RateLimit" ("key", "count", "expiresAt")
    VALUES (${key}, 1, ${expiresAt})
    ON CONFLICT ("key") DO UPDATE SET
      "count" = CASE WHEN "RateLimit"."expiresAt" <= ${now} THEN 1 ELSE "RateLimit"."count" + 1 END,
      "expiresAt" = CASE WHEN "RateLimit"."expiresAt" <= ${now} THEN ${expiresAt} ELSE "RateLimit"."expiresAt" END
    WHERE "RateLimit"."expiresAt" <= ${now} OR "RateLimit"."count" < ${limit}
    RETURNING "count", "expiresAt"
  `;

  // No cron sweeps this table, and a spoofable IP header can mint unbounded
  // distinct keys, so a small fraction of writes opportunistically delete
  // expired rows to bound growth. Fire-and-forget: never blocks or fails the
  // hot path.
  maybeReapExpiredRateLimits(now);

  const row = rows[0];

  // No row returned: the WHERE clause filtered the update out, meaning the
  // key exists, its window hasn't expired, and it is already at the limit —
  // denied. (resetIn is unknown without reading the row; windowMs is a safe
  // upper bound and no caller consumes it.)
  if (!row) {
    return { allowed: false, remaining: 0, resetIn: windowMs };
  }

  const allowed = row.count <= limit;
  return {
    allowed,
    remaining: Math.max(0, limit - row.count),
    resetIn: row.expiresAt.getTime() - now.getTime(),
  };
}

export async function rateLimit(
  key: string,
  limit: number,
  windowMs: number,
): Promise<{ allowed: boolean; remaining: number; resetIn: number }> {
  if (process.env.NODE_ENV === "production" && process.env.DATABASE_URL) {
    return dbRateLimit(key, limit, windowMs);
  }

  return memRateLimit(key, limit, windowMs);
}

export function rateLimitKey(prefix: string, identifier: string): string {
  return `${prefix}:${identifier}`;
}

/**
 * Extract the client IP from a Headers object (from a NextRequest or
 * next/headers()). Falls back to "unknown" when the header is absent.
 */
export function getClientIp(headers: Headers): string {
  return headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
}

/**
 * Check whether the caller identified by `identifier` (typically an IP or
 * user ID) is allowed through the rate limit configured by `prefix` +
 * `RATE_LIMITS[key]`.  Logs a warning on rejection.  Returns `true` when
 * the request is within the limit, `false` when it should be blocked.
 */
export async function checkRateLimit(
  prefix: string,
  identifier: string,
  limit: number,
  windowMs: number,
): Promise<boolean> {
  const { allowed } = await rateLimit(rateLimitKey(prefix, identifier), limit, windowMs);
  if (!allowed) {
    console.warn("rate_limited", { route: prefix, identifier });
  }
  return allowed;
}
