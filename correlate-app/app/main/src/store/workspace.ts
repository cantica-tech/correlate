/**
 * The projects the sidebar shows (Phase 2 of the correlate-sidebar roadmap,
 * REQ-000064 to REQ-000066-sJpO9KMY): the store's projects, the panels loaded
 * and the one selected, each project's tree (its Sumps, and its metric
 * folders and files as they are on disk), and the orphaned area's.
 *
 * - The panels and the selection are the store's session: kept at once,
 *   never an unsaved change.
 * - A project's content (its tracks, its Sumps, its external files) changes
 *   unsaved until Save, as `ProjectStore.update` keeps it.
 * - Files are named to the renderer by an ID (`m:`, `x:`, `o:`), never by a
 *   path it chose: `fileOf` gives back only a file the tree holds.
 * - The selected project's Sump is the window's (br-SUMP-000010-sJpO9KMY):
 *   a Sump of another project is never offered (br-PROJ-000004-sJpO9KMY).
 * - Each Sump's data sources and events (Phase 3, REQ-000069 and
 *   REQ-000072-sJpO9KMY) are the store's last known lists, merged with what
 *   the Sump last answered (`applyLists`): what it adds joins the store; what
 *   it no longer has is shown disabled, never deleted (br-PROJ-000008).
 */
import { existsSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import type { ChildReplication } from "../catalog/children.js";
import { kindOf } from "../opened.js";
import type { ImportedView } from "../sealed/imported.js";
import { SELF_STREAM, selfStreamName } from "../sump/selfname.js";
import { freeEntry } from "./metrics.js";
import {
  type Named,
  newId,
  type StoreProject,
  type StoreSump,
  type StoreTab,
  type SumpRemote,
  type Track,
  type Tracks,
} from "./schema.js";
import { type ProjectStore, StoreError, type StoreMode, type StoreProblem } from "./store.js";

/** A metric file in a tree. */
export interface TreeFile {
  kind: "file";
  /** `m:<project>:<path>`, `x:<project>:<id>` or `o:<path>`. */
  id: string;
  name: string;
  /** Why it cannot be opened: the file is gone. */
  missing?: string;
  /** A file outside the store a migrated project referenced. */
  external?: boolean;
}

/** A folder in a tree. */
export interface TreeFolder {
  kind: "folder";
  /** `/`-separated, relative to its project's folder (or the orphaned area). */
  path: string;
  name: string;
  children: TreeNode[];
}

/** A node of a tree. */
export type TreeNode = TreeFile | TreeFolder;

/** A data source or an event under a Sump. */
export interface PanelNamed {
  id: string;
  name: string;
  /** Why it is disabled: its Sump answered without it (br-PROJ-000008). */
  disabled?: string;
  /** A data source a sub-Sump collects: "via <host> (sub-Sump)" (FR-000324-sJpO9KMY). */
  via?: string;
  /**
   * The sub-Sump collecting it is unreachable (design section 6): the time
   * of the last record its parent copied, null when not known.
   */
  viaSilent?: { dataUntil: number | null };
  /** An event its Sump has turned off (FR-000395-sJpO9KMY). */
  off?: true;
  /** What a data source collects, as its Sump last answered (FR-000437-sJpO9KMY); absent when not known. */
  collected?: Collected;
}

/** What a data source collects on its host: names, and whether it is paused (FR-000437-sJpO9KMY). */
export interface Collected {
  /** How its Sump reaches it: `self` is its own host, `logsump` a log-sump server's. */
  kind: string;
  containers: string[];
  services: string[];
  paused: boolean;
}

/** The names in a list a Sump answered, anything else left out. */
const namesIn = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x !== "") : [];

/** What each data source collects, by its ID, from a Sump's `GET /streams` (FR-000437-sJpO9KMY). */
export function followsOf(
  streams: readonly {
    id: string;
    kind?: unknown;
    paused?: unknown;
    followed?: { containers?: unknown; services?: unknown } | null;
  }[],
): Record<string, Collected> {
  return Object.fromEntries(
    streams.map((s) => [
      s.id,
      {
        kind: typeof s.kind === "string" ? s.kind : "",
        containers: namesIn(s.followed?.containers),
        services: namesIn(s.followed?.services),
        paused: s.paused === true,
      },
    ]),
  );
}

/** A Sump in a panel. */
export interface PanelSump {
  id: string;
  label: string;
  state: StoreSump["state"];
  selected: boolean;
  /** The lifecycle's state (`active`, `unreachable`, …), if the catalog knows it. */
  live: string | null;
  /** Why it is not usable now: unreachable, or its login failed. */
  problem: string | null;
  /** A recording runs (or waits to be saved) on it. */
  recording: boolean;
  /** Its lists are the last known ones: the Sump has not answered this run. */
  stale: boolean;
  streams: PanelNamed[];
  events: PanelNamed[];
  /** An imported Sump's address, from its archive, to reconnect to (REQ-000087-sJpO9KMY). */
  remote?: { target: string; sshPort: number; sumpPort: number };
  /** What it came with in an encrypted project file, while it waits to be connected (FR-000457-sJpO9KMY). */
  imported?: ImportedView;
  /**
   * Set up by the other app sharing the store, and not reconnected here yet
   * (REQ-000137-sJpO9KMY): shown as `needs-reconnect`, which it is not in
   * the store, where the other app still uses it.
   */
  elsewhere?: true;
  /**
   * It answers as another Sump (br-PROJ-000008-sJpO9KMY): disabled, with
   * Check Again and Review the Change…; `problem` says why.
   */
  mismatch?: true;
  /**
   * A sub-Sump's parent (FR-000324-sJpO9KMY): drawn under it, on the row
   * of the data source it collects (FR-000438-sJpO9KMY); never selected.
   */
  parent?: string;
  /** The parent's data source a sub-Sump collects, once its parent has said so (FR-000438-sJpO9KMY). */
  stream?: string;
  /** A sub-Sump's state as shown, from its parent's report, and why. */
  reason?: string;
  /** A sub-Sump's version, as its parent reports it; a top Sump's, as it answers (FR-000391-sJpO9KMY). */
  version?: string | null;
  /**
   * A sub-Sump of another version than its parent's, a top Sump of another
   * than the app's (FR-000391-sJpO9KMY): "needs upgrading" (design section 6).
   */
  needsUpgrade?: boolean;
  /** Why Upgrade… cannot act on a top Sump, beyond its state (FR-000391-sJpO9KMY). */
  cannotUpgrade?: string;
  /** How a sub-Sump's data reaches its parent, when the parent reports it (design 5.4, 5.5). */
  replication?: ChildReplication;
  /**
   * A sub-Sump being upgraded, detached or uninstalled through its parent:
   * what is said beside its spinner, "being upgraded" (FR-000338,
   * FR-000339-sJpO9KMY; design section 4.3).
   */
  busy?: string;
  /** The host a sub-Sump runs on (FR-000339-sJpO9KMY: named by Remove Sub-Sump…). */
  host?: string;
}

/** A loaded project. */
export interface PanelView {
  id: string;
  name: string;
  dirty: boolean;
  sumps: PanelSump[];
  /** The names of its Sumps removed from this app only (REQ-000139-sJpO9KMY); absent when none. */
  hiddenSumps?: string[];
  metrics: TreeNode[];
}

/**
 * An open tab (REQ-000077-sJpO9KMY), keyed by its tree row: `p:<project>`
 * for a project's, the file's row (`m:…`, `o:…`, `x:…`) for a metric file's.
 */
export interface TabView {
  key: string;
  kind: "project" | "metric" | "sumplog";
  /** The project name, or the file name (with its project when two open files share it). */
  label: string;
  /** The full path of a file, or the project's name: the tooltip. */
  title: string;
  /** The project it belongs to; null for an orphaned file. */
  project: string | null;
  /** A metric tab's file. */
  path: string | null;
  /** A project tab's data source, as last chosen in it. */
  stream: string | null;
}

/** What the sidebar draws. */
export interface WorkspaceView {
  mode: StoreMode;
  /** Why the store cannot be changed, when it cannot. */
  why: string | null;
  /** Every stored project, for Load. */
  projects: { id: string; name: string }[];
  panels: PanelView[];
  selected: string | null;
  orphans: TreeNode[];
  /** The main window's tabs, in the order opened (REQ-000077-sJpO9KMY). */
  tabs: TabView[];
  /** The main window's Sump and the project holding it, if any (REQ-000086-sJpO9KMY). */
  windowSump?: { id: string; label: string; project: string | null } | null;
  /** The active tab's key; null with no tab. */
  activeTab: string | null;
}

