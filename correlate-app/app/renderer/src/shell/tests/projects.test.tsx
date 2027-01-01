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
import { ICONS, type IconName } from "../../icons/icons.generated.js";
import type {
  CollectedView,
  PanelSumpView,
  ShellBridge,
  StoreAnswer,
  WorkspaceView,
} from "../bridge.js";
import { fileManager } from "../projects/Explorer.js";
import { fileIcon } from "../projects/nodeIcons.js";
import { ProjectsArea, projectOfRow, upgradeWhyNot } from "../projects/ProjectsArea.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
// jsdom has no modal dialogs: open and close stand in for them.
HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
  this.setAttribute("open", "");
};
HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
  this.removeAttribute("open");
};

/** Whether a dialog's title has the icon `name` at its left. */
function titled(id: string, name: IconName): boolean {
  const d = document.querySelector(`#${id} h2 > .dlg-icon:first-child path`)?.getAttribute("d");
  return Boolean(d) && ICONS[name].includes(d as string);
}

/** A store in memory: names unique ignoring case, `default` reserved. */
function fakeStore(mode: WorkspaceView["mode"] = "writable") {
  let n = 0;
  /** What the tests change: a disabled stream, a deletion failing part-way. */
  const opts = {
    disabled: false,
    removeFails: false,
    taken: false,
    /** Export: files the project lists that are gone. */
    missing: [] as string[],
    /** Import: the archive's name is taken. */
    importTaken: false,
    /** How many use s1, as its Sump answers (FR-000370-sJpO9KMY): 1 alone. */
    users: 1,
    /** The Sump's state: "needs-reconnect" when it came with an imported project. */
    sumpState: "active" as "active" | "needs-reconnect" | "uninstalling",
    /** s1 was set up by the other app sharing the projects (REQ-000139-sJpO9KMY). */
    elsewhere: false,
    /** That app has not recorded where s1 runs. */
    noAddress: false,
    /** s1's name. */
    label: "deploy@host",
    /** s1 is removed from this app only. */
    hidden: false,
    /** The project lists a file outside the store. */
    external: false,
    /** The project lists a file gone from disk (FR-000388-sJpO9KMY). */
    gone: false,
    /** Sub-Sumps of s1 (FR-000324-sJpO9KMY). */
    children: [] as PanelSumpView[],
    /** s1's stream is collected by a sub-Sump: "via …". */
    via: undefined as string | undefined,
    /** What s1's stream collects, and the ID it has (FR-000437-sJpO9KMY). */
    collected: undefined as CollectedView | undefined,
    source: "str-api",
    /** The sub-Sump collecting s1's stream is unreachable: its last record's time (design 6). */
    viaSilent: undefined as { dataUntil: number | null } | undefined,
    /** s1's lifecycle state: "unreachable" when it does not answer (FR-000341-sJpO9KMY). */
    parentLive: "active",
    /** Deleting s1 fails part-way through its sub-Sumps (FR-000340-sJpO9KMY). */
    deleteFails: false,
    /** A recording runs on s1 (br-REC-000001-sJpO9KMY). */
    recording: false,
    /** s1 answers as another Sump (br-PROJ-000008-sJpO9KMY). */
    mismatch: false,
    /** s1 is a private Sump, and whether this user owns it (FR-000376-sJpO9KMY). */
    private: false,
    mine: true,
    /** s1's deployer, never passed on, and whether it is kept on its host (br-SUMP-000016-sJpO9KMY). */
    deployer: "alice" as string | null,
    deployedByYou: false,
    kept: false,
    /** The project has unsaved changes (FR-000393-sJpO9KMY). */
    dirty: false,
    /** s1's event is turned off (FR-000395-sJpO9KMY). */
    eventOff: false,
    /** Show in Files finds nothing on disk (FR-000396-sJpO9KMY). */
    revealGone: false,
    /** s1's version against the app's, and why Upgrade… cannot act on it (FR-000391-sJpO9KMY). */
    version: undefined as string | undefined,
    needsUpgrade: false,
    cannotUpgrade: undefined as string | undefined,
  };
  const projects: { id: string; name: string }[] = [];
  let panels: string[] = [];
  let selected: string | null = null;
  /** The open tabs' keys and the active one (REQ-000077-sJpO9KMY). */
  let tabs: string[] = [];
  let activeTab: string | null = null;
  const listeners: ((v: WorkspaceView) => void)[] = [];
  const view = (): WorkspaceView => ({
    mode,
    why: mode === "writable" ? null : "Another correlate-app is using the project store.",
    projects: [...projects],
    panels: panels.map((id) => ({
      id,
      name: projects.find((p) => p.id === id)?.name ?? "",
      dirty: opts.dirty,
      ...(opts.hidden ? { hiddenSumps: [opts.label] } : {}),
      sumps: [
        {
          id: "s1",
          label: opts.label,
          state: opts.sumpState,
          ...(opts.elsewhere ? { elsewhere: true as const } : {}),
          ...(opts.sumpState === "needs-reconnect" && !opts.noAddress
            ? { remote: { target: "ops@box", sshPort: 2222, sumpPort: 8765 } }
            : {}),
          selected: true,
          live: opts.parentLive,
          problem: opts.mismatch
            ? "Answers as another Sump (sump-bbbbbbbb…, not sump-aaaaaaaa…)"
            : opts.parentLive === "unreachable"
              ? "Not answering: timed out"
              : null,
          ...(opts.mismatch ? { mismatch: true as const } : {}),
          recording: opts.recording,
          ...(opts.version ? { version: opts.version } : {}),
          ...(opts.needsUpgrade ? { needsUpgrade: true } : {}),
          ...(opts.cannotUpgrade ? { cannotUpgrade: opts.cannotUpgrade } : {}),
          stale: false,
          streams: [
            {
              id: opts.source,
              name: "api",
              ...(opts.collected ? { collected: opts.collected } : {}),
              ...(opts.disabled ? { disabled: "deploy@host no longer has this data source" } : {}),
              ...(opts.via ? { via: opts.via } : {}),
              ...(opts.viaSilent ? { viaSilent: opts.viaSilent } : {}),
            },
          ],
          events: [{ id: "evt-1", name: "slow", ...(opts.eventOff ? { off: true as const } : {}) }],
        },
        ...opts.children,
      ].filter((s) => !(opts.hidden && s.id === "s1")),
      metrics: [
        { kind: "file", id: `m:${id}:a.recording`, name: "a.recording" },
        ...(opts.external
          ? [{ kind: "file" as const, id: `x:${id}:ext-1`, name: "old.recording", external: true }]
          : []),
        ...(opts.gone
          ? [
              {
                kind: "file" as const,
                id: `m:${id}:gone.recording`,
                name: "gone.recording",
                missing: "not found",
              },
            ]
          : []),
      ],
    })),
    selected,
    orphans: [{ kind: "file", id: "o:loose.recording", name: "loose.recording" }],
    tabs: tabs.map((key) => ({
      key,
      kind: key.startsWith("p:") ? ("project" as const) : ("metric" as const),
      label: key,
      title: key,
      project: key.startsWith("p:") ? key.slice(2) : null,
      path: null,
      stream: null,
    })),
    activeTab,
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
      if (opts.removeFails)
        return {
          ok: false,
          message: "Payments was not deleted: host refused",
          steps: [{ what: "Uninstall deploy@host", ok: false, message: "host refused" }],
          view: view(),
        };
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
    deleteSump: vi.fn(async (_id: string, _options?: unknown) =>
      opts.deleteFails
        ? {
            ok: false,
            message:
              "deploy@host was not uninstalled: Uninstall web2 (sub-Sump) through deploy@host failed: refused.",
            steps: [
              { what: "Uninstall web1 (sub-Sump) through deploy@host", ok: true },
              {
                what: "Uninstall web2 (sub-Sump) through deploy@host",
                ok: false,
                message: "refused",
              },
            ],
            view: view(),
          }
        : answer({ message: "Uninstalled deploy@host; it left Payments." }),
    ),
    // A shared Sump (FR-000369, FR-000370-sJpO9KMY).
    sumpUsers: vi.fn(async (_id: string) => ({
      ok: true as const,
      users: opts.users,
      alone: opts.users === 1,
      owner: "alice",
      private: opts.private,
      mine: opts.mine,
      deployer: opts.deployer,
      deployedByYou: opts.deployedByYou,
      kept: opts.kept,
    })),
    keepSump: vi.fn(async (_id: string, kept: boolean) => {
      opts.kept = kept;
      return answer({});
    }),
    leaveSump: vi.fn(async (_id: string) =>
      answer({
        message:
          "You left deploy@host; your data sources on it are removed, and it left Payments. It keeps running for its other users.",
      }),
    ),
    removeMissing: vi.fn(async () => answer()),
    // Upgrade… and Remove Sub-Sump… (FR-000338, FR-000339-sJpO9KMY).
    upgradeSump: vi.fn(async () =>
      answer({ message: "Upgraded deploy@host to 0.1.0; its records were kept." }),
    ),
    upgradeChild: vi.fn(async () =>
      answer({ message: "Upgraded web1 (sub-Sump) to deploy@host's version; its data was kept." }),
    ),
    detachChild: vi.fn(async () =>
      answer({
        message: "web1 (sub-Sump) keeps running on its own",
        reconnect: {
          id: "web1",
          label: "web1 (sub-Sump)",
          remote: { target: "ops@web1", sshPort: 2222, sumpPort: 8775 },
        },
      }),
    ),
    removeNamed: vi.fn(async () => answer()),
    revalidate: vi.fn(async (_id?: string) => answer()),
    acceptSump: vi.fn(async () => {
      opts.mismatch = false;
      return answer();
    }),
    addPaths: vi.fn(),
    importCttc: vi.fn(async () => ({
      ok: true,
      refused: [],
      warnings: [],
      open: { files: [], active: null },
      row: "o:loose.recording",
      message: "Copied it into Kept Files; Move to Project… gives it to Payments.",
    })),
    // The metric file explorer (REQ-000073-sJpO9KMY).
    newFolder: vi.fn(async (row: string, name: string) => answer({ row: `${row}/${name}` })),
    renameEntry: vi.fn(async (row: string, name: string) =>
      name === "a" ? refuse("A file named a.recording already exists.") : answer({ row }),
    ),
    moveEntries: vi.fn(async (_rows: string[], target: string, keepBoth?: boolean) =>
      opts.taken && !keepBoth
        ? { ok: false, taken: ["a.recording"], view: view() }
        : answer({ row: `${target}/a.recording` }),
    ),
    duplicate: vi.fn(async (row: string) => answer({ row })),
    reveal: vi.fn(async (_row: string) =>
      opts.revealGone
        ? { ok: false, message: "a.recording is not on disk any more." }
        : { ok: true },
    ),
    trash: vi.fn(async () => answer()),
    describe: vi.fn(async () => ({ ok: true, name: "a.recording", folder: false, open: true })),
    folders: vi.fn(async (row: string) => ({
      ok: true,
      folders: [
        { row: `p:${projectOfRow(row)}/metrics`, path: "" },
        { row: `f:${projectOfRow(row)}:incidents`, path: "incidents" },
      ],
    })),
    // Project archives (REQ-000074-sJpO9KMY).
    exportProject: vi.fn(async (id: string, goOn?: boolean) =>
      opts.missing.length > 0 && !goOn
        ? { ok: false, missing: opts.missing, view: view() }
        : answer({
            message: `Exported ${projects.find((p) => p.id === id)?.name} to x.zip.`,
          }),
    ),
    importProject: vi.fn(async (file?: string, name?: string) => {
      const from = file ?? "/d/Payments.zip";
      const wanted = name ?? "Payments";
      if (opts.importTaken && projects.some((p) => p.name === wanted))
        return {
          ok: false,
          needsName: {
            file: from,
            name: wanted,
            suggested: `${wanted} (2)`,
            reason: `A project named ${wanted} already exists`,
          },
          view: view(),
        };
      const id = `prj-${++n}`;
      projects.push({ id, name: wanted });
      panels.push(id);
      selected = id;
      return answer({
        imported: id,
        message: `Imported ${wanted}. Its Sump needs reconnecting on this machine.`,
      });
    }),
    // The tabs (REQ-000077-sJpO9KMY).
    openTab: vi.fn(async (row: string) => {
      if (!tabs.includes(row)) tabs.push(row);
      activeTab = row;
      return answer({ row });
    }),
    activateTab: vi.fn(async (key: string) => {
      activeTab = key;
      return answer();
    }),
    closeTab: vi.fn(async (key: string) => {
      tabs = tabs.filter((t) => t !== key);
      if (activeTab === key) activeTab = tabs[0] ?? null;
      return answer();
    }),
    // Reconnect… (REQ-000087-sJpO9KMY).
    reconnectSump: vi.fn(async () =>
      answer({ message: "deploy@host is reconnected in Payments." }),
    ),
    // Remove Log Sump… and Show Removed Log Sumps (REQ-000139-sJpO9KMY).
    hideSump: vi.fn(async (_id: string) => {
      opts.hidden = true;
      return answer({ message: "deploy@host is removed from this app only" });
    }),
    showSumps: vi.fn(async (_project: string) => {
      opts.hidden = false;
      return answer();
    }),
    adopt: vi.fn(),
    tracks: vi.fn(),
    setTrack: vi.fn(),
    onChanged: (l: (v: WorkspaceView) => void) => {
      listeners.push(l);
      return () => {};
    },
    onShown: () => () => {},
    // Test helpers.
    opts,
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
  onPreferences: vi.fn(),
  onNewSump: vi.fn(),
  onExpand: vi.fn(),
  onNode: vi.fn(),
};

/** Streams the node's Sump lists, with whether each is closed (FR-000374-sJpO9KMY). */
let listedStreams: { id: string; paused?: boolean }[] = [];
/** Requests to a node's Sump: an event's GET and the stream list answer them, anything else is accepted. */
const sumpRequest = vi.fn(async (m: { method: string; path: string }) => ({
  ok: true as const,
  value:
    m.method === "GET" && m.path.startsWith("/events/")
      ? { id: "evt-1", version: 3 }
      : m.method === "GET" && m.path === "/streams"
        ? { streams: listedStreams }
        : {},
}));

const flush = () => act(async () => {});
async function mount(collapsed = false, more: Record<string, unknown> = {}) {
  const bridge = {
    store,
    sidebar: { onAsk: () => () => {} },
    sump: { list: async () => [], request: sumpRequest },
    ...more,
  } as unknown as ShellBridge;
  await act(async () =>
    root.render(
      <ProjectsArea bridge={bridge} collapsed={collapsed} say={(t) => said.push(t)} {...props} />,
    ),
  );
  await flush();
}
const tool = (id: string) => host.querySelector<HTMLButtonElement>(`[data-tool="${id}"]`);
const editor = () => host.querySelector<HTMLInputElement>(".pn-input");
/** In Export Project…'s dialog, choose the archive without keys and export it. */
async function exportZip() {
  const dlg = document.querySelector("#dlg-export-project");
  const zip = [...(dlg?.querySelectorAll("label") ?? [])].find((l) =>
    l.textContent?.includes("(.zip)"),
  );
  await act(async () => zip?.querySelector("input")?.click());
  await act(async () => dlg?.querySelector<HTMLButtonElement>("#ep-export")?.click());
  await flush();
}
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
  sumpRequest.mockClear();
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("REQ-000064-sJpO9KMY: the toolbar and panels", () => {
  it("has the six buttons in order, named, Export disabled until a project is selected", async () => {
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
    expect(tool("import")?.getAttribute("aria-disabled")).not.toBe("true");
    expect(tool("export")?.getAttribute("aria-disabled")).toBe("true");
    expect(tool("export")?.title).toMatch(/select a project to export/);
    await act(async () => tool("preferences")?.click());
    expect(props.onPreferences).toHaveBeenCalled();
  });

  it("draws a panel per loaded project with Log Sumps and Metrics, then Kept Files", async () => {
    store.seed("Payments", true);
    await mount();
    const labels = [...host.querySelectorAll('[role="treeitem"]')].map((r) =>
      r.getAttribute("aria-label"),
    );
    expect(labels).toEqual([
      "Payments",
      "Log Sumps",
      "deploy@host, selected",
      "Data Sources",
      "api",
      "Events",
      "slow",
      "Metrics",
      "a.recording",
      "Kept Files",
    ]);
  });

  it("a click only selects; Enter or a double click opens a project's or a file's tab (REQ-000077)", async () => {
    store.seed("A", true);
    const b = store.seed("B", true);
    await mount();
    const row = host.querySelector<HTMLElement>(`[data-id="p:${b}"] > .pn-row`);
    await act(async () => row?.click());
    expect(store.select).toHaveBeenCalledWith(b);
    expect(store.openTab).not.toHaveBeenCalled();
    await act(async () => row?.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })));
    expect(store.openTab).toHaveBeenCalledWith(`p:${b}`);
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
  /** Right-click a row; its menu's entries. */
  const menuOf = async (id: string) => {
    await act(async () =>
      host
        .querySelector<HTMLElement>(`[data-id="${id}"] > .pn-row`)
        ?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 5, clientY: 5 })),
    );
    return [...document.querySelectorAll<HTMLButtonElement>('#ctxmenu [role="menuitem"]')];
  };
  it("TEST-000448-sJpO9KMY: has Save, Revert, Rename; Add Log Sump…; Import and Export; then Close, and Delete Project… red and last", async () => {
    const id = store.seed("Payments", true);
    await mount();
    const entries = await menuOf(`p:${id}`);
    expect(entries.map((e) => e.textContent)).toEqual([
      "SaveCtrl+S",
      "Revert to Saved…",
      "RenameF2",
      "Add Log Sump…",
      "Import Metrics File…",
      "Export Project…",
      "Close Project",
      "Delete Project…Delete",
    ]);
    expect(entries.map((e) => e.dataset.danger === "true").indexOf(true)).toBe(7);
    // Nothing unsaved: nothing to revert (FR-000393-sJpO9KMY).
    expect(entries[1]?.disabled).toBe(true);
    // Import Metrics File… works since Phase 4 (REQ-000075-sJpO9KMY).
    expect(entries[4]?.disabled).toBe(false);
    await act(async () => entries[6]?.click());
    expect(store.close).toHaveBeenCalledWith(id);
  });

  it("TEST-000394-sJpO9KMY: Add Log Sump… adds to that project; Export Project… exports it, not the selected one", async () => {
    const id = store.seed("Payments", true);
    const other = store.seed("Billing", true);
    await store.select(other);
    await mount();
    await act(async () =>
      (await menuOf(`p:${id}`)).find((e) => e.textContent === "Add Log Sump…")?.click(),
    );
    await flush();
    expect(props.onNewSump).toHaveBeenLastCalledWith();
    expect(store.openTab).toHaveBeenLastCalledWith(`p:${id}`);
    await act(async () =>
      (await menuOf(`p:${id}`)).find((e) => e.textContent === "Export Project…")?.click(),
    );
    await exportZip();
    expect(store.exportProject).toHaveBeenLastCalledWith(id, false);
    expect(said).toContain("Exported Payments to x.zip.");
  });

  it("TEST-000394-sJpO9KMY: Revert to Saved… asks first, then reloads the project as saved", async () => {
    const id = store.seed("Payments", true);
    store.opts.dirty = true;
    await mount();
    const revert = (await menuOf(`p:${id}`)).find((e) => e.textContent === "Revert to Saved…");
    expect(revert?.disabled).toBe(false);
    await act(async () => revert?.click());
    const dialog = document.querySelector("#dlg-confirm-delete");
    expect(dialog?.textContent).toMatch(/Revert Payments to Saved\?/);
    expect(titled("dlg-confirm-delete", "project")).toBe(true);
    expect(dialog?.textContent).toMatch(
      /Every change to Payments since it was last saved is dropped/,
    );
    const buttons = [...(dialog?.querySelectorAll("button") ?? [])];
    expect(buttons.slice(-2).map((b) => b.textContent)).toEqual(["Cancel", "Revert Payments"]);
    expect(store.resolve).not.toHaveBeenCalled();
    await act(async () => buttons.slice(-1)[0]?.click());
    await flush();
    expect(store.resolve).toHaveBeenCalledWith(id, "disk");
    expect(said.slice(-1)[0]).toBe("Payments is as it was last saved.");
  });

  it("confirms a deletion listing its Sumps and the orphan folder, Cancel first", async () => {
    const id = store.seed("Payments", true);
    await mount();
    const row = host.querySelector<HTMLElement>(`[data-id="p:${id}"]`);
    await act(async () => row?.focus());
    await key(row, "Delete");
    const dialog = document.querySelector("#dlg-confirm-delete");
    expect(dialog?.textContent).toMatch(
      /deploy@host is uninstalled from its host: its containers, image and data are removed/,
    );
    expect(dialog?.textContent).toMatch(/Kept Files, in a folder named “Payments \(deleted …\)”/);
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

describe("TEST-000256-sJpO9KMY: the toolbar's arrow keys, and focus back to what opened a menu or dialog", () => {
  it("TEST-000256-sJpO9KMY: moves focus along the toolbar with the arrows, Home and End, one tab stop", async () => {
    await mount();
    const toolbar = host.querySelector('[role="toolbar"]');
    await act(async () => tool("new")?.focus());
    const steps: [string, string][] = [
      ["ArrowRight", "load"],
      ["ArrowDown", "import"],
      ["ArrowLeft", "load"],
      ["ArrowUp", "new"],
      ["ArrowLeft", "preferences"],
      ["ArrowRight", "new"],
      ["End", "preferences"],
      ["Home", "new"],
    ];
    for (const [k, expected] of steps) {
      await key(document.activeElement, k);
      expect(document.activeElement, `${k} → ${expected}`).toBe(tool(expected));
    }
    // A disabled button is still reached, and stays the toolbar's one tab stop.
    await key(document.activeElement, "ArrowRight");
    await key(document.activeElement, "ArrowRight");
    await key(document.activeElement, "ArrowRight");
    expect(document.activeElement).toBe(tool("export"));
    const stops = [...(toolbar?.querySelectorAll("button") ?? [])].filter((b) => b.tabIndex === 0);
    expect(stops).toEqual([tool("export")]);
  });

  it("TEST-000256-sJpO9KMY: gives focus back to the row a menu or dialog was opened on, and to Load", async () => {
    const id = store.seed("Payments", true);
    store.seed("Stored", false);
    await mount();
    const row = host.querySelector<HTMLElement>(`[data-id="p:${id}"]`);

    // The project menu by keyboard: Shift+F10 on the row, Escape gives the row focus back.
    await act(async () => row?.focus());
    await act(async () => {
      row?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "F10", shiftKey: true, bubbles: true }),
      );
    });
    const menu = document.querySelector("#ctxmenu");
    expect(menu?.getAttribute("role")).toBe("menu");
    expect(menu?.contains(document.activeElement)).toBe(true);
    await key(document.activeElement, "Escape");
    expect(document.querySelector("#ctxmenu")).toBeNull();
    expect(document.activeElement).toBe(row);

    // Delete Project…'s dialog: Cancel gives the row focus back.
    await key(row, "Delete");
    const cancel = [
      ...document.querySelectorAll<HTMLButtonElement>("#dlg-confirm-delete button"),
    ].find((b) => b.textContent === "Cancel");
    await act(async () => cancel?.click());
    await flush();
    expect(store.remove).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(host.querySelector(`[data-id="p:${id}"]`));

    // Load's menu: Escape gives Load focus back.
    await act(async () => tool("load")?.click());
    const filter = host.querySelector<HTMLInputElement>('[aria-label="Filter the projects"]');
    await key(filter, "Escape");
    await act(async () => new Promise((r) => setTimeout(r, 0)));
    expect(host.querySelector(".pn-load")).toBeNull();
    expect(document.activeElement).toBe(tool("load"));
  });
});

