/**
 * The project store (br-PROJ-000002-sJpO9KMY and the rules it carries out):
 * `store.yaml` in the app's data folder (`~/.correlate`), and the projects'
 * folders under `metrics/`.
 *
 * - Structural changes (create, rename, delete) are committed at once, since
 *   they move folders on disk. Content changes (`update`) mark the project
 *   unsaved until `save`, and `flush` saves them all at a normal shutdown.
 * - Every write is durable and atomic; a failed write leaves the previous
 *   store on disk, keeps the change in memory, and is reported.
 * - A store that cannot be read is kept aside as `store.yaml.damaged-<time>`;
 *   one made by a newer app is left untouched, and the store is then
 *   unavailable (nothing written). Opened read-only (another process holds
 *   the lock), nothing is written either.
 * - Names are checked by `checkName` (br-PROJ-000001); a Sump is in one
 *   project only (br-PROJ-000004); deleting a project keeps its metrics and
 *   its `project.yaml` in the orphaned area before removing it (br-PROJ-000005).
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import path from "node:path";
import { stringify } from "yaml";
import { MetricFolders, moved, type PendingOp, PendingOps, writeDurable } from "./metrics.js";
import { checkName, freeName, nameKey } from "./names.js";
import {
  emptyStore,
  type MigrationRecord,
  newId,
  parseStore,
  type StoreData,
  type StoreFormatError,
  type StoreProject,
  type StoreSession,
  type StoreSump,
  writeStore,
} from "./schema.js";

/** The store's file name in the data folder. */
export const STORE_FILE = "store.yaml";
/** The metrics folder's name in the data folder. */
export const METRICS_DIR = "metrics";
/** The pending moves' file name in the data folder. */
export const PENDING_FILE = "pending-ops.json";
/** The file a deleted project's definition is kept in, in its orphan folder. */
export const PROJECT_YAML = "project.yaml";

/** Whether the store can be changed. */
export type StoreMode = "writable" | "read-only" | "unavailable";

/** Something the user is told about the store. */
export interface StoreProblem {
  kind: "damaged" | "newer" | "read-only" | "replayed" | "write-failed" | "conflict";
  text: string;
  /** The project a conflict is about. */
  project?: string;
}

/** A change was refused: the reason is for the user. */
export class StoreError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StoreError";
  }
}

/** How the store reaches the disk; replaced in tests to make writes fail. */
export interface StoreIo {
  write(file: string, text: string): void;
}

const DEFAULT_IO: StoreIo = { write: writeDurable };

/** Options of a store. */
export interface StoreOptions {
  /** The data folder: `store.yaml`, `metrics/` and `pending-ops.json` are in it. */
  dir: string;
  now?: () => Date;
  io?: StoreIo;
}

/** A clone, so callers never change the store's own objects. */
function clone<T>(value: T): T {
  return structuredClone(value);
}

/** The projects' store. */
export class ProjectStore {
  readonly file: string;
  readonly metrics: MetricFolders;
  readonly pending: PendingOps;
  private readonly now: () => Date;
  private readonly io: StoreIo;
  /** What is on disk (or would be, read-only). */
  private committed: StoreData = emptyStore();
  /** The text last read or written, to tell a change made outside the app. */
  private lastText: string | null = null;
  /** Unsaved content changes, per project ID. */
  private readonly working = new Map<string, StoreProject>();
  private modeValue: StoreMode = "writable";

  constructor(options: StoreOptions) {
    this.file = path.join(options.dir, STORE_FILE);
    this.metrics = new MetricFolders(path.join(options.dir, METRICS_DIR));
    this.pending = new PendingOps(path.join(options.dir, PENDING_FILE));
    this.now = options.now ?? (() => new Date());
    this.io = options.io ?? DEFAULT_IO;
  }

  /** Whether the store can be changed. */
  get mode(): StoreMode {
    return this.modeValue;
  }