/**
 * A Sump's state as shown and why; for a sub-Sump, what its parent reports
 * besides (FR-000324-sJpO9KMY; design sections 5.4 to 6).
 */
export interface SumpShownState {
  state: string;
  reason: string;
  /** The parent's data source a sub-Sump collects. */
  stream?: string;
  version?: string | null;
  needsUpgrade?: boolean;
  replication?: ChildReplication;
  /** A sub-Sump its parent is upgrading, detaching or uninstalling: what is said. */
  busy?: string;
  /** The host a sub-Sump runs on. */
  host?: string;
  /** Why Upgrade… cannot act on a top Sump, beyond its state (FR-000391-sJpO9KMY). */
  cannotUpgrade?: string;
}

/** What the workspace asks of the rest of the app. */
export interface WorkspaceDeps {
  /** The label of a Sump a recording runs on, if one of `sumps` has one. */
  recordingOn?: (sumps: readonly string[]) => string | null;
  /** The Sump a recording runs on (or waits to be saved from), if any. */
  recordingSump?: () => string | null;
  /** A Sump's lifecycle state and its reason (br-SUMP-000011); a sub-Sump's, its parent's report. */
  sumpState?: (id: string) => SumpShownState | undefined;
  /**
   * Why a Sump's node is disabled because it answers as another Sump
   * (br-PROJ-000008-sJpO9KMY, `catalog/identity.ts`); null when it does not.
   */
  sumpMismatch?: (id: string) => string | null;
  /** The main window's Sump, if it has one (REQ-000086-sJpO9KMY). */
  windowSump?: () => string | null;
  /** A Sump's name, as the catalog has it. */
  sumpLabel?: (id: string) => string | undefined;
  /**
   * Whether this app's catalog has the Sump (REQ-000137-sJpO9KMY): in a store
   * shared with another app, a Sump that app set up is this one's only once
   * reconnected here. Every Sump is known when left out.
   */
  known?: (id: string) => boolean;
  /**
   * A remote Sump's address as the catalog has it, kept in the store so the
   * other app sharing it can reconnect (REQ-000137-sJpO9KMY); never a key.
   */
  describe?: (id: string) => SumpRemote | undefined;
  exists?: (file: string) => boolean;
  /** What an imported Sump came with in an encrypted project file (FR-000457-sJpO9KMY). */
  imported?: (id: string) => ImportedView | undefined;
}

/** A Sump's lists as it last answered. */
export interface SumpLists {
  streams: Named[];
  events: Named[];
  /** Its data sources a sub-Sump collects: stream ID → the sub-Sump's host (FR-000324-sJpO9KMY). */
  via?: Record<string, string>;
  /** Its events that are turned off, by ID (FR-000395-sJpO9KMY). */
  off?: string[];
  /** What each data source collects, by its ID (FR-000437-sJpO9KMY); never kept in the store. */
  follows?: Record<string, Collected>;
}

/** A target's host, without its user and brackets. */
function hostOf(target: string): string {
  const at = target.lastIndexOf("@");
  return (at === -1 ? target : target.slice(at + 1)).replace(/^\[|\]$/g, "");
}

/** Stored and answered, by ID: the stored order, then what the Sump added. */
function merged(
  stored: readonly Named[],
  got: readonly Named[],
): { list: Named[]; changed: boolean } {
  let changed = false;
  const list = stored.map((n) => {
    const g = got.find((x) => x.id === n.id);
    if (g && g.name !== n.name) {
      changed = true;
      return { id: n.id, name: g.name };
    }
    return n;
  });
  for (const g of got)
    if (!stored.some((n) => n.id === g.id)) {
      list.push({ id: g.id, name: g.name });
      changed = true;
    }
  return { list, changed };
}

/** A project's change on disk, while it has unsaved changes here. */
export interface Conflict {
  id: string;
  name: string;
}

const byName = (a: { name: string }, b: { name: string }) =>
  a.name.localeCompare(b.name, undefined, { sensitivity: "base", numeric: true });

/** A folder's metric files and subfolders, as on disk: dot entries left out. */
export function scanFolder(dir: string, prefix: (rel: string) => string, rel = ""): TreeNode[] {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  const folders: TreeFolder[] = [];
  const files: TreeFile[] = [];
  for (const name of names) {
    if (name.startsWith(".")) continue;
    const full = path.join(dir, name);
    const childRel = rel ? `${rel}/${name}` : name;
    let isDir = false;
    try {
      isDir = statSync(full).isDirectory();
    } catch {
      continue;
    }
    if (isDir)
      folders.push({
        kind: "folder",
        path: childRel,
        name,
        children: scanFolder(full, prefix, childRel),
      });
    else if (kindOf(name) === "capture") files.push({ kind: "file", id: prefix(childRel), name });
  }
  return [...folders.sort(byName), ...files.sort(byName)];
}

/** Put `file` in the folder `folder` (`a/b`, "" at the top) of `nodes`, making folders missing. */
function place(nodes: TreeNode[], folder: string, file: TreeFile): void {
  let level = nodes;
  let rel = "";
  for (const part of folder.split("/").filter(Boolean)) {
    rel = rel ? `${rel}/${part}` : part;
    let found = level.find((n): n is TreeFolder => n.kind === "folder" && n.name === part);
    if (!found) {
      found = { kind: "folder", path: rel, name: part, children: [] };
      level.push(found);
    }
    level = found.children;
  }
  level.push(file);
}

/** A Sump's streams as shown: its own host's is called after the Sump (REQ-000142-sJpO9KMY). */
function ownNamed<T extends Named>(sump: string, streams: readonly T[]): T[] {
  return streams.map((n) =>
    n.id === SELF_STREAM ? { ...n, name: selfStreamName(sump) } : { ...n },
  );
}

/** The panels, the selection and the trees over a store. */
export class Workspace {
  private readonly exists: (file: string) => boolean;
  /** What each Sump last answered, this run. */
  private readonly answered = new Map<string, SumpLists>();
  /** Why a Sump could not be asked (its login failed, it is not connected). */
  private readonly problems = new Map<string, string>();
  /** Sub-Sumps being upgraded or detached through their parent, this run (FR-000338, FR-000339). */
  private readonly busy = new Map<string, string>();
  /**
   * Sub-Sumps just detached, this run, by their old ID: their project and
   * where they run, so Reconnect… can add them back as ordinary Sumps
   * (FR-000339-sJpO9KMY); gone at the next start.
   */
  private readonly justDetached = new Map<string, { project: string; sump: StoreSump }>();

  constructor(
    readonly store: ProjectStore,
    private readonly deps: WorkspaceDeps = {},
  ) {
    this.exists = deps.exists ?? existsSync;
  }

  /** The panels loaded, in order, of projects still in the store. */
  panels(): string[] {
    const known = new Set(this.store.list().map((p) => p.id));
    return this.store.session().panels.filter((id) => known.has(id));
  }

  /**
   * The project selected in the tree, if it is loaded: the one last clicked,
   * else the active tab's (activating a tab selects its project).
   */
  selected(): string | null {
    const panels = this.panels();
    const chosen = this.store.session().selected;
    if (chosen && panels.includes(chosen)) return chosen;
    return this.viewProject();
  }

  /**
   * The active tab's project (REQ-000077-sJpO9KMY): the context of the
   * status bar, the File menu and the window's Sump. Null with no tab, or for
   * an orphaned file's tab.
   */
  viewProject(): string | null {
    const tab = this.activeTab();
    if (!tab) return null;
    const id = Workspace.projectOfKey(Workspace.keyOf(tab));
    return id && this.panels().includes(id) ? id : null;
  }

  /** The project a tab key or tree row belongs to: `p:`, `m:` and `x:` rows name it. */
  static projectOfKey(key: string): string | null {
    const [kind, rest = ""] = [key.slice(0, key.indexOf(":")), key.slice(key.indexOf(":") + 1)];
    if (kind === "p") return rest.split("/")[0] ?? null;
    if (kind === "m" || kind === "x" || kind === "l") return rest.split(":")[0] ?? null;
    return null;
  }

