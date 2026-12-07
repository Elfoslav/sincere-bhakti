import { expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("@sentry/nextjs", () => ({ captureException: vi.fn() }));
vi.mock("@/i18n/navigation", () => ({ Link: () => null }));
vi.spyOn(console, "error").mockImplementation(() => {});

import hi from "../../messages/hi.json";
import GlobalError from "@/app/global-error";

it("renders shared translated recovery without the root layout's providers", () => {
  const markup = renderToStaticMarkup(<GlobalError error={new Error("root failed")} reset={vi.fn()} />);
  expect(markup).toContain('<html lang="en">');
  expect(markup).toContain("Something went wrong");
  expect(markup).toContain("Try again");
  expect(markup).not.toContain("root failed");
});

it("recovers in Hindi when a localized route loses its root layout", async () => {
  const originalPath = window.location.pathname;
  window.history.replaceState(null, "", "/hi/blog");
  const view = render(<GlobalError error={new Error("root failed")} reset={vi.fn()} />);
  try {
    await waitFor(() => expect(screen.getByRole("button", { name: hi.ErrorPages.tryAgain })).toBeInTheDocument());
  } finally {
    view.unmount();
    window.history.replaceState(null, "", originalPath);
  }
});
