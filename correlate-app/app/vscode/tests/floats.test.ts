/**
 * TEST-000423-sJpO9KMY (FR-000422-sJpO9KMY): a page's dialog opens in a
 * window of its own, which asks the app as the page's window and gets its
 * own replies, closes with its page, and tells the page when the user closed
 * it.
 */
import { describe, expect, it, vi } from "vitest";
import { CALLS_EACH, FLOAT_CALLS, type FloatEvents, Floats } from "../src/floats.js";
import { Surface } from "../src/surface.js";

function setup() {
  const toBackend = vi.fn();
  const owner = new Surface("main", toBackend, vi.fn());
  const ownerPost = vi.fn();
  owner.opened(ownerPost);
  owner.ready(7);
  const windows: {
    calls: number;
    events: FloatEvents;
    size?: { width: number; height: number };
    post: ReturnType<typeof vi.fn>;
    close: ReturnType<typeof vi.fn>;
    title?: string;
  }[] = [];
  const floats = new Floats((calls, events, size) => {
    const w = {
      calls,
      events,
      size,
      post: vi.fn(),
      close: vi.fn(),
      title: undefined as string | undefined,
    };
    windows.push(w);
    return {
      post: w.post,
      reveal: vi.fn(),
      setTitle: (t) => {
        w.title = t;
      },
      close: w.close,
    };
  }, toBackend);
  return { floats, owner, ownerPost, toBackend, windows };
}

describe("TEST-000423-sJpO9KMY: floating dialogs in the extension", () => {
  it("opens a window for a page's dialog and gives it the dialog once its page is ready", () => {
    const { floats, owner, windows } = setup();
    expect(
      floats.fromOwner(owner, {
        t: "float",
        session: "a",
        name: "PreferencesDialog",
        props: { open: true },
      }),
    ).toBe(true);
    expect(windows).toHaveLength(1);
    expect(windows[0].calls).toBe(FLOAT_CALLS + CALLS_EACH);
    windows[0].events.message({ t: "floating" });
    expect(windows[0].post).toHaveBeenCalledWith({
      t: "dialog",
      name: "PreferencesDialog",
      props: { open: true },
    });
    floats.fromOwner(owner, {
      t: "float",
      session: "a",
      name: "PreferencesDialog",
      props: { open: true, x: 1 },
    });
    expect(windows).toHaveLength(1);
    expect(windows[0].post).toHaveBeenLastCalledWith({
      t: "dialog",
      name: "PreferencesDialog",
      props: { open: true, x: 1 },
    });
    windows[0].events.message({ t: "title", title: "Settings" });
    expect(windows[0].title).toBe("Settings");
  });

  it("asks the app as the page's window; its replies are its own, the window's events shared", () => {
    const { floats, owner, toBackend, windows } = setup();
    floats.fromOwner(owner, { t: "float", session: "a", name: "D", props: {} });
    const call = windows[0].calls + 1;
    const invoke = { t: "invoke" as const, call, channel: "store:get", args: [] };
    windows[0].events.message(invoke);
    expect(toBackend).toHaveBeenCalledWith({ t: "page", id: 7, message: invoke });
    const reply = { t: "reply" as const, call, ok: true, value: 1 };
    expect(floats.toFloats(7, reply)).toBe(true);
    expect(windows[0].post).toHaveBeenCalledWith(reply);
    expect(floats.toFloats(7, { t: "reply", call: 3, ok: true })).toBe(false);
    const news = { t: "send" as const, channel: "status:changed", value: 1 };
    expect(floats.toFloats(7, news)).toBe(false);
    expect(windows[0].post).toHaveBeenCalledWith(news);
    floats.toFloats(7, { t: "send", channel: "sidebar:run", value: "preferences" });
    expect(windows[0].post).not.toHaveBeenCalledWith(
      expect.objectContaining({ channel: "sidebar:run" }),
    );
  });

  it("TEST-000431-sJpO9KMY: opens the window at the size the page gives", () => {
    const { floats, owner, windows } = setup();
    const size = { width: 640, height: 480 };
    floats.fromOwner(owner, { t: "float", session: "a", name: "D", props: {}, size });
    floats.fromOwner(owner, { t: "float", session: "b", name: "D", props: {} });
    expect(windows.map((w) => w.size)).toEqual([size, undefined]);
  });

  it("relays calls between the dialog and its page", () => {
    const { floats, owner, ownerPost, windows } = setup();
    floats.fromOwner(owner, { t: "float", session: "a", name: "D", props: {} });
    const message = { k: "call" as const, call: 1, target: { path: ["onClose"] }, args: [] };
    windows[0].events.message({ t: "relay", message });
    expect(ownerPost).toHaveBeenCalledWith({ t: "relay", session: "a", message });
    floats.fromOwner(owner, { t: "relay", session: "a", message });
    expect(windows[0].post).toHaveBeenCalledWith({ t: "relay", message });
  });

  it("tells the page when the user closed the window, and not when the page closed it", () => {
    const { floats, owner, ownerPost, windows } = setup();
    floats.fromOwner(owner, { t: "float", session: "a", name: "D", props: {} });
    windows[0].events.closed();
    expect(ownerPost).toHaveBeenCalledWith({ t: "dismissed", session: "a" });
    floats.fromOwner(owner, { t: "float", session: "b", name: "D", props: {} });
    floats.fromOwner(owner, { t: "unfloat", session: "b" });
    expect(windows[1].close).toHaveBeenCalledOnce();
    windows[1].events.closed();
    expect(ownerPost).not.toHaveBeenCalledWith({ t: "dismissed", session: "b" });
  });

  it("closes a page's dialogs with it, and tells the page to forget a dialog page loaded again", () => {
    const { floats, owner, ownerPost, windows } = setup();
    floats.fromOwner(owner, { t: "float", session: "a", name: "D", props: {} });
    windows[0].events.message({ t: "floating" });
    windows[0].events.message({ t: "floating" });
    expect(ownerPost).toHaveBeenCalledWith({ t: "reset", session: "a" });
    floats.closeOwned(owner);
    expect(windows[0].close).toHaveBeenCalledOnce();
  });
});