  /** A Sump log tab's key: `l:<project>:<sump>` (REQ-000123-sJpO9KMY). */
  static sumpLogKey(project: string, sump: string): string {
    return `l:${project}:${sump}`;
  }

  /** A stored tab's key: its tree row. */
  static keyOf(tab: StoreTab): string {
    return tab.kind === "project" ? `p:${tab.id}` : tab.id;
  }

  /** The open tabs, in order (a project tab only while its panel is shown). */
  tabs(): StoreTab[] {
    const panels = this.panels();
    return this.store.session().tabs.filter((t) => {
      if (t.kind === "project") return panels.includes(t.id);
      // A Sump's log tab, while its project's panel is shown.
      if (t.kind === "sumplog") return panels.includes(Workspace.projectOfKey(t.id) ?? "");
      return true;
    });
  }

  /** The active tab, if any. */
  activeTab(): StoreTab | null {
    const session = this.store.session();
    const tab = session.tabs[session.active];
    if (!tab) return null;
    return this.tabs().some((t) => Workspace.keyOf(t) === Workspace.keyOf(tab)) ? tab : null;
  }

  /** The selected project. */
  selectedProject(): StoreProject | undefined {
    const id = this.selected();
    return id ? this.store.get(id) : undefined;
  }

  /** What the sidebar draws. */
  view(): WorkspaceView {
    const mode = this.store.mode;
    const selected = this.selected();
    return {
      mode,
      why:
        mode === "read-only"
          ? "Another correlate app is using the projects (the desktop app or the VS Code extension): they are read-only here until it closes."
          : mode === "unavailable"
            ? "The project store cannot be used: the status bar says why."
            : null,
      projects: this.store
        .list()
        .map((p) => ({ id: p.id, name: p.name }))
        .sort(byName),
      panels: this.panels()
        .map((id) => this.store.get(id))
        .filter((p): p is StoreProject => p !== undefined)
        .map((p) => this.panel(p, p.id === selected)),
      selected,
      orphans: scanFolder(this.store.metrics.orphanDir(), (rel) => `o:${rel}`),
      tabs: this.tabViews(),
      windowSump: this.windowSump(),
      activeTab: (() => {
        const tab = this.activeTab();
        return tab ? Workspace.keyOf(tab) : null;
      })(),
    };
  }

  /** The tabs as the strip draws them; two files of the same name are told apart. */
  private tabViews(): TabView[] {
    const views = this.tabs().map((t): TabView => {
      const key = Workspace.keyOf(t);
      const project = Workspace.projectOfKey(key);
      const name = project ? (this.store.get(project)?.name ?? "") : "";
      if (t.kind === "project")
        return {
          key,
          kind: "project",
          label: name,
          title: name,
          project,
          path: null,
          stream: t.stream ?? null,
        };
      if (t.kind === "sumplog") {
        const sump = key.slice(key.indexOf(":", 2) + 1);
        const label =
          this.store.get(project ?? "")?.sumps.find((s) => s.id === sump)?.label ?? sump;
        return {
          key,
          kind: "sumplog",
          label: `Sump Log — ${label}`,
          title: `${label}'s own log, live (${name})`,
          project,
          path: null,
          stream: null,
        };
      }
      const file = this.rowPath(key);
      return {
        key,
        kind: "metric",
        label: file ? path.basename(file) : key,
        title: file ?? key,
        project,
        path: file,
        stream: null,
      };
    });
    const count = new Map<string, number>();
    for (const v of views)
      if (v.kind === "metric") count.set(v.label, (count.get(v.label) ?? 0) + 1);
    return views.map((v) =>
      v.kind === "metric" && (count.get(v.label) ?? 0) > 1
        ? {
            ...v,
            label: `${v.label} — ${v.project ? (this.store.get(v.project)?.name ?? "") : "Kept Files"}`,
          }
        : v,
    );
  }

  /** The file a metric tab's row names, whether or not it is on disk. */
  rowPath(row: string): string | null {
    const [kind, ...rest] = row.split(":");
    const tail = (n: number) => rest.slice(n).join(":");
    if (kind === "o") return path.join(this.store.metrics.orphanDir(), ...tail(0).split("/"));
    const project = this.store.get(rest[0] ?? "");
    if (!project) return null;
    if (kind === "m")
      return path.join(this.store.metrics.projectDir(project.name), ...tail(1).split("/"));
    if (kind === "x") return project.external.find((x) => x.id === tail(1))?.path ?? null;
    return null;
  }

  /** Change the session's tabs and active index; committed at once (REQ-000080-sJpO9KMY). */
  private keepTabs(tabs: StoreTab[], active: string | null, selected?: string | null): void {
    const session = this.store.session();
    const at = active ? tabs.findIndex((t) => Workspace.keyOf(t) === active) : -1;
    const next = { ...session, tabs, active: Math.max(at, 0) };
    if (selected !== undefined) next.selected = selected;
    this.store.setSession(next);
  }

  /**
   * Open a tab for a tree row, or activate it when open (REQ-000077-sJpO9KMY):
   * a project row (`p:<id>`) on its selected Sump, or on `sump` and `stream`
   * when given; a metric file's row. The tab's project becomes the selected one.
   */
  openTab(row: string, options: { sump?: string; stream?: string } = {}): string {
    const project = Workspace.projectOfKey(row);
    const tabs = this.tabs();
    let key: string;
    let tab: StoreTab;
    if (row.startsWith("p:")) {
      if (!project || !this.panels().includes(project))
        throw new StoreError("That project is not shown.");
      if (options.sump !== undefined) this.select(project, options.sump);
      key = `p:${project}`;
      tab = { kind: "project", id: project };
    } else if (row.startsWith("l:")) {
      // A Sump's log (FR-000381-sJpO9KMY), of a Sump of a shown project.
      const sump = row.slice(row.indexOf(":", 2) + 1);
      if (!project || !this.panels().includes(project))
        throw new StoreError("That project is not shown.");
      if (!this.store.get(project)?.sumps.some((s) => s.id === sump))
        throw new StoreError("That Sump is not in this project.");
      key = row;
      tab = { kind: "sumplog", id: row };
    } else if (/^[mox]:/.test(row)) {
      if (!this.fileOf(row)) throw new StoreError("That file is not there any more.");
      key = row;
      tab = { kind: "metric", id: row };
    } else throw new StoreError("Only a project, a metric file or a Sump's log opens in a tab.");
    const found = tabs.find((t) => Workspace.keyOf(t) === key);
    const base = found ?? tab;
    const kept = options.stream ? { ...base, stream: options.stream } : base;
    const next = found ? tabs.map((t) => (Workspace.keyOf(t) === key ? kept : t)) : [...tabs, kept];
    this.keepTabs(next, key, project ?? this.store.session().selected ?? null);
    return key;
  }

  /** Activate an open tab; its project becomes the selected one. */
  activateTab(key: string): void {
    const tabs = this.tabs();
    if (!tabs.some((t) => Workspace.keyOf(t) === key))
      throw new StoreError("That tab is not open.");
    const project = Workspace.projectOfKey(key);
    this.keepTabs(tabs, key, project ?? this.store.session().selected ?? null);
  }

  /**
   * Close a tab (REQ-000080-sJpO9KMY): when it was the active one, the next
   * to its right becomes active, else the one to its left, else none.
   */
  closeTab(key: string): void {
    const tabs = this.tabs();
    const at = tabs.findIndex((t) => Workspace.keyOf(t) === key);
    if (at < 0) return;
    const active = this.activeTab();
    const left = tabs.filter((_, i) => i !== at);
    const wasActive = active !== null && Workspace.keyOf(active) === key;
    const next = wasActive ? (left[at] ?? left[at - 1] ?? null) : active;
    this.keepTabs(left, next ? Workspace.keyOf(next) : null);
  }

  /** The active project tab's data source, chosen in it (restored with it). */
  tabStream(stream: string): void {
    const active = this.activeTab();
    if (active?.kind !== "project" || active.stream === stream) return;
    const key = Workspace.keyOf(active);
    this.keepTabs(
      this.tabs().map((t) => (Workspace.keyOf(t) === key ? { ...t, stream } : t)),
      key,
    );
  }

