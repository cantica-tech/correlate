/**
 * The metric file explorer (REQ-000073-sJpO9KMY; br-PROJ-000006-sJpO9KMY,
 * ADR-000003, ADR-000008): the Metrics node of each project, its folders and
 * files, and the orphaned area, as the disk has them.
 *
 * - Rows are the tree's IDs: `p:<project>/metrics` (a project's Metrics),
 *   `f:<project>:<path>` (a folder), `m:<project>:<path>` (a file),
 *   `orphans`, `of:<path>` and `o:<path>` in the orphaned area. A row is
 *   resolved under the store's own folders only; nothing outside them is
 *   ever touched.
 * - Nothing is overwritten: a name taken is refused (New Folder, Rename) or
 *   offered Keep both (` (2)`) or Cancel (moves, Duplicate).
 * - Moves and deletes are recorded in `pending-ops.json` before they start
 *   and are finished or undone at the next start (`ProjectStore.replay`);
 *   a file's per-file data (its tracks) follows it, committed at once.
 * - Delete sends to the system trash; when there is none, nothing is
 *   deleted and the reason is given.
 * - Views of a file moved follow it; a view of a file deleted is closed first.
 */
import { existsSync, mkdirSync, readdirSync, renameSync, statSync } from "node:fs";
import path from "node:path";
import { kindOf } from "../opened.js";
import { type EntryPlace, freeEntry, type PendingOp } from "./metrics.js";
import { checkName, nameKey } from "./names.js";
import { StoreError } from "./store.js";
import type { Workspace } from "./workspace.js";

/** A file or folder of the explorer, resolved. */
export interface Entry {
  /** Where its per-file data is kept. */
  place: EntryPlace;
  /** Its full path. */
  abs: string;
  /** A folder (a project's Metrics and the orphaned area included). */
  folder: boolean;
  /** The project's Metrics or the orphaned area itself: never moved, renamed or deleted. */
  root: boolean;
  /** Its name as shown. */
  name: string;
}

/** What the explorer needs of the rest of the app. */
export interface FileOpsDeps {
  /** Send a file or folder to the system trash; rejects when it cannot. */
  trash(file: string): Promise<void>;
  /** A file or folder moved: views of what was in it follow. */
  moved?(from: string, to: string): void;
  /** A file or folder is about to be deleted: views of what is in it close. */
  closing?(file: string): void;
  /** Whether a file is open in a view (to say so before a delete). */
  isOpen?(file: string): boolean;
}

/** A move's answer: done, or the names that would collide (nothing done). */
export type MoveAnswer = { done: string[] } | { conflicts: string[] };

const join = (rel: string, name: string) => (rel ? `${rel}/${name}` : name);

/** The metric file explorer over a workspace's store. */
export class FileOps {
  constructor(
    private readonly workspace: Workspace,
    private readonly deps: FileOpsDeps,
  ) {}

  private get store() {
    return this.workspace.store;
  }

  /** A row resolved under the store's folders, or null when it is none of them. */
  resolve(row: string): Entry | null {
    const metrics = /^p:([^:/]+)\/metrics$/.exec(row);
    if (metrics) {
      const project = this.store.get(metrics[1] ?? "");
      if (!project) return null;
      return {
        place: { project: project.id, rel: "" },
        abs: this.store.metrics.ensure(project.name),
        folder: true,
        root: true,
        name: "Metrics",
      };
    }
    if (row === "orphans") {
      const abs = this.store.metrics.orphanDir();
      mkdirSync(abs, { recursive: true });
      return {
        place: { project: null, rel: "" },
        abs,
        folder: true,
        root: true,
        name: "Retained metrics",
      };
    }
    const [kind, ...rest] = row.split(":");
    let project: string | null = null;
    let rel: string;
    let base: string;
    if (kind === "o" || kind === "of") {
      rel = rest.join(":");
      base = this.store.metrics.orphanDir();
    } else if (kind === "m" || kind === "f") {
      const p = this.store.get(rest[0] ?? "");
      if (!p) return null;
      project = p.id;
      rel = rest.slice(1).join(":");
      base = this.store.metrics.projectDir(p.name);
    } else return null;
    if (
      !rel ||
      rel.split("/").some((x) => x === "" || x === "." || x === ".." || x.startsWith("."))
    )
      return null;
    const abs = path.resolve(base, ...rel.split("/"));
    if (!abs.startsWith(path.resolve(base) + path.sep) || !existsSync(abs)) return null;
    const folder = statSync(abs).isDirectory();
    if (folder !== (kind === "f" || kind === "of")) return null;
    if (!folder && kindOf(abs) !== "capture") return null;
    return { place: { project, rel }, abs, folder, root: false, name: path.basename(abs) };
  }

