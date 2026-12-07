import { describe, expect, it } from "vitest";
import { isPrismaUniqueConstraintOn } from "@/lib/prisma-errors";

describe("isPrismaUniqueConstraintOn", () => {
  it("reads quoted and unquoted column names from the PostgreSQL adapter", () => {
    const conflict = { code: "P2002", meta: {
      driverAdapterError: { cause: { constraint: { fields: ['"translationGroupId"', "language"] } } },
    } };
    expect(isPrismaUniqueConstraintOn(conflict, "translationGroupId")).toBe(true);
    expect(isPrismaUniqueConstraintOn(conflict, "language")).toBe(true);
    expect(isPrismaUniqueConstraintOn(conflict, "shortId")).toBe(false);
  });

  it("reads legacy Prisma metadata and ignores unrelated failures", () => {
    const field = "shortId";
    expect(isPrismaUniqueConstraintOn({ code: "P2002", meta: { target: [field] } }, field)).toBe(true);
    expect(isPrismaUniqueConstraintOn({ code: "P2002", meta: { target: "BlogPost_shortId_key" } }, field)).toBe(true);
    expect(isPrismaUniqueConstraintOn({ code: "P2003", meta: { target: [field] } }, field)).toBe(false);
    expect(isPrismaUniqueConstraintOn(null, field)).toBe(false);
  });
});