  /** Close a project's tab and its files' tabs (Close Project). */
  private closeTabsOf(project: string): void {
    const tabs = this.tabs();
    const active = this.activeTab();
    const mine = (t: StoreTab) => Workspace.projectOfKey(Workspace.keyOf(t)) === project;
    if (!tabs.some(mine)) return;
    const left = tabs.filter((t) => !mine(t));
    let next: StoreTab | null = active;
    if (active && mine(active)) {
      const at = tabs.findIndex((t) => Workspace.keyOf(t) === Workspace.keyOf(active));
      next =
        tabs.slice(at + 1).find((t) => !mine(t)) ??
        tabs
          .slice(0, at)
          .reverse()
          .find((t) => !mine(t)) ??
        null;
    }
    this.keepTabs(left, next ? Workspace.keyOf(next) : null);
  }

  /**
   * Files moved on disk from `from` to `to` (a file or a folder): their tabs
   * follow, keyed by their new rows (REQ-000080-sJpO9KMY). Returns whether
   * one moved.
   */
  tabsMoved(from: string, to: string): boolean {
    const src = path.resolve(from);
    let moved = false;
    const tabs = this.store.session().tabs.map((t) => {
      if (t.kind !== "metric" || t.id.startsWith("x:")) return t;
      const file = this.rowPath(t.id);
      if (!file) return t;
      const abs = path.resolve(file);
      if (abs !== src && !abs.startsWith(src + path.sep)) return t;
      const row = this.rowOfFile(path.join(to, path.relative(src, abs)));
      if (!row) return t;
      moved = true;
      return { ...t, id: row };
    });
    if (moved) this.retab(tabs);
    return moved;
  }

  /** Files under `file` are gone (sent to the trash): their tabs close. */
  tabsClosedUnder(file: string): boolean {
    const src = path.resolve(file);
    const gone = (t: StoreTab) => {
      if (t.kind !== "metric") return false;
      const f = this.rowPath(t.id);
      if (!f) return false;
      const abs = path.resolve(f);
      return abs === src || abs.startsWith(src + path.sep);
    };
    const closing = this.tabs().filter(gone);
    for (const t of closing) this.closeTab(Workspace.keyOf(t));
    return closing.length > 0;
  }

  /** Keep re-keyed tabs, the active one followed by its index. */
  private retab(tabs: StoreTab[]): void {
    const session = this.store.session();
    this.store.setSession({ ...session, tabs, active: session.active });
  }

  /**
   * At start (REQ-000080-sJpO9KMY): leave out the tabs of a project no longer
   * shown and of a file that is gone; what was left out, said once.
   */
  restoreTabs(): string[] {
    const session = this.store.session();
    const panels = this.panels();
    const told: string[] = [];
    const kept = session.tabs.filter((t) => {
      if (t.kind === "project") {
        if (panels.includes(t.id)) return true;
        told.push(`A tab of a project no longer shown was not restored.`);
        return false;
      }
      if (this.fileOf(t.id)) return true;
      told.push(`${path.basename(this.rowPath(t.id) ?? t.id)} is gone: its tab was not restored.`);
      return false;
    });
    if (kept.length !== session.tabs.length) {
      const active = session.tabs[session.active];
      const key =
        active && kept.includes(active)
          ? Workspace.keyOf(active)
          : kept[0]
            ? Workspace.keyOf(kept[0])
            : null;
      this.keepTabs(kept, key);
    }
    return told;
  }

  private panel(p: StoreProject, isSelected: boolean): PanelView {
    const metrics = scanFolder(this.store.metrics.projectDir(p.name), (rel) => `m:${p.id}:${rel}`);
    // A metric file the project keeps data for, gone from disk (br-PROJ-000008).
    const root = this.store.metrics.projectDir(p.name);
    for (const m of p.metrics) {
      if (this.exists(path.join(root, ...m.path.split("/")))) continue;
      const at = m.path.lastIndexOf("/");
      place(metrics, at < 0 ? "" : m.path.slice(0, at), {
        kind: "file",
        id: `m:${p.id}:${m.path}`,
        name: at < 0 ? m.path : m.path.slice(at + 1),
        missing: `${m.path} is not on disk any more`,
      });
    }
    for (const x of p.external) {
      const file: TreeFile = {
        kind: "file",
        id: `x:${p.id}:${x.id}`,
        name: path.basename(x.path),
        external: true,
      };
      if (!this.exists(x.path)) file.missing = `${x.path} is not on disk any more`;
      place(metrics, x.folder, file);
    }
    // Removed from this app only, with their sub-Sumps (REQ-000139-sJpO9KMY).
    const removed = new Set(this.store.hidden());
    const hidden = p.sumps.filter((s) => removed.has(s.id) && this.elsewhere(s));
    const gone = new Set(hidden.map((s) => s.id));
    return {
      id: p.id,
      name: p.name,
      dirty: this.store.isDirty(p.id),
      sumps: p.sumps
        .filter((s) => !gone.has(s.parent ?? s.id))
        .map((s) => this.sumpView(s, isSelected && s.id === p.selectedSump, p.sumps)),
      ...(hidden.length > 0 ? { hiddenSumps: hidden.map((s) => s.label) } : {}),
      metrics,
    };
  }

  /** What its project calls a Sump; undefined for one in no project. */
  sumpName(id: string): string | undefined {
    return this.store.ownerOfSump(id)?.sumps.find((s) => s.id === id)?.label;
  }

  /** A Sump's view; `siblings`, its project's Sumps, give its sub-Sumps' states to its streams. */
  private sumpView(
    s: StoreSump,
    selected: boolean,
    siblings: readonly StoreSump[] = [],
  ): PanelSump {
    if (s.parent !== undefined) return this.childView(s);
    if (s.state === "orphaned") return this.orphanView(s);
    if (this.elsewhere(s))
      return {
        id: s.id,
        label: s.label,
        state: "needs-reconnect",
        selected,
        live: null,
        problem: null,
        recording: false,
        stale: true,
        streams: ownNamed(s.label, s.streams),
        events: s.events.map((n) => ({ ...n })),
        ...(s.remote ? { remote: { ...s.remote } } : {}),
        elsewhere: true,
      };
    // Its sub-Sumps' reports, by the stream each collects.
    const collectors = new Map<string, SumpShownState>();
    for (const c of siblings) {
      if (c.parent !== s.id) continue;
      const shown = this.deps.sumpState?.(c.id);
      if (shown?.stream) collectors.set(shown.stream, shown);
    }
    const imported = s.state === "needs-reconnect" ? this.deps.imported?.(s.id) : undefined;
    const live = this.deps.sumpState?.(s.id);
    const answered = this.answered.get(s.id);
    const mismatch = this.deps.sumpMismatch?.(s.id) ?? null;
    const problem =
      mismatch ??
      this.problems.get(s.id) ??
      (live?.state === "unreachable" ? `Not answering: ${live.reason}` : null) ??
      (live?.state === "retired" ? "Uninstalled: it is not in the Sump list any more." : null);
    const rows = (stored: Named[], got: Named[] | undefined, what: string): PanelNamed[] =>
      merged(stored, got ?? []).list.map((n) =>
        got && !got.some((g) => g.id === n.id)
          ? {
              ...n,
              disabled: `${s.label} no longer has this ${what}: Check Again once it is back, or delete it from the project.`,
            }
          : { ...n },
      );
    return {
      id: s.id,
      label: s.label,
      state: s.state,
      selected,
      live: live?.state ?? null,
      problem,
      recording: this.deps.recordingSump?.() === s.id,
      stale: answered === undefined || problem !== null,
      streams: ownNamed(s.label, rows(s.streams, answered?.streams, "data source")).map((row) => {
        const collected = row.disabled ? undefined : answered?.follows?.[row.id];
        const n: PanelNamed = collected ? { ...row, collected } : row;
        const host = answered?.via?.[n.id];
        if (!host) return n;
        const collector = collectors.get(n.id);
        return {
          ...n,
          via: `via ${host} (sub-Sump)`,
          ...(collector?.state === "unreachable"
            ? { viaSilent: { dataUntil: collector.replication?.replicatedUntil ?? null } }
            : {}),
        };
      }),
      events: rows(s.events, answered?.events, "event").map((n) =>
        !n.disabled && answered?.off?.includes(n.id) ? { ...n, off: true as const } : n,
      ),
      ...(s.remote ? { remote: { ...s.remote } } : {}),
      ...(imported ? { imported } : {}),
      ...(mismatch ? { mismatch: true } : {}),
      // Its version against the app's, and an upgrade running (FR-000391-sJpO9KMY).
      ...(live?.version !== undefined ? { version: live.version } : {}),
      ...(live?.needsUpgrade ? { needsUpgrade: true } : {}),
      ...(live?.cannotUpgrade ? { cannotUpgrade: live.cannotUpgrade } : {}),
      // Busy on this run, or being upgraded by any user (FEAT-000102-sJpO9KMY).
      ...((this.busy.get(s.id) ?? live?.busy) ? { busy: this.busy.get(s.id) ?? live?.busy } : {}),
    };
  }