describe("Phase 3: Sump, stream and event nodes (REQ-000069 to REQ-000072-sJpO9KMY)", () => {
  const rowOf = (id: string) => host.querySelector<HTMLElement>(`[data-id="${id}"] > .pn-row`);
  const menuOf = async (id: string) => {
    await act(async () =>
      rowOf(id)?.dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, clientX: 5, clientY: 5 }),
      ),
    );
    return [...document.querySelectorAll<HTMLButtonElement>('#ctxmenu [role="menuitem"]')];
  };

  /** Ask Remove Log Sump… of the Sump, its users known; the confirmation. */
  const askRemove = async (id: string) => {
    await menuOf(`s:${id}:s1`);
    await flush();
    const entry = [
      ...document.querySelectorAll<HTMLButtonElement>('#ctxmenu [role="menuitem"]'),
    ].find((e) => e.textContent === "Remove Log Sump…");
    await act(async () => entry?.click());
    await flush();
    return document.querySelector("#dlg-confirm-delete") as HTMLDialogElement;
  };
  /** The ways a confirmation offers, and which is chosen. */
  const waysOf = (dialog: HTMLElement) =>
    [...dialog.querySelectorAll<HTMLInputElement>('input[name="remove-way"]')].map((r) => [
      r.parentElement?.textContent,
      r.checked,
    ]);
  const choose = (dialog: HTMLElement, at: number) =>
    act(async () =>
      dialog.querySelectorAll<HTMLInputElement>('input[name="remove-way"]')[at]?.click(),
    );
  const last = (dialog: HTMLElement) =>
    [...dialog.querySelectorAll<HTMLButtonElement>("button")].slice(-1)[0];
  /** Open the Sump's settings, its users known. */
  const settings = async (id: string) => {
    await menuOf(`s:${id}:s1`);
    await flush();
    const entry = [
      ...document.querySelectorAll<HTMLButtonElement>('#ctxmenu [role="menuitem"]'),
    ].find((e) => e.textContent === "Sump Settings…");
    await act(async () => entry?.click());
    await flush();
  };
  const setting = (id: string) => ({
    button: document.querySelector<HTMLButtonElement>(`#us-${id}`),
    about: document.querySelector(`#us-${id}-about`)?.textContent,
  });

  it("TEST-000448-sJpO9KMY: the Sump's menu adds, saves, shows, then removes, red and last; each dialog runs on that Sump", async () => {
    const id = store.seed("Payments", true);
    await mount();
    const entries = await menuOf(`s:${id}:s1`);
    expect(entries.map((e) => [e.textContent, e.dataset.danger === "true"])).toEqual([
      ["Add Data Source…", false],
      ["New Event…", false],
      ["Capture Time Range", false],
      ["Save Snapshot…", false],
      ["Sump Settings…", false],
      ["Remove Log Sump…", true],
    ]);
    await act(async () => entries[2]?.click());
    expect(props.onNode).toHaveBeenCalledWith("capture-metrics", { sump: "s1" });
  });

  it("TEST-000371, TEST-000449-sJpO9KMY: while others use the Sump it is not uninstalled: this user only stops using it", async () => {
    store.opts.users = 3;
    const id = store.seed("Payments", true);
    await mount();
    const dialog = await askRemove(id);
    expect(store.sumpUsers).toHaveBeenCalledWith("s1");
    expect(waysOf(dialog)).toEqual([]);
    expect(dialog.textContent).not.toMatch(/is uninstalled from its host/);
    expect(last(dialog)?.textContent).toBe("Stop Using deploy@host");
  });

  it("TEST-000370-sJpO9KMY: a Sump others use is left after a confirmation", async () => {
    store.opts.users = 2;
    const id = store.seed("Payments", true);
    await mount();
    const dialog = await askRemove(id);
    expect(dialog.textContent).toMatch(/The data sources you added to deploy@host are removed/);
    expect(dialog.textContent).toMatch(/keeps running for its 1 other user:/);
    expect(titled("dlg-confirm-delete", "sump")).toBe(true);
    const buttons = [...(dialog.querySelectorAll("button") ?? [])];
    expect(buttons.slice(-1)[0]?.textContent).toBe("Stop Using deploy@host");
    await act(async () => buttons.slice(-1)[0]?.click());
    await flush();
    expect(store.leaveSump).toHaveBeenCalledWith("s1");
    expect(store.deleteSump).not.toHaveBeenCalled();
    expect(said.slice(-1)[0]).toMatch(/^You left deploy@host/);
  });

  it("has Add Log Sump… on the Log Sumps group, opening the Add Log Sump dialog", async () => {
    const id = store.seed("Payments", true);
    await mount();
    const entries = await menuOf(`p:${id}/sumps`);
    expect(entries.map((e) => [e.textContent, e.disabled])).toEqual([["Add Log Sump…", false]]);
    await act(async () => entries[0]?.click());
    await flush();
    expect(props.onNewSump).toHaveBeenLastCalledWith();
  });

  it("TEST-000392-sJpO9KMY: Upgrade… is enabled only for an older Sump this user installed, and asks first", async () => {
    const id = store.seed("Payments", true);
    await mount();
    const upgrade = async () => {
      // The fake store's view pushed again, as a change would.
      await act(async () => void (await store.revalidate("s1")));
      await settings(id);
      return setting("upgrade");
    };
    store.opts.version = "0.1.0";
    let item = await upgrade();
    expect(item.button?.disabled).toBe(true);
    expect(item.about).toBe("deploy@host already runs this app's version (0.1.0)");
    // Another version: marked in the tree, but only its installer upgrades it.
    store.opts.version = "0.0.9";
    store.opts.needsUpgrade = true;
    store.opts.mine = false;
    item = await upgrade();
    expect(host.querySelector(`[data-id="s:${id}:s1"]`)?.getAttribute("aria-label")).toContain(
      "needs upgrading",
    );
    expect(item.button?.disabled).toBe(true);
    expect(item.about).toBe("Only alice upgrades deploy@host");
    store.opts.mine = true;
    store.opts.cannotUpgrade = "This computer's Sump is not upgraded from here";
    expect((await upgrade()).about).toBe("This computer's Sump is not upgraded from here");
    store.opts.cannotUpgrade = undefined;
    item = await upgrade();
    expect(item.button?.disabled).toBe(false);
    // Needed: on top of the Sump's menu too, which is gone otherwise.
    expect((await menuOf(`s:${id}:s1`))[0]?.textContent).toBe("Upgrade…");
    await act(async () => item.button?.click());
    expect(document.querySelector("#dlg-edit-sump")?.hasAttribute("open")).toBe(false);
    const dialog = document.querySelector("#dlg-confirm-delete");
    expect(dialog?.textContent).toMatch(/Upgrade deploy@host\?/);
    expect(dialog?.textContent).toMatch(
      /with this app's version, from 0\.0\.9; it stops for a moment/,
    );
    expect(dialog?.textContent).toMatch(/Its records, data sources, events and settings are kept/);
    expect(dialog?.textContent).toMatch(/put back as it was/);
    const buttons = [...(dialog?.querySelectorAll("button") ?? [])];
    expect(buttons.slice(-2).map((b) => b.textContent)).toEqual(["Cancel", "Upgrade deploy@host"]);
    expect(store.upgradeSump).not.toHaveBeenCalled();
    await act(async () => buttons.slice(-1)[0]?.click());
    await flush();
    expect(store.upgradeSump).toHaveBeenCalledWith("s1");
    expect(said.slice(-1)[0]).toBe("Upgraded deploy@host to 0.1.0; its records were kept.");
  });

  it("TEST-000408-sJpO9KMY: Upgrade…'s confirmation sends the chosen image file, and none for the registry's", async () => {
    const id = store.seed("Payments", true);
    const chooseFile = vi.fn(async () => "/images/correlate-sump-0.1.0-linux-amd64.tar");
    await mount(false, { sump: { list: async () => [], request: sumpRequest, chooseFile } });
    store.opts.version = "0.0.9";
    store.opts.needsUpgrade = true;
    store.opts.mine = true;
    const open = async () => {
      await act(async () => void (await store.revalidate("s1")));
      await menuOf(`s:${id}:s1`);
      await flush();
      const item = [
        ...document.querySelectorAll<HTMLButtonElement>('#ctxmenu [role="menuitem"]'),
      ].find((e) => e.textContent === "Upgrade…");
      await act(async () => item?.click());
      return document.querySelector("#dlg-confirm-delete") as HTMLElement;
    };
    const radio = (dialog: HTMLElement, value: string) =>
      dialog.querySelector<HTMLInputElement>(`input[name="upgrade-image"][value="${value}"]`);
    const confirmButton = (dialog: HTMLElement) =>
      [...dialog.querySelectorAll("button")].slice(-1)[0] as HTMLButtonElement;

    // The registry's image by default: no file sent.
    let dialog = await open();
    expect(dialog.textContent).toMatch(/Pull this app's image from its registry/);
    expect(radio(dialog, "registry")?.checked).toBe(true);
    expect(dialog.querySelector("#upgrade-image-path")).toBeNull();
    await act(async () => confirmButton(dialog).click());
    await flush();
    expect(store.upgradeSump).toHaveBeenLastCalledWith("s1");

    // A file: Upgrade waits for one to be chosen, then sends it.
    dialog = await open();
    expect(radio(dialog, "registry")?.checked).toBe(true);
    await act(async () => radio(dialog, "file")?.click());
    expect(confirmButton(dialog).disabled).toBe(true);
    await act(async () =>
      dialog.querySelector<HTMLButtonElement>("#upgrade-image-browse")?.click(),
    );
    await flush();
    expect(chooseFile).toHaveBeenCalledWith("image");
    expect(dialog.querySelector<HTMLInputElement>("#upgrade-image-path")?.value).toBe(
      "/images/correlate-sump-0.1.0-linux-amd64.tar",
    );
    expect(confirmButton(dialog).disabled).toBe(false);
    await act(async () => confirmButton(dialog).click());
    await flush();
    expect(store.upgradeSump).toHaveBeenLastCalledWith(
      "s1",
      "/images/correlate-sump-0.1.0-linux-amd64.tar",
    );
    expect(said.slice(-2)[0]).toBe(
      "Upgrading deploy@host on its host from /images/correlate-sump-0.1.0-linux-amd64.tar…",
    );

    // Opened again, it starts from the registry's once more.
    dialog = await open();
    expect(radio(dialog, "registry")?.checked).toBe(true);
  });

  it("TEST-000392-sJpO9KMY: Upgrade… is disabled for an imported Sump and one that does not answer", () => {
    const base = {
      id: "s1",
      label: "box",
      state: "active" as const,
      selected: false,
      live: "active",
      problem: null,
      recording: false,
      stale: false,
      streams: [],
      events: [],
      needsUpgrade: true,
    };
    const mine = { ok: true as const, users: 1, alone: true, owner: "me", mine: true };
    expect(upgradeWhyNot(base, mine)).toBeNull();
    expect(upgradeWhyNot({ ...base, state: "needs-reconnect" }, mine)).toBe("Reconnect box first");
    expect(upgradeWhyNot({ ...base, live: "unreachable", problem: "x" }, mine)).toBe(
      "box does not answer",
    );
    expect(upgradeWhyNot({ ...base, busy: "being upgraded" }, mine)).toBe("box is being upgraded");
    expect(upgradeWhyNot(base, undefined)).toBe("Asking box who installed it");
  });

  it("TEST-000415, TEST-000450-sJpO9KMY: Keep on Host is its deployer's, in the settings; a kept Sump is uninstalled by them, once alone", async () => {
    store.opts.deployedByYou = true;
    store.opts.deployer = "me";
    const id = store.seed("Payments", true);
    await mount();
    await settings(id);
    expect(setting("keep").button?.textContent).toBe("Keep on Host");
    await act(async () => setting("keep").button?.click());
    await flush();
    expect(store.keepSump).toHaveBeenCalledWith("s1", true);
    expect(setting("keep").button?.textContent).toBe("Don't Keep on Host");
    // With another user on it, its deployer only takes it out.
    store.opts.users = 2;
    let dialog = await askRemove(id);
    expect(waysOf(dialog)).toEqual([]);
    expect(dialog.textContent).toMatch(/is kept on its host by you: it keeps running there/);
    expect(dialog.textContent).toMatch(
      /1 other user still uses it: you can uninstall it once no one else does/,
    );
    // Alone: taken out, or uninstalled for good.
    store.opts.users = 1;
    dialog = await askRemove(id);
    await choose(dialog, 1);
    expect(dialog.textContent).toMatch(/deploy@host is uninstalled from its host/);
    await act(async () => last(dialog)?.click());
    await flush();
    expect(store.deleteSump).toHaveBeenCalledWith("s1", { removeKept: true });
  });

  it("TEST-000414, TEST-000449-sJpO9KMY: a Sump kept by another is taken out of the project, or no longer used; never uninstalled", async () => {
    store.opts.kept = true;
    store.opts.users = 2;
    const id = store.seed("Payments", true);
    await mount();
    await settings(id);
    expect(setting("keep").button).toBeNull();
    const dialog = await askRemove(id);
    expect(waysOf(dialog)).toEqual([
      ["Take it out of Payments and leave it running", true],
      ["Stop using it; it keeps running for its other users", false],
    ]);
    expect(dialog.textContent).toMatch(
      /deploy@host is kept on its host by alice: it keeps running there, and nothing is uninstalled/,
    );
    await act(async () => last(dialog)?.click());
    await flush();
    expect(store.deleteSump).toHaveBeenCalledWith("s1", { leaveRunning: true });
  });

  it("TEST-000449-sJpO9KMY: a Sump only this user uses is taken out and left running, chosen first, or uninstalled", async () => {
    const id = store.seed("Payments", true);
    await mount();
    let dialog = await askRemove(id);
    expect(dialog.querySelector("h2")?.textContent).toBe("Remove deploy@host?");
    expect(waysOf(dialog)).toEqual([
      ["Take it out of Payments and leave it running", true],
      ["Uninstall it from its host, with everything it collected", false],
    ]);
    expect(dialog.textContent).toMatch(/keeps running and collecting on its host/);
    expect(last(dialog)?.textContent).toBe("Take deploy@host Out");
    await act(async () => last(dialog)?.click());
    await flush();
    expect(store.deleteSump).toHaveBeenLastCalledWith("s1", { leaveRunning: true });
    dialog = await askRemove(id);
    await choose(dialog, 1);
    expect(dialog.textContent).toMatch(/deploy@host is uninstalled from its host/);
    expect(dialog.textContent).toMatch(/deploy@host leaves Payments/);
    const buttons = [...dialog.querySelectorAll("button")];
    expect(buttons.slice(-2).map((b) => b.textContent)).toEqual([
      "Cancel",
      "Uninstall deploy@host",
    ]);
    expect(last(dialog)?.className).toContain("danger");
    await act(async () => last(dialog)?.click());
    await flush();
    expect(store.deleteSump).toHaveBeenLastCalledWith("s1");
    expect(said.slice(-1)[0]).toBe("Uninstalled deploy@host; it left Payments.");
    // Asked again, the least destructive is chosen again.
    expect(waysOf(await askRemove(id))[0]?.[1]).toBe(true);
  });

  it("a stream's click goes to it in the project's open tab; opening an event edits it", async () => {
    const id = store.seed("Payments", true);
    await mount();
    await act(async () => rowOf(`st:${id}:s1:str-api`)?.click());
    expect(store.openTab).not.toHaveBeenCalled();
    expect(store.select).toHaveBeenCalledWith(id, "s1");
    await act(async () =>
      rowOf(`p:${id}`)?.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })),
    );
    await act(async () => rowOf(`st:${id}:s1:str-api`)?.click());
    expect(store.openTab).toHaveBeenLastCalledWith(`p:${id}`, "s1", "str-api");
    await act(async () =>
      rowOf(`ev:${id}:s1:evt-1`)?.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })),
    );
    expect(props.onNode).toHaveBeenCalledWith("edit-event", { sump: "s1", event: "evt-1" });
  });

  it("shows a disabled stream ⊘ with its reason, offering Check Again and Delete… (store only)", async () => {
    store.opts.disabled = true;
    const id = store.seed("Payments", true);
    await mount();
    const row = host.querySelector(`[data-id="st:${id}:s1:str-api"]`);
    expect(row?.getAttribute("aria-label")).toBe(
      "api, disabled: deploy@host no longer has this data source",
    );
    const entries = await menuOf(`st:${id}:s1:str-api`);
    expect(entries.map((e) => e.textContent)).toEqual(["Check Again", "Remove Data Source…"]);
    await act(async () => entries[1]?.click());
    const confirm = [...document.querySelectorAll("#dlg-confirm-delete button")].slice(-1)[0];
    await act(async () => (confirm as HTMLButtonElement | undefined)?.click());
    await flush();
    expect(store.removeNamed).toHaveBeenCalledWith("s1", "stream", "str-api");
  });

  it("TEST-000368-sJpO9KMY: a Sump answering as another one is disabled, with Check Again and Review the Change…", async () => {
    store.opts.mismatch = true;
    const id = store.seed("Payments", true);
    await mount();
    const row = host.querySelector(`[data-id="s:${id}:s1"]`);
    expect(row?.getAttribute("aria-label")).toMatch(/Answers as another Sump/);
    let entries = await menuOf(`s:${id}:s1`);
    expect(entries.slice(0, 2).map((e) => e.textContent)).toEqual([
      "Check Again",
      "Review the Change…",
    ]);
    await act(async () => entries[0]?.click());
    await flush();
    expect(store.revalidate).toHaveBeenCalledWith("s1");
    entries = await menuOf(`s:${id}:s1`);
    await act(async () => entries[1]?.click());
    const dialog = document.querySelector("#dlg-use-sump");
    expect(dialog?.textContent).toMatch(/Nothing in the project is deleted/);
    const buttons = [...(dialog?.querySelectorAll("button") ?? [])];
    expect(buttons.slice(-2).map((b) => b.textContent)).toEqual(["Cancel", "Use This Sump"]);
    await act(async () => buttons.slice(-1)[0]?.click());
    await flush();
    expect(store.acceptSump).toHaveBeenCalledWith("s1");
    expect(said.slice(-1)[0]).toBe("deploy@host is now the Sump answering at its address.");
    store.opts.mismatch = false;
    entries = await menuOf(`s:${id}:s1`);
    expect(entries.map((e) => e.textContent)).not.toContain("Review the Change…");
  });

  it("TEST-000264-sJpO9KMY: the Data Sources, data source, Events and event menus run on their Sump and item", async () => {
    const id = store.seed("Payments", true);
    await mount();
    const pick = async (row: string, label: string) => {
      const entry = (await menuOf(row)).find((e) => e.textContent === label);
      expect(entry, `${label} on ${row}`).toBeDefined();
      await act(async () => entry?.click());
      await flush();
    };
    const labels = async (row: string) => {
      const entries = await menuOf(row);
      const got = entries.map((e) => [e.textContent, e.dataset.danger === "true"]);
      await key(document.querySelector("#ctxmenu"), "Escape");
      return got;
    };
    expect(await labels(`ds:${id}:s1`)).toEqual([["Add Data Source…", false]]);
    expect(await labels(`st:${id}:s1:str-api`)).toEqual([
      ["Show in Tab", false],
      ["Choose Containers…", false],
      ["New Event…", false],
      ["Pause Collecting", false],
      ["Add Sub-Sump…", false],
      ["Remove Data Source…", true],
    ]);
    expect(await labels(`es:${id}:s1`)).toEqual([
      ["New Event…", false],
      ["Edit Events…", false],
    ]);
    expect(await labels(`ev:${id}:s1:evt-1`)).toEqual([
      ["Edit Event…", false],
      ["Turn Off Event", false],
      ["Delete Event…", true],
    ]);

    await pick(`ds:${id}:s1`, "Add Data Source…");
    await pick(`st:${id}:s1:str-api`, "Remove Data Source…");
    await pick(`st:${id}:s1:str-api`, "Add Sub-Sump…");
    await pick(`es:${id}:s1`, "New Event…");
    await pick(`es:${id}:s1`, "Edit Events…");
    await pick(`ev:${id}:s1:evt-1`, "Edit Event…");
    expect(props.onNode.mock.calls).toEqual([
      ["new-data-stream", { sump: "s1" }],
      ["remove-data-stream", { sump: "s1", stream: "str-api" }],
      ["promote-data-stream", { sump: "s1", stream: "str-api" }],
      ["create-event", { sump: "s1" }],
      ["edit-events", { sump: "s1" }],
      ["edit-event", { sump: "s1", event: "evt-1" }],
    ]);

    // Pause Collecting pauses the stream on its own Sump, with no dialog.
    await pick(`st:${id}:s1:str-api`, "Pause Collecting");
    expect(sumpRequest).toHaveBeenLastCalledWith(
      expect.objectContaining({
        sump: "s1",
        method: "PUT",
        path: "/streams/str-api/paused",
        body: { paused: true },
      }),
    );
    expect(said.slice(-1)[0]).toBe("Paused collecting api; its containers are kept chosen");

    // Delete Event… confirms, Cancel first, then deletes that event's version on its Sump.
    await pick(`ev:${id}:s1:evt-1`, "Delete Event…");
    const dialog = document.querySelector("#dlg-confirm-delete");
    const buttons = [...(dialog?.querySelectorAll("button") ?? [])];
    expect(buttons.slice(-2).map((b) => b.textContent)).toEqual(["Cancel", "Delete slow"]);
    expect(titled("dlg-confirm-delete", "create-event")).toBe(true);
    await act(async () => buttons.slice(-1)[0]?.click());
    await flush();
    expect(sumpRequest).toHaveBeenCalledWith(
      expect.objectContaining({ sump: "s1", method: "GET", path: "/events/evt-1" }),
    );
    expect(sumpRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        sump: "s1",
        method: "DELETE",
        path: "/events/evt-1",
        query: { version: 3 },
      }),
    );
    expect(said).toContain("Deleted the event slow.");
  });

  it("TEST-000396-sJpO9KMY: Turn Off Event and Turn On Event ask the Sump, then the tree asks again", async () => {
    const id = store.seed("Payments", true);
    await mount();
    const entries = (await menuOf(`ev:${id}:s1:evt-1`)).map((e) => e.textContent);
    expect(entries).toContain("Turn Off Event");
    // The Sump answers it off when the tree asks again.
    store.opts.eventOff = true;
    await act(async () =>
      (await menuOf(`ev:${id}:s1:evt-1`)).find((e) => e.textContent === "Turn Off Event")?.click(),
    );
    await flush();
    expect(sumpRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        sump: "s1",
        method: "PUT",
        path: "/events/evt-1",
        body: { enabled: false, version: 3 },
      }),
    );
    expect(store.revalidate).toHaveBeenCalledWith("s1");
    expect(said.slice(-1)[0]).toBe("Turned off the event slow.");
    // Off: the tree says so, and the menu turns it on.
    expect(host.querySelector(`[data-id="ev:${id}:s1:evt-1"] > .pn-row`)?.textContent).toContain(
      "off",
    );
    await act(async () =>
      (await menuOf(`ev:${id}:s1:evt-1`)).find((e) => e.textContent === "Turn On Event")?.click(),
    );
    await flush();
    expect(sumpRequest).toHaveBeenLastCalledWith(
      expect.objectContaining({ method: "PUT", body: { enabled: true, version: 3 } }),
    );
    expect(said.slice(-1)[0]).toBe("Turned on the event slow.");
  });

  it("TEST-000375-sJpO9KMY: Add Data Source… on the Sump's node makes a stream on that Sump", async () => {
    const id = store.seed("Payments", true);
    await mount();
    const entry = (await menuOf(`s:${id}:s1`)).find((e) => e.textContent === "Add Data Source…");
    expect(entry?.disabled).toBe(false);
    await act(async () => entry?.click());
    expect(props.onNode).toHaveBeenLastCalledWith("new-data-stream", { sump: "s1" });
  });

  it("TEST-000388-sJpO9KMY: a stream's menu says Checking…, disabled, until its Sump answers", async () => {
    type Reply = Awaited<ReturnType<typeof sumpRequest>>;
    let answer: (v: Reply) => void = () => {};
    sumpRequest.mockImplementationOnce(
      () =>
        new Promise<Reply>((resolve) => {
          answer = resolve;
        }),
    );
    const id = store.seed("Payments", true);
    await mount();
    const entries = await menuOf(`st:${id}:s1:str-api`);
    const checking = entries.find((e) => e.textContent === "Checking…");
    expect(checking?.disabled).toBe(true);
    expect(entries.map((e) => e.textContent)).not.toContain("Pause Collecting");
    await act(async () =>
      answer({ ok: true, value: { streams: [{ id: "str-api", paused: true }] } }),
    );
    await flush();
    const now = [...document.querySelectorAll<HTMLButtonElement>('#ctxmenu [role="menuitem"]')];
    expect(now.map((e) => e.textContent)).toContain("Resume Collecting");
  });

  it("TEST-000375-sJpO9KMY: a stream's menu uses it, edits what it follows, and resumes it when paused", async () => {
    listedStreams = [{ id: "str-api", paused: true }];
    const id = store.seed("Payments", true);
    await mount();
    const menu = async () => {
      const entries = await menuOf(`st:${id}:s1:str-api`);
      await flush();
      return entries;
    };
    await menu();
    const entries = [...document.querySelectorAll<HTMLButtonElement>('#ctxmenu [role="menuitem"]')];
    expect(entries.map((e) => e.textContent)).toContain("Resume Collecting");
    expect(entries.map((e) => e.textContent)).not.toContain("Pause Collecting");
    const open = entries.find((e) => e.textContent === "Resume Collecting");
    await act(async () => open?.click());
    await flush();
    expect(sumpRequest).toHaveBeenLastCalledWith(
      expect.objectContaining({
        method: "PUT",
        path: "/streams/str-api/paused",
        body: { paused: false },
      }),
    );
    expect(said.slice(-1)[0]).toBe("Collecting api again");
    for (const [label, action] of [
      ["Show in Tab", "use-stream"],
      ["Choose Containers…", "edit-data-streams"],
    ] as const) {
      listedStreams = [{ id: "str-api", paused: false }];
      const entry = (await menu()).find((e) => e.textContent === label);
      await act(async () => entry?.click());
      expect(props.onNode).toHaveBeenLastCalledWith(action, { sump: "s1", stream: "str-api" });
    }
    listedStreams = [];
  });

  it("TEST-000375-sJpO9KMY: the Sump's and a stream's menus open from the keyboard, named for screen readers", async () => {
    const id = store.seed("Payments", true);
    await mount();
    for (const [row, name, how] of [
      [`s:${id}:s1`, "Sump deploy@host", { key: "ContextMenu" }],
      [`st:${id}:s1:str-api`, "Data source api", { key: "F10", shiftKey: true }],
    ] as const) {
      const item = host.querySelector<HTMLElement>(`[data-id="${row}"]`);
      await act(async () => item?.focus());
      await act(async () => {
        item?.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, ...how }));
      });
      await flush();
      const menu = document.querySelector("#ctxmenu");
      expect(menu?.getAttribute("role")).toBe("menu");
      expect(menu?.getAttribute("aria-label")).toBe(name);
      await key(menu, "Escape");
    }
  });

  it("TEST-000382-sJpO9KMY: Show Sump Log opens the Sump's log tab; disabled for a Sump not installed by this user", async () => {
    let state = "following";
    const get = vi.fn(async () => ({ state, detail: null, lines: [] }));
    const id = store.seed("Payments", true);
    await mount(false, { sumpLog: { get, onChanged: () => () => {} } });
    const entries = async () => {
      await menuOf(`s:${id}:s1`);
      await flush();
      return [...document.querySelectorAll<HTMLButtonElement>('#ctxmenu [role="menuitem"]')];
    };
    const labels = (await entries()).map((e) => e.textContent);
    expect(labels.indexOf("Show Sump Log")).toBe(labels.indexOf("Sump Settings…") - 1);
    expect(get).toHaveBeenCalledWith("s1");
    const show = [
      ...document.querySelectorAll<HTMLButtonElement>('#ctxmenu [role="menuitem"]'),
    ].find((e) => e.textContent === "Show Sump Log");
    expect(show?.disabled).toBe(false);
    await act(async () => show?.click());
    await flush();
    expect(store.openTab).toHaveBeenLastCalledWith(`l:${id}:s1`);
    state = "not-installed";
    await entries();
    const off = (await entries()).find((e) => e.textContent === "Show Sump Log");
    expect(off?.disabled).toBe(true);
    expect(off?.title).toBe(
      "deploy@host was not installed by you on its host: its log is not followed",
    );
    await key(document.querySelector("#ctxmenu"), "Escape");
  });

  it("TEST-000377-sJpO9KMY: Replace Access Key… for a private Sump's owner, the new key shown once", async () => {
    store.opts.private = true;
    const id = store.seed("Payments", true);
    await mount();
    await settings(id);
    const replace = setting("access-key").button;
    expect(replace?.disabled).toBe(false);
    // The Sump's answer: the new key, this once.
    sumpRequest.mockImplementationOnce((async () => ({
      ok: true as const,
      value: { access_key: "n3w-key" },
    })) as unknown as typeof sumpRequest);
    await act(async () => replace?.click());
    const confirm = [...document.querySelectorAll("#dlg-confirm-delete button")];
    expect(confirm.slice(-2).map((b) => b.textContent)).toEqual(["Cancel", "Replace Access Key"]);
    await act(async () => (confirm[confirm.length - 1] as HTMLButtonElement).click());
    await flush();
    expect(sumpRequest).toHaveBeenCalledWith(
      expect.objectContaining({ sump: "s1", method: "POST", path: "/access-key" }),
    );
    expect(document.querySelector("#dlg-access-key")?.hasAttribute("open")).toBe(true);
    expect(document.querySelector<HTMLInputElement>("#ak-key")?.value).toBe("n3w-key");
    await act(async () => document.querySelector<HTMLButtonElement>("#ak-done")?.click());
    expect(document.querySelector("#dlg-access-key")?.hasAttribute("open")).toBe(false);
    // Another user sees it disabled, with who may; a shared Sump has none.
    store.opts.mine = false;
    await settings(id);
    expect(setting("access-key").button?.disabled).toBe(true);
    expect(setting("access-key").about).toBe("Only alice replaces the access key.");
    store.opts.private = false;
    await settings(id);
    expect(setting("access-key").button).toBeNull();
  });

  it("lists each step when a project's deletion fails part-way; the project stays", async () => {
    store.opts.removeFails = true;
    const id = store.seed("Payments", true);
    await mount();
    const row = host.querySelector<HTMLElement>(`[data-id="p:${id}"]`);
    await act(async () => row?.focus());
    await key(row, "Delete");
    const confirm = [...document.querySelectorAll("#dlg-confirm-delete button")].slice(-1)[0];
    await act(async () => (confirm as HTMLButtonElement | undefined)?.click());
    await flush();
    const steps = document.querySelector("#dlg-delete-steps");
    expect(steps?.hasAttribute("open")).toBe(true);
    expect(steps?.textContent).toMatch(/✗ Uninstall deploy@host: host refused/);
    expect(host.querySelector(`[data-id="p:${id}"]`)).not.toBeNull();
  });
});

