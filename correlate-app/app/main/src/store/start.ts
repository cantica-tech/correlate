/**
 * The project store at startup (Phase 1 of the correlate-sidebar roadmap,
 * FEAT-000066-sJpO9KMY's decision): take the lock, open the store (read-only
 * when another process holds the lock), migrate the `.correlator` projects,
 * and tell the user, through the status bar, of every problem and of what
 * was migrated. At a normal shutdown, save what is unsaved and release the
 * lock. Since Phase 2 the sidebar's project panels are the store's UI
 * (`Workspace`): each `.correlator` file is migrated once, then the store's
 * copy is the project (br-PROJ-000003-sJpO9KMY).
 */
import { mkdirSync } from "node:fs";
import path from "node:path";
import { acquireLock, LOCK_FILE, type StoreLock } from "./lock.js";
import { mergeLines, mergeOwnStore } from "./merge.js";
import { type MigrationReport, migrate, reportLines } from "./migrate.js";
import { ProjectStore, type StoreProblem } from "./store.js";

/** What starting the store needs. */
export interface StartStoreOptions {
  /** The store's folder (`~/.correlate`, shared by the VS Code extension). */
  dataDir: string;
  /** The app's own session file, when the store is shared (`StoreOptions.sessionFile`). */
  sessionFile?: string;
  /**
   * The app's own folder, when the store is shared: a store it kept there
   * before is brought in once, when the shared one is writable (`mergeOwnStore`).
   */
  mergeFrom?: string;
  /** `default.correlator`. */
  defaultProject: string;
  /** The Recent list's project files. */
  recent: readonly string[];
  /** A Sump's label from the catalog. */
  labelOf?: (sumpId: string) => string | undefined;
  /** Tell the user (the status bar). */
  notify: (text: string) => void;
  /** Log what is not for the user. */
  log?: (text: string) => void;
}

/** The running store. */
export interface RunningStore {
  store: ProjectStore;
  lock: StoreLock;
  /** What the migration did this start; empty when read-only. */
  report: MigrationReport;
  /** Save what is unsaved and release the lock; the problem if saving failed. */
  close(): StoreProblem | null;
  /**
   * Opened read-only because another process held the lock (the other app
   * sharing the store, REQ-000137-sJpO9KMY): take the lock if it is free
   * now and open the store writable again. Whether it is writable now.
   */
  retake(): boolean;
}

/** Start the store; never throws, so the app starts even when the store cannot. */
export function startStore(options: StartStoreOptions): RunningStore {
  const report: MigrationReport = { migrated: [], known: [], renamed: [], unbound: [], failed: [] };
  mkdirSync(options.dataDir, { recursive: true });
  let lock: StoreLock = { held: false, release: () => {} };
  try {
    lock = acquireLock(path.join(options.dataDir, LOCK_FILE));
  } catch (error) {
    options.notify(`The project store's lock could not be taken: ${(error as Error).message}`);
  }
  const store = new ProjectStore({
    dir: options.dataDir,
    ...(options.sessionFile ? { sessionFile: options.sessionFile } : {}),
  });
  try {
    for (const problem of store.open({ readOnly: !lock.held })) options.notify(problem.text);
  } catch (error) {
    options.notify(`The project store could not be opened: ${(error as Error).message}`);
  }
  if (store.mode === "writable") {
    const sources = [
      { file: options.defaultProject, isDefault: true },
      ...options.recent.map((file) => ({ file, isDefault: false })),
    ];
    Object.assign(report, migrate(store, sources, { labelOf: options.labelOf }));
    for (const line of reportLines(report)) options.notify(line);
  }
  const merge = () => {
    if (!options.mergeFrom || store.mode !== "writable") return;
    for (const line of mergeLines(mergeOwnStore(store, options.mergeFrom))) options.notify(line);
  };
  merge();
  options.log?.(`project store: ${store.file}, ${store.mode}, ${store.list().length} project(s)`);
  const running: RunningStore = {
    store,
    lock,
    report,
    close: () => {
      const problem = store.flush();
      running.lock.release();
      return problem;
    },
    retake: () => {
      if (running.lock.held) return true;
      if (store.mode !== "read-only") return false;
      let taken: StoreLock;
      try {
        taken = acquireLock(path.join(options.dataDir, LOCK_FILE));
      } catch {
        return false;
      }
      if (!taken.held) return false;
      running.lock = taken;
      for (const problem of store.open({ readOnly: false })) options.notify(problem.text);
      merge();
      // `open` changed the mode, which the check above narrowed.
      const mode: string = store.mode;
      return mode === "writable";
    },
  };
  return running;
}