  /**
   * A sub-Sump's view (FR-000324-sJpO9KMY): its state as its parent reports
   * it (`unknown` while the parent does not answer), no lists of its own.
   */
  private childView(s: StoreSump): PanelSump {
    const live = this.deps.sumpState?.(s.id);
    const busy = this.busy.get(s.id) ?? (live?.state === "uninstalling" ? live.busy : undefined);
    const state = s.state === "needs-reconnect" ? null : (live?.state ?? "unknown");
    return {
      id: s.id,
      label: s.label,
      state: s.state,
      selected: false,
      live: state,
      problem: state === "unreachable" ? (live?.reason ?? "unreachable") : null,
      recording: false,
      stale: false,
      streams: [],
      events: [],
      parent: s.parent,
      ...(live?.stream ? { stream: live.stream } : {}),
      ...(live?.reason ? { reason: live.reason } : {}),
      ...(live?.version !== undefined ? { version: live.version } : {}),
      ...(live?.needsUpgrade ? { needsUpgrade: true } : {}),
      ...(live?.replication ? { replication: live.replication } : {}),
      ...(busy ? { busy } : {}),
      ...(live?.host ? { host: live.host } : {}),
    };
  }

  /**
   * An orphaned sub-Sump's view (FR-000341-sJpO9KMY): no parent, no state of
   * its own (nothing reports it), and the address Reconnect… starts from.
   */
  private orphanView(s: StoreSump): PanelSump {
    return {
      id: s.id,
      label: s.label,
      state: s.state,
      selected: false,
      live: null,
      problem: null,
      recording: false,
      stale: false,
      streams: [],
      events: [],
      ...(s.remote ? { remote: { ...s.remote }, host: hostOf(s.remote.target) } : {}),
    };
  }

  /**
   * Mark a sub-Sump busy while its parent upgrades or detaches it
   * (FR-000338, FR-000339-sJpO9KMY): shown with a spinner and `what`, on this
   * run only (the store keeps no mark: the parent finishes or reports an
   * interrupted step itself, FR-000337-sJpO9KMY). False when it is already busy.
   */
  markBusy(id: string, what: string): boolean {
    if (this.busy.has(id)) return false;
    this.busy.set(id, what);
    return true;
  }

  /** The sub-Sump's busy mark gone. */
  clearBusy(id: string): void {
    this.busy.delete(id);
  }

  /** What a sub-Sump is busy with on this run, if it is. */
  busyWith(id: string): string | undefined {
    return this.busy.get(id);
  }

  /**
   * A sub-Sump detached (FR-000339-sJpO9KMY): it leaves its project at once,
   * and the stream it collected on its parent no longer shows "via" (the
   * parent collects it itself again). With `remote`, where it runs, it can
   * be reconnected into the same project, on this run, as an ordinary Sump
   * (`importedSump`, `relinkSump`). False when no project holds it.
   */
  detached(id: string, remote?: StoreSump["remote"]): boolean {
    const owner = this.store.ownerOfSump(id);
    const stored = owner?.sumps.find((s) => s.id === id);
    if (!owner || !stored) return false;
    if (remote)
      this.justDetached.set(id, {
        project: owner.id,
        sump: { id, label: stored.label, state: "orphaned", streams: [], events: [], remote },
      });
    const stream = this.deps.sumpState?.(id)?.stream;
    const lists = stored.parent ? this.answered.get(stored.parent) : undefined;
    if (stream && lists?.via?.[stream]) {
      const { [stream]: _gone, ...via } = lists.via;
      this.answered.set(stored.parent as string, { ...lists, via });
    }
    this.busy.delete(id);
    this.store.commitSump(owner.id, id, () => null);
    return true;
  }

  /**
   * An unreachable parent taken out of its project (FR-000341-sJpO9KMY,
   * br-PROJ-000008): it only leaves the project, nothing is uninstalled; its
   * sub-Sumps stay, as `orphaned`, with no parent and the address `address`
   * gives each (for Reconnect…), written at once. Returns the orphans' labels.
   */
  takeOutParent(
    parentId: string,
    address: (child: string) => StoreSump["remote"] | undefined,
  ): string[] {
    const owner = this.store.ownerOfSump(parentId);
    if (!owner) throw new StoreError("That Sump is not in a project.");
    const orphans: string[] = [];
    this.store.commitSumps(owner.id, (sumps) =>
      sumps.flatMap((s): StoreSump[] => {
        if (s.id === parentId) return [];
        if (s.parent !== parentId) return [s];
        orphans.push(s.label);
        const { parent: _parent, child: _child, ...rest } = s;
        const remote = address(s.id);
        return [{ ...rest, state: "orphaned", ...(remote ? { remote } : {}) }];
      }),
    );
    for (const s of owner.sumps) if (s.parent === parentId) this.busy.delete(s.id);
    return orphans;
  }

  /**
   * The Sumps of the loaded panels, in order; sub-Sumps are not asked: they
   * are monitored through their parent (br-PROJ-000008 as narrowed), and
   * orphaned ones not at all until reconnected (FR-000341-sJpO9KMY).
   */
  panelSumps(): string[] {
    return this.panels().flatMap(
      (id) =>
        this.store
          .get(id)
          ?.sumps.filter(
            (s) => s.parent === undefined && s.state !== "orphaned" && !this.elsewhere(s),
          )
          .map((s) => s.id) ?? [],
    );
  }

  /**
   * A sub-Sump its parent reports, in the catalog as `catalogId`
   * (FR-000323-sJpO9KMY, br-PROJ-000004): it joins its parent's project,
   * under the parent, when it is in no project, kept at once; one imported
   * with the parent (`needs-reconnect`, the same child ID) takes the
   * catalog's ID. Nothing changes when the parent is in no project, or the
   * sub-Sump already is in one; false then, or when the store cannot change.
   */
  adoptChild(parentId: string, childId: string, catalogId: string, label: string): boolean {
    if (this.store.mode !== "writable") return false;
    const project = this.store.ownerOfSump(parentId);
    if (!project) return false;
    if (this.store.ownerOfSump(catalogId)) return false;
    const imported = project.sumps.find(
      (s) => s.parent === parentId && s.child === childId && s.state === "needs-reconnect",
    );
    this.keepNow(project.id, (p) => ({
      ...p,
      sumps: imported
        ? p.sumps.map((s) =>
            s.id === imported.id ? { ...s, id: catalogId, label, state: "active" as const } : s,
          )
        : [
            ...p.sumps,
            {
              id: catalogId,
              label,
              state: "active" as const,
              streams: [],
              events: [],
              parent: parentId,
              child: childId,
            },
          ],
    }));
    return true;
  }

  /**
   * What a Sump answered (REQ-000069-sJpO9KMY): its new data sources and
   * events join its project's lists, kept at once unless the project has
   * unsaved changes; those it no longer has are shown disabled, never
   * removed (br-PROJ-000008). False when no project holds the Sump.
   */
  applyLists(sump: string, lists: SumpLists): boolean {
    const owner = this.store.ownerOfSump(sump);
    if (!owner) return false;
    this.answered.set(sump, lists);
    this.problems.delete(sump);
    const stored = owner.sumps.find((s) => s.id === sump);
    if (!stored || this.store.mode !== "writable") return true;
    const streams = merged(stored.streams, lists.streams);
    const events = merged(stored.events, lists.events);
    if (streams.changed || events.changed)
      this.keepNow(owner.id, (p) => ({
        ...p,
        sumps: p.sumps.map((s) =>
          s.id === sump ? { ...s, streams: streams.list, events: events.list } : s,
        ),
      }));
    return true;
  }

