import { expect, it } from "vitest";
import { getBlogTextLanguage } from "@/lib/blog";

it("includes the original language for machine-translated articles", () => {
  expect(getBlogTextLanguage({ language: "cs", machineTranslatedFrom: "en" })).toBe("cs-x-mtfrom-en");
  expect(getBlogTextLanguage({ language: "cs", machineTranslatedFrom: null })).toBe("cs");
});
