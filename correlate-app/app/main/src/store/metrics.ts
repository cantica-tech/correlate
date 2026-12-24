/**
 * The folders the store owns under `metrics/` (br-PROJ-000006-sJpO9KMY,
 * ADR-000003, ADR-000008): one per project, named as the project, and the
 * orphaned area `.orphaned/` (no project name starts with a dot, so it never
 * collides with one). Nothing here overwrites a file: a name already taken
 * gets a free one (`" (2)"`), and copies land under a temporary name renamed
 * into place only when complete.
 *
 * Moves that change both the disk and the store (a project renamed, a project
 * orphaned) are recorded in `pending-ops.json` before they start, and are
 * finished or rolled back at the next start (`PendingOps`), so a crash
 * between the two never loses track of a folder.
 */
import { randomBytes } from "node:crypto";
import {
  closeSync,
  constants,
  copyFileSync,
  cpSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import path from "node:path";
import { nameKey } from "./names.js";

/** The orphaned area's folder under `metrics/`. */
export const ORPHANED = ".orphaned";
/** The prefix of a copy not finished yet; removed at the next start. */
const PARTIAL = ".partial-";

/**
 * Write `text` to `file` so it is either the old or the new content: a
 * temporary file beside it, flushed to disk, then renamed over it.
 */
export function writeDurable(file: string, text: string): void {
  mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${randomBytes(4).toString("hex")}.tmp`;
  const fd = openSync(temp, "w", 0o644);
  try {
    writeSync(fd, text);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  try {
    renameSync(temp, file);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}

/**
 * A name free in `dir` for `wanted` (a file keeps its extension:
 * `run (2).recording`), compared ignoring case as the store compares names.
 */
export function freeEntry(dir: string, wanted: string): string {
  const taken = new Set((existsSync(dir) ? readdirSync(dir) : []).map((n) => nameKey(n)));
  const ext = path.extname(wanted);
  const stem = ext && ext !== wanted ? wanted.slice(0, -ext.length) : wanted;
  for (let n = 1; ; n++) {
    const candidate = n === 1 ? wanted : `${stem} (${n})${ext}`;
    if (!taken.has(nameKey(candidate))) return candidate;
  }
}

/** The folders under `metrics/`. */
export class MetricFolders {
  constructor(readonly root: string) {}

  /** A project's folder. */
  projectDir(name: string): string {
    return path.join(this.root, name);
  }

  /** The orphaned area. */
  orphanDir(): string {
    return path.join(this.root, ORPHANED);
  }

  /** Make sure a project's folder, or a folder in it (`/`-separated), exists. */
  ensure(name: string, folder = ""): string {
    const dir = path.join(this.projectDir(name), ...folder.split("/").filter(Boolean));
    mkdirSync(dir, { recursive: true });
    return dir;
  }

  /**
   * Copy `source` into the orphaned area under a free name, and return the
   * copy's path; `source` is only read (ADR-000003). The copy is complete or
   * absent: written under a temporary name, then renamed.
   */
  importIntoOrphans(source: string, folder = ""): string {
    return this.importInto(
      path.join(this.orphanDir(), ...folder.split("/").filter(Boolean)),
      source,
    );
  }

  /**
   * Copy a file into `dir` (a folder of the store's: a project's Metrics or
   * one of its folders, FR-000387-sJpO9KMY), under a free name, complete or
   * absent. Returns the copy's path.
   */
  importInto(dir: string, source: string): string {
    mkdirSync(dir, { recursive: true });
    const temp = path.join(dir, `${PARTIAL}${randomBytes(4).toString("hex")}`);
    copyFileSync(source, temp, constants.COPYFILE_EXCL);
    const target = path.join(dir, freeEntry(dir, path.basename(source)));
    try {
      renameSync(temp, target);
    } catch (error) {
      rmSync(temp, { force: true });
      throw error;
    }
    return target;
  }

  /**
   * Copy a file or a whole folder to `target` (a free name the caller chose),
   * complete or absent: written under a temporary name beside it, renamed
   * into place at the end (Duplicate, REQ-000073-sJpO9KMY).
   */
  copyEntry(source: string, target: string): void {
    const temp = path.join(path.dirname(target), `${PARTIAL}${randomBytes(4).toString("hex")}`);
    try {
      cpSync(source, temp, { recursive: true, errorOnExist: true, force: false });
      renameSync(temp, target);
    } catch (error) {
      rmSync(temp, { recursive: true, force: true });
      throw error;
    }
  }

  /** Remove copies a crash left unfinished, files or folders, anywhere under `metrics/`. */
  cleanPartials(): string[] {
    const removed: string[] = [];
    const walk = (dir: string): void => {
      if (!existsSync(dir)) return;
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const at = path.join(dir, entry.name);
        if (entry.name.startsWith(PARTIAL)) {
          if (entry.isDirectory()) rmSync(at, { recursive: true, force: true });
          else unlinkSync(at);
          removed.push(at);
        } else if (entry.isDirectory()) walk(at);
      }
    };
    walk(this.root);
    return removed;
  }
}

/**
 * Where a metric file or folder is, for its per-file data: a project's
 * folder (`project` its ID) or the orphaned area (`project` null), and its
 * `/`-separated path there.
 */
export interface EntryPlace {
  project: string | null;
  rel: string;
}

/** A move or delete recorded before it starts. */
export type PendingOp =
  | { kind: "rename-project"; project: string; from: string; to: string; name: string }
  | { kind: "orphan-project"; project: string; from: string; to: string }
  | {
      kind: "move-entry";
      from: string;
      to: string;
      source: EntryPlace;
      target: EntryPlace;
    }
  | { kind: "trash-entry"; path: string; source: EntryPlace };

/** What replaying one pending move did. */
export interface Replayed {
  op: PendingOp;
  /** `finished`: the folder had moved, the store is brought in line; `rolled-back`: it had not. */
  outcome: "finished" | "rolled-back";
}

/** The moves in progress, in `pending-ops.json`. */
export class PendingOps {
  constructor(readonly file: string) {}

  /** The recorded moves; none when the file is absent or unreadable (kept aside then). */
  list(): PendingOp[] {
    if (!existsSync(this.file)) return [];
    try {
      const raw = JSON.parse(readFileSync(this.file, "utf8")) as unknown;
      return Array.isArray(raw) ? (raw as PendingOp[]) : [];
    } catch {
      renameSync(this.file, `${this.file}.damaged-${Date.now()}`);
      return [];
    }
  }

  /** Record `op` before it starts. */
  add(op: PendingOp): void {
    writeDurable(this.file, `${JSON.stringify([...this.list(), op], null, 2)}\n`);
  }

  /** Forget `op` once the disk and the store agree. */
  done(op: PendingOp): void {
    const rest = this.list().filter((o) => JSON.stringify(o) !== JSON.stringify(op));
    if (rest.length === 0) rmSync(this.file, { force: true });
    else writeDurable(this.file, `${JSON.stringify(rest, null, 2)}\n`);
  }
}

/** Whether a recorded move happened: its folder is at `to` and no longer at `from`. */
export function moved(op: { from: string; to: string }): boolean {
  return existsSync(op.to) && !existsSync(op.from);
}
