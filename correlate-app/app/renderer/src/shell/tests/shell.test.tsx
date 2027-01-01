// @vitest-environment jsdom
/**
 * The window's tab switching, the Shell rendered on a fake bridge
 * (REQ-000078 and REQ-000079-sJpO9KMY): only the shown tab's view polls, so
 * nothing more goes to the previous tab's Sump after a switch; and a switch
 * turns capture mode off, saying so.
 *
 * Two projects, A and B, each with its own Sump: the fake bridge answers as
 * the window's Sump does, and every request is tagged with the Sump the
 * window was on when it was made.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CHARTS_EVERY_MS } from "../../charts/ChartBlock.js";
import type { ShellBridge, SidebarTarget, TabView, WorkspaceView } from "../bridge.js";
import { Shell } from "../Shell.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const tab = (project: string): TabView => ({
  key: `p:${project}`,
  kind: "project",
  label: project,
  title: project,
  project,
  path: null,
  stream: null,
});
const panel = (project: string) => ({
  id: project,
  name: project,
  dirty: false,
  metrics: [],
  sumps: [
    {
      id: `sump-${project}`,
      label: `Sump ${project}`,
      state: "active" as const,
      selected: true,
      live: "active",
      problem: null,
      recording: false,
      stale: false,
      streams: [],
      events: [],
    },
  ],
});

/** What the fake main process holds, and what was asked of it. */
interface Fake {
  bridge: ShellBridge;
  /** Each request to a Sump: its path, and the window's Sump then. */
  asked: { sump: string | null; path: string }[];
  said: string[];
  /** With files: each request the shown file answered, captures asked, paths added. */
  fileAsked: string[];
  captured: unknown[];
  added: string[][];
  /** Run a sidebar action, as the tree's menus do through the main process. */
  run: (name: string, target?: SidebarTarget) => void;
}

/** The capture the fake main process writes, and its range. */
const CAPTURED = "/projects/A/capture-2026-12-16-09-55-00.recording";
const CAPTURED_FROM = Date.parse("2026-12-16T09:55:00Z");
const CAPTURED_TO = Date.parse("2026-12-16T09:57:00Z");

/**
 * A bridge on a window with tabs A (active) and B. A namespace's method the
 * test does not give answers nothing (or, for `on…`, subscribes to nothing).
 */
