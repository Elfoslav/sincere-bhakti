import { afterEach, expect, it, vi } from "vitest";
vi.mock("next/cache", () => ({ unstable_cache: vi.fn(fn => fn), revalidateTag: vi.fn() }));
import { revalidateTag, unstable_cache } from "next/cache";
import { expirePublicQueries, publicQuery } from "@/lib/public-cache";

afterEach(() => vi.unstubAllEnvs());

it("expires all public discovery entries immediately on mutation", () => {
  vi.stubEnv("NODE_ENV", "production");
  const query = async () => [];
  for (const key of ["articles", "recommendations", "directory", "categories"] as const) {
    publicQuery(key, query);
    expect(unstable_cache).toHaveBeenCalledWith(query, ["public-discovery", key], {
      tags: ["public-discovery"], revalidate: expect.any(Number),
    });
  }
  expirePublicQueries();
  expect(revalidateTag).toHaveBeenCalledWith("public-discovery", { expire: 0 });
});