  /**
   * Read the store (or start an empty one), then, when writable, finish or
   * roll back the moves a crash interrupted and remove unfinished copies.
   * Returns what the user should be told.
   */
  open(options: { readOnly?: boolean } = {}): StoreProblem[] {
    const problems: StoreProblem[] = [];
    this.modeValue = options.readOnly ? "read-only" : "writable";
    if (options.readOnly)
      problems.push({
        kind: "read-only",
        text: "Another correlate-app is using the project store: it is open read-only here.",
      });
    this.committed = emptyStore();
    this.lastText = null;
    if (existsSync(this.file)) {
      const text = readFileSync(this.file, "utf8");
      try {
        this.committed = parseStore(text);
        this.lastText = text;
      } catch (error) {
        const e = error as StoreFormatError;
        if (e.newer) {
          this.modeValue = "unavailable";
          problems.push({
            kind: "newer",
            text: `The project store ${this.file} was ${e.message}; it is left as it is, and no project is shown.`,
          });
          return problems;
        }
        if (this.modeValue === "writable") {
          const aside = `${this.file}.damaged-${this.stamp()}`;
          renameSync(this.file, aside);
          problems.push({
            kind: "damaged",
            text: `The project store could not be read (${e.message}); it was kept as ${aside}, and an empty store started.`,
          });
        } else {
          this.modeValue = "unavailable";
          problems.push({
            kind: "damaged",
            text: `The project store could not be read (${e.message}).`,
          });
          return problems;
        }
      }
    }
    if (this.modeValue === "writable") {
      problems.push(...this.replay());
      this.metrics.cleanPartials();
    }
    return problems;
  }

  /** Every project, unsaved changes included, in the store's order. */
  list(): StoreProject[] {
    return this.committed.projects.map((p) => clone(this.working.get(p.id) ?? p));
  }

  /** A project by ID, unsaved changes included. */
  get(id: string): StoreProject | undefined {
    const p = this.working.get(id) ?? this.committed.projects.find((x) => x.id === id);
    return p ? clone(p) : undefined;
  }

  /** Whether a project has changes not saved. */
  isDirty(id: string): boolean {
    return this.working.has(id);
  }

  /** The record of migrated files. */
  migrations(): MigrationRecord[] {
    return clone(this.committed.migrated);
  }

  /** The whole committed store, for tests and export. */
  snapshot(): StoreData {
    return clone(this.committed);
  }

  /** Create a project named `name`; refused with the reason when the name is not valid or free. */
  create(name: string): StoreProject {
    this.writable();
    const check = checkName(name, this.names());
    if (!check.ok) throw new StoreError(check.reason);
    const project: StoreProject = {
      id: newId("prj"),
      name: check.name,
      created: this.now().toISOString(),
      sumps: [],
      selectedSump: null,
      metrics: [],
      external: [],
    };
    this.metrics.ensure(project.name);
    this.commit({ ...this.committed, projects: [...this.committed.projects, project] });
    return clone(project);
  }

  /** Rename a project and its folder; the ID stays. */
  rename(id: string, name: string): StoreProject {
    this.writable();
    const current = this.require(id);
    const check = checkName(
      name,
      this.names().filter((n) => nameKey(n) !== nameKey(current.name)),
    );
    if (!check.ok) throw new StoreError(check.reason);
    if (check.name === current.name) return this.get(id) as StoreProject;
    const from = this.metrics.ensure(current.name);
    const to = this.metrics.projectDir(check.name);
    const op: PendingOp = { kind: "rename-project", project: id, from, to, name: check.name };
    this.pending.add(op);
    try {
      // A change of case only goes through a temporary name, for case-insensitive disks.
      if (nameKey(check.name) === nameKey(current.name)) {
        const temp = `${from}.renaming`;
        renameSync(from, temp);
        renameSync(temp, to);
      } else {
        if (existsSync(to)) throw new StoreError(`A folder ${to} is in the way.`);
        renameSync(from, to);
      }
    } catch (error) {
      this.pending.done(op);
      throw error;
    }
    this.commit(this.withProject(id, (p) => ({ ...p, name: check.name })));
    const w = this.working.get(id);
    if (w) w.name = check.name;
    this.pending.done(op);
    return this.get(id) as StoreProject;
  }