describe("Phase 4: the metric file explorer (REQ-000073 and REQ-000075-sJpO9KMY)", () => {
  const rightClick = async (row: string) => {
    const el = host.querySelector<HTMLElement>(`[data-id="${row}"] > .pn-row`);
    await act(async () =>
      el?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 5, clientY: 5 })),
    );
    return [...document.querySelectorAll<HTMLButtonElement>('#ctxmenu [role="menuitem"]')];
  };
  /** Click a row, so it is the tree's focused row (keys act on it). */
  const select = (row: string) =>
    act(async () => host.querySelector<HTMLElement>(`[data-id="${row}"] > .pn-row`)?.click());
  /** Open Kept Files. */
  const openOrphans = () =>
    act(async () =>
      host.querySelector<HTMLElement>('[data-id="orphans"] > .pn-row .pn-twisty')?.click(),
    );
  const pick = (entries: HTMLButtonElement[], label: string) =>
    act(async () => entries.find((e) => e.textContent?.startsWith(label))?.click());
  const dialog = (id: string) => document.querySelector<HTMLDialogElement>(`#${id}`);
  const button = (id: string, label: string) =>
    [...(dialog(id)?.querySelectorAll<HTMLButtonElement>("button") ?? [])].find(
      (b) => b.textContent === label,
    );

  it("has the design's menus for the Metrics node, a file and an orphaned file", async () => {
    const id = store.seed("Payments", true);
    await mount();
    expect((await rightClick(`p:${id}/metrics`)).map((e) => e.textContent)).toEqual([
      "New Folder…",
      "Import Metrics File…",
      "Show in Files",
    ]);
    await key(document.querySelector("#ctxmenu"), "Escape");
    expect((await rightClick(`m:${id}:a.recording`)).map((e) => e.textContent)).toEqual([
      "Open",
      "RenameF2",
      "Move to…",
      "Move to Project…",
      "Duplicate",
      "Show in Files",
      "Delete…Delete",
    ]);
    await key(document.querySelector("#ctxmenu"), "Escape");
    await openOrphans();
    const orphan = await rightClick("o:loose.recording");
    expect(orphan.map((e) => e.textContent)).toContain("Move to Project…");
  });

  it("TEST-000397-sJpO9KMY: Show in Finder / Explorer / Files reveals the item; a refusal is said", async () => {
    expect(fileManager("MacIntel")).toBe("Finder");
    expect(fileManager("Win32")).toBe("Explorer");
    expect(fileManager("Linux x86_64")).toBe("Files");
    const id = store.seed("Payments", true);
    await mount();
    await pick(await rightClick(`m:${id}:a.recording`), "Show in Files");
    expect(store.reveal).toHaveBeenLastCalledWith(`m:${id}:a.recording`);
    store.opts.revealGone = true;
    await pick(await rightClick(`p:${id}/metrics`), "Show in Files");
    await flush();
    expect(store.reveal).toHaveBeenLastCalledWith(`p:${id}/metrics`);
    expect(said.slice(-1)[0]).toBe("a.recording is not on disk any more.");
  });

  it("renames in place, keeping the editor with the reason on a refusal", async () => {
    const id = store.seed("Payments", true);
    await mount();
    await select(`m:${id}:a.recording`);
    await key(host.querySelector(`[data-id="m:${id}:a.recording"]`), "F2");
    const input = editor();
    expect(input?.getAttribute("aria-label")).toBe("New name for a.recording");
    if (!input) throw new Error("no editor");
    await type(input, "a");
    await key(input, "Enter");
    expect(host.querySelector(".pn-error")?.textContent).toBe(
      "A file named a.recording already exists.",
    );
    await type(input, "checkout");
    await key(input, "Enter");
    expect(store.renameEntry).toHaveBeenLastCalledWith(`m:${id}:a.recording`, "checkout");
    expect(editor()).toBeNull();
  });

  it("makes a folder named in place under the Metrics node", async () => {
    const id = store.seed("Payments", true);
    await mount();
    await pick(await rightClick(`p:${id}/metrics`), "New Folder…");
    const input = editor();
    expect(input?.getAttribute("aria-label")).toBe("New folder name");
    if (!input) throw new Error("no editor");
    await type(input, "incidents");
    await key(input, "Enter");
    expect(store.newFolder).toHaveBeenCalledWith(`p:${id}/metrics`, "incidents");
  });

  it("moves through Move to…, asking Keep both or Cancel when the name is taken", async () => {
    const id = store.seed("Payments", true);
    store.opts.taken = true;
    await mount();
    await pick(await rightClick(`m:${id}:a.recording`), "Move to…");
    await flush();
    const list = dialog("dlg-move-to")?.querySelector("select");
    expect([...(list?.options ?? [])].map((o) => o.textContent)).toEqual([
      "Metrics",
      "Metrics / incidents",
    ]);
    await act(async () => {
      if (list) list.value = `f:${id}:incidents`;
      list?.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await act(async () => button("dlg-move-to", "Move")?.click());
    expect(dialog("dlg-keep-both")?.open).toBe(true);
    expect(titled("dlg-keep-both", "recordind")).toBe(true);
    expect(dialog("dlg-keep-both")?.textContent).toContain("a.recording already is there");
    await act(async () => button("dlg-keep-both", "Keep both")?.click());
    expect(store.moveEntries).toHaveBeenLastCalledWith(
      [`m:${id}:a.recording`],
      `f:${id}:incidents`,
      true,
    );
  });

  it("moves an orphaned file to a project, loaded projects first", async () => {
    store.seed("Archive", false);
    const id = store.seed("Payments", true);
    await mount();
    await openOrphans();
    await pick(await rightClick("o:loose.recording"), "Move to Project…");
    const list = dialog("dlg-move-to")?.querySelector("select");
    expect([...(list?.options ?? [])].map((o) => o.textContent)).toEqual(["Payments", "Archive"]);
    await act(async () => button("dlg-move-to", "Move")?.click());
    expect(store.moveEntries).toHaveBeenCalledWith(["o:loose.recording"], `p:${id}/metrics`, false);
  });

  it("TEST-000395-sJpO9KMY: moves a project's file to another project, its own not listed", async () => {
    store.seed("Archive", false);
    const id = store.seed("Payments", true);
    const other = store.seed("Billing", true);
    await mount();
    await pick(await rightClick(`m:${id}:a.recording`), "Move to Project…");
    const list = dialog("dlg-move-to")?.querySelector("select");
    expect([...(list?.options ?? [])].map((o) => o.textContent)).toEqual(["Billing", "Archive"]);
    await act(async () => button("dlg-move-to", "Move")?.click());
    await flush();
    expect(store.moveEntries).toHaveBeenLastCalledWith(
      [`m:${id}:a.recording`],
      `p:${other}/metrics`,
      false,
    );
    expect(said.slice(-1)[0]).toBe("Moved a.recording to Billing.");
    // A name taken there is asked about, never overwritten (folders share the menu's code).
    store.opts.taken = true;
    await pick(await rightClick(`m:${id}:a.recording`), "Move to Project…");
    await act(async () => button("dlg-move-to", "Move")?.click());
    await flush();
    expect(dialog("dlg-keep-both")?.hasAttribute("open")).toBe(true);
  });

  it("says there is no other project to move to when there is none", async () => {
    const id = store.seed("Payments", true);
    await mount();
    await pick(await rightClick(`m:${id}:a.recording`), "Move to Project…");
    expect(said.slice(-1)[0]).toBe(
      "There is no other project to move it to; New Project makes one.",
    );
  });

  it("drops a file on a Metrics node", async () => {
    const a = store.seed("Payments", true);
    const b = store.seed("Billing", true);
    await mount();
    const target = host.querySelector<HTMLElement>(`[data-id="p:${b}/metrics"] > .pn-row`);
    const drop = new Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(drop, "dataTransfer", {
      value: { getData: () => `m:${a}:a.recording`, types: ["application/x-correlate-row"] },
    });
    await act(async () => target?.dispatchEvent(drop));
    expect(store.moveEntries).toHaveBeenCalledWith([`m:${a}:a.recording`], `p:${b}/metrics`, false);
  });

  it("deletes to the trash after a confirmation saying the file is open, Cancel first", async () => {
    const id = store.seed("Payments", true);
    await mount();
    await select(`m:${id}:a.recording`);
    await key(host.querySelector(`[data-id="m:${id}:a.recording"]`), "Delete");
    await flush();
    expect(dialog("dlg-delete-entry")?.textContent).toContain(
      "Its view closes: a.recording is open.",
    );
    expect(titled("dlg-delete-entry", "recordind")).toBe(true);
    const buttons = [
      ...(dialog("dlg-delete-entry")?.querySelectorAll("button:not(.dlg-help)") ?? []),
    ];
    expect(buttons.map((b) => b.textContent)).toEqual(["Cancel", "Delete a.recording"]);
    await act(async () => button("dlg-delete-entry", "Delete a.recording")?.click());
    expect(store.trash).toHaveBeenCalledWith(`m:${id}:a.recording`);
    expect(said).toContain("a.recording is in the trash; the trash can give it back.");
  });

  it("TEST-000388-sJpO9KMY: imports from a project's menu into that project's Metrics, selecting the copy", async () => {
    const id = store.seed("Payments", true);
    await mount();
    store.importCttc.mockResolvedValueOnce({
      ok: true,
      refused: [],
      warnings: [],
      open: { files: [], active: null },
      row: `m:${id}:a.recording`,
      message: "Copied it into Payments's Metrics.",
    });
    await pick(await rightClick(`p:${id}`), "Import Metrics File…");
    await flush();
    expect(store.importCttc).toHaveBeenCalledWith(`p:${id}/metrics`);
    expect(said).toContain("Copied it into Payments's Metrics.");
    expect(
      host
        .querySelector(`[data-id="m:${id}:a.recording"] > .pn-row`)
        ?.getAttribute("data-selected"),
    ).toBe("true");
  });

  it("TEST-000388-sJpO9KMY: imports from Kept Files and a folder into the one chosen on", async () => {
    const id = store.seed("Payments", true);
    await mount();
    await pick(await rightClick("orphans"), "Import Metrics File…");
    await flush();
    expect(store.importCttc).toHaveBeenLastCalledWith("orphans");
    await pick(await rightClick(`p:${id}/metrics`), "Import Metrics File…");
    await flush();
    expect(store.importCttc).toHaveBeenLastCalledWith(`p:${id}/metrics`);
  });
});