function fakeBridge(options: { withFiles?: boolean; streams?: object[] } = {}): Fake {
  const asked: Fake["asked"] = [];
  const said: string[] = [];
  const fileAsked: string[] = [];
  const captured: unknown[] = [];
  const added: string[][] = [];
  let run: Fake["run"] = () => {};
  let windowSump: string | null = null;
  let view: WorkspaceView = {
    mode: "writable",
    why: null,
    projects: [
      { id: "A", name: "A" },
      { id: "B", name: "B" },
    ],
    panels: [panel("A"), panel("B")],
    selected: "A",
    orphans: [],
    tabs: [tab("A"), tab("B")],
    activeTab: "p:A",
    windowSump: null,
  };
  const listeners = new Set<(v: WorkspaceView) => void>();
  const loose = <T extends object>(given: T): T =>
    new Proxy(given, {
      get: (target, key) => {
        if (key in target) return target[key as keyof T];
        if (typeof key === "string" && key.startsWith("on")) return () => () => {};
        return async () => undefined;
      },
    });
  const stream = {
    id: "self",
    kind: "self",
    label: "This Sump's host",
    followed: { containers: ["web"], services: [] },
  };
  const bridge = {
    menu: loose({}),
    theme: loose({ get: async () => "system" }),
    sidebar: loose({
      get: async () => ({ dock: "left", lastDock: "left", width: 240, collapsed: true }),
      onRun: (listener: Fake["run"]) => {
        run = listener;
        return () => {};
      },
    }),
    status: loose({
      add: async (text: string) => {
        said.push(text);
        return { ok: true };
      },
      history: async () => [],
      visible: async () => true,
    }),
    sump: loose({
      active: async () => (windowSump ? { id: windowSump, name: windowSump, kind: "local" } : null),
      switchTo: async ({ id }: { id: string }) => {
        windowSump = id;
        return { ok: true };
      },
      list: async () => [],
      states: async () => [],
      request: async (message: { path: string }) => {
        asked.push({ sump: windowSump, path: message.path });
        if (message.path === "/streams")
          return { ok: true, value: { streams: [stream, ...(options.streams ?? [])] } };
        if (message.path === "/records/buckets") return { ok: true, value: { values: [1, 2] } };
        if (message.path === "/records/range") return { ok: true, value: { from: null, to: null } };
        // The log panels: no rows.
        if (message.path === "/records/logs") return { ok: true, value: { rows: [], total: 0 } };
        if (message.path === "/records/logs/at") return { ok: true, value: { index: null } };
        return { ok: false, error: { kind: "network", message: "not in this test" } };
      },
    }),
    stream: loose({ active: async () => "self", setActive: async () => ({ ok: true }) }),
    store: loose({
      get: async () => view,
      onChanged: (listener: (v: WorkspaceView) => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      onShown: () => () => {},
      activateTab: async (key: string) => {
        view = { ...view, activeTab: key };
        for (const listener of listeners) listener(view);
        return { ok: true, view };
      },
      tracks: async () => ({ file: null, kept: false, tracks: {} }),
      // A capture joins the project, which shows it (br-EXPORT-000003-sJpO9KMY).
      addPaths: async (paths: string[]) => {
        added.push(paths);
        return {
          ok: true,
          refused: [],
          warnings: [],
          open: {
            files: [
              { path: CAPTURED, label: "capture.recording", from: CAPTURED_FROM, to: CAPTURED_TO },
            ],
            active: CAPTURED,
          },
        };
      },
    }),
  } as unknown as ShellBridge;
  if (options.withFiles) {
    Object.assign(bridge, {
      // The shown file's answers, the main process reading it: 42 % everywhere.
      analysis: {
        list: async () => ({ files: [], active: null }),
        close: async () => ({ ok: true }),
        request: async (message: { path: string }) => {
          fileAsked.push(message.path);
          if (message.path === "/streams")
            return {
              ok: true,
              value: {
                streams: [
                  {
                    id: "file",
                    kind: "file",
                    label: "capture.recording",
                    followed: { containers: ["web"], services: [] },
                  },
                ],
              },
            };
          if (message.path === "/records/buckets") return { ok: true, value: { values: [42, 42] } };
          if (message.path === "/records/range")
            return { ok: true, value: { from: CAPTURED_FROM, to: CAPTURED_TO } };
          if (message.path === "/records/logs") return { ok: true, value: { rows: [], total: 0 } };
          if (message.path === "/records/logs/at") return { ok: true, value: { index: null } };
          return { ok: false, error: { kind: "network", message: "not in this test" } };
        },
      },
      exports: {
        capture: async (request: unknown) => {
          captured.push(request);
          return { ok: true, file: CAPTURED, empty: false };
        },
        saveSnapshot: async () => ({ ok: false, cancelled: true }),
      },
    });
  }
  return { bridge, asked, said, fileAsked, captured, added, run: (n, t) => run(n, t) };
}

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse("2026-12-16T10:00:00Z") });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
});

/** Let the bridge's answers and the renders they make settle, `ms` later. */
const settle = (ms = 0) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
/** The shown tab's view, once its Sump is the window's. */
const chartsShown = () => host.querySelectorAll("#chart-block").length;
/** Activate a tab from its strip. */
const activate = async (label: string) => {
  const tabs = [...host.querySelectorAll<HTMLElement>('[role="tab"]')];
  const target = tabs.find((t) => t.querySelector(".tab-label")?.textContent === label);
  await act(async () => {
    target?.click();
  });
  await settle();
};

