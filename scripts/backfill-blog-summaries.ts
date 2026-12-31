import "dotenv/config";
import { prisma } from "../src/lib/prisma";
import { blogSummary } from "../src/lib/blog-summary";

// Keep the editor's optimistic concurrency timestamp intact. A concurrent
// save computes its own summary and must never be overwritten by this job.
async function backfill() {
  let cursor: string | undefined;
  for (;;) {
    const rows = await prisma.blogPost.findMany({
      where: { readingMinutes: null },
      select: { id: true, content: true, contentHtml: true, updatedAt: true },
      orderBy: { id: "asc" },
      take: 50,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    if (!rows.length) break;
    for (const { id, updatedAt, content, contentHtml } of rows) {
      await prisma.blogPost.updateMany({
        where: { id, updatedAt, readingMinutes: null },
        data: { ...blogSummary(content, contentHtml), updatedAt },
      });
      cursor = id;
    }
  }
}

backfill().finally(() => prisma.$disconnect());