  /**
   * Delete a project: its folder and its `project.yaml` go to the orphaned
   * area under `<name> (deleted YYYY-MM-DD HH-MM)` (a free name), then it
   * leaves the store. If keeping the metrics fails, the project stays.
   * Returns the orphan folder. (Stopping its work and uninstalling its Sumps
   * come before this: `store/uninstall.ts`.)
   */
  remove(id: string): string {
    this.writable();
    const project = this.get(id) ?? this.require(id);
    const from = this.metrics.ensure(project.name);
    const orphans = this.metrics.orphanDir();
    const label = `${project.name} (deleted ${this.stamp(true)})`;
    mkdirSync(orphans, { recursive: true });
    const to = path.join(orphans, freeName(label, readdirSync(orphans)));
    const op: PendingOp = { kind: "orphan-project", project: id, from, to };
    this.pending.add(op);
    try {
      renameSync(from, to);
    } catch (error) {
      this.pending.done(op);
      throw error;
    }
    const yaml = path.join(to, PROJECT_YAML);
    try {
      this.io.write(yaml, projectYaml(project, this.now()));
      this.commit({
        ...this.committed,
        projects: this.committed.projects.filter((p) => p.id !== id),
        session: {
          ...this.committed.session,
          panels: this.committed.session.panels.filter((p) => p !== id),
          tabs: this.committed.session.tabs.filter((t) => !(t.kind === "project" && t.id === id)),
          active: 0,
        },
      });
    } catch (error) {
      // Not deleted: the folder goes back, so the project stays as it was
      // (br-PROJ-000005). If even that fails, the record stays, and the next
      // start finishes the deletion with the metrics kept where they are.
      try {
        rmSync(yaml, { force: true });
        renameSync(to, from);
        this.pending.done(op);
      } catch {
        // Left to the replay.
      }
      throw error;
    }
    this.working.delete(id);
    this.pending.done(op);
    return to;
  }

  /** Change a project's content; unsaved until `save`. */
  update(id: string, change: (project: StoreProject) => StoreProject): StoreProject {
    this.writable();
    const current = this.get(id) ?? this.require(id);
    const next = change(clone(current));
    if (next.id !== id || next.name !== current.name)
      throw new StoreError("A project's id and name change only by rename.");
    this.checkSumps(next);
    this.working.set(id, next);
    return clone(next);
  }

  /**
   * Add a Sump to a project; refused when another project has it
   * (br-PROJ-000004). Unsaved until `save`.
   */
  addSump(id: string, sump: StoreSump): StoreProject {
    return this.update(id, (p) => ({
      ...p,
      sumps: [...p.sumps.filter((s) => s.id !== sump.id), sump],
      selectedSump: p.selectedSump ?? sump.id,
    }));
  }

  /**
   * Change one Sump on disk at once, and in the project's unsaved copy too,
   * whatever else is unsaved (ADR-000009: the uninstall's mark is written
   * before the uninstall runs); `null` removes it. A Sump not saved yet
   * changes in the unsaved copy only.
   */
  commitSump(id: string, sumpId: string, change: (sump: StoreSump) => StoreSump | null): void {
    this.writable();
    const apply = (p: StoreProject): StoreProject => {
      const sumps = p.sumps.flatMap((s) => {
        if (s.id !== sumpId) return [s];
        const next = change(clone(s));
        return next ? [next] : [];
      });
      const keep = sumps.some((s) => s.id === p.selectedSump);
      return { ...p, sumps, selectedSump: keep ? p.selectedSump : (sumps[0]?.id ?? null) };
    };
    const saved = this.committed.projects.find((p) => p.id === id);
    if (!saved && !this.working.has(id)) this.require(id);
    if (saved?.sumps.some((s) => s.id === sumpId))
      this.commit({
        ...this.committed,
        projects: this.committed.projects.map((p) => (p.id === id ? apply(p) : p)),
      });
    const unsaved = this.working.get(id);
    if (unsaved) this.working.set(id, apply(unsaved));
  }