describe("Phase 4: project archives and imported Sumps (REQ-000074-sJpO9KMY)", () => {
  const dialog = (id: string) => document.querySelector<HTMLDialogElement>(`#${id}`);
  const button = (id: string, label: string) =>
    [...(dialog(id)?.querySelectorAll<HTMLButtonElement>("button") ?? [])].find(
      (b) => b.textContent === label,
    );

  it("exports the selected project, asking first when files are missing", async () => {
    const id = store.seed("Payments", true);
    await store.select(id);
    store.opts.missing = ["gone.recording"];
    await mount();
    expect(tool("export")?.getAttribute("aria-disabled")).not.toBe("true");
    await act(async () => tool("export")?.click());
    await exportZip();
    expect(store.exportProject).toHaveBeenLastCalledWith(id, false);
    expect(dialog("dlg-export-missing")?.textContent).toContain("gone.recording");
    const labels = [
      ...(dialog("dlg-export-missing")?.querySelectorAll("button:not(.dlg-help)") ?? []),
    ].map((b) => b.textContent);
    expect(labels).toEqual(["Cancel", "Export without them"]);
    await act(async () => button("dlg-export-missing", "Export without them")?.click());
    await flush();
    expect(store.exportProject).toHaveBeenLastCalledWith(id, true);
    expect(said).toContain("Exported Payments to x.zip.");
  });

  it("imports an archive, selecting the new project and saying its Sump needs reconnecting", async () => {
    await mount();
    await act(async () => tool("import")?.click());
    await flush();
    expect(store.importProject).toHaveBeenCalledWith(undefined, undefined);
    expect(said).toContain("Imported Payments. Its Sump needs reconnecting on this machine.");
    expect(host.querySelector('[data-id="p:prj-1"] > .pn-row')?.getAttribute("data-selected")).toBe(
      "true",
    );
  });

  it("TEST-000460, TEST-000461-sJpO9KMY: asks an encrypted file's key, then to connect its Sumps", async () => {
    await mount();
    const plain = store.importProject.getMockImplementation();
    (store.importProject as unknown as ReturnType<typeof vi.fn>).mockImplementation(
      async (file?: string, name?: string, given?: string) => {
        if (given !== "right")
          return {
            ok: false,
            needsKey: {
              file: "/d/P.correlate-project",
              ...(given ? { reason: "That key does not open this file." } : {}),
            },
            view: await store.get(),
          };
        const done = (await plain?.(file, name)) as { view: WorkspaceView };
        const panel = done.view.panels[done.view.panels.length - 1];
        if (panel)
          panel.sumps = [
            {
              id: "imp-1",
              label: "ops@box",
              streams: [],
              events: [],
              imported: { private: false, servers: [] },
            },
          ] as unknown as typeof panel.sumps;
        return done;
      },
    );
    await act(async () => tool("import")?.click());
    await flush();
    const input = () => dialog("dlg-import-key")?.querySelector<HTMLInputElement>("#ik-key");
    await type(input() as HTMLInputElement, "wrong");
    await act(async () => button("dlg-import-key", "Import")?.click());
    await flush();
    expect(dialog("dlg-import-key")?.textContent).toContain("That key does not open this file.");
    await type(input() as HTMLInputElement, "right");
    await act(async () => button("dlg-import-key", "Import")?.click());
    await flush();
    expect(store.importProject).toHaveBeenLastCalledWith(
      "/d/P.correlate-project",
      undefined,
      "right",
    );
    expect(dialog("dlg-import-key")?.open ?? false).toBe(false);
    expect(dialog("dlg-connect-imported")?.textContent).toContain("ops@box");
    // The browser tells the key's dialog has closed a moment after.
    await act(async () => dialog("dlg-import-key")?.dispatchEvent(new Event("close")));
    await act(async () => dialog("dlg-export-project")?.dispatchEvent(new Event("close")));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(said).not.toContain("Nothing was imported.");
    expect(document.activeElement).not.toBe(tool("export"));
  });

  it("names a taken archive again in place, suggesting “(2)”; Escape imports nothing", async () => {
    store.seed("Payments", true);
    store.opts.importTaken = true;
    await mount();
    await act(async () => tool("import")?.click());
    await flush();
    const input = editor();
    expect(input?.value).toBe("Payments (2)");
    expect(input?.getAttribute("aria-label")).toBe("Imported project name");
    expect(host.querySelector(".pn-error")?.textContent).toBe(
      "A project named Payments already exists",
    );
    await key(input, "Escape");
    expect(editor()).toBeNull();
    expect(said).toContain("Nothing was imported.");
    expect(store.importProject).toHaveBeenCalledTimes(1);

    await act(async () => tool("import")?.click());
    await flush();
    await key(editor(), "Enter");
    await flush();
    expect(store.importProject).toHaveBeenLastCalledWith("/d/Payments.zip", "Payments (2)");
    expect(editor()).toBeNull();
    expect(said).toContain("Imported Payments (2). Its Sump needs reconnecting on this machine.");
  });

  it("marks an imported Sump as needing reconnecting, offering Reconnect…, and Remove uninstalls nothing", async () => {
    const id = store.seed("Payments", true);
    store.opts.sumpState = "needs-reconnect";
    await mount();
    const row = host.querySelector<HTMLElement>(`[data-id="s:${id}:s1"] > .pn-row`);
    expect(row?.textContent).toContain("⚠");
    expect(row?.closest("[role=treeitem]")?.getAttribute("aria-label") ?? row?.textContent).toMatch(
      /needs reconnecting/,
    );
    await act(async () =>
      row?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 5, clientY: 5 })),
    );
    const entries = [...document.querySelectorAll<HTMLButtonElement>('#ctxmenu [role="menuitem"]')];
    const reconnect = entries.find((e) => e.textContent === "Reconnect…");
    expect(reconnect?.getAttribute("aria-disabled") ?? String(reconnect?.disabled)).not.toBe(
      "true",
    );
    await act(async () =>
      entries.find((e) => e.textContent?.startsWith("Remove Log Sump"))?.click(),
    );
    await flush();
    const text = dialog("dlg-confirm-delete")?.textContent ?? "";
    expect(text).toContain("never connected here, so nothing is uninstalled");
    expect(text).not.toContain("containers, image and data");
  });
});

