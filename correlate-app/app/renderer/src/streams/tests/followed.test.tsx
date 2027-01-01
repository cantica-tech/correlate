// @vitest-environment jsdom
/**
 * FR-000336-sJpO9KMY (the app's part), br-FED-000011, br-STREAM-000008: what
 * a stream collected by a sub-Sump follows is changed through its parent's
 * `PUT /children/{id}/followed`, never the stream route the parent refuses
 * for it; an ordinary stream keeps `PUT /streams/{id}/followed`.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ShellBridge, SumpRequester } from "../../shell/bridge.js";
import { type Stream, setFollowed } from "../api.js";
import { StreamsDialog } from "../StreamsDialog.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
  this.setAttribute("open", "");
};
HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
  this.removeAttribute("open");
};

/** The parent: one stream collected via the sub-Sump `ch-1`, what runs on web1, and the PUT echoed. */
function parent(streams: Stream[]) {
  const sent: { method: string; path: string; body?: unknown }[] = [];
  const request = vi.fn(async (m: { method: string; path: string; body?: unknown }) => {
    sent.push(m);
    if (m.path === "/streams") return { ok: true as const, value: { streams } };
    if (m.path === "/plugins/ssh/public-key")
      return { ok: true as const, value: { public_key: "ssh-ed25519 AAAA" } };
    if (m.path.endsWith("/targets"))
      return {
        ok: true as const,
        value: {
          containers: [
            { id: "1", name: "web", image: "nginx" },
            { id: "2", name: "db", image: "postgres" },
          ],
          services: null,
          followed: { containers: ["web"], services: [] },
        },
      };
    return { ok: true as const, value: m.body };
  });
  return { sent, request: request as unknown as SumpRequester };
}

const VIA: Stream = {
  id: "ssh:ops@web1:22",
  kind: "ssh",
  label: "ops@web1",
  secondary: { host: "web1", id: "ch-1", state: "active" },
};

describe("TEST-000336-sJpO9KMY: a sub-Sump's followed set is changed through its parent", () => {
  it("TEST-000336-sJpO9KMY: setFollowed sends a stream with a sub-Sump to PUT /children/{id}/followed", async () => {
    const { sent, request } = parent([]);
    const set = { containers: ["web", "db"], services: [] };
    expect(await setFollowed(request, VIA, set)).toEqual({ ok: true, value: set });
    expect(await setFollowed(request, { id: "ssh:ops@lab:22" }, set)).toEqual({
      ok: true,
      value: set,
    });
    expect(await setFollowed(request, "self", set)).toMatchObject({ ok: true });
    expect(sent.map((m) => [m.method, m.path, m.body])).toEqual([
      ["PUT", "/children/ch-1/followed", set],
      ["PUT", "/streams/ssh%3Aops%40lab%3A22/followed", set],
      ["PUT", "/streams/self/followed", set],
    ]);
  });

  describe("in the data-stream picker", () => {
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

    it("TEST-000336-sJpO9KMY: following a container of a stream with a sub-Sump changes the child's set, and says so", async () => {
      const { sent, request } = parent([VIA]);
      const status = vi.fn();
      const bridge = {
        sump: { request, active: async () => ({ id: "gw" }) },
        stream: { active: async () => VIA.id, setActive: vi.fn(async () => {}) },
        picker: { lastStream: async () => VIA.id, setLastStream: vi.fn(async () => {}) },
        status: { add: status },
      } as unknown as ShellBridge;
      await act(async () =>
        root.render(<StreamsDialog bridge={bridge} mode="edit" onClose={() => {}} />),
      );
      await act(async () => {});
      const db = host.querySelector<HTMLInputElement>('input[value="db"]');
      expect(db?.checked).toBe(false);
      await act(async () => db?.click());
      await act(async () => host.querySelector<HTMLButtonElement>("#dlg-ok")?.click());
      await act(async () => {});
      const puts = sent.filter((m) => m.method === "PUT");
      expect(puts).toEqual([
        expect.objectContaining({
          path: "/children/ch-1/followed",
          body: { containers: ["web", "db"], services: [] },
        }),
      ]);
      expect(status).toHaveBeenCalledWith("Collecting 2 on ops@web1");
    });
  });
});