  /** Save one project's changes, or every project's; throws (the changes kept) when the write fails. */
  save(id?: string): void {
    this.writable();
    const ids = id ? [id] : [...this.working.keys()];
    if (ids.length === 0) return;
    let next = this.committed;
    for (const pid of ids) {
      const w = this.working.get(pid);
      if (!w) continue;
      next = { ...next, projects: next.projects.map((p) => (p.id === pid ? w : p)) };
    }
    this.commit(next);
    for (const pid of ids) this.working.delete(pid);
  }

  /** Save every unsaved change at a normal shutdown; the problem, if the write failed. */
  flush(): StoreProblem | null {
    if (this.modeValue !== "writable" || this.working.size === 0) return null;
    try {
      this.save();
      return null;
    } catch (error) {
      return {
        kind: "write-failed",
        text: `The project store could not be saved: ${(error as Error).message}`,
      };
    }
  }

  /**
   * Read the store again if it changed on disk: projects without unsaved
   * changes take the disk's version; projects with unsaved changes keep them
   * and are reported as conflicts, never overwritten.
   */
  refresh(): StoreProblem[] {
    if (this.modeValue === "unavailable" || !existsSync(this.file)) return [];
    const text = readFileSync(this.file, "utf8");
    if (text === this.lastText) return [];
    let disk: StoreData;
    try {
      disk = parseStore(text);
    } catch (error) {
      return [
        {
          kind: "damaged",
          text: `The project store changed on disk and cannot be read (${(error as Error).message}); the app keeps its own copy and does not overwrite it.`,
        },
      ];
    }
    const problems: StoreProblem[] = [];
    for (const [id, w] of this.working) {
      const theirs = disk.projects.find((p) => p.id === id);
      const ours = this.committed.projects.find((p) => p.id === id);
      if (JSON.stringify(theirs) !== JSON.stringify(ours))
        problems.push({
          kind: "conflict",
          project: id,
          text: `${w.name} changed on disk while it has unsaved changes here: keep yours (Save) or take the disk's (discard).`,
        });
    }
    this.committed = disk;
    this.lastText = text;
    return problems;
  }

  /** What was open (the panels and the selection), as last kept. */
  session(): StoreSession {
    return clone(this.committed.session);
  }

  /**
   * Keep what is open; committed at once (it is not a project's content).
   * Read-only, it is kept in memory only.
   */
  setSession(session: StoreSession): void {
    const known = new Set(this.committed.projects.map((p) => p.id));
    const next: StoreSession = {
      panels: session.panels.filter((id) => known.has(id)),
      tabs: session.tabs.filter((t) => t.kind !== "project" || known.has(t.id)),
      active: session.active,
    };
    if (this.modeValue !== "writable") {
      this.committed = { ...this.committed, session: next };
      return;
    }
    if (JSON.stringify(next) === JSON.stringify(this.committed.session)) return;
    this.commit({ ...this.committed, session: next });
  }

  /** Discard a project's unsaved changes. */
  discard(id: string): void {
    this.working.delete(id);
  }

  /**
   * Put a migrated project in the store (new, or replacing the content of
   * the one migrated from the same file, its name kept) and record the
   * migration; committed at once.
   */
  applyMigration(project: StoreProject, record: MigrationRecord): void {
    this.writable();
    this.checkSumps(project);
    const exists = this.committed.projects.some((p) => p.id === project.id);
    const projects = exists
      ? this.committed.projects.map((p) =>
          p.id === project.id ? { ...project, name: p.name, created: p.created } : p,
        )
      : [...this.committed.projects, project];
    this.commit({
      ...this.committed,
      projects,
      migrated: [...this.committed.migrated.filter((m) => m.source !== record.source), record],
    });
  }

