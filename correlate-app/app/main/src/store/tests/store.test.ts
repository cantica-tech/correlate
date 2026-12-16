/**
 * The project store's operations and persistence: br-PROJ-000001 (names),
 * -000002 (versioned, atomic, never lost), -000004 (a Sump in one project),
 * -000005 (deleting keeps the metrics), -000006 (moves recorded and replayed);
 * the design's acceptance scenarios 1, 6, 7 and 8 as far as Phase 1 reaches.
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ORPHANED } from "../metrics.js";
import { writeStore } from "../schema.js";
import { PROJECT_YAML, ProjectStore, StoreError, type StoreIo } from "../store.js";

let dir: string;
const NOW = new Date(2026, 11, 9, 15, 4, 0);
const open = (io?: StoreIo, readOnly = false) => {
  const store = new ProjectStore({ dir, now: () => NOW, io });
  const problems = store.open({ readOnly });
  return { store, problems };
};
const storeText = () => readFileSync(path.join(dir, "store.yaml"), "utf8");
const sump = (id: string) => ({
  id,
  label: `deploy@${id}`,
  state: "active" as const,
  streams: [],
  events: [],
});

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "store-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("br-PROJ-000001-sJpO9KMY: names in the store", () => {
  it("creates projects with unique names, refusing a case variant and default, leaving the store unchanged", () => {
    const { store } = open();
    store.create("Payments");
    const before = storeText();
    expect(() => store.create("payments")).toThrow("A project named Payments already exists.");
    expect(() => store.create("default")).toThrow(StoreError);
    expect(storeText()).toBe(before);
    expect(store.list().map((p) => p.name)).toEqual(["Payments"]);
  });
});

describe("br-PROJ-000002-sJpO9KMY: persistence", () => {
  it("keeps projects across a restart, with their IDs", () => {
    const { store } = open();
    const a = store.create("Payments");
    store.create("Billing");
    const again = open().store;
    expect(again.list().map((p) => [p.id, p.name])).toEqual([
      [a.id, "Payments"],
      [expect.any(String), "Billing"],
    ]);
  });

  it("marks content changes unsaved until Save, and flush saves them at shutdown", () => {
    const { store } = open();
    const p = store.create("Payments");
    store.update(p.id, (x) => ({ ...x, metrics: [{ id: "m1", path: "a.recording", tracks: {} }] }));
    expect(store.isDirty(p.id)).toBe(true);
    expect(open().store.get(p.id)?.metrics).toEqual([]);
    expect(store.flush()).toBeNull();
    expect(store.isDirty(p.id)).toBe(false);
    expect(open().store.get(p.id)?.metrics).toHaveLength(1);
  });

  it("on a failed write keeps the previous store on disk and the change in memory, and reports it", () => {
    const { store } = open();
    const p = store.create("Payments");
    const before = storeText();
    let fail = true;
    const failing = open({
      write: (file, text) => {
        if (fail) throw new Error("disk full");
        writeFileSync(file, text);
      },
    }).store;
    failing.update(p.id, (x) => ({
      ...x,
      metrics: [{ id: "m1", path: "a.recording", tracks: {} }],
    }));
    expect(() => failing.save(p.id)).toThrow("disk full");
    expect(storeText()).toBe(before);
    expect(failing.isDirty(p.id)).toBe(true);
    expect(failing.flush()?.text).toMatch(/could not be saved: disk full/);
    fail = false;
    failing.save(p.id);
    expect(open().store.get(p.id)?.metrics).toHaveLength(1);
  });

  it("keeps a damaged store aside and starts empty, saying where it is", () => {
    writeFileSync(path.join(dir, "store.yaml"), "schema: [broken");
    const { store, problems } = open();
    expect(problems[0]?.kind).toBe("damaged");
    expect(store.list()).toEqual([]);
    const aside = readdirSync(dir).find((f) => f.startsWith("store.yaml.damaged-"));
    expect(aside).toBeDefined();
    expect(readFileSync(path.join(dir, aside as string), "utf8")).toBe("schema: [broken");
    expect(problems[0]?.text).toContain(aside);
  });

  it("leaves a newer store untouched and writes nothing", () => {
    const text = "schema: correlate-store\nversion: 7\nprojects: []\n";
    writeFileSync(path.join(dir, "store.yaml"), text);
    const { store, problems } = open();
    expect(store.mode).toBe("unavailable");
    expect(problems.map((p) => p.kind)).toEqual(["newer"]);
    expect(() => store.create("Payments")).toThrow(StoreError);
    expect(storeText()).toBe(text);
    expect(readdirSync(dir)).toEqual(["store.yaml"]);
  });

  it("read-only, refuses every change and writes nothing", () => {
    const { store, problems } = open(undefined, true);
    expect(problems.map((p) => p.kind)).toEqual(["read-only"]);
    expect(() => store.create("Payments")).toThrow(/read-only/);
    expect(existsSync(path.join(dir, "store.yaml"))).toBe(false);
  });

  it("refresh takes the disk's changes, but reports a project with unsaved changes instead of overwriting it", () => {
    const { store } = open();
    const a = store.create("Payments");
    const b = store.create("Billing");
    store.update(a.id, (x) => ({ ...x, metrics: [{ id: "mine", path: "x", tracks: {} }] }));
    const other = open().store;
    other.update(a.id, (x) => ({ ...x, metrics: [{ id: "theirs", path: "y", tracks: {} }] }));
    other.update(b.id, (x) => ({ ...x, metrics: [{ id: "b", path: "z", tracks: {} }] }));
    other.save();
    const problems = store.refresh();
    expect(problems.map((p) => p.kind)).toEqual(["conflict"]);
    expect(store.get(a.id)?.metrics[0]?.id).toBe("mine");
    expect(store.get(b.id)?.metrics[0]?.id).toBe("b");
    expect(store.refresh()).toEqual([]);
  });
});

describe("renaming", () => {
  it("renames the project's folder and keeps its ID and files", () => {
    const { store } = open();
    const p = store.create("Payments");
    writeFileSync(path.join(store.metrics.projectDir("Payments"), "a.recording"), "data");
    store.rename(p.id, "Payments 2026");
    expect(readFileSync(path.join(dir, "metrics", "Payments 2026", "a.recording"), "utf8")).toBe(
      "data",
    );
    expect(existsSync(path.join(dir, "metrics", "Payments"))).toBe(false);
    expect(open().store.get(p.id)?.name).toBe("Payments 2026");
    expect(store.pending.list()).toEqual([]);
  });

  it("changes only the case of a name", () => {
    const { store } = open();
    const p = store.create("payments");
    store.rename(p.id, "Payments");
    expect(readdirSync(path.join(dir, "metrics"))).toEqual(["Payments"]);
    expect(store.get(p.id)?.name).toBe("Payments");
  });

  it("refuses a taken name without touching the disk", () => {
    const { store } = open();
    const p = store.create("Payments");
    store.create("Billing");
    expect(() => store.rename(p.id, "BILLING")).toThrow(/already exists/);
    expect(readdirSync(path.join(dir, "metrics")).sort()).toEqual(["Billing", "Payments"]);
  });
});

describe("br-PROJ-000004-sJpO9KMY: a Sump belongs to one project", () => {
  it("refuses a Sump another project has", () => {
    const { store } = open();
    const a = store.create("Payments");
    const b = store.create("Billing");
    store.addSump(a.id, sump("s1"));
    expect(() => store.addSump(b.id, sump("s1"))).toThrow(
      "The Sump deploy@s1 belongs to the project Payments.",
    );
    store.save();
    expect(open().store.ownerOfSump("s1")?.name).toBe("Payments");
  });
});

describe("br-PROJ-000005-sJpO9KMY: deleting a project keeps its metrics", () => {
  it("moves its folder, with its files and folders and a project.yaml, into the orphaned area", () => {
    const { store } = open();
    const p = store.create("Payments");
    const folder = store.metrics.ensure("Payments", "incidents");
    writeFileSync(path.join(folder, "checkout.recording"), "data");
    store.addSump(p.id, sump("s1"));
    store.save();
    const orphan = store.remove(p.id);
    expect(path.basename(orphan)).toBe("Payments (deleted 2026-12-09 15-04)");
    expect(path.dirname(orphan)).toBe(path.join(dir, "metrics", ORPHANED));
    expect(readFileSync(path.join(orphan, "incidents", "checkout.recording"), "utf8")).toBe("data");
    const yaml = readFileSync(path.join(orphan, PROJECT_YAML), "utf8");
    expect(yaml).toContain("schema: correlate-project");
    expect(yaml).toContain("label: deploy@s1");
    expect(open().store.list()).toEqual([]);
  });

  it("never overwrites an earlier orphan of the same name and minute", () => {
    const { store } = open();
    const first = store.remove(store.create("Payments").id);
    const second = store.remove(store.create("Payments").id);
    expect(path.basename(second)).toBe("Payments (deleted 2026-12-09 15-04) (2)");
    expect(existsSync(path.join(first, PROJECT_YAML))).toBe(true);
  });

  it("keeps the project when its metrics cannot be kept", () => {
    const { store } = open();
    const p = store.create("Payments");
    const failing = open({
      write: (file, text) => {
        if (file.endsWith(PROJECT_YAML)) throw new Error("no space");
        writeFileSync(file, text);
      },
    }).store;
    expect(() => failing.remove(p.id)).toThrow("no space");
    expect(existsSync(failing.metrics.projectDir("Payments"))).toBe(true);
    expect(failing.pending.list()).toEqual([]);
    expect(open().store.get(p.id)?.name).toBe("Payments");
    expect(readdirSync(path.join(dir, "metrics", ORPHANED))).toEqual([]);
  });
});

describe("Phase 4: verified project deletion (REQ-000076-sJpO9KMY)", () => {
  const TRACKS = { web: { delaySecs: 1.5, hidden: true } };

  it("keeps nested folders as they were, with each file's tracks, in the orphan folder", () => {
    const { store } = open();
    const p = store.create("Payments");
    const deep = store.metrics.ensure("Payments", "incidents/2026/12");
    writeFileSync(path.join(deep, "checkout.recording"), "data");
    store.update(p.id, (x) => ({
      ...x,
      metrics: [{ id: "met-1", path: "incidents/2026/12/checkout.recording", tracks: TRACKS }],
    }));
    const orphan = store.remove(p.id);
    expect(readFileSync(path.join(orphan, "incidents/2026/12/checkout.recording"), "utf8")).toBe(
      "data",
    );
    const kept = open().store.orphans();
    expect(kept).toEqual([
      {
        path: `${path.basename(orphan)}/incidents/2026/12/checkout.recording`,
        tracks: TRACKS,
      },
    ]);
  });

  it("never touches an external file; it stays listed in the orphan folder's project.yaml", () => {
    const { store } = open();
    const p = store.create("Payments");
    const outside = path.join(dir, "elsewhere", "old.recording");
    mkdirSync(path.dirname(outside), { recursive: true });
    writeFileSync(outside, "outside");
    store.update(p.id, (x) => ({
      ...x,
      external: [{ id: "ext-1", path: outside, folder: "", tracks: {} }],
    }));
    const orphan = store.remove(p.id);
    expect(readFileSync(outside, "utf8")).toBe("outside");
    expect(readFileSync(path.join(orphan, PROJECT_YAML), "utf8")).toContain("old.recording");
  });

  it("keeps both folders, and both files' tracks, for two deletes in one minute", () => {
    const { store } = open();
    const one = store.create("Payments");
    writeFileSync(path.join(store.metrics.projectDir("Payments"), "a.recording"), "1");
    store.update(one.id, (x) => ({
      ...x,
      metrics: [{ id: "met-1", path: "a.recording", tracks: TRACKS }],
    }));
    const first = store.remove(one.id);
    const two = store.create("Payments");
    writeFileSync(path.join(store.metrics.projectDir("Payments"), "a.recording"), "2");
    store.update(two.id, (x) => ({
      ...x,
      metrics: [{ id: "met-2", path: "a.recording", tracks: {} }],
    }));
    const second = store.remove(two.id);
    expect(path.basename(second)).toBe(`${path.basename(first)} (2)`);
    expect(readFileSync(path.join(first, "a.recording"), "utf8")).toBe("1");
    expect(readFileSync(path.join(second, "a.recording"), "utf8")).toBe("2");
    expect(
      open()
        .store.orphans()
        .map((o) => o.path),
    ).toEqual([`${path.basename(first)}/a.recording`, `${path.basename(second)}/a.recording`]);
  });

  it("loses nothing to a stop at any step: before the move, after it, after project.yaml", () => {
    // Before the move: the record only; the start undoes it, the project stays.
    const { store } = open();
    const p = store.create("Payments");
    writeFileSync(path.join(store.metrics.projectDir("Payments"), "a.recording"), "data");
    store.update(p.id, (x) => ({
      ...x,
      metrics: [{ id: "met-1", path: "a.recording", tracks: TRACKS }],
    }));
    store.save();
    const from = store.metrics.projectDir("Payments");
    const to = path.join(dir, "metrics", ORPHANED, "Payments (deleted)");
    store.pending.add({ kind: "orphan-project", project: p.id, from, to });
    let again = open();
    expect(again.store.get(p.id)?.name).toBe("Payments");
    expect(readFileSync(path.join(from, "a.recording"), "utf8")).toBe("data");
    expect(again.problems[0]?.text).toMatch(/undone/);

    // After the move: the start finishes it, writing project.yaml and keeping the tracks.
    again.store.pending.add({ kind: "orphan-project", project: p.id, from, to });
    mkdirSync(path.dirname(to), { recursive: true });
    renameSync(from, to);
    again = open();
    expect(again.store.list()).toEqual([]);
    expect(existsSync(path.join(to, PROJECT_YAML))).toBe(true);
    expect(readFileSync(path.join(to, "a.recording"), "utf8")).toBe("data");
    expect(again.store.orphans()).toEqual([
      { path: "Payments (deleted)/a.recording", tracks: TRACKS },
    ]);
    expect(again.store.pending.list()).toEqual([]);
  });
});

describe("br-PROJ-000005-sJpO9KMY: a failed store write", () => {
  it("puts the folder back when the store cannot be written, so the project stays", () => {
    const { store } = open();
    const p = store.create("Payments");
    writeFileSync(path.join(store.metrics.projectDir("Payments"), "a.recording"), "data");
    const failing = open({
      write: (file, text) => {
        if (file.endsWith("store.yaml")) throw new Error("read-only disk");
        writeFileSync(file, text);
      },
    }).store;
    expect(() => failing.remove(p.id)).toThrow("read-only disk");
    expect(
      readFileSync(path.join(failing.metrics.projectDir("Payments"), "a.recording"), "utf8"),
    ).toBe("data");
    expect(open().store.get(p.id)?.name).toBe("Payments");
  });
});

describe("br-PROJ-000006-sJpO9KMY: interrupted moves", () => {
  it("finishes a rename whose folder moved before the store was written", () => {
    const { store } = open();
    const p = store.create("Payments");
    const from = store.metrics.projectDir("Payments");
    const to = store.metrics.projectDir("Renamed");
    store.pending.add({ kind: "rename-project", project: p.id, from, to, name: "Renamed" });
    renameSync(from, to);
    const { store: again, problems } = open();
    expect(again.get(p.id)?.name).toBe("Renamed");
    expect(problems[0]?.text).toMatch(/finished/);
    expect(again.pending.list()).toEqual([]);
  });

  it("rolls back a rename whose folder had not moved", () => {
    const { store } = open();
    const p = store.create("Payments");
    store.pending.add({
      kind: "rename-project",
      project: p.id,
      from: store.metrics.projectDir("Payments"),
      to: store.metrics.projectDir("Renamed"),
      name: "Renamed",
    });
    const { store: again, problems } = open();
    expect(again.get(p.id)?.name).toBe("Payments");
    expect(problems[0]?.text).toMatch(/undone/);
  });

  it("finishes a deletion whose folder reached the orphaned area", () => {
    const { store } = open();
    const p = store.create("Payments");
    const from = store.metrics.projectDir("Payments");
    const to = path.join(dir, "metrics", ORPHANED, "Payments (deleted)");
    store.pending.add({ kind: "orphan-project", project: p.id, from, to });
    mkdirSync(path.dirname(to), { recursive: true });
    renameSync(from, to);
    const { store: again } = open();
    expect(again.list()).toEqual([]);
    expect(existsSync(path.join(to, PROJECT_YAML))).toBe(true);
  });

  it("writes atomically: no temporary file is left beside the store", () => {
    const { store } = open();
    store.create("Payments");
    expect(readdirSync(dir).filter((f) => f.endsWith(".tmp"))).toEqual([]);
    expect(writeStore(store.snapshot())).toBe(storeText());
  });
});

describe("TEST-000323-sJpO9KMY: store version 2 and sub-Sumps (FR-000323-sJpO9KMY)", () => {
  const child = (id: string, parent: string) => ({
    ...sump(id),
    label: `${id} (sub-Sump)`,
    parent,
    child: `ch-${id}`,
  });

  it("TEST-000323-sJpO9KMY: reads a version-1 store and writes it back as version 2, nothing else changed", () => {
    const { store } = open();
    const p = store.create("Payments");
    store.addSump(p.id, sump("gateway"));
    store.save();
    const v2 = storeText();
    writeFileSync(path.join(dir, "store.yaml"), v2.replace("version: 2", "version: 1"));
    const { store: again, problems } = open();
    expect(problems).toEqual([]);
    expect(storeText()).toBe(v2);
    expect(again.get(p.id)?.sumps.map((s) => s.id)).toEqual(["gateway"]);
  });

  it("TEST-000323-sJpO9KMY: read-only, a version-1 store is read but not written", () => {
    const { store } = open();
    store.create("Payments");
    const v1 = storeText().replace("version: 2", "version: 1");
    writeFileSync(path.join(dir, "store.yaml"), v1);
    const { store: again } = open(undefined, true);
    expect(again.list().map((p) => p.name)).toEqual(["Payments"]);
    expect(storeText()).toBe(v1);
  });

  it("TEST-000323-sJpO9KMY: keeps a sub-Sump under its parent, never selecting it", () => {
    const { store } = open();
    const p = store.create("Payments");
    store.addSump(p.id, sump("gateway"));
    store.addSump(p.id, child("web1", "gateway"));
    store.save();
    const again = open().store.get(p.id);
    expect(again?.sumps.find((s) => s.id === "web1")).toMatchObject({
      parent: "gateway",
      child: "ch-web1",
    });
    expect(again?.selectedSump).toBe("gateway");
  });

  it("TEST-000323-sJpO9KMY: refuses a sub-Sump whose parent is not in the project", () => {
    const { store } = open();
    const p = store.create("Payments");
    expect(() => store.addSump(p.id, child("web1", "gateway"))).toThrow(
      /parent gateway outside the project/,
    );
    expect(store.get(p.id)?.sumps).toEqual([]);
  });

  it("TEST-000323-sJpO9KMY: refuses a parent that has a parent, and a sub-Sump selected, writing nothing", () => {
    const { store } = open();
    const p = store.create("Payments");
    store.addSump(p.id, sump("gateway"));
    store.addSump(p.id, child("web1", "gateway"));
    store.save();
    const before = storeText();
    expect(() => store.addSump(p.id, child("web2", "web1"))).toThrow(/itself has a parent/);
    expect(() => store.update(p.id, (x) => ({ ...x, selectedSump: "web1" }))).toThrow(
      /is a sub-Sump/,
    );
    // Removing the parent alone would leave its sub-Sump without one: refused.
    expect(() => store.commitSump(p.id, "gateway", () => null)).toThrow(/outside the project/);
    expect(storeText()).toBe(before);
  });

  it("TEST-000323-sJpO9KMY: when the selected Sump leaves, the next selected is never a sub-Sump", () => {
    const { store } = open();
    const p = store.create("Payments");
    store.addSump(p.id, sump("gateway"));
    store.addSump(p.id, child("web1", "gateway"));
    store.addSump(p.id, sump("other"));
    store.save();
    store.commitSumps(p.id, (sumps) => sumps.filter((s) => s.id !== "web1"));
    store.commitSump(p.id, "gateway", () => null);
    expect(store.get(p.id)?.selectedSump).toBe("other");
  });

  it("TEST-000323-sJpO9KMY: a deleted project's project.yaml keeps its sub-Sump with its parent's place", () => {
    const { store } = open();
    const p = store.create("Payments");
    store.addSump(p.id, sump("gateway"));
    store.addSump(p.id, child("web1", "gateway"));
    store.save();
    const orphan = store.remove(p.id);
    const yaml = readFileSync(path.join(orphan, PROJECT_YAML), "utf8");
    expect(yaml).toContain("parent: 0");
    expect(yaml).toContain("child: ch-web1");
  });
});