describe("TEST-000293-sJpO9KMY: only the active tab polls", () => {
  it("after a switch, no request goes to the previous tab's view, and one view reads every 5 s", async () => {
    const fake = fakeBridge();
    await act(async () => root.render(<Shell bridge={fake.bridge} />));
    await settle();
    expect(chartsShown()).toBe(1);
    expect(fake.asked.some((a) => a.sump === "sump-A" && a.path === "/records/buckets")).toBe(true);

    await activate("B");
    expect(chartsShown()).toBe(1);
    fake.asked.length = 0;
    await settle(3 * CHARTS_EVERY_MS);
    // Nothing to A's Sump: its view is gone, and the window is on B's.
    expect(fake.asked.filter((a) => a.sump !== "sump-B")).toEqual([]);
    // One view polling: three reads of the data's range in 15 s, not six.
    expect(fake.asked.filter((a) => a.path === "/records/range")).toHaveLength(3);
  });
});

describe("TEST-000298-sJpO9KMY: a tab switch turns capture mode off", () => {
  it("disarms capture mode armed in the previous tab, and says so", async () => {
    const fake = fakeBridge();
    await act(async () => root.render(<Shell bridge={fake.bridge} />));
    await settle();
    // Armed from the time menu of a strip.
    const strip = host.querySelector<HTMLCanvasElement>("#charts canvas.strip");
    await act(async () => {
      strip?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 540 }));
    });
    const capture = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
      (b) => b.textContent?.includes("Capture metrics"),
    );
    expect(capture).toBeDefined();
    await act(async () => {
      capture?.click();
    });
    expect(document.body.classList.contains("sample-armed")).toBe(true);
    expect(host.textContent).toContain("capture mode");

    await activate("B");
    expect(fake.said).toContain("Capture mode is off: another tab is shown.");
    expect(document.body.classList.contains("sample-armed")).toBe(false);
    expect(host.textContent).not.toContain("capture mode");
  });

  it("says nothing when capture mode was not armed", async () => {
    const fake = fakeBridge();
    await act(async () => root.render(<Shell bridge={fake.bridge} />));
    await settle();
    await activate("B");
    expect(fake.said).not.toContain("Capture mode is off: another tab is shown.");
  });
});

describe("TEST-000353-sJpO9KMY: a capture is shown, and the shown file's snapshot asks no Sump", () => {
  it("a Shift drag captures the live view's range, which joins the project and is shown; a snapshot then reads the file alone", async () => {
    HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
      this.setAttribute("open", "");
    };
    HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
      this.removeAttribute("open");
    };
    const fake = fakeBridge({ withFiles: true });
    await act(async () => root.render(<Shell bridge={fake.bridge} />));
    await settle();
    expect(host.querySelector("#btn-back-to-live")).toBeNull();
    const strip = () => host.querySelector<HTMLCanvasElement>("#charts canvas.strip");
    const press = (type: string, x: number, shiftKey = false) =>
      act(async () => {
        strip()?.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX: x, shiftKey }));
      });
    await press("mousedown", 240, true);
    await press("mouseup", 440, true);
    await settle();
    expect(fake.captured).toHaveLength(1);
    expect(fake.captured[0]).toMatchObject({ view: "live", stream: "self", containers: ["web"] });
    expect(fake.added).toEqual([[CAPTURED]]);
    expect(fake.said).toContain(`metrics saved: ${CAPTURED}`);
    // The capture is shown in the analysis view.
    await settle();
    expect(host.querySelector("#btn-back-to-live")).not.toBeNull();

    // Its snapshot: read from the file, nothing asked of the Sump.
    fake.asked.length = 0;
    fake.fileAsked.length = 0;
    await press("contextmenu", 540);
    const take = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((b) =>
      b.textContent?.includes("Take snapshot"),
    );
    expect(take).toBeDefined();
    await act(async () => {
      take?.click();
    });
    await settle();
    await act(async () => {
      document.querySelector<HTMLButtonElement>("#snap-view-json")?.click();
    });
    const snap = JSON.parse(document.querySelector("#snapshot-json")?.textContent || "null");
    expect(snap?.slices[0].services.find((s: { name: string }) => s.name === "web")?.cpu).toBe(42);
    expect(fake.fileAsked).toContain("/records/buckets");
    expect(fake.asked).toEqual([]);
  });
});

