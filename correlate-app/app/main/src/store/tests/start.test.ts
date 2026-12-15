/**
 * The store at startup (FEAT-000066, FEAT-000069-sJpO9KMY's decisions): the
 * lock keeps a second process read-only; the migration and every problem are
 * told; closing saves and releases the lock. Scenario 14 of the design for
 * the store's side of a second process.
 */
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { acquireLock, LOCK_FILE } from "../lock.js";
import { startStore } from "../start.js";

let data: string;
beforeEach(() => {
  data = path.join(mkdtempSync(path.join(tmpdir(), "start-")), ".correlate");
  mkdirSync(data, { recursive: true });
});
afterEach(() => {
  rmSync(path.dirname(data), { recursive: true, force: true });
});

const correlator = (name: string) =>
  `${JSON.stringify({ version: 1, name, folders: [{ id: "d1", name: "x", parent: null }], items: [], sump: null, tracks: {} })}\n`;

describe("the store's lock", () => {
  it("is held by one live process; a lock left by a dead one is taken over", () => {
    const file = path.join(data, LOCK_FILE);
    const first = acquireLock(file, 111, () => true);
    expect(first.held).toBe(true);
    const second = acquireLock(file, 222, (pid) => pid === 111);
    expect(second).toMatchObject({ held: false, owner: { pid: 111 } });
    const third = acquireLock(file, 333, () => false);
    expect(third.held).toBe(true);
    first.release();
    expect(existsSync(file)).toBe(true);
    third.release();
    expect(existsSync(file)).toBe(false);
  });

  it.skipIf(process.platform === "win32")(
    "is given up without throwing when its folder cannot be written, and taken over at the next start (REQ-000081-sJpO9KMY)",
    () => {
      const file = path.join(data, LOCK_FILE);
      const lock = acquireLock(file, 111, () => true);
      chmodSync(data, 0o555);
      try {
        expect(() => lock.release()).not.toThrow();
      } finally {
        chmodSync(data, 0o755);
      }
      expect(existsSync(file)).toBe(true);
      expect(acquireLock(file, 222, () => false).held).toBe(true);
    },
  );
});

describe("startStore", () => {
  it("migrates, tells what it did, and saves and releases the lock on close", () => {
    const def = path.join(data, "default.correlator");
    writeFileSync(def, correlator("Default"));
    const told: string[] = [];
    const running = startStore({
      dataDir: data,
      defaultProject: def,
      recent: [],
      notify: (t) => told.push(t),
    });
    expect(running.lock.held).toBe(true);
    expect(running.store.list().map((p) => p.name)).toEqual(["Default project"]);
    expect(told).toEqual([
      `The project Default project was added to the project store from ${def}; the file is unchanged.`,
    ]);
    expect(running.close()).toBeNull();
    expect(existsSync(path.join(data, LOCK_FILE))).toBe(false);
    expect(readFileSync(def, "utf8")).toBe(correlator("Default"));
  });

  it("opens read-only, and migrates nothing, when another live process holds the lock", () => {
    writeFileSync(path.join(data, LOCK_FILE), JSON.stringify({ pid: process.ppid, started: "x" }));
    const def = path.join(data, "default.correlator");
    writeFileSync(def, correlator("Default"));
    const told: string[] = [];
    const running = startStore({
      dataDir: data,
      defaultProject: def,
      recent: [],
      notify: (t) => told.push(t),
    });
    expect(running.store.mode).toBe("read-only");
    expect(told[0]).toMatch(/read-only/);
    expect(existsSync(path.join(data, "store.yaml"))).toBe(false);
    running.close();
    expect(existsSync(path.join(data, LOCK_FILE))).toBe(true);
  });

  it("starts even when the store is damaged, keeping it aside and saying so", () => {
    writeFileSync(path.join(data, "store.yaml"), ": : :");
    const told: string[] = [];
    const running = startStore({
      dataDir: data,
      defaultProject: path.join(data, "default.correlator"),
      recent: [],
      notify: (t) => told.push(t),
    });
    expect(running.store.mode).toBe("writable");
    expect(told[0]).toMatch(/could not be read .* kept as .*store\.yaml\.damaged-/);
  });
});
