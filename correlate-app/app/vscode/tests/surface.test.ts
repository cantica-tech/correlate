/**
 * TEST-000416-sJpO9KMY (FR-000415-sJpO9KMY): a window's messages wait for
 * whichever side is not there yet, and only the page's own tasks bring it
 * forward.
 */
import { describe, expect, it, vi } from "vitest";
import type { Invoke, Send } from "../src/protocol.js";
import { Surface } from "../src/surface.js";

const invoke = (call: number): Invoke => ({ t: "invoke", call, channel: "store:get", args: [] });
const send = (channel: string, value: unknown): Send => ({ t: "send", channel, value });

function surface(view: "main" | "sidebar" = "main") {
  const toBackend = vi.fn();
  const reveal = vi.fn();
  return { s: new Surface(view, toBackend, reveal), toBackend, reveal, post: vi.fn() };
}

describe("TEST-000416-sJpO9KMY: a window between its page and the app", () => {
  it("keeps the page's requests until the app has the window", () => {
    const { s, toBackend, post } = surface();
    s.opened(post);
    s.fromPage(invoke(1));
    expect(toBackend).not.toHaveBeenCalled();
    s.ready(7);
    expect(toBackend).toHaveBeenCalledWith({ t: "page", id: 7, message: invoke(1) });
  });

  it("keeps a task until the page listens, and opens the page for it", () => {
    const { s, reveal, post } = surface();
    s.toPage(send("sidebar:run", "preferences"));
    expect(reveal).toHaveBeenCalledOnce();
    s.opened(post);
    s.fromPage({ t: "listening", channel: "sidebar:run" });
    expect(post.mock.calls).toEqual([[send("sidebar:run", "preferences")]]);
  });

  it("never opens the editor tab for what only follows a selection, or for news", () => {
    const { s, reveal, post } = surface();
    s.toPage(send("sidebar:run", "use-selected-sump"));
    s.toPage(send("store:changed", {}));
    s.opened(post);
    s.fromPage({ t: "listening", channel: "sidebar:run" });
    expect(reveal).not.toHaveBeenCalled();
    expect(post).not.toHaveBeenCalled();
  });

  it("asks the side bar only what is the side bar's", () => {
    const main = surface("main");
    const side = surface("sidebar");
    for (const { s } of [main, side]) s.toPage(send("sidebar:ask", "new-project"));
    expect(main.reveal).not.toHaveBeenCalled();
    expect(side.reveal).toHaveBeenCalledOnce();
  });

  it("forgets everything of an app that stopped", () => {
    const { s, toBackend, post } = surface();
    s.opened(post);
    s.fromPage(invoke(1));
    s.stopped();
    s.ready(2);
    expect(toBackend).not.toHaveBeenCalled();
  });
});