  /** Why a Sump could not be asked; `null` once it answers again. */
  sumpProblem(sump: string, problem: string | null): void {
    if (problem === null) this.problems.delete(sump);
    else this.problems.set(sump, problem);
  }

  /**
   * Delete a disabled data source or event from its project (the Sump has
   * it no more); refused for one the Sump still has.
   */
  removeNamed(sump: string, kind: "stream" | "event", id: string): void {
    const owner = this.store.ownerOfSump(sump);
    const stored = owner?.sumps.find((s) => s.id === sump);
    if (!owner || !stored) throw new StoreError("That Sump is not in a project any more.");
    const view = this.sumpView(stored, false);
    const row = (kind === "stream" ? view.streams : view.events).find((n) => n.id === id);
    if (!row) throw new StoreError("That is not in the project any more.");
    if (!row.disabled)
      throw new StoreError(
        kind === "stream"
          ? "The Sump still has this data source: use Remove Data Source… to remove it."
          : "The Sump still has this event: use Delete Event… to delete it.",
      );
    const key = kind === "stream" ? "streams" : "events";
    this.keepNow(owner.id, (p) => ({
      ...p,
      sumps: p.sumps.map((s) =>
        s.id === sump ? { ...s, [key]: s[key].filter((n) => n.id !== id) } : s,
      ),
    }));
  }

  /** Take a file gone from disk out of its project (its kept data, or its external entry). */
  removeMissing(fileId: string): void {
    const [kind, projectId, ...rest] = fileId.split(":");
    const project = this.store.get(projectId ?? "");
    const tail = rest.join(":");
    if (!project || (kind !== "m" && kind !== "x"))
      throw new StoreError("That file is not in a project.");
    const file =
      kind === "x"
        ? project.external.find((x) => x.id === tail)?.path
        : path.join(this.store.metrics.projectDir(project.name), ...tail.split("/"));
    if (!file) throw new StoreError("That file is not in the project any more.");
    if (this.exists(file)) throw new StoreError("That file is on disk: it is not missing.");
    this.keepNow(project.id, (p) =>
      kind === "x"
        ? { ...p, external: p.external.filter((x) => x.id !== tail) }
        : { ...p, metrics: p.metrics.filter((m) => m.path !== tail) },
    );
  }

  /** Change a project, kept at once unless it already has unsaved changes. */
  private keepNow(id: string, change: (p: StoreProject) => StoreProject): void {
    const wasDirty = this.store.isDirty(id);
    this.store.update(id, change);
    if (!wasDirty && this.store.mode === "writable") this.store.save(id);
  }

  /**
   * Where a capture or a recording from `sump` is saved (REQ-000068-sJpO9KMY):
   * a free name in the folder of the project the Sump belongs to, else the
   * selected project's (a file's slice); null with neither (the user is asked).
   */
  saveTarget(sump: string | null, name: string): string | null {
    const view = this.viewProject();
    const project =
      (sump ? this.store.ownerOfSump(sump) : undefined) ??
      (view ? this.store.get(view) : undefined) ??
      this.selectedProject();
    if (!project) return null;
    const dir = this.store.metrics.ensure(project.name);
    return path.join(dir, freeEntry(dir, name));
  }

  /** Keep the panels and the tree's selected project; the tabs stay. */
  private keep(panels: string[], selected: string | null): void {
    const session = this.store.session();
    this.store.setSession({ ...session, panels, selected });
  }

  /** Create a project, show its panel and its tab, and select it. */
  create(name: string): StoreProject {
    const project = this.store.create(name);
    this.keep([...this.panels(), project.id], project.id);
    this.openTab(`p:${project.id}`);
    return project;
  }

  /** Show a stored project's panel and its tab, and select it; nothing is created. */
  load(id: string): void {
    if (!this.store.get(id)) throw new StoreError("That project is not in the store any more.");
    const panels = this.panels();
    this.keep(panels.includes(id) ? panels : [...panels, id], id);
    this.openTab(`p:${id}`);
  }

  /** Take a panel away, with its project's tabs; the project stays in the store. */
  close(id: string): void {
    this.closeTabsOf(id);
    const panels = this.panels().filter((p) => p !== id);
    const selected = this.selected();
    this.keep(panels, selected === id ? (this.viewProject() ?? panels[0] ?? null) : selected);
  }

  /**
   * Select a loaded project, and one of its Sumps when given: that Sump
   * becomes its selected one. Returns the Sump the window should be on.
   */
  select(id: string, sump?: string): string | null {
    const project = this.store.get(id);
    if (!project || !this.panels().includes(id)) throw new StoreError("That project is not shown.");
    if (sump !== undefined) {
      const chosen = project.sumps.find((s) => s.id === sump);
      if (!chosen) throw new StoreError("That Sump is not in this project.");
      // br-SUMP-000010 as narrowed: its data is its parent's stream.
      if (chosen.parent !== undefined)
        throw new StoreError(`${chosen.label} is a sub-Sump: its data is under its parent.`);
      if (chosen.state === "orphaned")
        throw new StoreError(`${chosen.label} is an orphaned sub-Sump: Reconnect… it first.`);
      if (project.selectedSump !== sump) this.setSelectedSump(id, sump);
    }
    this.keep(this.panels(), id);
    return this.store.get(id)?.selectedSump ?? null;
  }

  /** A project's selected Sump; kept at once unless the project has unsaved changes. */
  private setSelectedSump(id: string, sump: string): void {
    this.keepNow(id, (p) => ({ ...p, selectedSump: sump }));
  }

  /** Rename a project; its folder follows. */
  rename(id: string, name: string): StoreProject {
    return this.store.rename(id, name);
  }

  /**
   * Delete a project: refused while a recording runs on one of its Sumps;
   * its metrics kept in the orphaned area. Returns the orphan folder.
   */
  remove(id: string): string {
    const project = this.store.get(id);
    if (!project) throw new StoreError("That project is not in the store any more.");
    const recording = this.deps.recordingOn?.(project.sumps.map((s) => s.id)) ?? null;
    if (recording) throw new StoreError(`Stop the recording on ${recording} first.`);
    const panels = this.panels();
    const selected = this.selected();
    const at = panels.indexOf(id);
    // Its files' tabs follow them to the orphan folder; its own tab and its
    // external files' close (REQ-000080-sJpO9KMY).
    const tabs = this.tabs();
    const active = this.activeTab();
    const activeKey = active ? Workspace.keyOf(active) : null;
    const files = new Map(
      tabs
        .filter((t) => t.kind === "metric" && t.id.startsWith(`m:${id}:`))
        .map((t) => [t.id, this.rowPath(t.id)] as const),
    );
    const from = path.resolve(this.store.metrics.projectDir(project.name));
    const orphan = this.store.remove(id);
    const keys = new Map<string, string | null>();
    for (const t of tabs) {
      const key = Workspace.keyOf(t);
      if (Workspace.projectOfKey(key) !== id) keys.set(key, key);
      else {
        const f = files.get(t.id);
        keys.set(
          key,
          f ? this.rowOfFile(path.join(orphan, path.relative(from, path.resolve(f)))) : null,
        );
      }
    }
    const kept = tabs.flatMap((t): StoreTab[] => {
      const row = keys.get(Workspace.keyOf(t));
      if (!row) return [];
      return t.kind === "metric" ? [{ ...t, id: row }] : [t];
    });
    let next: string | null = activeKey ? (keys.get(activeKey) ?? null) : null;
    if (activeKey && !next) {
      const at2 = tabs.findIndex((t) => Workspace.keyOf(t) === activeKey);
      const near = [...tabs.slice(at2 + 1), ...tabs.slice(0, at2).reverse()]
        .map((t) => keys.get(Workspace.keyOf(t)))
        .find((k): k is string => Boolean(k));
      next = near ?? null;
    }
    this.keepTabs(kept, next);
    const left = panels.filter((p) => p !== id);
    this.keep(left, selected === id ? (left[at] ?? left[at - 1] ?? null) : selected);
    return orphan;
  }

  /** Save a project, or every one. */
  save(id?: string): void {
    this.store.save(id);
  }