describe("Phase 4: verified project deletion (REQ-000076-sJpO9KMY)", () => {
  it("says in the confirmation how many files outside the store stay where they are", async () => {
    const id = store.seed("Payments", true);
    store.opts.external = true;
    await mount();
    const row = host.querySelector<HTMLElement>(`[data-id="p:${id}"] > .pn-row`);
    await act(async () =>
      row?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 5, clientY: 5 })),
    );
    await act(async () =>
      [...document.querySelectorAll<HTMLButtonElement>('#ctxmenu [role="menuitem"]')]
        .find((e) => e.textContent?.startsWith("Delete Project"))
        ?.click(),
    );
    await flush();
    expect(document.querySelector("#dlg-confirm-delete")?.textContent).toContain(
      "1 file outside the project store stays where it is, listed in that folder's project.yaml.",
    );
  });
});

describe("FEAT-000091-sJpO9KMY: each node's type icon", () => {
  it("draws an icon on every row of a project's tree and of Kept Files", async () => {
    store.seed("Payments", true);
    await mount();
    await act(async () =>
      host.querySelector<HTMLElement>('[data-id="orphans"] > .pn-row .pn-twisty')?.click(),
    );
    const rows = [...host.querySelectorAll<HTMLElement>(".pn-item > .pn-row")];
    expect(rows.length).toBeGreaterThan(8);
    expect(rows.filter((r) => !r.querySelector(":scope > .pn-icon")).map((r) => r.title)).toEqual(
      [],
    );
    // Decorative: the row's name says what it is.
    expect(host.querySelector(".pn-icon")?.getAttribute("aria-hidden")).toBe("true");
  });

  it("gives a track its own icon, and a recording or cttc's files theirs", () => {
    expect(fileIcon("web.track")).toBe("track");
    expect(fileIcon("old.cttc-metric")).toBe("track");
    expect(fileIcon("run.recording")).toBe("recordind");
    expect(fileIcon("old.cttc-record")).toBe("recordind");
  });
});

describe("REQ-000087-sJpO9KMY: Reconnect… on an imported Sump", () => {
  const dialog = () => document.querySelector<HTMLDialogElement>("#dlg-reconnect-sump");
  const field = (label: string) =>
    [...(dialog()?.querySelectorAll<HTMLLabelElement>("label") ?? [])]
      .find((l) => l.textContent?.startsWith(label))
      ?.querySelector("input");

  it("opens with the archive's user@host and SSH port, then reconnects with them", async () => {
    const id = store.seed("Payments", true);
    store.opts.sumpState = "needs-reconnect";
    await mount();
    const row = host.querySelector<HTMLElement>(`[data-id="s:${id}:s1"] > .pn-row`);
    await act(async () =>
      row?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 5, clientY: 5 })),
    );
    await act(async () =>
      [...document.querySelectorAll<HTMLButtonElement>('#ctxmenu [role="menuitem"]')]
        .find((e) => e.textContent === "Reconnect…")
        ?.click(),
    );
    await flush();
    expect(dialog()?.open).toBe(true);
    expect(field("SSH target")?.value).toBe("ops@box");
    expect(field("SSH port")?.value).toBe("2222");
    await act(async () =>
      [...(dialog()?.querySelectorAll("button") ?? [])]
        .find((b) => b.textContent === "Reconnect")
        ?.click(),
    );
    await flush();
    expect(store.reconnectSump).toHaveBeenCalledWith("s1", { target: "ops@box", sshPort: 2222 });
    expect(said).toContain("deploy@host is reconnected in Payments.");
    expect(dialog()?.open).toBe(false);
  });
});

describe("TEST-000324-sJpO9KMY: sub-Sumps in the tree, and Remove Sub-Sump… (FR-000322, FR-000324)", () => {
  const rowOf = (id: string) => host.querySelector<HTMLElement>(`[data-id="${id}"] > .pn-row`);
  const itemOf = (id: string) => host.querySelector<HTMLElement>(`[data-id="${id}"]`);
  const menuOf = async (id: string) => {
    await act(async () =>
      rowOf(id)?.dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, clientX: 5, clientY: 5 }),
      ),
    );
    return [...document.querySelectorAll<HTMLButtonElement>('#ctxmenu [role="menuitem"]')];
  };
  const sub = (id: string, live: string, reason?: string): PanelSumpView => ({
    id,
    label: `${id} (sub-Sump)`,
    state: "active",
    selected: false,
    live,
    problem: live === "unreachable" ? (reason ?? null) : null,
    recording: false,
    stale: false,
    streams: [],
    events: [],
    parent: "s1",
    ...(reason ? { reason } : {}),
  });

  it("TEST-000443-sJpO9KMY: a sub-Sump whose host is not listed has a row under Data Sources, with the sidebar's marks, none selectable", async () => {
    store.opts.children = [
      sub("web1", "active"),
      sub("web2", "unreachable", "web2 does not answer deploy@host since 14:02"),
      sub("web3", "provisioning"),
      sub("web4", "unknown", "deploy@host does not answer"),
      { ...sub("web5", "active"), state: "uninstalling" },
    ];
    store.opts.via = "via web1 (sub-Sump)";
    const id = store.seed("Payments", true);
    await mount();
    const group = itemOf(`ds:${id}:s1`);
    expect(group?.getAttribute("aria-label")).toBe("Data Sources");
    // Under the parent, not among the Log Sumps.
    expect(itemOf(`s:${id}:web1`)).toBeNull();
    expect(group?.closest(`[data-id="s:${id}:s1"]`)).not.toBeNull();
    const mark = (c: string) => rowOf(`cs:${id}:${c}`)?.querySelector(".pn-mark")?.textContent;
    const label = (c: string) => itemOf(`cs:${id}:${c}`)?.getAttribute("aria-label");
    expect(mark("web1")).toBeUndefined();
    expect(label("web1")).toBe("web1 (sub-Sump)");
    expect(mark("web2")).toBe("⚠");
    expect(rowOf(`cs:${id}:web2`)?.title).toBe(
      "web2 (sub-Sump): unreachable: web2 does not answer deploy@host since 14:02",
    );
    expect(rowOf(`cs:${id}:web2`)?.dataset.muted).toBe("true");
    expect(mark("web3")).toBe("⏳");
    expect(label("web3")).toBe("web3 (sub-Sump), provisioning");
    expect(mark("web4")).toBeUndefined();
    expect(label("web4")).toBe("web4 (sub-Sump), unknown: deploy@host does not answer");
    expect(rowOf(`cs:${id}:web4`)?.dataset.muted).toBe("true");
    expect(mark("web5")).toBe("⏳");
    // A sub-Sump node has no children of its own.
    expect(itemOf(`cs:${id}:web1`)?.getAttribute("aria-expanded")).toBeNull();
    // The parent's stream says who collects it.
    expect(itemOf(`st:${id}:s1:str-api`)?.getAttribute("aria-label")).toBe("api via sub-Sump");
    // Clicking or opening a sub-Sump never makes it the tab's Sump.
    await act(async () => rowOf(`cs:${id}:web1`)?.click());
    await act(async () =>
      rowOf(`cs:${id}:web1`)?.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })),
    );
    expect(store.select).not.toHaveBeenCalledWith(id, "web1");
    expect(store.openTab).not.toHaveBeenCalledWith(`p:${id}`, "web1", undefined);
  });

  it("TEST-000322-sJpO9KMY: a sub-Sump's menu is Remove Sub-Sump…, red and last, confirmed, Cancel first", async () => {
    store.opts.children = [sub("web1", "active")];
    const id = store.seed("Payments", true);
    await mount();
    const entries = await menuOf(`cs:${id}:web1`);
    expect(entries.map((e) => [e.textContent, e.dataset.danger === "true"])).toEqual([
      ["Sub-Sump Settings…", false],
      ["Remove Sub-Sump…", true],
    ]);
    await act(async () => entries[entries.length - 1]?.click());
    const dialog = document.querySelector("#dlg-confirm-delete");
    const uninstall = () =>
      act(async () =>
        document
          .querySelectorAll<HTMLInputElement>('#dlg-confirm-delete input[name="remove-way"]')[1]
          ?.click(),
      );
    expect(dialog?.textContent).toContain("web1 (sub-Sump) keeps running on");
    await uninstall();
    expect(dialog?.textContent).toContain("deploy@host uninstalls web1 (sub-Sump) from its host");
    const buttons = [...(dialog?.querySelectorAll("button") ?? [])];
    expect(buttons.slice(-2).map((b) => b.textContent)).toEqual([
      "Cancel",
      "Uninstall web1 (sub-Sump)",
    ]);
    await act(async () => buttons.slice(-2)[0]?.click());
    expect(store.deleteSump).not.toHaveBeenCalled();
    // The Delete key asks the same, and confirming deletes it through the store.
    const row = itemOf(`cs:${id}:web1`);
    await act(async () => row?.focus());
    await key(row, "Delete");
    await uninstall();
    const confirm = [...document.querySelectorAll("#dlg-confirm-delete button")].slice(-1)[0];
    await act(async () => (confirm as HTMLButtonElement | undefined)?.click());
    await flush();
    expect(store.deleteSump).toHaveBeenCalledWith("web1");
  });

  it("TEST-000324-sJpO9KMY: a stream that already has a sub-Sump cannot get another", async () => {
    store.opts.via = "via web1 (sub-Sump)";
    const id = store.seed("Payments", true);
    await mount();
    const entry = (await menuOf(`st:${id}:s1:str-api`)).find(
      (e) => e.textContent === "Add Sub-Sump…",
    );
    expect(entry?.disabled || entry?.getAttribute("aria-disabled") === "true").toBe(true);
  });
});

describe("REQ-000144-sJpO9KMY: data sources as hosts, with what they collect (FR-000437 to FR-000439)", () => {
  const SOURCE = "ssh:ops@web1:22";
  const at = `s1:c:${encodeURIComponent(SOURCE)}`;
  const rowOf = (id: string) => host.querySelector<HTMLElement>(`[data-id="${id}"] > .pn-row`);
  const itemOf = (id: string) => host.querySelector<HTMLElement>(`[data-id="${id}"]`);
  const menuOf = async (id: string) => {
    await act(async () =>
      rowOf(id)?.dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, clientX: 5, clientY: 5 }),
      ),
    );
    await flush();
    return [...document.querySelectorAll<HTMLButtonElement>('#ctxmenu [role="menuitem"]')];
  };
  const labels = async (id: string) => {
    const got = (await menuOf(id)).map((e) => e.textContent);
    await key(document.querySelector("#ctxmenu"), "Escape");
    return got;
  };
  const choose = async (id: string, label: string) => {
    const entry = (await menuOf(id)).find((e) => e.textContent === label);
    expect(entry, label).toBeDefined();
    await act(async () => entry?.click());
    await flush();
  };
  const collects = (more: Partial<CollectedView> = {}): CollectedView => ({
    kind: "ssh",
    containers: ["nginx", "api:blue"],
    services: ["jobs"],
    paused: false,
    ...more,
  });
  const sub = (extra: Partial<PanelSumpView> = {}): PanelSumpView => ({
    id: "web1",
    label: "web1 (sub-Sump)",
    state: "active",
    selected: false,
    live: "active",
    problem: null,
    recording: false,
    stale: false,
    streams: [],
    events: [],
    parent: "s1",
    host: "web1",
    version: "0.9.0",
    ...extra,
  });
  const seed = () => {
    store.opts.source = SOURCE;
    store.opts.collected = collects();
    return store.seed("Payments", true);
  };

  it("TEST-000442-sJpO9KMY: a host lists what it collects, services first, unfolded once", async () => {
    store.opts.source = SOURCE;
    const id = store.seed("Payments", true);
    await mount();
    const row = `st:${id}:s1:${SOURCE}`;
    // Not answered yet: a host and nothing under it.
    expect(itemOf(row)?.getAttribute("aria-expanded")).toBeNull();
    store.opts.collected = collects();
    await act(async () => void (await store.refresh()));
    expect(itemOf(row)?.getAttribute("aria-expanded")).toBe("true");
    const names = [...(itemOf(row)?.querySelectorAll('[role="treeitem"]') ?? [])].map((r) =>
      r.getAttribute("aria-label"),
    );
    expect(names).toEqual(["jobs", "nginx", "api:blue"]);
    // Folded by the user, it stays so at the next answer.
    await act(async () => itemOf(row)?.focus());
    await key(itemOf(row), "ArrowLeft");
    await act(async () => void (await store.refresh()));
    expect(itemOf(row)?.getAttribute("aria-expanded")).toBe("false");
  });

  it("TEST-000442-sJpO9KMY: a host says it is paused, or has no containers", async () => {
    store.opts.source = SOURCE;
    store.opts.collected = collects({ containers: [], services: [], paused: true });
    const id = store.seed("Payments", true);
    await mount();
    expect(itemOf(`st:${id}:s1:${SOURCE}`)?.getAttribute("aria-label")).toBe(
      "api paused, no containers",
    );
  });

  // By the host it runs on until its parent names the data source, then by that.
  it.each([
    ["its host", sub()],
    ["the data source its parent names", sub({ host: "elsewhere", stream: SOURCE })],
  ])(
    "TEST-000443-sJpO9KMY: a sub-Sump, found by %s, is said on its host's row and menu, with no row of its own",
    async (_by, child) => {
      store.opts.children = [
        { ...child, live: "unreachable", reason: "web1 does not answer deploy@host" },
      ];
      store.opts.via = "via web1 (sub-Sump)";
      const id = seed();
      await mount();
      const row = `st:${id}:s1:${SOURCE}`;
      expect(itemOf(`cs:${id}:web1`)).toBeNull();
      expect(rowOf(row)?.querySelector(".pn-detail")?.textContent).toBe("via sub-Sump");
      expect(rowOf(row)?.querySelector(".pn-mark")?.textContent).toBe("⚠");
      expect(rowOf(row)?.title).toBe(
        "api via sub-Sump: web1 (sub-Sump): unreachable: web1 does not answer deploy@host; version 0.9.0",
      );
      expect(await labels(row)).toEqual([
        "Show in Tab",
        "Choose Containers…",
        "New Event…",
        "Pause Collecting",
        "Remove Data Source…",
        "Sub-Sump Settings…",
        "Remove Sub-Sump…",
      ]);
    },
  );

  it("TEST-000444-sJpO9KMY: the Sump's own host has neither a sub-Sump nor a removal; a log-sump's host, no sub-Sump", async () => {
    store.opts.source = "self";
    store.opts.collected = collects({ kind: "self" });
    let id = store.seed("Payments", true);
    await mount();
    const own = ["Show in Tab", "Choose Containers…", "New Event…", "Pause Collecting"];
    expect(await labels(`st:${id}:s1:self`)).toEqual(own);
    // The Delete key asks nothing either, and says why.
    await act(async () => itemOf(`st:${id}:s1:self`)?.focus());
    await key(itemOf(`st:${id}:s1:self`), "Delete");
    expect(props.onNode).not.toHaveBeenCalled();
    expect(said.slice(-1)[0]).toMatch(/own host: pause it instead of removing it/);
    store.opts.source = "logsump:x";
    store.opts.collected = collects({ kind: "logsump" });
    id = store.seed("Other", true);
    await act(async () => void (await store.refresh()));
    expect(await labels(`st:${id}:s1:logsump:x`)).toEqual([...own, "Remove Data Source…"]);
  });

  it("TEST-000444-sJpO9KMY: a container's menu shows its logs, makes an event on it, copies its name and stops collecting it", async () => {
    const id = seed();
    await mount();
    const row = `ct:${id}:${at}:api:blue`;
    const target = { sump: "s1", stream: SOURCE, container: "api:blue" };
    expect(await labels(row)).toEqual([
      "Show Logs",
      "New Event on This…",
      "Copy Name",
      "Stop Collecting",
    ]);
    for (const [label, action] of [
      ["Show Logs", "show-logs"],
      ["New Event on This…", "create-event"],
      ["Stop Collecting", "stop-collecting"],
    ] as const) {
      await choose(row, label);
      expect(props.onNode).toHaveBeenLastCalledWith(action, target);
    }
    // Opened (a double click, Enter), it shows its logs.
    props.onNode.mockClear();
    await act(async () => rowOf(row)?.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })));
    expect(props.onNode).toHaveBeenCalledWith("show-logs", target);
    const writeText = vi.fn(async () => {});
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    await choose(row, "Copy Name");
    vi.unstubAllGlobals();
    expect(writeText).toHaveBeenCalledWith("api:blue");
    expect(said.slice(-1)[0]).toBe("Copied to clipboard");
  });

  it("TEST-000444-sJpO9KMY: a service's menu has neither logs nor an event; nothing is asked of a Sump being uninstalled", async () => {
    const id = seed();
    await mount();
    const row = `ct:${id}:s1:s:${encodeURIComponent(SOURCE)}:jobs`;
    expect(await labels(row)).toEqual(["Copy Name", "Stop Collecting"]);
    await choose(row, "Stop Collecting");
    expect(props.onNode).toHaveBeenLastCalledWith("stop-collecting", {
      sump: "s1",
      stream: SOURCE,
      service: "jobs",
    });
    store.opts.sumpState = "uninstalling";
    await act(async () => void (await store.refresh()));
    const entries = await menuOf(`ct:${id}:${at}:nginx`);
    expect(entries.map((e) => [e.textContent, e.disabled])).toEqual([
      ["Show Logs", true],
      ["New Event on This…", true],
      ["Copy Name", false],
      ["Stop Collecting", true],
    ]);
  });
});

