// @vitest-environment jsdom
/**
 * BUG-000122-sJpO9KMY: with the sidebar in its own window (or VS Code's side
 * bar), the main window has no copy of it, which answered the File menu's
 * project entries a second time, unseen; and the first start's Add Log Sump…
 * is asked of the window that shows it.
 */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { IS_MAC } from "../../menubar/MenuBar.js";
import type { ShellBridge } from "../bridge.js";
import { Shell } from "../Shell.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
  this.setAttribute("open", "");
};
HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
  this.removeAttribute("open");
};

let end = () => {};
afterEach(() => end());

/** A namespace whose methods, unless given, answer nothing. */
const loose = (given: object = {}) =>
  new Proxy(given as Record<string | symbol, unknown>, {
    get: (target, key) =>
      key in target
        ? target[key]
        : typeof key === "string" && key.startsWith("on")
          ? () => () => {}
          : async () => undefined,
  });

/** What a test changes: the sidebar's own window, the store's view and its `save`. */
interface Given {
  alone?: boolean;
  view?: object;
  save?: (id: string) => Promise<{ ok: boolean }>;
}

/** The main window with the sidebar at `dock`, on a first start; or the sidebar's own. */
async function shown(dock: "left" | "detached", given: Given = {}) {
  const action = vi.fn(async () => ({ ok: true }));
  const onAsk = vi.fn(() => () => {});
  const view = {
    mode: "writable",
    why: null,
    projects: [],
    panels: [],
    selected: null,
    orphans: [],
    tabs: [],
    activeTab: null,
    windowSump: null,
    ...given.view,
  };
  const bridge = {
    sidebar: loose({
      get: async () => ({ dock, lastDock: "left", width: 240, collapsed: false }),
      action,
      onAsk,
    }),
    store: loose({ get: async () => view, ...(given.save ? { save: given.save } : {}) }),
    preferences: loose({
      docker: async () => ({ refused: false, ask: true }),
      setDocker: async () => ({ ok: true, refused: true, ask: false, noSump: true }),
    }),
    status: loose({ history: async () => [], visible: async () => true }),
    sump: loose({
      request: async () => ({ ok: false, error: { kind: "refused", message: "no Sump" } }),
      active: async () => null,
      states: async () => [],
      list: async () => [],
    }),
    analysis: loose({ list: async () => ({ files: [], active: null }) }),
    theme: loose({ get: async () => "system" }),
    menu: loose(),
  } as unknown as ShellBridge;
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  end = () => {
    act(() => root.unmount());
    host.remove();
  };
  await act(async () => root.render(<Shell bridge={bridge} detached={given.alone} />));
  return { host, action, onAsk };
}

/**
 * The first drawing of the whole window costs seconds on a busy computer, the
 * next ones little: paid here, so that no test's own limit has to hold it.
 */
beforeAll(async () => {
  await shown("left");
  end();
  end = () => {};
}, 60_000);

describe("BUG-000122-sJpO9KMY: the main window with the sidebar elsewhere", () => {
  it("has the sidebar, which answers the File menu, when it is docked", async () => {
    const docked = await shown("left");
    expect(docked.host.querySelector("#action-bar")).not.toBeNull();
    expect(docked.onAsk).toHaveBeenCalled();
  });

  it("has no sidebar, and nothing answering the File menu, when it is detached", async () => {
    const detached = await shown("detached");
    expect(detached.host.querySelector("#main-content")).not.toBeNull();
    expect(detached.host.querySelector("#action-bar")).toBeNull();
    expect(detached.onAsk).not.toHaveBeenCalled();
  });

  it("asks the sidebar's window for the first start's Log Sump", async () => {
    const { host, action } = await shown("detached");
    const never = [...host.querySelectorAll<HTMLButtonElement>("#dlg-docker-question button")].find(
      (b) => /never/i.test(b.textContent ?? ""),
    );
    await act(async () => never?.click());
    expect(action).toHaveBeenCalledWith("ask-first-sump");
  });
});

describe("BUG-000124-sJpO9KMY: Save Project's shortcut with the sidebar in its own window", () => {
  /** The sidebar's own window, with one project selected; its store's `save`. */
  async function sidebarAlone() {
    const save = vi.fn(async (_id: string) => ({ ok: true }));
    const { host } = await shown("detached", {
      alone: true,
      view: {
        panels: [{ id: "p1", name: "Shop", dirty: true, sumps: [], metrics: [] }],
        selected: "p1",
      },
      save,
    });
    return { host, save };
  }
  /** Press a key with this platform's modifier; whether it was handled. */
  const press = async (key: string) => {
    const event = new KeyboardEvent("keydown", {
      key,
      [IS_MAC ? "metaKey" : "ctrlKey"]: true,
      bubbles: true,
      cancelable: true,
    });
    await act(async () => void document.body.dispatchEvent(event));
    return event.defaultPrevented;
  };

  it("saves the selected project from the sidebar's window, once", async () => {
    const { save } = await sidebarAlone();
    expect(await press("s")).toBe(true);
    expect(save.mock.calls).toEqual([["p1"]]);
  });

  it("leaves the main window's other shortcuts alone", async () => {
    const { save } = await sidebarAlone();
    expect(await press("w")).toBe(false);
    expect(save).not.toHaveBeenCalled();
  });
});
