// @vitest-environment jsdom
/**
 * The sidebar's projects (REQ-000064 to REQ-000067-sJpO9KMY): the toolbar in
 * the design's order, New Project's modal inline naming (a refusal keeps the
 * editor with its reason, Escape writes nothing and gives focus back), Load's
 * menu, the project menu, Delete Project's confirmation, a read-only store,
 * and the rail's initials. The store is a fake that keeps names as the main
 * process does, as far as these need.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ShellBridge, StoreAnswer, WorkspaceView } from "../bridge.js";
import { ProjectsArea, projectOfRow } from "../projects/ProjectsArea.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
// jsdom has no modal dialogs: open and close stand in for them.
HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
  this.setAttribute("open", "");
};
HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
  this.removeAttribute("open");
};

/** A store in memory: names unique ignoring case, `default` reserved. */
function fakeStore(mode: WorkspaceView["mode"] = "writable") {
  let n = 0;
  const projects: { id: string; name: string }[] = [];
  let panels: string[] = [];
  let selected: string | null = null;
  const listeners: ((v: WorkspaceView) => void)[] = [];
  const view = (): WorkspaceView => ({
    mode,
    why: mode === "writable" ? null : "Another correlate-app is using the project store.",
    projects: [...projects],
    panels: panels.map((id) => ({
      id,
      name: projects.find((p) => p.id === id)?.name ?? "",
      dirty: false,
      sumps: [{ id: "s1", label: "deploy@host", state: "active", selected: true }],
      metrics: [{ kind: "file", id: `m:${id}:a.recording`, name: "a.recording" }],
    })),
    selected,
    orphans: [],
  });
  const answer = (extra: Partial<StoreAnswer> = {}): StoreAnswer => {
    const v = view();
    for (const l of listeners) l(v);
    return { ok: true, view: v, ...extra };
  };
  const refuse = (message: string): StoreAnswer => ({ ok: false, message, view: view() });
  const api = {
    get: vi.fn(async () => view()),
    create: vi.fn(async (name: string) => {
      const clean = name.trim();
      if (clean.toLowerCase() === "default") return refuse("default is reserved");
      if (projects.some((p) => p.name.toLowerCase() === clean.toLowerCase()))
        return refuse(`A project named ${clean} already exists`);
      const id = `prj-${++n}`;
      projects.push({ id, name: clean });
      panels.push(id);
      selected = id;
      return answer({ created: id });
    }),
    load: vi.fn(async (id: string) => {
      panels.push(id);
      selected = id;
      return answer();
    }),
    close: vi.fn(async (id: string) => {
      panels = panels.filter((p) => p !== id);
      return answer();
    }),
    select: vi.fn(async (id: string) => {
      selected = id;
      return answer({ sump: "s1" });
    }),
    rename: vi.fn(async () => answer()),
    remove: vi.fn(async (id: string) => {
      panels = panels.filter((p) => p !== id);
      return answer({ orphan: "/m/.orphaned/X (deleted …)" });
    }),
    save: vi.fn(async () => answer()),
    refresh: vi.fn(async () => answer()),
    resolve: vi.fn(async () => answer()),
    open: vi.fn(async () => ({
      ok: true,
      refused: [],
      warnings: [],
      open: { files: [], active: null },
    })),
    addPaths: vi.fn(),
    importCttc: vi.fn(),
    adopt: vi.fn(),
    tracks: vi.fn(),
    setTrack: vi.fn(),
    onChanged: (l: (v: WorkspaceView) => void) => {
      listeners.push(l);
      return () => {};
    },
    onShown: () => () => {},
    // Test helpers.
    seed: (name: string, shown: boolean) => {
      const id = `prj-${++n}`;
      projects.push({ id, name });
      if (shown) panels.push(id);
      return id;
    },
  };
  return api;
}

let host: HTMLDivElement;
let root: Root;
let store: ReturnType<typeof fakeStore>;
const said: string[] = [];
const props = {
  onUseSump: vi.fn(),
  onShowLive: vi.fn(),
  onPreferences: vi.fn(),
  onNewSump: vi.fn(),
  onExpand: vi.fn(),
};

const flush = () => act(async () => {});
async function mount(collapsed = false) {
  const bridge = { store, sidebar: { onAsk: () => () => {} } } as unknown as ShellBridge;
  await act(async () =>
    root.render(
      <ProjectsArea bridge={bridge} collapsed={collapsed} say={(t) => said.push(t)} {...props} />,
    ),
  );
  await flush();
}
const tool = (id: string) => host.querySelector<HTMLButtonElement>(`[data-tool="${id}"]`);
const editor = () => host.querySelector<HTMLInputElement>(".pn-input");
async function type(input: HTMLInputElement, value: string) {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    setter?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const key = (el: Element | null, k: string) =>
  act(async () => {
    el?.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true }));
  });

