// @vitest-environment jsdom
/**
 * BUG-000114-sJpO9KMY: Remove Data Stream… lists every stream the Sump can
 * forget, log-sump ones too ("self" aside, br-STREAM-000004-sJpO9KMY), and
 * opened from a stream's node it has that stream chosen (FR-000264-sJpO9KMY).
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ShellBridge } from "../../shell/bridge.js";
import type { Stream } from "../api.js";
import { RemoveDialog } from "../RemoveDialog.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
  this.setAttribute("open", "");
};
HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
  this.removeAttribute("open");
};

const STREAMS: Stream[] = [
  { id: "self", kind: "self", label: "This Sump's host" },
  { id: "ssh:ops@lab:22", kind: "ssh", label: "ops@lab" },
  { id: "logsump:http://lab:18080:dh-1", kind: "logsump", label: "logsump:http://lab:18080:dh-1" },
];

/** A bridge whose Sump lists `STREAMS` and records each request. */
function fakeBridge() {
  const asked: { method: string; path: string }[] = [];
  const said: string[] = [];
  const bridge = {
    sump: {
      request: async (message: { method: string; path: string }) => {
        asked.push({ method: message.method, path: message.path });
        if (message.method === "GET") return { ok: true, value: { streams: STREAMS } };
        return { ok: true, value: null };
      },
    },
    status: {
      add: async (text: string) => {
        said.push(text);
        return { ok: true };
      },
    },
  } as unknown as ShellBridge;
  return { bridge, asked, said };
}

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

/** Render the open dialog, `stream` chosen if given, and let the list arrive. */
async function open(bridge: ShellBridge, stream?: string) {
  await act(async () => {
    root.render(<RemoveDialog bridge={bridge} open stream={stream} onClose={() => {}} />);
  });
  await act(async () => {});
}

const select = () => host.querySelector<HTMLSelectElement>("#remove-daemon-select");
const del = () => host.querySelector<HTMLButtonElement>("#dlg-remove-daemon-delete");

describe("BUG-000114-sJpO9KMY: the Remove dialog", () => {
  it("lists SSH and log-sump streams, not self, and chooses none by itself", async () => {
    const { bridge } = fakeBridge();
    await open(bridge);
    const options = [...(select()?.options ?? [])].map((o) => [o.value, o.textContent]);
    expect(options).toEqual([
      ["", "— pick a data stream to remove —"],
      ["ssh:ops@lab:22", "ops@lab"],
      ["logsump:http://lab:18080:dh-1", "logsump:http://lab:18080:dh-1 (log-sump)"],
    ]);
    expect(select()?.value).toBe("");
    expect(del()?.disabled).toBe(true);
  });

  it("opened for a stream, has it chosen; Delete removes it on the Sump", async () => {
    const { bridge, asked, said } = fakeBridge();
    await open(bridge, "logsump:http://lab:18080:dh-1");
    expect(select()?.value).toBe("logsump:http://lab:18080:dh-1");
    expect(del()?.disabled).toBe(false);
    await act(async () => del()?.click());
    expect(asked.slice(-1)[0]).toEqual({
      method: "DELETE",
      path: `/streams/${encodeURIComponent("logsump:http://lab:18080:dh-1")}`,
    });
    expect(said).toEqual([
      "Removed data stream logsump:http://lab:18080:dh-1; its collection stopped",
    ]);
  });

  it("opened for a stream it does not list (self), chooses none", async () => {
    const { bridge } = fakeBridge();
    await open(bridge, "self");
    expect(select()?.value).toBe("");
    expect(del()?.disabled).toBe(true);
  });
});