  private need(row: string, what = "That file or folder"): Entry {
    const entry = this.resolve(row);
    if (!entry) throw new StoreError(`${what} is not in the tree any more; Refresh shows what is.`);
    return entry;
  }

  private writable(): void {
    if (this.store.mode !== "writable")
      throw new StoreError("The project store cannot be changed here: the status bar says why.");
  }

  private names(dir: string): string[] {
    try {
      return readdirSync(dir);
    } catch {
      return [];
    }
  }

  /** The row of an entry. */
  rowOf(place: EntryPlace, folder: boolean): string {
    if (place.project === null)
      return place.rel ? `${folder ? "of" : "o"}:${place.rel}` : "orphans";
    return place.rel
      ? `${folder ? "f" : "m"}:${place.project}:${place.rel}`
      : `p:${place.project}/metrics`;
  }

  /** New Folder… in a folder: the name checked beside what is there. Returns the new row. */
  newFolder(parentRow: string, name: string): string {
    this.writable();
    const parent = this.need(parentRow, "That folder");
    if (!parent.folder) throw new StoreError("New Folder… makes a folder in a folder.");
    const checked = checkName(name, this.names(parent.abs), "folder");
    if (!checked.ok) throw new StoreError(checked.reason);
    mkdirSync(path.join(parent.abs, checked.name));
    return this.rowOf({ ...parent.place, rel: join(parent.place.rel, checked.name) }, true);
  }

  /**
   * Rename a file or folder in place; a file keeps its extension when the
   * new name has none. Returns the new row.
   */
  rename(row: string, name: string): string {
    this.writable();
    const entry = this.need(row);
    if (entry.root) throw new StoreError(`${entry.name} cannot be renamed.`);
    const ext = path.extname(entry.name);
    const wanted = !entry.folder && ext && path.extname(name) === "" ? `${name}${ext}` : name;
    const dir = path.dirname(entry.abs);
    const siblings = this.names(dir).filter((n) => n !== entry.name);
    const checked = checkName(wanted, siblings, entry.folder ? "folder" : "file");
    if (!checked.ok) throw new StoreError(checked.reason);
    if (!entry.folder && kindOf(checked.name) !== "capture")
      throw new StoreError(`A metric file keeps the ${ext} extension.`);
    if (checked.name === entry.name) return row;
    const parentRel = entry.place.rel.includes("/")
      ? entry.place.rel.slice(0, entry.place.rel.lastIndexOf("/"))
      : "";
    const target: EntryPlace = { ...entry.place, rel: join(parentRel, checked.name) };
    this.moveOne(entry, path.join(dir, checked.name), target);
    return this.rowOf(target, entry.folder);
  }

  /**
   * Move files or folders into a folder (Move to…, drag and drop, Move to
   * Project…). With `keepBoth` false, a name taken there answers the
   * conflicts and moves nothing; with it, the moved one gets a free name.
   */
  move(rows: readonly string[], targetRow: string, keepBoth = false): MoveAnswer {
    this.writable();
    const target = this.need(targetRow, "That folder");
    if (!target.folder) throw new StoreError("Files and folders move into a folder.");
    const entries = rows.map((r) => this.need(r));
    for (const e of entries) {
      if (e.root) throw new StoreError(`${e.name} cannot be moved.`);
      const into = path.resolve(target.abs) + path.sep;
      if (
        e.folder &&
        (path.resolve(target.abs) === path.resolve(e.abs) ||
          into.startsWith(path.resolve(e.abs) + path.sep))
      )
        throw new StoreError(`${e.name} cannot move into itself.`);
    }
    const moving = entries.filter(
      (e) => path.dirname(path.resolve(e.abs)) !== path.resolve(target.abs),
    );
    const taken = this.names(target.abs);
    const conflicts = moving
      .filter((e) => taken.some((n) => nameKey(n) === nameKey(e.name)))
      .map((e) => e.name);
    if (conflicts.length > 0 && !keepBoth) return { conflicts };
    const done: string[] = [];
    for (const e of moving) {
      const name = freeEntry(target.abs, e.name);
      const place: EntryPlace = {
        project: target.place.project,
        rel: join(target.place.rel, name),
      };
      this.moveOne(e, path.join(target.abs, name), place);
      done.push(this.rowOf(place, e.folder));
    }
    return { done };
  }