beforeEach(() => {
  host = document.createElement("div");
  host.id = "action-bar";
  document.body.append(host);
  root = createRoot(host);
  store = fakeStore();
  said.length = 0;
  for (const f of Object.values(props)) f.mockClear();
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("REQ-000064-sJpO9KMY: the toolbar and panels", () => {
  it("has the six buttons in order, named, Import and Export disabled saying why", async () => {
    await mount();
    const buttons = [...host.querySelectorAll<HTMLButtonElement>(".pn-tool")];
    expect(buttons.map((b) => b.getAttribute("aria-label"))).toEqual([
      "Create a new project",
      "Load a project from the project store",
      "Import a project from an archive",
      "Export the selected project as an archive",
      "Refresh: read the projects and their files again",
      "Open the preferences",
    ]);
    expect(host.querySelector('[role="toolbar"]')).not.toBeNull();
    expect(tool("import")?.getAttribute("aria-disabled")).toBe("true");
    expect(tool("import")?.title).toMatch(/project archives/);
    await act(async () => tool("preferences")?.click());
    expect(props.onPreferences).toHaveBeenCalled();
  });

  it("draws a panel per loaded project with Log Sumps and Metrics, then Orphaned metrics", async () => {
    store.seed("Payments", true);
    await mount();
    const labels = [...host.querySelectorAll('[role="treeitem"]')].map((r) =>
      r.getAttribute("aria-label"),
    );
    expect(labels).toEqual([
      "Payments",
      "Log Sumps",
      "deploy@host, selected",
      "Metrics",
      "a.recording",
      "Orphaned metrics",
    ]);
  });

  it("selecting a project row asks for its Sump; opening a metric file shows it", async () => {
    store.seed("A", true);
    const b = store.seed("B", true);
    await mount();
    const row = host.querySelector<HTMLElement>(`[data-id="p:${b}"] > .pn-row`);
    await act(async () => row?.click());
    expect(store.select).toHaveBeenCalledWith(b, undefined);
    expect(props.onUseSump).toHaveBeenCalledWith("s1");
    const file = host.querySelector<HTMLElement>(`[data-id="m:${b}:a.recording"] > .pn-row`);
    await act(async () => file?.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })));
    expect(store.open).toHaveBeenCalledWith(`m:${b}:a.recording`);
  });

  it("knows the project a row is in", () => {
    expect(projectOfRow("p:prj-1")).toBe("prj-1");
    expect(projectOfRow("p:prj-1/metrics")).toBe("prj-1");
    expect(projectOfRow("s:prj-1:s1")).toBe("prj-1");
    expect(projectOfRow("m:prj-1:a/b.recording")).toBe("prj-1");
    expect(projectOfRow("o:x.recording")).toBeNull();
  });

  it("shows the toolbar and one initial per panel on the rail", async () => {
    store.seed("payments", true);
    store.seed("Billing", true);
    await mount(true);
    const initials = [...host.querySelectorAll<HTMLButtonElement>(".pn-initial")];
    expect(initials.map((b) => [b.textContent, b.title])).toEqual([
      ["P", "payments"],
      ["B", "Billing"],
    ]);
    await act(async () => initials[1]?.click());
    expect(props.onExpand).toHaveBeenCalled();
    expect(host.querySelector('[role="tree"]')).toBeNull();
  });
});

