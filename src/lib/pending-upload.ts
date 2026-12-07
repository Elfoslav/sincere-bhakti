import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { extractKey } from "@/lib/services/upload";

/**
 * Remove PendingUpload records for freshly-linked media URLs. Called after a
 * media is created or updated by callers that validate ownership separately.
 */
export async function deletePendingUploads(urls: string[]): Promise<void> {
  const storageDomain = process.env.R2_PUBLIC_URL;
  if (!storageDomain) return;
  const keys = urls
    .map((u) => extractKey(u, storageDomain))
    .filter((k): k is string => k !== null);
  if (keys.length > 0) {
    await prisma.pendingUpload.deleteMany({ where: { key: { in: keys } } });
  }
}

/** Save and discard compete for the same ownership record. A save calls this
 * in the article transaction so failure rolls the claim back with the write. */
export async function consumePendingUploadKeys(
  db: Pick<Prisma.TransactionClient, "$queryRaw">,
  keys: string[],
  userId: string,
): Promise<string[]> {
  if (keys.length === 0) return [];
  const claimed = await db.$queryRaw<{ key: string }[]>`
    DELETE FROM "PendingUpload"
    WHERE "userId" = ${userId}
      AND "key" IN (${Prisma.join(keys)})
      AND "expiresAt" > (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')
    RETURNING "key"
  `;
  return claimed.map(({ key }) => key);
}