  /** Read the store again; the projects whose disk version clashes with unsaved changes. */
  refresh(): { problems: StoreProblem[]; conflicts: Conflict[] } {
    const problems = this.store.refresh();
    const conflicts = problems
      .filter((p) => p.kind === "conflict" && p.project)
      .map((p) => ({
        id: p.project as string,
        name: this.store.get(p.project as string)?.name ?? "",
      }));
    return { problems: problems.filter((p) => p.kind !== "conflict"), conflicts };
  }

  /** Settle a conflict: keep the unsaved changes (saved now) or take the disk's. */
  resolve(id: string, choice: "mine" | "disk"): void {
    if (choice === "mine") this.store.save(id);
    else this.store.discard(id);
  }

  /** The file an ID names, if the tree holds it. */
  fileOf(id: string): string | null {
    const [kind, ...rest] = id.split(":");
    if (kind === "o") return this.inside(this.store.metrics.orphanDir(), rest.join(":"));
    const project = this.store.get(rest[0] ?? "");
    if (!project) return null;
    const tail = rest.slice(1).join(":");
    if (kind === "m") return this.inside(this.store.metrics.projectDir(project.name), tail);
    if (kind === "x") return project.external.find((x) => x.id === tail)?.path ?? null;
    return null;
  }

  /** `rel` under `root`, when it is a metric file there and does not leave it. */
  private inside(root: string, rel: string): string | null {
    if (
      !rel ||
      rel.split("/").some((p) => p === "" || p === "." || p === ".." || p.startsWith("."))
    )
      return null;
    const full = path.resolve(root, ...rel.split("/"));
    if (!full.startsWith(path.resolve(root) + path.sep)) return null;
    if (kindOf(full) !== "capture" || !this.exists(full)) return null;
    return full;
  }

  /** The selected project's folder for new metric files, if a project is selected. */
  metricsDir(): string | null {
    const project = this.selectedProject();
    return project ? this.store.metrics.ensure(project.name) : null;
  }

  /** Where a file is in the selected project: a metric (its path) or an external one. */
  private entryOf(
    project: StoreProject,
    file: string,
  ): { kind: "metric"; rel: string } | { kind: "external"; id: string } | null {
    const abs = path.resolve(file);
    const x = project.external.find((e) => path.resolve(e.path) === abs);
    if (x) return { kind: "external", id: x.id };
    const root = path.resolve(this.store.metrics.projectDir(project.name));
    if (abs.startsWith(root + path.sep))
      return { kind: "metric", rel: path.relative(root, abs).split(path.sep).join("/") };
    return null;
  }

  /** A file's place in the orphaned area, `/`-separated, if it is there. */
  private orphanRel(file: string): string | null {
    const root = path.resolve(this.store.metrics.orphanDir());
    const abs = path.resolve(file);
    return abs.startsWith(root + path.sep)
      ? path.relative(root, abs).split(path.sep).join("/")
      : null;
  }

  /** The project a file belongs to: the one whose folder holds it, or that references it. */
  private ownerOfFile(file: string): StoreProject | undefined {
    const row = this.rowOfFile(file);
    const id = row ? Workspace.projectOfKey(row) : null;
    if (id) return this.store.get(id);
    const abs = path.resolve(file);
    return this.store.list().find((p) => p.external.some((x) => path.resolve(x.path) === abs));
  }

  /** A file's tracks: in the orphaned area's data, or in its project. */
  tracksOf(file: string): Tracks {
    const orphan = this.orphanRel(file);
    if (orphan !== null) return this.store.orphans().find((o) => o.path === orphan)?.tracks ?? {};
    const project = this.ownerOfFile(file);
    if (!project) return {};
    const entry = this.entryOf(project, file);
    if (!entry) return {};
    if (entry.kind === "external")
      return project.external.find((x) => x.id === entry.id)?.tracks ?? {};
    return project.metrics.find((m) => m.path === entry.rel)?.tracks ?? {};
  }

  /** Whether a file is in the orphaned area or a project, so its tracks can be kept. */
  hasFile(file: string): boolean {
    if (this.orphanRel(file) !== null) return true;
    const project = this.ownerOfFile(file);
    return project ? this.entryOf(project, file) !== null : false;
  }

  /** Change one of a file's tracks in the selected project; unsaved until Save. */
  setTrack(file: string, container: string, change: Partial<Track>): void {
    const apply = (tracks: Tracks): Tracks => {
      const before = tracks[container] ?? { delaySecs: 0, hidden: false };
      return {
        ...tracks,
        [container]: {
          delaySecs: change.delaySecs ?? before.delaySecs,
          hidden: change.hidden ?? before.hidden,
        },
      };
    };
    // An orphaned file's tracks are kept at once: no project holds them.
    const orphan = this.orphanRel(file);
    if (orphan !== null) {
      this.store.commitOrphans((orphans) =>
        orphans.some((o) => o.path === orphan)
          ? orphans.map((o) => (o.path === orphan ? { ...o, tracks: apply(o.tracks) } : o))
          : [...orphans, { path: orphan, tracks: apply({}) }],
      );
      return;
    }
    const project = this.ownerOfFile(file);
    if (!project) throw new StoreError("That file is in no project.");
    const entry = this.entryOf(project, file);
    if (!entry) throw new StoreError("That file is in no project.");
    this.store.update(project.id, (p) => {
      if (entry.kind === "external")
        return {
          ...p,
          external: p.external.map((x) =>
            x.id === entry.id ? { ...x, tracks: apply(x.tracks) } : x,
          ),
        };
      const found = p.metrics.find((m) => m.path === entry.rel);
      return {
        ...p,
        metrics: found
          ? p.metrics.map((m) => (m === found ? { ...m, tracks: apply(m.tracks) } : m))
          : [...p.metrics, { id: newId("met"), path: entry.rel, tracks: apply({}) }],
      };
    });
  }

  /**
   * A file brought in from outside the store (the OS, a drop, Import Metrics
   * File…, a capture saved through the dialog) is copied into the orphaned
   * area, its source only read (ADR-000003, REQ-000073-sJpO9KMY); a file
   * already under the store's folders stays where it is. Returns the file
   * to show. No external reference is made any more. `into`, an absolute
   * folder of the store's, takes the copy instead of the orphaned area.
   */
  importFile(file: string, into?: string): string {
    const root = path.resolve(this.store.metrics.root);
    if (path.resolve(file).startsWith(root + path.sep)) return path.resolve(file);
    if (this.store.mode !== "writable")
      throw new StoreError("The project store cannot be changed here: the status bar says why.");
    // `into`: a folder of the store's the file was imported on (FR-000387-sJpO9KMY).
    return into
      ? this.store.metrics.importInto(into, file)
      : this.store.metrics.importIntoOrphans(file);
  }

  /** The tree row of a file under the store's folders (to select it), or null. */
  rowOfFile(file: string): string | null {
    const orphan = this.orphanRel(file);
    if (orphan !== null) return `o:${orphan}`;
    const abs = path.resolve(file);
    for (const p of this.store.list()) {
      const root = path.resolve(this.store.metrics.projectDir(p.name));
      if (abs.startsWith(root + path.sep))
        return `m:${p.id}:${path.relative(root, abs).split(path.sep).join("/")}`;
    }
    return null;
  }

  /** The Sumps the window may be on: the active tab's project's, and those in no project. */
  allowedSump(id: string): "project" | "free" | "other" {
    const owner = this.store.ownerOfSump(id);
    if (!owner) return "free";
    return owner.id === this.viewProject() ? "project" : "other";
  }

  /** The active tab's project, else the selected one. */
  private contextProject(): StoreProject | undefined {
    const id = this.viewProject();
    return id ? this.store.get(id) : this.selectedProject();
  }

  /**
   * Edit…'s name for a Sump or sub-Sump in its project (FR-000392-sJpO9KMY):
   * what the tree shows, unsaved until Save. Refused for a Sump in no project
   * or a name not 1 to 100 characters.
   */
  relabelSump(id: string, label: unknown): void {
    if (typeof label !== "string" || !label.trim() || label.trim().length > 100)
      throw new StoreError("A Sump's name is 1 to 100 characters.");
    const owner = this.store.ownerOfSump(id);
    if (!owner) throw new StoreError("That Sump is not in a project.");
    this.store.update(owner.id, (p) => ({
      ...p,
      sumps: p.sumps.map((s) => (s.id === id ? { ...s, label: label.trim() } : s)),
    }));
  }

