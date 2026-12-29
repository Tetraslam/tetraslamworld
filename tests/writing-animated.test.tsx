// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WritingBlockView } from "@/components/writing/prose";

const gif = JSON.stringify({
  type: "image",
  src: "https://example.com/a.gif",
  poster: "https://example.com/a-poster.png",
  alt: "a cat",
  animated: true,
});

function motion(reduce: boolean) {
  vi.stubGlobal(
    "matchMedia",
    vi.fn().mockImplementation((q: string) => ({
      matches: reduce && q.includes("reduce"),
      media: q,
      addEventListener() {},
      removeEventListener() {},
    })),
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("animated writing images", () => {
  it("autoplay the gif by default", async () => {
    motion(false);
    await act(async () => {
      render(<WritingBlockView raw={gif} />);
    });
    expect(screen.getByRole("img").getAttribute("src")).toContain("a.gif");
    expect(screen.getByRole("button").textContent).toBe("pause animation");
  });

  it("start on the poster when the reader prefers reduced motion", async () => {
    motion(true);
    await act(async () => {
      render(<WritingBlockView raw={gif} />);
    });
    const img = screen.getByRole("img");
    expect(img.getAttribute("src")).toContain("a-poster.png");
    fireEvent.click(screen.getByRole("button", { name: "play animation" }));
    expect(screen.getByRole("img").getAttribute("src")).toContain("a.gif");
  });
});