  /** The names in use, for a new name's check. */
  names(): string[] {
    return this.committed.projects.map((p) => p.name);
  }

  /** The project that has a Sump, if one does. */
  ownerOfSump(sumpId: string, except?: string): StoreProject | undefined {
    return this.list().find((p) => p.id !== except && p.sumps.some((s) => s.id === sumpId));
  }

  private checkSumps(project: StoreProject): void {
    for (const s of project.sumps) {
      const owner = this.ownerOfSump(s.id, project.id);
      if (owner) throw new StoreError(`The Sump ${s.label} belongs to the project ${owner.name}.`);
    }
  }

  private require(id: string): StoreProject {
    const p = this.committed.projects.find((x) => x.id === id);
    if (!p) throw new StoreError(`There is no project ${id}.`);
    return p;
  }

  private withProject(id: string, change: (p: StoreProject) => StoreProject): StoreData {
    return {
      ...this.committed,
      projects: this.committed.projects.map((p) => (p.id === id ? change(p) : p)),
    };
  }

  private writable(): void {
    if (this.modeValue === "read-only")
      throw new StoreError("The project store is open read-only: another correlate-app uses it.");
    if (this.modeValue === "unavailable")
      throw new StoreError("The project store is not available; see the status bar's history.");
  }

  /** Write `next` and make it the committed store; on failure nothing changes. */
  private commit(next: StoreData): void {
    const text = writeStore(next);
    this.io.write(this.file, text);
    this.committed = next;
    this.lastText = text;
  }

  /** Finish or roll back the moves a crash interrupted. */
  private replay(): StoreProblem[] {
    const problems: StoreProblem[] = [];
    for (const op of this.pending.list()) {
      const done = moved(op);
      if (done && op.kind === "rename-project") {
        if (this.committed.projects.some((p) => p.id === op.project))
          this.commit(this.withProject(op.project, (p) => ({ ...p, name: op.name })));
      } else if (done && op.kind === "orphan-project") {
        const project = this.committed.projects.find((p) => p.id === op.project);
        if (project && !existsSync(path.join(op.to, PROJECT_YAML)))
          this.io.write(path.join(op.to, PROJECT_YAML), projectYaml(project, this.now()));
        this.commit({
          ...this.committed,
          projects: this.committed.projects.filter((p) => p.id !== op.project),
        });
      }
      this.pending.done(op);
      problems.push({
        kind: "replayed",
        text:
          op.kind === "rename-project"
            ? `A project rename to ${op.name} was interrupted; it was ${done ? "finished" : "undone"}.`
            : `A project deletion was interrupted; it was ${done ? `finished, its metrics in ${op.to}` : "undone"}.`,
      });
    }
    return problems;
  }

  /** Now as `YYYY-MM-DD HH-MM` (or with seconds, compact, for file names). */
  private stamp(minutes = false): string {
    const d = this.now();
    const p = (n: number) => String(n).padStart(2, "0");
    const day = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
    return minutes
      ? `${day} ${p(d.getHours())}-${p(d.getMinutes())}`
      : `${day}T${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  }
}

/**
 * A deleted project's definition, kept beside its metrics so Import can bring
 * it back: the project without this machine's IDs, its Sumps as descriptors.
 */
export function projectYaml(project: StoreProject, at: Date): string {
  return stringify(
    {
      schema: "correlate-project",
      version: 1,
      name: project.name,
      created: project.created,
      deleted: at.toISOString(),
      sumps: project.sumps.map((s) => ({ label: s.label, streams: s.streams, events: s.events })),
      metrics: project.metrics.map((m) => ({ path: m.path, tracks: m.tracks })),
      external: project.external.map((e) => ({ path: e.path, folder: e.folder, tracks: e.tracks })),
    },
    { aliasDuplicateObjects: false, lineWidth: 0 },
  );
}