  /** A Sump in no project joins the active tab's project, selected in it; unsaved until Save. */
  adoptSump(id: string, label: string): boolean {
    const project = this.contextProject();
    if (!project || this.store.mode !== "writable") return false;
    if (this.store.ownerOfSump(id)) return false;
    this.store.addSump(project.id, { id, label, state: "active", streams: [], events: [] });
    this.store.update(project.id, (p) => ({ ...p, selectedSump: id }));
    return true;
  }

  /** The main window's Sump, named, and the project holding it, loaded or not. */
  private windowSump(): { id: string; label: string; project: string | null } | null {
    const id = this.deps.windowSump?.() ?? null;
    if (!id) return null;
    return {
      id,
      label: this.deps.sumpLabel?.(id) ?? id,
      project: this.store.ownerOfSump(id)?.name ?? null,
    };
  }

  /**
   * Add the main window's Sump, in no project, to the active tab's project as
   * its selected Sump, unsaved until Save (REQ-000086-sJpO9KMY). Refused,
   * saying why, with no Sump in the window, one already in a project, or no
   * project's tab shown. Returns what the status bar says.
   */
  adoptWindowSump(): string {
    const sump = this.windowSump();
    if (!sump) throw new StoreError("There is no Sump in this window.");
    if (sump.project) throw new StoreError(`${sump.label} is already in ${sump.project}.`);
    const id = this.viewProject();
    const project = id ? this.store.get(id) : undefined;
    if (!project) throw new StoreError("Show a project's tab first: the Sump joins that project.");
    if (this.store.mode !== "writable")
      throw new StoreError("The project store cannot be changed here: the status bar says why.");
    this.store.addSump(project.id, {
      id: sump.id,
      label: sump.label,
      state: "active",
      streams: [],
      events: [],
    });
    this.store.update(project.id, (p) => ({ ...p, selectedSump: sump.id }));
    return `${sump.label} joined ${project.name}; Save keeps it.`;
  }

  /**
   * A Sump that needs reconnecting, and its project: one that came with an
   * imported project (REQ-000087-sJpO9KMY), or an orphaned sub-Sump
   * (FR-000341-sJpO9KMY), reconnected as an ordinary Sump. A sub-Sump still
   * under its parent is reconnected through the parent, never here.
   */
  importedSump(id: string): { project: StoreProject; sump: StoreSump } | null {
    for (const project of this.store.list()) {
      const sump = project.sumps.find((s) => s.id === id);
      if (sump?.parent !== undefined) continue;
      if (sump?.state === "needs-reconnect" || sump?.state === "orphaned") return { project, sump };
      if (sump && this.elsewhere(sump)) return { project, sump };
    }
    // A sub-Sump just detached, in no project any more (FR-000339-sJpO9KMY).
    const detached = this.justDetached.get(id);
    const project = detached ? this.store.get(detached.project) : undefined;
    return detached && project ? { project, sump: { ...detached.sump } } : null;
  }

  /**
   * An imported Sump, reconnected (REQ-000087-sJpO9KMY): its entry takes the
   * catalog's ID and name, becomes active and the project's selected Sump,
   * written at once. Refused when another project holds that Sump.
   */
  relinkSump(projectId: string, importedId: string, catalogId: string, label: string): void {
    const owner = this.store.ownerOfSump(catalogId);
    if (owner && owner.id !== projectId)
      throw new StoreError(`That Sump is already in the project ${owner.name}.`);
    // A sub-Sump just detached is in no project: it joins this one as an
    // ordinary Sump (FR-000339-sJpO9KMY).
    const detached = this.justDetached.get(importedId);
    this.justDetached.delete(importedId);
    if (detached && !this.store.get(projectId)?.sumps.some((s) => s.id === importedId)) {
      if (!owner)
        this.store.commitSumps(projectId, (sumps) => [
          ...sumps,
          { id: catalogId, label, state: "active", streams: [], events: [] },
        ]);
      this.setSelectedSump(projectId, catalogId);
      return;
    }
    // Its sub-Sumps follow it to the catalog's ID (FR-000323-sJpO9KMY).
    this.store.commitSumps(projectId, (sumps) =>
      sumps.flatMap((s) => {
        if (s.parent === importedId) return [{ ...s, parent: catalogId }];
        if (s.id !== importedId) return [s];
        // Already in this very project: the imported entry only goes.
        if (owner) return [];
        // An orphaned sub-Sump comes back as an ordinary Sump (FR-000341-sJpO9KMY).
        const { remote: _remote, child: _child, ...rest } = s;
        return [{ ...rest, id: catalogId, label, state: "active" as const }];
      }),
    );
    this.setSelectedSump(projectId, catalogId);
  }

  /**
   * Whether `s` is a Sump the other app sharing the store set up and this
   * one has not reconnected (REQ-000137-sJpO9KMY): active in the store, a
   * top Sump, and not in this app's catalog.
   */
  elsewhere(s: StoreSump): boolean {
    return (
      s.state === "active" &&
      s.parent === undefined &&
      this.deps.known !== undefined &&
      !this.deps.known(s.id)
    );
  }

  /**
   * Keep every remote top Sump's address in the store, as the catalog has
   * it, so the other app sharing the store can reconnect to it
   * (REQ-000137-sJpO9KMY); written only when one is missing or changed, and
   * only when the store can change. Whether any was written.
   */
  recordRemotes(): boolean {
    const describe = this.deps.describe;
    if (!describe || this.store.mode !== "writable") return false;
    let wrote = false;
    for (const project of this.store.list()) {
      const due = project.sumps.filter((s) => {
        if (s.parent !== undefined || s.state !== "active") return false;
        const address = describe(s.id);
        return address !== undefined && JSON.stringify(address) !== JSON.stringify(s.remote);
      });
      if (due.length === 0) continue;
      const ids = new Set(due.map((s) => s.id));
      this.store.commitSumps(project.id, (sumps) =>
        sumps.map((s) => {
          const address = ids.has(s.id) ? describe(s.id) : undefined;
          return address ? { ...s, remote: address } : s;
        }),
      );
      wrote = true;
    }
    return wrote;
  }

  /**
   * A Sump the other app set up, reconnected here under its own ID
   * (REQ-000137-sJpO9KMY): the store is left as it is, the other app still
   * using it; it becomes the project's selected Sump, unless the other app
   * has the projects now, which are then not written (REQ-000139-sJpO9KMY).
   */
  adoptedHere(projectId: string, id: string): void {
    this.store.setHidden(this.store.hidden().filter((x) => x !== id));
    if (this.store.mode === "writable") this.setSelectedSump(projectId, id);
  }

  /**
   * Remove a Sump the other app set up from this app only
   * (REQ-000139-sJpO9KMY): the project store is not written, so it works
   * while the other app has the projects. Returns its name; refused for a
   * Sump this app has an entry for, which Remove Log Sump… takes out.
   */
  hideSump(id: string): string {
    const sump = this.store.ownerOfSump(id)?.sumps.find((s) => s.id === id);
    if (!sump) throw new StoreError("That Sump is not in a project any more.");
    if (!this.elsewhere(sump))
      throw new StoreError(`${sump.label} is connected in this app: use Remove Log Sump….`);
    this.store.setHidden([...this.store.hidden(), id]);
    return sump.label;
  }

  /** Show a project's Sumps removed from this app only again (REQ-000139-sJpO9KMY). */
  showSumps(projectId: string): void {
    const mine = new Set(this.store.get(projectId)?.sumps.map((s) => s.id));
    this.store.setHidden(this.store.hidden().filter((id) => !mine.has(id)));
  }

  /** The active tab's project's selected Sump. */
  selectedSump(): string | null {
    const id = this.viewProject();
    return id ? (this.store.get(id)?.selectedSump ?? null) : null;
  }

  /** The active tab's Sump moved to `id` (the status bar's switcher). */
  sumpChosen(id: string): void {
    const view = this.viewProject();
    const project = view ? this.store.get(view) : undefined;
    if (!project || this.store.mode !== "writable") return;
    const chosen = project.sumps.find((s) => s.id === id);
    if (
      chosen &&
      chosen.parent === undefined &&
      chosen.state !== "orphaned" &&
      project.selectedSump !== id
    )
      this.setSelectedSump(project.id, id);
  }
}
