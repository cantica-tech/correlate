// @vitest-environment jsdom
/**
 * The Streams dialog's Private switch and "Added by" (TEST-000361-sJpO9KMY,
 * br-STREAM-000009-sJpO9KMY), rendered: drawn only when the Sump tells who
 * added its streams; off by default and sent when adding a stream; for a
 * stream, its state, who added it, and disabled with the reason when this
 * user may not change it; a change sent with its own call.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AbandonProvider } from "../../recording/Abandon.js";
import type { ShellBridge, SumpRequester } from "../../shell/bridge.js";
import type { Stream } from "../api.js";
import { StreamsDialog } from "../StreamsDialog.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
  this.setAttribute("open", "");
};
HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
  this.removeAttribute("open");
};

/** A stream this user added, private, which they may change. */
const MINE: Stream = {
  id: "ssh:ops@web1:22",
  kind: "ssh",
  label: "ops@web1",
  created_by: "alice",
  private: true,
  may_change: true,
};
/** A stream another user added, shared, which this user may not change. */
const THEIRS: Stream = {
  id: "ssh:ops@web2:22",
  kind: "ssh",
  label: "ops@web2",
  created_by: "bob",
  private: false,
  may_change: false,
};

/** A bridge whose Sump lists `streams`, the requests it was sent kept. */
function setup(streams: Stream[], last: string | null) {
  const sent: { method: string; path: string; body?: unknown }[] = [];
  const request = vi.fn(async (m: { method: string; path: string; body?: unknown }) => {
    sent.push(m);
    if (m.path === "/streams" && m.method === "GET")
      return { ok: true as const, value: { streams } };
    if (m.path === "/plugins/ssh/public-key")
      return { ok: true as const, value: { public_key: "ssh-ed25519 AAAA" } };
    if (m.path.endsWith("/targets"))
      return {
        ok: true as const,
        value: { containers: [], services: null, followed: { containers: [], services: [] } },
      };
    if (m.path.endsWith("/private")) return { ok: true as const, value: m.body };
    return { ok: true as const, value: m.body };
  });
  const bridge = {
    sump: { request: request as unknown as SumpRequester, active: async () => ({ id: "gw" }) },
    stream: { active: async () => null, setActive: vi.fn(async () => {}) },
    picker: { lastStream: async () => last, setLastStream: vi.fn(async () => {}) },
    status: { add: vi.fn() },
    recording: { get: async () => null, discard: vi.fn() },
  } as unknown as ShellBridge;
  return { bridge, sent };
}

describe("TEST-000361-sJpO9KMY: the Streams dialog's Private switch and Added by, rendered", () => {
  let host: HTMLDivElement;
  let root: Root;
  beforeEach(() => {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  /** Open the dialog in `mode` and let its first requests settle. */
  async function open(bridge: ShellBridge, mode: "new" | "edit") {
    await act(async () =>
      root.render(
        <AbandonProvider bridge={bridge}>
          <StreamsDialog bridge={bridge} mode={mode} onClose={() => {}} />
        </AbandonProvider>,
      ),
    );
    await act(async () => {});
    await act(async () => {});
  }
  const toggle = () => host.querySelector<HTMLInputElement>("#stream-private");
  const addedBy = () => host.querySelector("#stream-added-by")?.textContent ?? null;

  it("shows a stream this user added: Private on, who added it, and changeable", async () => {
    const { bridge, sent } = setup([MINE, THEIRS], MINE.id);
    await open(bridge, "edit");
    expect(toggle()?.checked).toBe(true);
    expect(toggle()?.disabled).toBe(false);
    expect(addedBy()).toBe("Added by alice");
    await act(async () => toggle()?.click());
    expect(sent).toContainEqual(
      expect.objectContaining({
        method: "PUT",
        path: "/streams/ssh%3Aops%40web1%3A22/private",
        body: { private: false },
      }),
    );
    expect(toggle()?.checked).toBe(false);
  });

  it("shows another user's stream as theirs, its switch disabled with the reason", async () => {
    const { bridge, sent } = setup([MINE, THEIRS], THEIRS.id);
    await open(bridge, "edit");
    expect(toggle()?.checked).toBe(false);
    expect(toggle()?.disabled).toBe(true);
    expect(toggle()?.closest("label")?.title).toBe(
      "Only who added it, or the Sump's owner, can change this",
    );
    expect(addedBy()).toBe("Added by bob");
    expect(sent.some((m) => m.path.endsWith("/private"))).toBe(false);
  });

  it("offers Private, off, for a new stream, and sends it when on", async () => {
    const { bridge, sent } = setup([MINE], null);
    await open(bridge, "new");
    expect(toggle()?.checked).toBe(false);
    expect(addedBy()).toBeNull();
    await act(async () => toggle()?.click());
    const target = host.querySelector<HTMLInputElement>("#stream-target");
    await act(async () => {
      if (!target) return;
      // React reads an input's value through its own setter.
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      set?.call(target, "ops@web3");
      target.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => host.querySelector<HTMLButtonElement>("#btn-ps-refresh")?.click());
    expect(sent).toContainEqual(
      expect.objectContaining({
        method: "POST",
        path: "/streams",
        body: { target: "ops@web3", port: 22, private: true },
      }),
    );
  });

  it("draws no switch when the Sump does not tell who added its streams", async () => {
    const { bridge } = setup([{ id: "self", kind: "self", label: "This Sump's host" }], "self");
    await open(bridge, "edit");
    expect(toggle()).toBeNull();
    expect(addedBy()).toBeNull();
    await open(bridge, "new");
    expect(toggle()).toBeNull();
  });
});
