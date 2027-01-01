// @vitest-environment jsdom
/**
 * TEST-000350-sJpO9KMY (FR-000350-sJpO9KMY, br-REC-000001-sJpO9KMY as
 * narrowed 2026-12-15): the data-stream picker asks to abandon a recording
 * only when the stream applied is the recording's own, on the recording's
 * Sump; applying another stream is a switch, which never asks nor discards.
 * The picker is rendered inside the Shell's own `AbandonProvider`.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AbandonProvider } from "../../recording/Abandon.js";
import type { RecordingState, ShellBridge, SumpRequester } from "../../shell/bridge.js";
import type { Stream } from "../api.js";
import { StreamsDialog } from "../StreamsDialog.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
  this.setAttribute("open", "");
};
HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
  this.removeAttribute("open");
};

const A: Stream = { id: "ssh:ops@web1:22", kind: "ssh", label: "ops@web1" };
const B: Stream = { id: "ssh:ops@web2:22", kind: "ssh", label: "ops@web2" };

/** A recording in progress on `stream` of Sump `sump`. */
function recordingOn(sump: string, stream: string): RecordingState {
  return {
    status: "recording",
    target: { sump, stream, containers: ["web"], host: false },
    segments: [],
    segmentStart: 1,
  } as unknown as RecordingState;
}

/**
 * The window on Sump `gw` showing stream A; the picker opens on `open` (the
 * last stream submitted). `recording` is what the recording bridge answers.
 */
function setup(open: string, recording: RecordingState | null) {
  const puts: string[] = [];
  const request = vi.fn(async (m: { method: string; path: string; body?: unknown }) => {
    if (m.path === "/streams") return { ok: true as const, value: { streams: [A, B] } };
    if (m.path === "/plugins/ssh/public-key")
      return { ok: true as const, value: { public_key: "ssh-ed25519 AAAA" } };
    if (m.path.endsWith("/targets"))
      return {
        ok: true as const,
        value: {
          containers: [{ id: "1", name: "web", image: "nginx" }],
          services: null,
          followed: { containers: ["web"], services: [] },
        },
      };
    if (m.method === "PUT") puts.push(m.path);
    return { ok: true as const, value: m.body };
  });
  const discard = vi.fn(
    async () => ({ status: "idle", target: null }) as unknown as RecordingState,
  );
  const setActive = vi.fn(async () => {});
  const bridge = {
    sump: { request: request as unknown as SumpRequester, active: async () => ({ id: "gw" }) },
    stream: { active: async () => A.id, setActive },
    picker: { lastStream: async () => open, setLastStream: vi.fn(async () => {}) },
    status: { add: vi.fn() },
    recording: { get: async () => recording, discard },
  } as unknown as ShellBridge;
  return { bridge, puts, discard, setActive };
}

describe("TEST-000350-sJpO9KMY: the data-stream picker asks to abandon only for the recording's own stream", () => {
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

  /** Render the picker in the Shell's abandon question, then press OK. */
  async function apply(bridge: ShellBridge) {
    await act(async () =>
      root.render(
        <AbandonProvider bridge={bridge}>
          <StreamsDialog bridge={bridge} open onClose={() => {}} />
        </AbandonProvider>,
      ),
    );
    await act(async () => {});
    await act(async () => host.querySelector<HTMLButtonElement>("#dlg-ok")?.click());
    await act(async () => {});
  }
  const asking = () =>
    host.querySelector("#dlg-abandon-recording")?.hasAttribute("open") ? host : null;
  const press = async (id: string) =>
    act(async () => host.querySelector<HTMLButtonElement>(`#${id}`)?.click());

  it("TEST-000350-sJpO9KMY: applying another stream asks nothing, discards nothing and applies it", async () => {
    const { bridge, puts, discard, setActive } = setup(B.id, recordingOn("gw", A.id));
    await apply(bridge);
    expect(asking()).toBeNull();
    expect(discard).not.toHaveBeenCalled();
    expect(puts).toEqual([`/streams/${encodeURIComponent(B.id)}/followed`]);
    // What the tab shows does not change (FR-000446-sJpO9KMY).
    expect(setActive).not.toHaveBeenCalled();
  });

  it("TEST-000350-sJpO9KMY: applying the recording's own stream asks; Cancel applies nothing and keeps it", async () => {
    const { bridge, puts, discard } = setup(A.id, recordingOn("gw", A.id));
    await apply(bridge);
    expect(asking()).not.toBeNull();
    expect(host.querySelector("#dlg-abandon-recording")?.textContent).toContain(
      "Editing data source ops@web1 will abandon the recording in progress",
    );
    await press("dlg-abandon-recording-cancel");
    await act(async () => {});
    expect(discard).not.toHaveBeenCalled();
    expect(puts).toEqual([]);
  });

  it("TEST-000350-sJpO9KMY: Abandon recording discards it, then applies the stream", async () => {
    const { bridge, puts, discard } = setup(A.id, recordingOn("gw", A.id));
    await apply(bridge);
    await press("dlg-abandon-recording-confirm");
    await act(async () => {});
    expect(discard).toHaveBeenCalledTimes(1);
    expect(puts).toEqual([`/streams/${encodeURIComponent(A.id)}/followed`]);
  });

  it("TEST-000350-sJpO9KMY: the same stream ID on another Sump, or no recording, asks nothing", async () => {
    for (const recording of [recordingOn("other", A.id), null]) {
      const { bridge, puts, discard } = setup(A.id, recording);
      await apply(bridge);
      expect(asking()).toBeNull();
      expect(discard).not.toHaveBeenCalled();
      expect(puts).toEqual([`/streams/${encodeURIComponent(A.id)}/followed`]);
    }
  });
});
