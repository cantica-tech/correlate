/**
 * The store's lock (FEAT-000069-sJpO9KMY's decision): the app's own
 * single-instance lock is per user-data folder, so a development build and
 * an installed app can run at once and share `~/.correlate`. `store.lock`
 * holds the owning process's ID and start time; a process that finds a live
 * owner opens the store read-only. A lock left by a process that is gone is
 * taken over.
 */
import { readFileSync, rmSync, writeFileSync } from "node:fs";

/** The lock's file name in the data folder. */
export const LOCK_FILE = "store.lock";

/** Who holds the lock. */
export interface LockOwner {
  pid: number;
  /** ISO time the owner took it. */
  started: string;
}

/** The outcome of taking the lock. */
export interface StoreLock {
  /** Whether this process holds it (and may write the store). */
  held: boolean;
  /** The other process holding it, when this one does not. */
  owner?: LockOwner;
  /** Give it up, if held. */
  release(): void;
}

/** Whether a process is running: signal 0 checks without sending anything. */
export function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function readOwner(file: string): LockOwner | undefined {
  try {
    const raw = JSON.parse(readFileSync(file, "utf8")) as Partial<LockOwner>;
    return typeof raw.pid === "number" && typeof raw.started === "string"
      ? { pid: raw.pid, started: raw.started }
      : undefined;
  } catch {
    return undefined;
  }
}

/** Take the lock at `file`, or find who has it. */
export function acquireLock(
  file: string,
  pid: number = process.pid,
  alive: (pid: number) => boolean = processAlive,
  now: () => Date = () => new Date(),
): StoreLock {
  const mine: LockOwner = { pid, started: now().toISOString() };
  const text = `${JSON.stringify(mine)}\n`;
  /**
   * Give the lock up. It never throws: at quit there is nothing left to tell,
   * and a lock that cannot be removed (its folder made read-only) is taken
   * over at the next start, its process being gone.
   */
  const release = (): void => {
    try {
      if (readOwner(file)?.pid === pid) rmSync(file, { force: true });
    } catch {
      // Left for the next start to take over.
    }
  };
  try {
    writeFileSync(file, text, { flag: "wx" });
    return { held: true, release };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  const owner = readOwner(file);
  if (owner && owner.pid !== pid && alive(owner.pid)) {
    return { held: false, owner, release: () => {} };
  }
  // Gone, unreadable, or ours from before: taken over.
  writeFileSync(file, text);
  return { held: true, release };
}