describe("Phase 2 of hierarchical Sumps: a sub-Sump's replication in the tree (design 5.4, 5.5, 6)", () => {
  const rowOf = (id: string) => host.querySelector<HTMLElement>(`[data-id="${id}"] > .pn-row`);
  const itemOf = (id: string) => host.querySelector<HTMLElement>(`[data-id="${id}"]`);
  const detailOf = (id: string) => rowOf(id)?.querySelector(".pn-detail")?.textContent;
  /** Local time today, as the tree says it in HH:MM. */
  const at = (h: number, m: number) => new Date(2026, 11, 18, h, m).getTime();
  const sub = (
    id: string,
    extra: Partial<PanelSumpView> = {},
    replication: Partial<NonNullable<PanelSumpView["replication"]>> | null = {},
  ): PanelSumpView => ({
    id,
    label: `${id} (sub-Sump)`,
    state: "active",
    selected: false,
    live: "active",
    problem: null,
    recording: false,
    stale: false,
    streams: [],
    events: [],
    parent: "s1",
    version: "0.9.0",
    ...(replication === null
      ? {}
      : {
          replication: {
            clockOffsetMs: 0,
            lastContactAt: at(14, 5),
            replicatedUntil: at(14, 4),
            gaps: [],
            dropped: 0,
            ...replication,
          },
        }),
    ...extra,
  });

  it("TEST-000328-sJpO9KMY: a sub-Sump with gaps says records lost on its node, the ranges in its tooltip", async () => {
    const gap = (h: number, source: string) => ({
      source,
      kind: "log",
      from: at(h, 10),
      to: at(h, 55),
    });
    store.opts.children = [
      sub("web1", {}, { gaps: [gap(3, "nginx"), gap(5, "api")] }),
      sub("web2", {}, { gaps: [1, 2, 3, 4, 5].map((h) => gap(h, "api")) }),
      sub("web3"),
    ];
    const id = store.seed("Payments", true);
    await mount();
    expect(detailOf(`cs:${id}:web1`)).toBe("records lost");
    const title = rowOf(`cs:${id}:web1`)?.title ?? "";
    expect(title).toContain("records lost between 03:10 and 03:55 (nginx)");
    expect(title).toContain("records lost between 05:10 and 05:55 (api)");
    // Said as text too, not only shown.
    expect(itemOf(`cs:${id}:web1`)?.getAttribute("aria-label")).toContain(
      "records lost between 03:10 and 03:55 (nginx)",
    );
    // At most three ranges, then how many more.
    const many = rowOf(`cs:${id}:web2`)?.title ?? "";
    expect(many.match(/records lost between/g)).toHaveLength(3);
    expect(many).toContain("records lost between 03:10 and 03:55 (api); and 2 more");
    expect(many).not.toContain("04:10 and 04:55");
    // No gap: nothing on the node.
    expect(detailOf(`cs:${id}:web3`)).toBeUndefined();
    expect(rowOf(`cs:${id}:web3`)?.title).not.toContain("records lost");
  });

  it("TEST-000329-sJpO9KMY: a clock offset over 2 s is shown on the node; under it, only in the tooltip", async () => {
    store.opts.children = [
      sub("web1", {}, { clockOffsetMs: 3_200 }),
      sub("web2", {}, { clockOffsetMs: -140 }),
      sub("web3", {}, { clockOffsetMs: -2_500 }),
      sub("web4", {}, { clockOffsetMs: 2_000 }),
    ];
    const id = store.seed("Payments", true);
    await mount();
    expect(detailOf(`cs:${id}:web1`)).toBe("clock +3.2 s");
    expect(rowOf(`cs:${id}:web1`)?.title).toContain("clock 3.2 s ahead");
    expect(detailOf(`cs:${id}:web2`)).toBeUndefined();
    expect(rowOf(`cs:${id}:web2`)?.title).toBe(
      "web2 (sub-Sump): version 0.9.0; clock 140 ms behind; last contact 14:05",
    );
    expect(detailOf(`cs:${id}:web3`)).toBe("clock -2.5 s");
    expect(rowOf(`cs:${id}:web3`)?.title).toContain("clock 2.5 s behind");
    // 2 s exactly is not over 2 s.
    expect(detailOf(`cs:${id}:web4`)).toBeUndefined();
    expect(rowOf(`cs:${id}:web4`)?.title).toContain("clock 2.0 s ahead");
  });

  it("TEST-000330-sJpO9KMY: a sub-Sump of another version shows needs upgrading, ⚠ grey", async () => {
    store.opts.children = [
      sub("web1", {
        needsUpgrade: true,
        version: "0.8.0",
        reason:
          "needs upgrading: it runs 0.8.0, not deploy@host's version, so deploy@host does not copy its records",
      }),
      // An older parent's report: version_ok false carried as needsUpgrade, no reason of its own.
      sub("web2", { needsUpgrade: true }, null),
      // Unknown while its parent is silent: the last report does not say it needs upgrading.
      sub("web3", { needsUpgrade: true, live: "unknown", reason: "deploy@host does not answer" }),
    ];
    const id = store.seed("Payments", true);
    await mount();
    const mark = (c: string) => rowOf(`cs:${id}:${c}`)?.querySelector(".pn-mark")?.textContent;
    expect(mark("web1")).toBe("⚠");
    expect(rowOf(`cs:${id}:web1`)?.dataset.muted).toBe("true");
    expect(detailOf(`cs:${id}:web1`)).toBe("needs upgrading");
    expect(itemOf(`cs:${id}:web1`)?.getAttribute("aria-label")).toContain(
      ", needs upgrading: it runs 0.8.0, not deploy@host's version",
    );
    expect(mark("web2")).toBe("⚠");
    expect(rowOf(`cs:${id}:web2`)?.title).toBe(
      "web2 (sub-Sump) needs upgrading: needs upgrading; version 0.9.0",
    );
    expect(mark("web3")).toBeUndefined();
    expect(detailOf(`cs:${id}:web3`)).toBeUndefined();
  });

  it("a sub-Sump reported by an older parent, without replication, is drawn as in phase 1", async () => {
    store.opts.children = [
      sub("web1", { version: null }, null),
      { ...sub("web2", {}, null), version: undefined },
      sub("web3", { live: "unreachable", reason: "web3 does not answer" }, null),
    ];
    store.opts.via = "via web3 (sub-Sump)";
    store.opts.viaSilent = { dataUntil: null };
    const id = store.seed("Payments", true);
    await mount();
    expect(itemOf(`cs:${id}:web1`)?.getAttribute("aria-label")).toBe("web1 (sub-Sump)");
    expect(rowOf(`cs:${id}:web1`)?.title).toBe("web1 (sub-Sump)");
    expect(detailOf(`cs:${id}:web1`)).toBeUndefined();
    expect(rowOf(`cs:${id}:web2`)?.title).toBe("web2 (sub-Sump)");
    expect(rowOf(`cs:${id}:web3`)?.title).toBe(
      "web3 (sub-Sump): unreachable: web3 does not answer; version 0.9.0",
    );
    // No time known: the stream says only that it is not answering.
    expect(detailOf(`st:${id}:s1:str-api`)).toBe("via sub-Sump: not answering");
  });

  it("the stream a sub-Sump collects says since when it has no data while the sub-Sump is unreachable", async () => {
    store.opts.children = [
      sub("web1", { live: "unreachable", reason: "web1 does not answer deploy@host since 14:02" }),
    ];
    store.opts.via = "via web1 (sub-Sump)";
    store.opts.viaSilent = { dataUntil: at(14, 1) };
    const id = store.seed("Payments", true);
    await mount();
    expect(detailOf(`st:${id}:s1:str-api`)).toBe("via sub-Sump: no data since 14:01");
    expect(itemOf(`st:${id}:s1:str-api`)?.getAttribute("aria-label")).toBe(
      "api via sub-Sump: no data since 14:01",
    );
  });

  it("the tooltip says refused records, last contact and version", async () => {
    store.opts.children = [sub("web1", {}, { dropped: 4, clockOffsetMs: null })];
    const id = store.seed("Payments", true);
    await mount();
    expect(rowOf(`cs:${id}:web1`)?.title).toBe(
      "web1 (sub-Sump): version 0.9.0; last contact 14:05; 4 records refused by its parent",
    );
  });
});