describe("REQ-000065-sJpO9KMY: New Project's inline naming", () => {
  it("keeps the editor with the reason on a refused name, and creates a valid one", async () => {
    store.seed("Payments", true);
    await mount();
    await act(async () => tool("new")?.click());
    const input = editor() as HTMLInputElement;
    expect(document.activeElement).toBe(input);
    expect(host.querySelector(".pn-shield")).not.toBeNull();
    await type(input, "payments");
    await key(input, "Enter");
    await flush();
    expect(host.querySelector(".pn-error")?.textContent).toBe(
      "A project named payments already exists",
    );
    expect(input.getAttribute("aria-invalid")).toBe("true");
    await type(editor() as HTMLInputElement, "default");
    await key(editor(), "Enter");
    await flush();
    expect(host.querySelector(".pn-error")?.textContent).toBe("default is reserved");
    await type(editor() as HTMLInputElement, "Billing");
    await key(editor(), "Enter");
    await flush();
    expect(editor()).toBeNull();
    expect(store.create).toHaveBeenLastCalledWith("Billing");
    expect(said).toContain("Created the project Billing.");
    expect(host.querySelector(".pn-shield")).toBeNull();
  });

  it("writes nothing on Escape, and gives focus back to New Project", async () => {
    await mount();
    await act(async () => tool("new")?.click());
    await type(editor() as HTMLInputElement, "Half typed");
    await key(editor(), "Escape");
    await act(async () => new Promise((r) => setTimeout(r, 0)));
    expect(editor()).toBeNull();
    expect(store.create).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(tool("new"));
  });

  it("disables New Project in a read-only store, saying why", async () => {
    store = fakeStore("read-only");
    await mount();
    expect(tool("new")?.getAttribute("aria-disabled")).toBe("true");
    expect(host.querySelector(".pn-readonly")?.textContent).toMatch(/Another correlate-app/);
    await act(async () => tool("new")?.click());
    expect(editor()).toBeNull();
    expect(said.slice(-1)[0]).toMatch(/Another correlate-app/);
  });
});

describe("REQ-000065-sJpO9KMY: Load", () => {
  it("lists the stored projects not shown, filters them, and loads one", async () => {
    store.seed("Shown", true);
    const alpha = store.seed("Alpha", false);
    store.seed("Beta", false);
    await mount();
    await act(async () => tool("load")?.click());
    const items = () =>
      [...host.querySelectorAll<HTMLButtonElement>(".pn-load-item")].map((b) => b.textContent);
    expect(items()).toEqual(["Alpha", "Beta"]);
    const filter = host.querySelector<HTMLInputElement>('[aria-label="Filter the projects"]');
    await type(filter as HTMLInputElement, "alp");
    expect(items()).toEqual(["Alpha"]);
    await key(filter, "Enter");
    expect(store.load).toHaveBeenCalledWith(alpha);
    expect(host.querySelector(".pn-load")).toBeNull();
  });

  it("is disabled once every stored project is shown", async () => {
    store.seed("Only", true);
    await mount();
    expect(tool("load")?.getAttribute("aria-disabled")).toBe("true");
  });
});

describe("REQ-000066-sJpO9KMY: the project menu and Delete Project", () => {
  it("has Save, Rename, Delete Project…, New Log Sump…, Import Metrics File… and Close Panel", async () => {
    const id = store.seed("Payments", true);
    await mount();
    const row = host.querySelector<HTMLElement>(`[data-id="p:${id}"] > .pn-row`);
    await act(async () =>
      row?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 5, clientY: 5 })),
    );
    const entries = [...document.querySelectorAll<HTMLButtonElement>('#ctxmenu [role="menuitem"]')];
    expect(entries.map((e) => e.textContent)).toEqual([
      "SaveCtrl+S",
      "RenameF2",
      "Delete Project…Delete",
      "New Log Sump…",
      "Import Metrics File…",
      "Close Panel",
    ]);
    expect(entries[2]?.dataset.danger).toBe("true");
    expect(entries[4]?.disabled).toBe(true);
    await act(async () => entries[5]?.click());
    expect(store.close).toHaveBeenCalledWith(id);
  });

  it("confirms a deletion listing its Sumps and the orphan folder, Cancel first", async () => {
    const id = store.seed("Payments", true);
    await mount();
    const row = host.querySelector<HTMLElement>(`[data-id="p:${id}"]`);
    await act(async () => row?.focus());
    await key(row, "Delete");
    const dialog = document.querySelector("#dlg-delete-project");
    expect(dialog?.textContent).toMatch(/deploy@host leaves the project; it stays installed/);
    expect(dialog?.textContent).toMatch(
      /Orphaned metrics, in a folder named “Payments \(deleted …\)”/,
    );
    const buttons = [...(dialog?.querySelectorAll("button") ?? [])].map((b) => b.textContent);
    expect(buttons.slice(-2)).toEqual(["Cancel", "Delete Payments"]);
    const confirm = [...(dialog?.querySelectorAll("button") ?? [])].find(
      (b) => b.textContent === "Delete Payments",
    );
    await act(async () => confirm?.click());
    await flush();
    expect(store.remove).toHaveBeenCalledWith(id);
    expect(said.slice(-1)[0]).toMatch(/Deleted Payments; its metrics are kept/);
  });
});