  /** One move on disk, recorded first, its data following, its views too. */
  private moveOne(entry: Entry, to: string, target: EntryPlace): void {
    const op: PendingOp = { kind: "move-entry", from: entry.abs, to, source: entry.place, target };
    this.store.pending.add(op);
    try {
      renameSync(entry.abs, to);
    } catch (error) {
      this.store.pending.done(op);
      throw new StoreError(`${entry.name} could not be moved: ${(error as Error).message}`);
    }
    this.store.moveData(entry.place, target);
    this.store.pending.done(op);
    // Its tabs follow it (REQ-000080-sJpO9KMY), as its open views do.
    this.workspace.tabsMoved(entry.abs, to);
    this.deps.moved?.(entry.abs, to);
  }

  /** Duplicate a file or folder beside itself, as `name (2)`, its data copied. Returns the copy's row. */
  duplicate(row: string): string {
    this.writable();
    const entry = this.need(row);
    if (entry.root) throw new StoreError(`${entry.name} cannot be duplicated.`);
    const dir = path.dirname(entry.abs);
    const name = freeEntry(dir, entry.name);
    const parentRel = entry.place.rel.includes("/")
      ? entry.place.rel.slice(0, entry.place.rel.lastIndexOf("/"))
      : "";
    const target: EntryPlace = { ...entry.place, rel: join(parentRel, name) };
    try {
      this.store.metrics.copyEntry(entry.abs, path.join(dir, name));
    } catch (error) {
      throw new StoreError(`${entry.name} could not be duplicated: ${(error as Error).message}`);
    }
    this.store.copyData(entry.place, target);
    return this.rowOf(target, entry.folder);
  }

  /** What deleting a row would say first: its name and whether a view shows it. */
  describe(row: string): { name: string; folder: boolean; open: boolean } {
    const entry = this.need(row);
    return { name: entry.name, folder: entry.folder, open: this.isOpen(entry) };
  }

  private isOpen(entry: Entry): boolean {
    if (!this.deps.isOpen) return false;
    if (!entry.folder) return this.deps.isOpen(entry.abs);
    const walk = (dir: string): boolean =>
      this.names(dir).some((n) => {
        const at = path.join(dir, n);
        try {
          return statSync(at).isDirectory() ? walk(at) : this.deps.isOpen?.(at) === true;
        } catch {
          return false;
        }
      });
    return walk(entry.abs);
  }

  /** Delete a file or folder to the system trash; with no trash, nothing is deleted. */
  async trash(row: string): Promise<void> {
    this.writable();
    const entry = this.need(row);
    if (entry.root) throw new StoreError(`${entry.name} cannot be deleted.`);
    const op: PendingOp = { kind: "trash-entry", path: entry.abs, source: entry.place };
    this.store.pending.add(op);
    this.deps.closing?.(entry.abs);
    try {
      await this.deps.trash(entry.abs);
    } catch (error) {
      this.store.pending.done(op);
      throw new StoreError(
        `${entry.name} was not deleted: this system could not move it to the trash (${(error as Error).message}).`,
      );
    }
    this.store.dropData(entry.place);
    this.store.pending.done(op);
    this.workspace.tabsClosedUnder(entry.abs);
  }

  /** The folders a row can move to in its own area (Move to…), as rows with their paths. */
  folders(row: string): { row: string; path: string }[] {
    const entry = this.need(row);
    const rootRow = entry.place.project === null ? "orphans" : `p:${entry.place.project}/metrics`;
    const root = this.need(rootRow);
    const out: { row: string; path: string }[] = [{ row: rootRow, path: "" }];
    const walk = (dir: string, rel: string) => {
      for (const n of this.names(dir).sort()) {
        if (n.startsWith(".")) continue;
        const at = path.join(dir, n);
        const r = join(rel, n);
        let isDir = false;
        try {
          isDir = statSync(at).isDirectory();
        } catch {}
        if (!isDir) continue;
        if (entry.folder && (r === entry.place.rel || r.startsWith(`${entry.place.rel}/`)))
          continue;
        out.push({ row: this.rowOf({ project: entry.place.project, rel: r }, true), path: r });
        walk(at, r);
      }
    };
    walk(root.abs, "");
    return out;
  }
}
