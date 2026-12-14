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
 * - Each Sump's data streams and events (Phase 3, REQ-000069 and
 *   REQ-000072-sJpO9KMY) are the store's last known lists, merged with what
 *   the Sump last answered (`applyLists`): what it adds joins the store; what
 *   it no longer has is shown disabled, never deleted (br-PROJ-000008).
 */
import { existsSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { kindOf } from "../opened.js";
import { freeEntry } from "./metrics.js";
import {
  type Named,
  newId,
  type StoreProject,
  type StoreSump,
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

/** A data stream or an event under a Sump. */
export interface PanelNamed {
  id: string;
  name: string;
  /** Why it is disabled: its Sump answered without it (br-PROJ-000008). */
  disabled?: string;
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
}

/** A loaded project. */
export interface PanelView {
  id: string;
  name: string;
  dirty: boolean;
  sumps: PanelSump[];
  metrics: TreeNode[];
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
}

/** What the workspace asks of the rest of the app. */
export interface WorkspaceDeps {
  /** The label of a Sump a recording runs on, if one of `sumps` has one. */
  recordingOn?: (sumps: readonly string[]) => string | null;
  /** The Sump a recording runs on (or waits to be saved from), if any. */
  recordingSump?: () => string | null;
  /** A Sump's lifecycle state and its reason (br-SUMP-000011). */
  sumpState?: (id: string) => { state: string; reason: string } | undefined;
  exists?: (file: string) => boolean;
}

/** A Sump's lists as it last answered. */
export interface SumpLists {
  streams: Named[];
  events: Named[];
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

/** The panels, the selection and the trees over a store. */
export class Workspace {
  private readonly exists: (file: string) => boolean;
  /** What each Sump last answered, this run. */
  private readonly answered = new Map<string, SumpLists>();
  /** Why a Sump could not be asked (its login failed, it is not connected). */
  private readonly problems = new Map<string, string>();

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

  /** The selected project, if it is loaded. */
  selected(): string | null {
    const session = this.store.session();
    const tab = session.tabs[session.active] ?? session.tabs[0];
    const id = tab?.kind === "project" ? tab.id : null;
    return id && this.panels().includes(id) ? id : null;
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
          ? "Another correlate-app is using the project store: it is read-only here."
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
    };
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
    return {
      id: p.id,
      name: p.name,
      dirty: this.store.isDirty(p.id),
      sumps: p.sumps.map((s) => this.sumpView(s, isSelected && s.id === p.selectedSump)),
      metrics,
    };
  }

  private sumpView(s: StoreSump, selected: boolean): PanelSump {
    const live = this.deps.sumpState?.(s.id);
    const answered = this.answered.get(s.id);
    const problem =
      this.problems.get(s.id) ??
      (live?.state === "unreachable" ? `Not answering: ${live.reason}` : null) ??
      (live?.state === "retired" ? "Uninstalled: it is not in the Sump list any more." : null);
    const rows = (stored: Named[], got: Named[] | undefined, what: string): PanelNamed[] =>
      merged(stored, got ?? []).list.map((n) =>
        got && !got.some((g) => g.id === n.id)
          ? {
              ...n,
              disabled: `${s.label} no longer has this ${what}: Revalidate once it is back, or delete it from the project.`,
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
      streams: rows(s.streams, answered?.streams, "data stream"),
      events: rows(s.events, answered?.events, "event"),
    };
  }

  /** The Sumps of the loaded panels, in order. */
  panelSumps(): string[] {
    return this.panels().flatMap((id) => this.store.get(id)?.sumps.map((s) => s.id) ?? []);
  }

  /**
   * What a Sump answered (REQ-000069-sJpO9KMY): its new data streams and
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
   * Delete a disabled data stream or event from its project (the Sump has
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
          ? "The Sump still has this data stream: use Remove Data Stream… to remove it."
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
    const project = (sump ? this.store.ownerOfSump(sump) : undefined) ?? this.selectedProject();
    if (!project) return null;
    const dir = this.store.metrics.ensure(project.name);
    return path.join(dir, freeEntry(dir, name));
  }

  /** Keep the panels and the selection. */
  private keep(panels: string[], selected: string | null): void {
    const session = this.store.session();
    this.store.setSession({
      ...session,
      panels,
      tabs: selected ? [{ kind: "project", id: selected }] : [],
      active: 0,
    });
  }

  /** Create a project, show its panel and select it. */
  create(name: string): StoreProject {
    const project = this.store.create(name);
    this.keep([...this.panels(), project.id], project.id);
    return project;
  }

  /** Show a stored project's panel and select it; nothing is created. */
  load(id: string): void {
    if (!this.store.get(id)) throw new StoreError("That project is not in the store any more.");
    const panels = this.panels();
    this.keep(panels.includes(id) ? panels : [...panels, id], id);
  }

  /** Take a panel away; the project stays in the store. */
  close(id: string): void {
    const panels = this.panels().filter((p) => p !== id);
    const selected = this.selected();
    this.keep(panels, selected === id ? (panels[0] ?? null) : selected);
  }

  /**
   * Select a loaded project, and one of its Sumps when given: that Sump
   * becomes its selected one. Returns the Sump the window should be on.
   */
  select(id: string, sump?: string): string | null {
    const project = this.store.get(id);
    if (!project || !this.panels().includes(id)) throw new StoreError("That project is not shown.");
    if (sump !== undefined) {
      if (!project.sumps.some((s) => s.id === sump))
        throw new StoreError("That Sump is not in this project.");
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
    const orphan = this.store.remove(id);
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

  /** A file's tracks: in the orphaned area's data, or in the selected project. */
  tracksOf(file: string): Tracks {
    const orphan = this.orphanRel(file);
    if (orphan !== null) return this.store.orphans().find((o) => o.path === orphan)?.tracks ?? {};
    const project = this.selectedProject();
    if (!project) return {};
    const entry = this.entryOf(project, file);
    if (!entry) return {};
    if (entry.kind === "external")
      return project.external.find((x) => x.id === entry.id)?.tracks ?? {};
    return project.metrics.find((m) => m.path === entry.rel)?.tracks ?? {};
  }

  /** Whether a file is in the orphaned area or the selected project, so its tracks can be kept. */
  hasFile(file: string): boolean {
    if (this.orphanRel(file) !== null) return true;
    const project = this.selectedProject();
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
    const project = this.selectedProject();
    if (!project) throw new StoreError("No project is selected.");
    const entry = this.entryOf(project, file);
    if (!entry) throw new StoreError("That file is not in the selected project.");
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
   * to show. No external reference is made any more.
   */
  importFile(file: string): string {
    const root = path.resolve(this.store.metrics.root);
    if (path.resolve(file).startsWith(root + path.sep)) return path.resolve(file);
    if (this.store.mode !== "writable")
      throw new StoreError("The project store cannot be changed here: the status bar says why.");
    return this.store.metrics.importIntoOrphans(file);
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

  /** The Sumps the window may be on: the selected project's, and those in no project. */
  allowedSump(id: string): "project" | "free" | "other" {
    const owner = this.store.ownerOfSump(id);
    if (!owner) return "free";
    return owner.id === this.selected() ? "project" : "other";
  }

  /** A Sump in no project joins the selected project, selected in it; unsaved until Save. */
  adoptSump(id: string, label: string): boolean {
    const project = this.selectedProject();
    if (!project || this.store.mode !== "writable") return false;
    if (this.store.ownerOfSump(id)) return false;
    this.store.addSump(project.id, { id, label, state: "active", streams: [], events: [] });
    this.store.update(project.id, (p) => ({ ...p, selectedSump: id }));
    return true;
  }

  /** The selected project's selected Sump. */
  selectedSump(): string | null {
    return this.selectedProject()?.selectedSump ?? null;
  }

  /** The selected Sump moved to `id` (the status bar's switcher). */
  sumpChosen(id: string): void {
    const project = this.selectedProject();
    if (!project || this.store.mode !== "writable") return;
    if (project.sumps.some((s) => s.id === id) && project.selectedSump !== id)
      this.setSelectedSump(project.id, id);
  }
}