describe("Phase 3 of hierarchical Sumps: Update…, Remove Sub-Sump…, a parent's delete, orphans", () => {
  const rowOf = (id: string) => host.querySelector<HTMLElement>(`[data-id="${id}"] > .pn-row`);
  const itemOf = (id: string) => host.querySelector<HTMLElement>(`[data-id="${id}"]`);
  const menuOf = async (id: string) => {
    await act(async () =>
      rowOf(id)?.dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, clientX: 5, clientY: 5 }),
      ),
    );
    return [...document.querySelectorAll<HTMLButtonElement>('#ctxmenu [role="menuitem"]')];
  };
  const labels = (entries: HTMLButtonElement[]) => entries.map((e) => e.textContent);
  const sub = (id: string, extra: Partial<PanelSumpView> = {}): PanelSumpView => ({
    id,
    label: `${id} (sub-Sump)`,
    state: "active",
    selected: false,
    live: "active",
    problem: null,
    recording: false,
    stale: false,
    streams: [],
    events: [],
    parent: "s1",
    host: id,
    ...extra,
  });
  const dialog = () => document.querySelector<HTMLDialogElement>("#dlg-confirm-delete");
  const button = (text: string) =>
    [...(dialog()?.querySelectorAll("button") ?? [])].find((b) => b.textContent === text);

  it("TEST-000338, TEST-000448, TEST-000450-sJpO9KMY: Upgrade Sub-Sump… is on the menu while it can be done, in its settings always", async () => {
    store.opts.children = [sub("web1", { needsUpgrade: true }), sub("web2")];
    const id = store.seed("Payments", true);
    await mount();
    const about = async (child: string) => {
      const entry = (await menuOf(`cs:${id}:${child}`)).find(
        (e) => e.textContent === "Sub-Sump Settings…",
      );
      await act(async () => entry?.click());
      await flush();
      return [
        document.querySelector<HTMLButtonElement>("#us-upgrade")?.disabled,
        document.querySelector("#us-upgrade-about")?.textContent,
      ];
    };
    expect(labels(await menuOf(`cs:${id}:web1`))).toEqual([
      "Upgrade Sub-Sump…",
      "Sub-Sump Settings…",
      "Remove Sub-Sump…",
    ]);
    expect((await about("web1"))[0]).toBe(false);
    // TEST-000393-sJpO9KMY: named as the tree shows it, with no key to replace.
    expect(document.querySelector("#dlg-edit-sump h2")?.textContent).toBe(
      "Sub-Sump Settings: web1 (sub-Sump)",
    );
    expect(document.querySelector("#us-key")).toBeNull();
    expect(labels(await menuOf(`cs:${id}:web2`))).toEqual([
      "Sub-Sump Settings…",
      "Remove Sub-Sump…",
    ]);
    expect(await about("web2")).toEqual([
      true,
      "web2 (sub-Sump) already runs deploy@host's version",
    ]);
    // Its parent does not answer: not offered, its settings saying so.
    store.opts.parentLive = "unreachable";
    await act(async () => void (await store.refresh()));
    expect(labels(await menuOf(`cs:${id}:web1`))).not.toContain("Upgrade Sub-Sump…");
    expect(await about("web1")).toEqual([true, "deploy@host does not answer"]);
  });

  it("TEST-000338-sJpO9KMY, TEST-000387-sJpO9KMY: Upgrade… confirms, asks the store (the parent) to upgrade it, then says the result", async () => {
    store.opts.children = [sub("web1", { needsUpgrade: true })];
    const id = store.seed("Payments", true);
    await mount();
    const entries = await menuOf(`cs:${id}:web1`);
    await act(async () => entries[0]?.click());
    expect(dialog()?.textContent).toContain(
      "deploy@host pulls its own image on web1 and recreates web1 (sub-Sump) with it",
    );
    expect(dialog()?.textContent).toContain("data is kept");
    await act(async () => button("Upgrade web1 (sub-Sump)")?.click());
    await flush();
    expect(store.upgradeChild).toHaveBeenCalledWith("web1");
    expect(said).toContain("Asking deploy@host to upgrade web1 (sub-Sump)…");
    expect(said).toContain("Upgraded web1 (sub-Sump) to deploy@host's version; its data was kept.");
  });

  it("TEST-000338-sJpO9KMY: a sub-Sump being upgraded is busy: the spinner and what is going on, its actions off", async () => {
    store.opts.children = [sub("web1", { busy: "being upgraded", needsUpgrade: true })];
    const id = store.seed("Payments", true);
    await mount();
    expect(rowOf(`cs:${id}:web1`)?.textContent).toContain("⏳");
    // The row's state is in its accessible name.
    expect(itemOf(`cs:${id}:web1`)?.getAttribute("aria-label")).toMatch(/, being upgraded/);
    const entries = await menuOf(`cs:${id}:web1`);
    expect(entries.every((e) => e.disabled || e.getAttribute("aria-disabled") === "true")).toBe(
      true,
    );
  });

  it("TEST-000339-sJpO9KMY: Remove Sub-Sump… names the sub-Sump, its host and what follows, then detaches it", async () => {
    store.opts.children = [sub("web1")];
    const id = store.seed("Payments", true);
    await mount();
    const entry = (await menuOf(`cs:${id}:web1`)).find((e) => e.textContent === "Remove Sub-Sump…");
    await act(async () => entry?.click());
    const text = dialog()?.textContent ?? "";
    expect(text).toContain("Remove web1 (sub-Sump)?");
    expect(text).toContain("web1 (sub-Sump) keeps running on web1, owned by you.");
    expect(text).toContain("It is no longer fed into deploy@host");
    expect(text).toContain("web1 (sub-Sump) leaves Payments.");
    // Since the user's decision on FR-000339, the Reconnect… dialog opens next.
    expect(text).toContain(
      "Then the Reconnect… dialog opens, to add it back to Payments as an ordinary Sump; if you cancel it, web1 (sub-Sump) is no longer in the app.",
    );
    // Cancel first and focused; nothing asked.
    const buttons = [...(dialog()?.querySelectorAll("button") ?? [])].slice(-2);
    expect(buttons.map((b) => b.textContent)).toEqual(["Cancel", "Leave web1 (sub-Sump) Running"]);
    await act(async () => buttons[1]?.click());
    await flush();
    expect(store.detachChild).toHaveBeenCalledWith("web1");
    expect(said).toContain("web1 (sub-Sump) keeps running on its own");
  });

  it("TEST-000340-sJpO9KMY: Remove Log Sump… on a parent lists each sub-Sump, uninstall chosen, keep offered, and sends the choices", async () => {
    store.opts.children = [sub("web1"), sub("web2")];
    const id = store.seed("Payments", true);
    await mount();
    const entry = (await menuOf(`s:${id}:s1`)).find((e) => e.textContent === "Remove Log Sump…");
    await act(async () => entry?.click());
    await flush();
    await act(async () =>
      dialog()?.querySelectorAll<HTMLInputElement>('input[name="remove-way"]')[1]?.click(),
    );
    const sets = [...(dialog()?.querySelectorAll("fieldset:not(.pn-ways)") ?? [])];
    expect(sets.map((f) => f.querySelector("legend")?.textContent)).toEqual([
      "web1 (sub-Sump), under deploy@host",
      "web2 (sub-Sump), under deploy@host",
    ]);
    for (const f of sets) {
      const radios = [...f.querySelectorAll<HTMLInputElement>('input[type="radio"]')];
      expect(radios.map((r) => [r.parentElement?.textContent, r.checked])).toEqual([
        ["Uninstall it too", true],
        ["Keep it running on its own", false],
      ]);
    }
    const keep = sets[1]?.querySelector<HTMLInputElement>('input[value="detach"]');
    await act(async () => keep?.click());
    await act(async () => button("Uninstall deploy@host")?.click());
    await flush();
    expect(store.deleteSump).toHaveBeenCalledWith("s1", {
      children: { web1: "uninstall", web2: "detach" },
    });
  });

  it("TEST-000340-sJpO9KMY: a failure part-way shows the steps done and failed, and what stays", async () => {
    store.opts.children = [sub("web1"), sub("web2")];
    store.opts.deleteFails = true;
    const id = store.seed("Payments", true);
    await mount();
    const entry = (await menuOf(`s:${id}:s1`)).find((e) => e.textContent === "Remove Log Sump…");
    await act(async () => entry?.click());
    await flush();
    await act(async () =>
      dialog()?.querySelectorAll<HTMLInputElement>('input[name="remove-way"]')[1]?.click(),
    );
    await act(async () => button("Uninstall deploy@host")?.click());
    await flush();
    const steps = document.querySelector<HTMLDialogElement>("#dlg-delete-steps");
    expect(steps?.open).toBe(true);
    expect([...(steps?.querySelectorAll("li") ?? [])].map((li) => li.textContent)).toEqual([
      "✓ Uninstall web1 (sub-Sump) through deploy@host",
      "✗ Uninstall web2 (sub-Sump) through deploy@host: refused",
    ]);
    expect(steps?.textContent).toContain(
      "deploy@host stays in Payments; the sub-Sumps already handled have left it.",
    );
  });

  it("TEST-000340-sJpO9KMY: Delete Project… lists the sub-Sumps with the same choices, before the project's removal", async () => {
    store.opts.children = [sub("web1")];
    const id = store.seed("Payments", true);
    await mount();
    const entry = (await menuOf(`p:${id}`)).find((e) =>
      e.textContent?.startsWith("Delete Project…"),
    );
    await act(async () => entry?.click());
    expect(dialog()?.textContent).toContain("deploy@host's sub-Sumps are handled first");
    const keep = dialog()?.querySelector<HTMLInputElement>('fieldset input[value="detach"]');
    expect(
      dialog()?.querySelector<HTMLInputElement>('fieldset input[value="uninstall"]')?.checked,
    ).toBe(true);
    await act(async () => keep?.click());
    await act(async () => button("Delete Payments")?.click());
    await flush();
    expect(store.remove).toHaveBeenCalledWith(id, { children: { web1: "detach" } });
  });

  it("TEST-000341-sJpO9KMY: an unreachable parent is only taken out; the dialog says its sub-Sumps stay orphaned", async () => {
    store.opts.children = [sub("web1", { live: "unknown" })];
    store.opts.parentLive = "unreachable";
    const id = store.seed("Payments", true);
    await mount();
    const entry = (await menuOf(`s:${id}:s1`)).find((e) => e.textContent === "Remove Log Sump…");
    await act(async () => entry?.click());
    expect(dialog()?.textContent).toContain("deploy@host does not answer");
    expect(dialog()?.textContent).toContain(
      "stay in Payments as orphaned sub-Sumps: web1 (sub-Sump)",
    );
    expect(dialog()?.querySelector("fieldset")).toBeNull();
    await act(async () => button("Remove deploy@host")?.click());
    await flush();
    expect(store.deleteSump).toHaveBeenCalledWith("s1", { takeOut: true });
  });

  it("TEST-000341-sJpO9KMY: orphaned sub-Sumps are in an Orphaned Sub-Sumps group, with Reconnect… and Remove Sub-Sump… only", async () => {
    const { parent: _p, ...orphan } = sub("web1", {
      state: "orphaned",
      live: null,
      remote: { target: "ops@web1", sshPort: 22, sumpPort: 8775 },
    });
    store.opts.children = [orphan];
    const id = store.seed("Payments", true);
    await mount();
    expect(rowOf(`p:${id}/orphans`)?.textContent).toContain("Orphaned Sub-Sumps");
    // Not under Log Sumps, nor under its old parent.
    expect(itemOf(`s:${id}:web1`)).toBeNull();
    expect(itemOf(`cs:${id}:web1`)).toBeNull();
    expect(rowOf(`os:${id}:web1`)?.textContent).toContain("⚠");
    const entries = await menuOf(`os:${id}:web1`);
    expect(entries.map((e) => [e.textContent, e.dataset.danger === "true"])).toEqual([
      ["Reconnect…", false],
      ["Remove Sub-Sump…", true],
    ]);
    await act(async () => entries[0]?.click());
    const reconnect = document.querySelector<HTMLDialogElement>("#dlg-reconnect-sump");
    expect(reconnect?.open).toBe(true);
    expect(reconnect?.textContent).toContain("Its parent left the project");
    expect(reconnect?.querySelector<HTMLInputElement>("input")?.value).toBe("ops@web1");
    await act(async () =>
      [...(reconnect?.querySelectorAll("button") ?? [])]
        .find((b) => b.textContent === "Cancel")
        ?.click(),
    );
    // TEST-000389-sJpO9KMY: Remove from Project… confirms first; Cancel changes nothing.
    const confirmDialog = () => document.querySelector<HTMLDialogElement>("#dlg-confirm-delete");
    const press = (text: string) =>
      act(async () =>
        [...(confirmDialog()?.querySelectorAll("button") ?? [])]
          .find((b) => b.textContent === text)
          ?.click(),
      );
    const again = await menuOf(`os:${id}:web1`);
    await act(async () => again[1]?.click());
    expect(confirmDialog()?.textContent).toContain("Remove web1 (sub-Sump) from Payments?");
    expect(confirmDialog()?.textContent).toContain("It keeps running on its host");
    await press("Cancel");
    expect(store.deleteSump).not.toHaveBeenCalled();
    await act(async () => (await menuOf(`os:${id}:web1`))[1]?.click());
    await press("Remove web1 (sub-Sump)");
    await flush();
    expect(store.deleteSump).toHaveBeenCalledWith("web1");
  });
});

describe("TEST-000390-sJpO9KMY: group, stream and event items follow their Sump's state", () => {
  const menuAt = async (row: string) => {
    await act(async () =>
      host
        .querySelector<HTMLElement>(`[data-id="${row}"] > .pn-row`)
        ?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 5, clientY: 5 })),
    );
    await flush();
    const entries = [...document.querySelectorAll<HTMLButtonElement>('#ctxmenu [role="menuitem"]')];
    const got = entries.map((e) => [e.textContent, e.disabled, e.title]);
    await key(document.querySelector("#ctxmenu"), "Escape");
    return got;
  };

  it("disables the stream items of an imported Sump, saying to reconnect it; events stay", async () => {
    store.opts.sumpState = "needs-reconnect";
    const id = store.seed("Payments", true);
    await mount();
    for (const [, disabled, title] of await menuAt(`ds:${id}:s1`)) {
      expect(disabled).toBe(true);
      expect(title).toBe("Reconnect deploy@host first");
    }
    for (const [, disabled] of await menuAt(`st:${id}:s1:str-api`)) expect(disabled).toBe(true);
    for (const [, disabled] of await menuAt(`es:${id}:s1`)) expect(disabled).toBe(false);
  });

  it("disables every group, stream and event item while the Sump is being uninstalled", async () => {
    store.opts.sumpState = "uninstalling";
    const id = store.seed("Payments", true);
    await mount();
    for (const row of [`ds:${id}:s1`, `st:${id}:s1:str-api`, `es:${id}:s1`, `ev:${id}:s1:evt-1`])
      for (const [, disabled, title] of await menuAt(row)) {
        expect(disabled, row).toBe(true);
        expect(title).toBe("deploy@host is being uninstalled");
      }
  });

  it("leaves them enabled on a Sump that answers", async () => {
    const id = store.seed("Payments", true);
    await mount();
    for (const [, disabled] of await menuAt(`ds:${id}:s1`)) expect(disabled).toBe(false);
    for (const [, disabled] of await menuAt(`ev:${id}:s1:evt-1`)) expect(disabled).toBe(false);
  });
});

describe("TEST-000391-sJpO9KMY: Check Again on a Sump that does not answer", () => {
  const entriesOf = async (row: string) => {
    await act(async () =>
      host
        .querySelector<HTMLElement>(`[data-id="${row}"] > .pn-row`)
        ?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 5, clientY: 5 })),
    );
    await flush();
    return [...document.querySelectorAll<HTMLButtonElement>('#ctxmenu [role="menuitem"]')];
  };

  it("is offered only while the Sump does not answer, and says what the probe found", async () => {
    store.opts.parentLive = "unreachable";
    const id = store.seed("Payments", true);
    await mount();
    let entries = await entriesOf(`s:${id}:s1`);
    expect(entries[0]?.textContent).toBe("Check Again");
    // Still silent.
    await act(async () => entries[0]?.click());
    await flush();
    expect(store.revalidate).toHaveBeenCalledWith("s1");
    expect(said).toContain("Asking deploy@host again…");
    expect(said.slice(-1)[0]).toBe("deploy@host still does not answer: Not answering: timed out.");
    // It answers now.
    store.revalidate.mockImplementationOnce(async () => {
      store.opts.parentLive = "active";
      return store.refresh();
    });
    entries = await entriesOf(`s:${id}:s1`);
    await act(async () => entries[0]?.click());
    await flush();
    expect(said.slice(-1)[0]).toBe("deploy@host answers again.");
    entries = await entriesOf(`s:${id}:s1`);
    expect(entries.map((e) => e.textContent)).not.toContain("Check Again");
  });
});

describe("TEST-000389-sJpO9KMY: a missing file's Remove from Project… confirms first", () => {
  it("asks from the menu and from the Delete key; Cancel changes nothing, confirming removes it", async () => {
    store.opts.gone = true;
    const id = store.seed("Payments", true);
    await mount();
    const row = `m:${id}:gone.recording`;
    const rowEl = () => host.querySelector<HTMLElement>(`[data-id="${row}"] > .pn-row`);
    const confirmDialog = () => document.querySelector<HTMLDialogElement>("#dlg-confirm-delete");
    const press = (text: string) =>
      act(async () =>
        [...(confirmDialog()?.querySelectorAll("button") ?? [])]
          .find((b) => b.textContent === text)
          ?.click(),
      );
    await act(async () =>
      rowEl()?.dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, clientX: 5, clientY: 5 }),
      ),
    );
    const entries = [...document.querySelectorAll<HTMLButtonElement>('#ctxmenu [role="menuitem"]')];
    expect(entries.map((e) => e.textContent)).toEqual(["Remove from Project…"]);
    await act(async () => entries[0]?.click());
    expect(confirmDialog()?.textContent).toContain("Remove gone.recording from Payments?");
    await press("Cancel");
    expect(store.removeMissing).not.toHaveBeenCalled();
    const item = host.querySelector<HTMLElement>(`[data-id="${row}"]`);
    await act(async () => item?.focus());
    await key(item, "Delete");
    expect(confirmDialog()?.textContent).toContain("Remove gone.recording from Payments?");
    await press("Remove gone.recording");
    await flush();
    expect(store.removeMissing).toHaveBeenCalledWith(row);
  });
});

describe("Phase 3 of hierarchical Sumps, the user's decisions: Reconnect… after a detach, any unreachable Sump taken out", () => {
  const rowOf = (id: string) => host.querySelector<HTMLElement>(`[data-id="${id}"] > .pn-row`);
  const menuOf = async (id: string) => {
    await act(async () =>
      rowOf(id)?.dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, clientX: 5, clientY: 5 }),
      ),
    );
    return [...document.querySelectorAll<HTMLButtonElement>('#ctxmenu [role="menuitem"]')];
  };
  const confirmDialog = () => document.querySelector<HTMLDialogElement>("#dlg-confirm-delete");
  const reconnectDialog = () => document.querySelector<HTMLDialogElement>("#dlg-reconnect-sump");
  const press = async (dialog: HTMLDialogElement | null, text: string) =>
    act(async () =>
      [...(dialog?.querySelectorAll("button") ?? [])].find((b) => b.textContent === text)?.click(),
    );
  const child: PanelSumpView = {
    id: "web1",
    label: "web1 (sub-Sump)",
    state: "active",
    selected: false,
    live: "active",
    problem: null,
    recording: false,
    stale: false,
    streams: [],
    events: [],
    parent: "s1",
    host: "web1",
  };

  it("TEST-000339-sJpO9KMY: once detached, the Reconnect… dialog opens on where it runs, and reconnects it into the project", async () => {
    store.opts.children = [child];
    const id = store.seed("Payments", true);
    await mount();
    const entry = (await menuOf(`cs:${id}:web1`)).find((e) => e.textContent === "Remove Sub-Sump…");
    await act(async () => entry?.click());
    await press(confirmDialog(), "Leave web1 (sub-Sump) Running");
    await flush();
    expect(store.detachChild).toHaveBeenCalledWith("web1");
    const dialog = reconnectDialog();
    expect(dialog?.open).toBe(true);
    expect(dialog?.textContent).toContain("Reconnect web1 (sub-Sump)");
    expect(dialog?.textContent).toContain("It now runs on its own, owned by you");
    const inputs = [...(dialog?.querySelectorAll<HTMLInputElement>("input") ?? [])];
    expect(inputs.slice(0, 2).map((i) => i.value)).toEqual(["ops@web1", "2222"]);
    await press(dialog, "Reconnect");
    await flush();
    expect(store.reconnectSump).toHaveBeenCalledWith("web1", {
      target: "ops@web1",
      sshPort: 2222,
    });
    expect(reconnectDialog()?.open).toBe(false);
  });

  it("TEST-000339-sJpO9KMY: cancelling the Reconnect… dialog reconnects nothing", async () => {
    store.opts.children = [child];
    const id = store.seed("Payments", true);
    await mount();
    const entry = (await menuOf(`cs:${id}:web1`)).find((e) => e.textContent === "Remove Sub-Sump…");
    await act(async () => entry?.click());
    await press(confirmDialog(), "Leave web1 (sub-Sump) Running");
    await flush();
    await press(reconnectDialog(), "Cancel");
    expect(reconnectDialog()?.open).toBe(false);
    expect(store.reconnectSump).not.toHaveBeenCalled();
  });

  it("TEST-000341-sJpO9KMY, TEST-000388-sJpO9KMY: Remove Log Sump… on any Sump that does not answer only takes it out", async () => {
    store.opts.parentLive = "unreachable";
    const id = store.seed("Payments", true);
    await mount();
    const entries = await menuOf(`s:${id}:s1`);
    const entry = entries.find((e) => e.textContent === "Remove Log Sump…");
    await act(async () => entry?.click());
    const dialog = confirmDialog();
    expect(dialog?.textContent).toContain("Remove deploy@host from Payments?");
    expect(dialog?.textContent).toContain(
      "deploy@host does not answer, so it only leaves Payments: nothing is uninstalled on its host.",
    );
    expect(dialog?.textContent).not.toContain("orphaned");
    await press(dialog, "Remove deploy@host");
    await flush();
    expect(store.deleteSump).toHaveBeenCalledWith("s1", { takeOut: true });
  });
});

