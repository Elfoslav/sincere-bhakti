import { expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }));
vi.mock("@/i18n/navigation", () => ({ Link: () => null }));
vi.spyOn(console, "error").mockImplementation(() => {});

import BlogEditor from "@/components/BlogEditor";

// ProseMirror's scroll helpers require layout methods that jsdom omits.
Object.defineProperty(Range.prototype, "getClientRects", { configurable: true, value: () => [] });
Object.defineProperty(Range.prototype, "getBoundingClientRect", { configurable: true, value: () => new DOMRect() });

it("inserts the selected files as separate image blocks and reopens the saved document", async () => {
  const first = { url: "https://media.example/blog/article/first.png", width: 800, height: 400 };
  const second = { url: "https://media.example/blog/article/second.png", width: 640, height: 320 };
  const onUploadImages = vi.fn().mockResolvedValue([first, second]);
  const onChange = vi.fn();
  const { container, unmount } = render(
    <BlogEditor initialContent="Article text" onUploadImages={onUploadImages} onChange={onChange} />,
  );

  const button = await screen.findByRole("button", { name: "insertArticleImages" });
  const input = container.querySelector<HTMLInputElement>('input[type="file"]')!;
  const openPicker = vi.spyOn(input, "click");
  fireEvent.click(button);
  expect(openPicker).toHaveBeenCalledOnce();
  expect(input.multiple).toBe(true);

  const files = [new File(["first"], "first.png", { type: "image/png" }), new File(["second"], "second.png", { type: "image/png" })];
  fireEvent.change(input, { target: { files } });

  await waitFor(() => expect(onChange).toHaveBeenCalled());
  expect(onUploadImages).toHaveBeenCalledWith(files);
  const saved = onChange.mock.lastCall![0];
  expect(saved.contentHtml).toContain(`src="${first.url}"`);
  expect(saved.contentHtml).toContain("Article text");
  unmount();

  const reopened = render(<BlogEditor initialContent={saved.contentJson} onChange={() => {}} />);
  await waitFor(() => {
    const images = Array.from(reopened.container.querySelectorAll(".tiptap > img"));
    expect(images.map((image) => image.getAttribute("src"))).toEqual([first.url, second.url]);
    expect(images[0]).toHaveAttribute("width", "800");
  });
});
