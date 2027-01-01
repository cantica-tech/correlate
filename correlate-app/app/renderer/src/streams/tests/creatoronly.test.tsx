// @vitest-environment jsdom
/**
 * The Streams dialog without Private (TEST-000372-sJpO9KMY,
 * REQ-000120-sJpO9KMY): a data source is seen only by who added it, so the
 * dialog draws no Private switch and no "Added by", and adding a stream
 * sends no `private` flag. Edit opens on the stream a stream node's menu
 * names (TEST-000375-sJpO9KMY).
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AbandonProvider } from "../../recording/Abandon.js";
import type { ShellBridge, SumpRequester } from "../../shell/bridge.js";
import { streamRows } from "../active.js";
import { addStream, type Stream } from "../api.js";
import { LOG_SUMP_USE, NEW_LOGSUMP, StreamsDialog } from "../StreamsDialog.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
  this.setAttribute("open", "");
};
HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
  this.removeAttribute("open");
};

/** A stream this user added. */
const MINE: Stream = {
  id: "ssh:ops@web1:22",
  kind: "ssh",
  label: "ops@web1",
  created_by: "alice",
  may_change: true,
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

describe("TEST-000441-sJpO9KMY: the log-sump form says what it connects to and its steps", () => {
  it("only once New, from a log-sump… is chosen", async () => {
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    const { bridge } = setup([MINE], null);
    await act(async () =>
      root.render(
        <AbandonProvider bridge={bridge}>
          <StreamsDialog bridge={bridge} mode="new" onClose={() => {}} />
        </AbandonProvider>,
      ),
    );
    expect(host.querySelector("#logsump-use")).toBeNull();
    const select = host.querySelector("#stream-select") as HTMLSelectElement;
    await act(async () => {
      select.value = NEW_LOGSUMP;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(host.querySelector("#logsump-use")?.textContent).toBe(LOG_SUMP_USE);
    expect(host.querySelectorAll("#logsump-steps li")).toHaveLength(3);
    act(() => root.unmount());
    host.remove();
  });
});

describe("TEST-000372-sJpO9KMY: no Private switch, a stream being its creator's", () => {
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
  async function open(bridge: ShellBridge, mode: "new" | "edit", stream?: string) {
    await act(async () =>
      root.render(
        <AbandonProvider bridge={bridge}>
          <StreamsDialog bridge={bridge} mode={mode} stream={stream} onClose={() => {}} />
        </AbandonProvider>,
      ),
    );
    await act(async () => {});
    await act(async () => {});
  }

  it("draws neither Private nor Added by, editing or adding", async () => {
    const { bridge } = setup([MINE], MINE.id);
    await open(bridge, "edit");
    expect(host.querySelector("#stream-private")).toBeNull();
    expect(host.querySelector("#stream-added-by")).toBeNull();
    await open(bridge, "new");
    expect(host.querySelector("#stream-private")).toBeNull();
  });

  it("opens Edit on the stream it is given, not the last one used", async () => {
    const other: Stream = { ...MINE, id: "ssh:ops@web2:22", label: "ops@web2" };
    const { bridge } = setup([MINE, other], MINE.id);
    await open(bridge, "edit", other.id);
    expect(host.querySelector<HTMLSelectElement>("#stream-select")?.value).toBe(other.id);
  });

  it("sends no private flag when adding a stream", async () => {
    const sent: unknown[] = [];
    const request = (async (m: unknown) => {
      sent.push(m);
      return { ok: true, value: MINE };
    }) as unknown as SumpRequester;
    await addStream(request, "ops@lab", 22);
    expect(sent).toEqual([
      expect.objectContaining({
        method: "POST",
        path: "/streams",
        body: { target: "ops@lab", port: 22 },
      }),
    ]);
  });

  it("says no Private or Added by row in Current Status", () => {
    const names = streamRows(MINE).map(([name]) => name);
    expect(names).not.toContain("Private");
    expect(names).not.toContain("Added by");
  });
});