describe("TEST-000344-sJpO9KMY: Delete Project… and a parent's delete only take unreachable Sumps out", () => {
  const rowOf = (id: string) => host.querySelector<HTMLElement>(`[data-id="${id}"] > .pn-row`);
  const menuOf = async (id: string) => {
    await act(async () =>
      rowOf(id)?.dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, clientX: 5, clientY: 5 }),
      ),
    );
    return [...document.querySelectorAll<HTMLButtonElement>('#ctxmenu [role="menuitem"]')];
  };
  const confirmDialog = () => document.querySelector<HTMLDialogElement>("#dlg-confirm-delete");
  const press = async (dialog: HTMLDialogElement | null, text: string) =>
    act(async () =>
      [...(dialog?.querySelectorAll("button") ?? [])].find((b) => b.textContent === text)?.click(),
    );
  /** A sub-Sump of s1; `live` "unreachable" when it does not answer. */
  const sub = (id: string, live = "active"): PanelSumpView => ({
    id,
    label: `${id} (sub-Sump)`,
    state: "active",
    selected: false,
    live,
    problem: null,
    recording: false,
    stale: false,
    streams: [],
    events: [],
    parent: "s1",
    host: id,
  });
  const deleteProject = async (id: string) => {
    const entry = (await menuOf(`p:${id}`)).find((e) =>
      e.textContent?.startsWith("Delete Project…"),
    );
    await act(async () => entry?.click());
  };

  it("TEST-000344-sJpO9KMY: an unreachable parent only leaves with the project, its sub-Sumps with it", async () => {
    store.opts.children = [sub("web1")];
    store.opts.parentLive = "unreachable";
    const id = store.seed("Payments", true);
    await mount();
    await deleteProject(id);
    const dialog = confirmDialog();
    expect(dialog?.textContent).toContain(
      "deploy@host does not answer, so it only leaves the project: nothing is uninstalled on its host.",
    );
    expect(dialog?.textContent).toContain(
      "Its sub-Sumps leave with the project, each still running on its host: web1 (sub-Sump).",
    );
    expect(dialog?.textContent).not.toContain("deploy@host is uninstalled");
    // Nothing to choose: nothing goes through a parent that does not answer.
    expect(dialog?.querySelector("fieldset")).toBeNull();
    await press(dialog, "Delete Payments");
    await flush();
    expect(store.remove).toHaveBeenCalledWith(id, { takeOut: ["s1"] });
  });

  it("TEST-000344-sJpO9KMY: a sub-Sump that does not answer is only taken out; the others keep their choice", async () => {
    store.opts.children = [sub("web1", "unreachable"), sub("web2")];
    const id = store.seed("Payments", true);
    await mount();
    await deleteProject(id);
    const dialog = confirmDialog();
    expect(dialog?.textContent).toContain(
      "web1 (sub-Sump) does not answer, so it only leaves the project: nothing is uninstalled on its host.",
    );
    expect(dialog?.textContent).toContain("deploy@host is uninstalled from its host");
    const sets = [...(dialog?.querySelectorAll("fieldset") ?? [])];
    expect(sets.map((f) => f.querySelector("legend")?.textContent)).toEqual([
      "web2 (sub-Sump), under deploy@host",
    ]);
    await press(dialog, "Delete Payments");
    await flush();
    expect(store.remove).toHaveBeenCalledWith(id, {
      children: { web2: "uninstall", web1: "takeOut" },
    });
  });

  it("TEST-000344-sJpO9KMY: Remove Log Sump… on a parent takes out its sub-Sumps that do not answer", async () => {
    store.opts.children = [sub("web1", "unreachable")];
    const id = store.seed("Payments", true);
    await mount();
    const entry = (await menuOf(`s:${id}:s1`)).find((e) => e.textContent === "Remove Log Sump…");
    await act(async () => entry?.click());
    await flush();
    const dialog = confirmDialog();
    await act(async () =>
      dialog?.querySelectorAll<HTMLInputElement>('input[name="remove-way"]')[1]?.click(),
    );
    expect(dialog?.textContent).toContain(
      "web1 (sub-Sump) does not answer, so it only leaves Payments: nothing is uninstalled on its host.",
    );
    expect(dialog?.querySelector("fieldset:not(.pn-ways)")).toBeNull();
    await press(dialog, "Uninstall deploy@host");
    await flush();
    expect(store.deleteSump).toHaveBeenCalledWith("s1", { children: { web1: "takeOut" } });
  });

  it("TEST-000344-sJpO9KMY: a project whose Sumps all answer is deleted as before", async () => {
    const id = store.seed("Payments", true);
    await mount();
    await deleteProject(id);
    expect(confirmDialog()?.textContent).not.toContain("does not answer");
    await press(confirmDialog(), "Delete Payments");
    await flush();
    expect(store.remove).toHaveBeenCalledWith(id);
  });
});

describe("TEST-000357-sJpO9KMY: removing the recording's own Sump abandons the recording, only on a yes", () => {
  const rowOf = (id: string) => host.querySelector<HTMLElement>(`[data-id="${id}"] > .pn-row`);
  const menuOf = async (id: string) => {
    await act(async () =>
      rowOf(id)?.dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, clientX: 5, clientY: 5 }),
      ),
    );
    return [...document.querySelectorAll<HTMLButtonElement>('#ctxmenu [role="menuitem"]')];
  };
  const confirmDialog = () => document.querySelector<HTMLDialogElement>("#dlg-confirm-delete");
  const press = async (dialog: HTMLDialogElement | null, text: string) =>
    act(async () =>
      [...(dialog?.querySelectorAll("button") ?? [])].find((b) => b.textContent === text)?.click(),
    );
  const ABANDON = "The recording on deploy@host is abandoned: what it captured is not saved.";

  it.each([
    [
      "Remove Log Sump… on a Sump that answers",
      "active",
      "Take deploy@host Out",
      "Remove Log Sump…",
    ],
    [
      "Remove Log Sump… on a Sump that does not answer",
      "unreachable",
      "Remove deploy@host",
      "Remove Log Sump…",
    ],
  ])(
    "%s names the recording as abandoned; Cancel changes nothing",
    async (_name, live, yes, item) => {
      store.opts.recording = true;
      store.opts.parentLive = live;
      const id = store.seed("Payments", true);
      await mount();
      const entry = (await menuOf(`s:${id}:s1`)).find((e) => e.textContent === item);
      await act(async () => entry?.click());
      await flush();
      expect(confirmDialog()?.textContent).toContain(ABANDON);
      expect(confirmDialog()?.textContent).not.toMatch(/is saved/);
      await press(confirmDialog(), "Cancel");
      expect(store.deleteSump).not.toHaveBeenCalled();
      await act(async () =>
        (await menuOf(`s:${id}:s1`)).find((e) => e.textContent === item)?.click(),
      );
      await flush();
      await press(confirmDialog(), yes);
      await flush();
      expect(store.deleteSump).toHaveBeenCalledTimes(1);
    },
  );

  it("Delete Project… names the recording as abandoned", async () => {
    store.opts.recording = true;
    const id = store.seed("Payments", true);
    await mount();
    await act(async () =>
      (await menuOf(`p:${id}`)).find((e) => e.textContent?.startsWith("Delete Project…"))?.click(),
    );
    expect(confirmDialog()?.textContent).toContain(ABANDON);
    await press(confirmDialog(), "Cancel");
    expect(store.remove).not.toHaveBeenCalled();
  });

  it("names no recording when none runs on the Sump", async () => {
    const id = store.seed("Payments", true);
    await mount();
    await act(async () =>
      (await menuOf(`s:${id}:s1`)).find((e) => e.textContent === "Remove Log Sump…")?.click(),
    );
    expect(confirmDialog()?.textContent).not.toContain("recording");
  });
});

describe("TEST-000385-sJpO9KMY: the first start's Add Log Sump…", () => {
  /** Mount with the first start's request already made. */
  async function mountAsking() {
    const bridge = {
      store,
      sidebar: { onAsk: () => () => {} },
      sump: { list: async () => [], request: sumpRequest },
    } as unknown as ShellBridge;
    await act(async () =>
      root.render(
        <ProjectsArea
          bridge={bridge}
          collapsed={false}
          say={(t) => said.push(t)}
          {...props}
          firstSump={1}
        />,
      ),
    );
    await flush();
  }

  it("names a project first when none is selected, then opens Add Log Sump…", async () => {
    await mountAsking();
    const input = editor() as HTMLInputElement;
    expect(input).not.toBeNull();
    expect(props.onNewSump).not.toHaveBeenCalled();
    await type(input, "First");
    await key(input, "Enter");
    await flush();
    expect(store.create).toHaveBeenCalledWith("First");
    expect(props.onNewSump).toHaveBeenCalledTimes(1);
    expect(props.onNewSump).toHaveBeenLastCalledWith();
  });

  it("opens nothing when the name is cancelled", async () => {
    await mountAsking();
    await key(editor(), "Escape");
    await act(async () => new Promise((r) => setTimeout(r, 0)));
    expect(editor()).toBeNull();
    expect(store.create).not.toHaveBeenCalled();
    expect(props.onNewSump).not.toHaveBeenCalled();
  });

  it("opens Add Log Sump… in the selected project at once, its tab first", async () => {
    const id = store.seed("Payments", true);
    await store.select(id);
    await mountAsking();
    expect(editor()).toBeNull();
    expect(store.openTab).toHaveBeenCalledWith(`p:${id}`);
    expect(props.onNewSump).toHaveBeenCalledTimes(1);
  });

  it("answers a request once, not again on a later render", async () => {
    const id = store.seed("Payments", true);
    await store.select(id);
    await mountAsking();
    await mountAsking();
    expect(props.onNewSump).toHaveBeenCalledTimes(1);
  });
});

describe("REQ-000139-sJpO9KMY: a Sump the other app set up, while that app has the projects", () => {
  const rowOf = (id: string) => host.querySelector<HTMLElement>(`[data-id="${id}"] > .pn-row`);
  const markOf = (id: string) => rowOf(id)?.querySelector<HTMLElement>(".pn-mark") ?? null;
  const tip = () => document.querySelector<HTMLElement>('[role="tooltip"]');
  const pointer = (el: Element | null, type: "mouseover" | "mouseout") =>
    act(async () => {
      el?.dispatchEvent(new MouseEvent(type, { bubbles: true, relatedTarget: document.body }));
    });
  const entry = (label: string) =>
    [...document.querySelectorAll<HTMLButtonElement>('#ctxmenu [role="menuitem"]')].find((e) =>
      e.textContent?.startsWith(label),
    );
  const menuOf = (id: string) =>
    act(async () => {
      rowOf(id)?.dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, clientX: 5, clientY: 5 }),
      );
    });
  const press = async (el: HTMLElement | null | undefined) => {
    await act(async () => el?.click());
    await flush();
  };
  const button = (dialog: string, label: string) =>
    [...document.querySelectorAll<HTMLButtonElement>(`${dialog} button`)].find(
      (b) => b.textContent === label,
    );
  /** The projects read-only, s1 set up by the other app. */
  const elsewhere = async () => {
    store = fakeStore("read-only");
    const id = store.seed("Payments", true);
    store.opts.sumpState = "needs-reconnect";
    store.opts.elsewhere = true;
    await mount();
    return id;
  };

  it("TEST-000433: the mark's tooltip says what is wrong and what can be done, and goes with the pointer or Escape", async () => {
    const id = await elsewhere();
    const mark = markOf(`s:${id}:s1`);
    expect(mark?.textContent).toBe("⚠");
    expect(tip()).toBeNull();
    await pointer(mark, "mouseover");
    expect(tip()?.textContent).toBe(
      "Set up in the other correlate app: Reconnect… to use it here, or Remove Log Sump… to hide it",
    );
    // One tooltip: the row's own does not show over it, and is kept elsewhere on the row.
    expect(mark?.title).toBe("");
    expect(mark?.hasAttribute("title")).toBe(true);
    expect(rowOf(`s:${id}:s1`)?.title).toContain("set up in the other correlate app");
    await pointer(mark, "mouseout");
    expect(tip()).toBeNull();
    await pointer(mark, "mouseover");
    await key(document.body, "Escape");
    expect(tip()).toBeNull();
  });

  it("TEST-000433: every marked Sump's tooltip gives its own reason", async () => {
    const id = store.seed("Payments", true);
    store.opts.parentLive = "unreachable";
    await mount();
    await pointer(markOf(`s:${id}:s1`), "mouseover");
    expect(tip()?.textContent).toBe("Not answering: timed out");
  });

  it("TEST-000434: Remove Log Sump… works on read-only projects, and Show Removed Log Sumps brings it back", async () => {
    const id = await elsewhere();
    await menuOf(`s:${id}:s1`);
    expect(entry("Remove Log Sump…")?.disabled).toBeFalsy();
    await press(entry("Remove Log Sump…"));
    expect(document.querySelector("#dlg-confirm-delete")?.textContent).toContain(
      "The other correlate app keeps it, and nothing is uninstalled",
    );
    expect(store.hideSump).not.toHaveBeenCalled();
    await press(button("#dlg-confirm-delete", "Hide deploy@host"));
    expect(store.hideSump).toHaveBeenCalledWith("s1");
    expect(store.deleteSump).not.toHaveBeenCalled();
    expect(rowOf(`s:${id}:s1`)).toBeNull();
    await menuOf(`p:${id}/sumps`);
    expect(entry("Show Removed Log Sumps")?.title).toContain("deploy@host");
    await press(entry("Show Removed Log Sumps"));
    expect(store.showSumps).toHaveBeenCalledWith(id);
    expect(rowOf(`s:${id}:s1`)).not.toBeNull();
    await menuOf(`p:${id}/sumps`);
    expect(entry("Show Removed Log Sumps")).toBeUndefined();
  });

  it("TEST-000434: the Delete key offers it while the projects are read-only", async () => {
    const id = await elsewhere();
    await act(async () => rowOf(`s:${id}:s1`)?.click());
    await key(host.querySelector(`[data-id="s:${id}:s1"]`), "Delete");
    await flush();
    expect(document.querySelector("#dlg-confirm-delete h2")?.textContent).toBe(
      "Remove deploy@host?",
    );
  });

  it("TEST-000434: a Sump the other app did not set up is not hidden, only taken out", async () => {
    const id = store.seed("Payments", true);
    store.opts.sumpState = "needs-reconnect";
    await mount();
    await menuOf(`s:${id}:s1`);
    expect(entry("Reconnect…")).toBeDefined();
    await press(entry("Remove Log Sump…"));
    const dialog = document.querySelector("#dlg-confirm-delete");
    expect(dialog?.querySelector('input[name="remove-way"]')).toBeNull();
    expect(dialog?.textContent).toContain("came in with an imported project");
  });

  it("TEST-000434: deleting the project says a removed Sump leaves the other app too", async () => {
    const id = store.seed("Payments", true);
    store.opts.hidden = true;
    await mount();
    await menuOf(`p:${id}`);
    await press(entry("Delete Project"));
    expect(document.querySelector("#dlg-confirm-delete")?.textContent).toContain(
      "deploy@host, removed from this app only, leaves the project in the other correlate app too; nothing is uninstalled.",
    );
  });

  it("TEST-000435: Reconnect… works on read-only projects, and asks for an address they do not have", async () => {
    const id = await elsewhere();
    store.opts.noAddress = true;
    store.opts.label = "ops@10.0.0.5";
    await act(async () => void (await store.refresh()));
    await menuOf(`s:${id}:s1`);
    expect(entry("Reconnect…")?.disabled).toBeFalsy();
    await press(entry("Reconnect…"));
    const dialog = document.querySelector("#dlg-reconnect-sump");
    const values = [...(dialog?.querySelectorAll<HTMLInputElement>("label.block input") ?? [])];
    expect(values.map((i) => i.value)).toEqual(["ops@10.0.0.5", "22", "8765"]);
    await type(values[2] as HTMLInputElement, "0");
    await press(button("#dlg-reconnect-sump", "Reconnect"));
    expect(dialog?.querySelector('[role="alert"]')?.textContent).toMatch(/Sump's port/);
    expect(store.reconnectSump).not.toHaveBeenCalled();
    await type(values[2] as HTMLInputElement, "8775");
    await press(button("#dlg-reconnect-sump", "Reconnect"));
    expect(store.reconnectSump).toHaveBeenCalledWith("s1", {
      target: "ops@10.0.0.5",
      sshPort: 22,
      sumpPort: 8775,
    });
  });

  it("TEST-000435: an imported Sump still waits for writable projects", async () => {
    store = fakeStore("read-only");
    const id = store.seed("Payments", true);
    store.opts.sumpState = "needs-reconnect";
    await mount();
    await menuOf(`s:${id}:s1`);
    expect(entry("Reconnect…")?.disabled).toBe(true);
  });
});
