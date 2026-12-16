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
import type { ShellBridge, TabView, WorkspaceView } from "../bridge.js";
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
}

/**
 * A bridge on a window with tabs A (active) and B. A namespace's method the
 * test does not give answers nothing (or, for `on…`, subscribes to nothing).
 */
function fakeBridge(): Fake {
  const asked: Fake["asked"] = [];
  const said: string[] = [];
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
        if (message.path === "/streams") return { ok: true, value: { streams: [stream] } };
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
    }),
  } as unknown as ShellBridge;
  return { bridge, asked, said };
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
