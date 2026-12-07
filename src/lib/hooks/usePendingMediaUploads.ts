import { useCallback, useEffect, useRef } from "react";
import { cleanupUploadedMedia, uploadMediaFiles, type UploadItem } from "@/lib/client-upload";
import { UPLOAD_CLAIM_TTL_MS } from "@/lib/validation";
import type { MediaInput } from "@/lib/services/post";

/** Retain completed uploads for retries; only discard uploads not linked by a successful save. */
export function usePendingMediaUploads() {
  const cache = useRef(new Map<File, { media: MediaInput; scope: string; committed: boolean; startedAt: number }>());
  const lifecycle = useRef({ active: true });
  useEffect(() => {
    const current = { active: true };
    lifecycle.current = current;
    const uploads = cache.current;
    return () => {
      current.active = false;
      void cleanupUploadedMedia([...uploads.values()].filter(item => !item.committed).map(item => item.media.url));
      uploads.clear();
    };
  }, []);

  const upload = useCallback(async (id: string, items: UploadItem[], channelId?: string, folder?: string) => {
    const current = lifecycle.current;
    const scope = JSON.stringify([id, channelId, folder]);
    const startedAt = Date.now();
    // Leave time for compression and the save request before the claim expires.
    const missing = items.filter(({ file }) => {
      const previous = cache.current.get(file);
      return previous?.scope !== scope || (!previous.committed && startedAt - previous.startedAt >= UPLOAD_CLAIM_TTL_MS / 2);
    });
    if (missing.length) {
      const result = await uploadMediaFiles(id, missing, channelId, folder);
      if (result.error || !current.active) {
        await cleanupUploadedMedia(result.media.map(item => item.url));
        return { media: [], error: result.error ?? "upload_failed" };
      }
      const replaced: string[] = [];
      missing.forEach(({ file }, index) => {
        const previous = cache.current.get(file);
        if (previous && !previous.committed) replaced.push(previous.media.url);
        cache.current.set(file, { media: result.media[index], scope, committed: false, startedAt });
      });
      if (replaced.length) void cleanupUploadedMedia(replaced);
    }
    return { media: items.map(item => cache.current.get(item.file)!.media), error: null };
  }, []);

  const commit = useCallback((urls: string[]) => {
    const used = new Set(urls);
    cache.current.forEach(item => { if (used.has(item.media.url)) item.committed = true; });
  }, []);
  return { upload, commit };
}
