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
 */
import { existsSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { kindOf } from "../opened.js";
import { newId, type StoreProject, type StoreSump, type Track, type Tracks } from "./schema.js";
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

/** A Sump in a panel. */
export interface PanelSump {
  id: string;
  label: string;
  state: StoreSump["state"];
  selected: boolean;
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
  exists?: (file: string) => boolean;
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
      sumps: p.sumps.map((s) => ({
        id: s.id,
        label: s.label,
        state: s.state,
        selected: isSelected && s.id === p.selectedSump,
      })),
      metrics,
    };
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
    const wasDirty = this.store.isDirty(id);
    this.store.update(id, (p) => ({ ...p, selectedSump: sump }));
    if (!wasDirty && this.store.mode === "writable") this.store.save(id);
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

  /** A file's tracks in the selected project. */
  tracksOf(file: string): Tracks {
    const project = this.selectedProject();
    if (!project) return {};
    const entry = this.entryOf(project, file);
    if (!entry) return {};
    if (entry.kind === "external")
      return project.external.find((x) => x.id === entry.id)?.tracks ?? {};
    return project.metrics.find((m) => m.path === entry.rel)?.tracks ?? {};
  }

  /** Whether a file belongs to the selected project, so its tracks can be kept. */
  hasFile(file: string): boolean {
    const project = this.selectedProject();
    return project ? this.entryOf(project, file) !== null : false;
  }

  /** Change one of a file's tracks in the selected project; unsaved until Save. */
  setTrack(file: string, container: string, change: Partial<Track>): void {
    const project = this.selectedProject();
    if (!project) throw new StoreError("No project is selected.");
    const entry = this.entryOf(project, file);
    if (!entry) throw new StoreError("That file is not in the selected project.");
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
   * A file saved or opened from outside the tree joins the selected project:
   * one in its folder is already there; another is kept where it is, as an
   * external file (unsaved until Save). Nothing happens with no project
   * selected.
   */
  addFile(file: string): void {
    const project = this.selectedProject();
    if (!project || this.store.mode !== "writable") return;
    if (this.entryOf(project, file)) return;
    this.store.update(project.id, (p) => ({
      ...p,
      external: [
        ...p.external,
        { id: newId("ext"), path: path.resolve(file), folder: "", tracks: {} },
      ],
    }));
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