describe("BUG-000114-sJpO9KMY: Remove Data Stream… on a stream's node", () => {
  it("opens the dialog with that stream chosen; the pill's opens it with none", async () => {
    const lab = { id: "ssh:ops@lab:22", kind: "ssh", label: "ops@lab" };
    const relay = { id: "logsump:http://lab:18080:dh-1", kind: "logsump", label: "relay" };
    const fake = fakeBridge({ streams: [lab, relay] });
    await act(async () => {
      root.render(<Shell bridge={fake.bridge} />);
    });
    await settle();
    const select = () => document.querySelector<HTMLSelectElement>("#remove-daemon-select");
    const del = () => document.querySelector<HTMLButtonElement>("#dlg-remove-daemon-delete");

    await act(async () => fake.run("remove-data-stream", { sump: "sump-A", stream: relay.id }));
    await settle();
    expect(document.querySelector("#dlg-remove-daemon")?.hasAttribute("open")).toBe(true);
    expect(select()?.value).toBe(relay.id);
    expect(del()?.disabled).toBe(false);

    await act(async () =>
      document.querySelector<HTMLButtonElement>("#dlg-remove-daemon-close")?.click(),
    );
    await settle();
    await act(async () => fake.run("remove-data-stream"));
    await settle();
    expect(select()?.value).toBe("");
    expect(del()?.disabled).toBe(true);
  });
});

describe("TEST-000444-sJpO9KMY: a container's row acts in the window showing the live view (FR-000439)", () => {
  const lab = {
    id: "ssh:ops@lab:22",
    kind: "ssh",
    label: "ops@lab",
    followed: { containers: ["web", "db"], services: ["jobs"] },
  };
  /** The shell, and each request that changes something, with its Sump. */
  const shell = async (source: object = lab, recording?: object) => {
    const fake = fakeBridge({ streams: [source] });
    if (recording)
      fake.bridge.recording = {
        onChanged: () => () => {},
        ...recording,
      } as unknown as ShellBridge["recording"];
    const changes: { sump?: string; method?: string; path: string; body?: unknown }[] = [];
    const request = fake.bridge.sump.request;
    fake.bridge.sump.request = (async (m: (typeof changes)[number]) => {
      if (m.method === "PUT") {
        changes.push({ sump: m.sump, method: m.method, path: m.path, body: m.body });
        return { ok: true, value: m.body };
      }
      return request(m as Parameters<typeof request>[0]);
    }) as typeof request;
    await act(async () => {
      root.render(<Shell bridge={fake.bridge} />);
    });
    await settle();
    return { fake, changes };
  };

  it("Stop Collecting sends the set without it to the row's Sump, and leaves the view where it is", async () => {
    const { fake, changes } = await shell();
    const switched = vi.spyOn(fake.bridge.sump, "switchTo");
    await act(async () =>
      fake.run("stop-collecting", { sump: "sump-B", stream: lab.id, container: "db" }),
    );
    await settle();
    expect(changes).toEqual([
      {
        sump: "sump-B",
        method: "PUT",
        path: `/streams/${encodeURIComponent(lab.id)}/followed`,
        body: { containers: ["web"], services: ["jobs"] },
      },
    ]);
    expect(switched).not.toHaveBeenCalled();
    expect(fake.said).toContain("Stopped collecting db; its records stay");
  });

  it("Stop Collecting goes through the parent for a host with a sub-Sump, a service by its own name", async () => {
    const { fake, changes } = await shell({ ...lab, secondary: { id: "ch-1", host: "lab" } });
    await act(async () =>
      fake.run("stop-collecting", { sump: "sump-A", stream: lab.id, service: "jobs" }),
    );
    await settle();
    expect(changes.map((c) => [c.path, c.body])).toEqual([
      ["/children/ch-1/followed", { containers: ["web", "db"], services: [] }],
    ]);
  });

  it("Stop Collecting asks before abandoning a recording of that host, and Cancel changes nothing", async () => {
    const discard = vi.fn(async () => ({ ok: true }));
    const { fake, changes } = await shell(lab, {
      get: async () => ({
        status: "recording",
        target: { sump: "sump-A", stream: lab.id, containers: ["web", "db"] },
        segments: [],
      }),
      discard,
    });
    await act(async () =>
      fake.run("stop-collecting", { sump: "sump-A", stream: lab.id, container: "db" }),
    );
    await settle();
    const dialog = document.querySelector("#dlg-abandon-recording");
    expect(dialog?.textContent).toContain("Stopping the collection of db");
    await act(async () =>
      document.querySelector<HTMLButtonElement>("#dlg-abandon-recording-cancel")?.click(),
    );
    await settle();
    expect(changes).toEqual([]);
    expect(discard).not.toHaveBeenCalled();
  });

  it("New Event on This… opens the form with that container ticked", async () => {
    const { fake } = await shell({ ...lab, id: "self" });
    await act(async () =>
      fake.run("create-event", { sump: "sump-A", stream: "self", container: "web" }),
    );
    await settle();
    const form = document.querySelector("#dlg-event-form");
    expect(form?.hasAttribute("open")).toBe(true);
    const ticked = [...(form?.querySelectorAll<HTMLInputElement>("input:checked") ?? [])].filter(
      (i) => i.type === "checkbox",
    );
    expect(ticked.map((i) => i.closest("label")?.textContent?.trim())).toEqual([
      expect.stringContaining("web"),
    ]);
  });
});

