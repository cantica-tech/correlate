// @vitest-environment jsdom
/**
 * TEST-000439-sJpO9KMY (FR-000434-sJpO9KMY): Copy says "Copied to clipboard" once the
 * key is there, "Could not copy" when it is not, then "Copy" again.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { COPY_SAID_MS, CopyButton } from "../CopyButton.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  vi.useFakeTimers();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
});

const clipboard = (value: unknown) =>
  Object.defineProperty(navigator, "clipboard", { value, configurable: true });
const shown = async () => {
  await act(async () => root.render(<CopyButton text="ssh-ed25519 AAAA" />));
  const button = host.querySelector("button") as HTMLButtonElement;
  expect(button.textContent).toBe("Copy");
  await act(async () => button.click());
  return button;
};

describe("TEST-000439-sJpO9KMY: Copy says what became of the copy", () => {
  it("says it is copied, then offers Copy again", async () => {
    const writeText = vi.fn(async () => {});
    clipboard({ writeText });
    const button = await shown();
    expect(writeText).toHaveBeenCalledWith("ssh-ed25519 AAAA");
    expect(button.textContent).toBe("Copied to clipboard");
    await act(async () => vi.advanceTimersByTime(COPY_SAID_MS));
    expect(button.textContent).toBe("Copy");
  });

  it("does not say so when the clipboard is refused or missing", async () => {
    clipboard({ writeText: async () => Promise.reject(new Error("denied")) });
    expect((await shown()).textContent).toBe("Could not copy");
    await act(async () => vi.advanceTimersByTime(COPY_SAID_MS));
    clipboard(undefined);
    expect((await shown()).textContent).toBe("Could not copy");
  });
});