describe("FEAT-000102-sJpO9KMY: updates and a Sump being upgraded", () => {
  it("pauses the window's views while its Sump is upgraded, with who and to what, and goes on after", async () => {
    const fake = fakeBridge();
    let tell: (u: Record<string, unknown>) => void = () => {};
    const b = fake.bridge as unknown as Record<string, unknown>;
    Object.assign(fake.bridge.sump, {
      active: async () => ({ id: "sump-A", name: "Payments Sump", kind: "remote" }),
    });
    b.upgrades = {
      get: async () => ({ "sump-A": { to: "0.1.10", by: "alice", since: "2026-12-16T10:00:00Z" } }),
      onChanged: (listener: typeof tell) => {
        tell = listener;
        return () => {};
      },
    };
    await act(async () => root.render(<Shell bridge={fake.bridge} />));
    await settle();
    expect(host.querySelector("#sump-paused")?.textContent).toBe(
      "Paused: Payments Sump is being upgraded to 0.1.10 by alice. The views go on when it answers again, nothing missed.",
    );
    await act(async () => tell({}));
    expect(host.querySelector("#sump-paused")).toBeNull();
  });

  it("offers a newer release in the status bar; Download and Open asks the main process only when clicked", async () => {
    const fake = fakeBridge();
    const release = {
      version: "0.1.10",
      notes: "Fixes.",
      page: "p",
      installer: { name: "x", url: "u", size: 2_000_000, sha256: "s" },
    };
    const download = vi.fn(async () => ({
      status: "downloading",
      appVersion: "0.1.9",
      release,
      received: 0,
      total: 1,
    }));
    (fake.bridge as unknown as Record<string, unknown>).update = {
      state: async () => ({ status: "available", appVersion: "0.1.9", release }),
      check: vi.fn(async () => ({ status: "available", appVersion: "0.1.9", release })),
      download,
      open: vi.fn(),
      onChanged: () => () => {},
    };
    await act(async () => root.render(<Shell bridge={fake.bridge} />));
    await settle();
    const link = host.querySelector<HTMLButtonElement>("#status-bar-update");
    expect(link?.textContent).toBe("Update to 0.1.10");
    expect(document.querySelector("#dlg-update")?.hasAttribute("open")).toBe(false);
    await act(async () => link?.click());
    expect(document.querySelector("#dlg-update")?.hasAttribute("open")).toBe(true);
    expect(document.querySelector("#update-available")?.textContent).toBe(
      "correlate-app 0.1.10 is available; this is 0.1.9.",
    );
    expect(document.querySelector("#update-notes")?.textContent).toBe("Fixes.");
    expect(download).not.toHaveBeenCalled();
    await act(async () => document.querySelector<HTMLButtonElement>("#update-download")?.click());
    expect(download).toHaveBeenCalledTimes(1);
  });
});
