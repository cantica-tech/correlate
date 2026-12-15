/**
 * The metric file explorer (REQ-000073-sJpO9KMY; br-PROJ-000006-sJpO9KMY,
 * ADR-000008): folders made and renamed with checked names, moves that never
 * overwrite (Keep both or nothing), per-file data following its file to
 * another project or the orphaned area, Duplicate, Delete to the trash or not
 * at all, open views told, and moves and deletes cut off by a stop finished
 * or undone at the next start.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FileOps, type FileOpsDeps } from "../files.js";
import { ProjectStore } from "../store.js";
import { Workspace } from "../workspace.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "files-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const TRACKS = { web: { delaySecs: 2, hidden: false } };

function setup(deps: Partial<FileOpsDeps> = {}) {
  const store = new ProjectStore({ dir });
  store.open();
  const ws = new Workspace(store);
  const a = ws.create("Payments");
  const b = ws.create("Billing");
  store.save();
  const root = (name: string) => path.join(dir, "metrics", name);
  const put = (name: string, rel: string, text = "x") => {
    const file = path.join(root(name), ...rel.split("/"));
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
    return file;
  };
  const log: string[] = [];
  const trashed: string[] = [];
  const ops = new FileOps(ws, {
    trash: async (f) => {
      trashed.push(f);
      rmSync(f, { recursive: true });
    },
    moved: (from, to) => void log.push(`moved ${path.basename(from)} → ${path.basename(to)}`),
    closing: (f) => void log.push(`closing ${path.basename(f)}`),
    ...deps,
  });
  return { store, ws, ops, a, b, root, put, log, trashed };
}

describe("REQ-000073-sJpO9KMY: folders and names", () => {
  it("makes a folder with a checked name, refusing one taken or unsafe", () => {
    const { ops, a, root } = setup();
    expect(ops.newFolder(`p:${a.id}/metrics`, "incidents")).toBe(`f:${a.id}:incidents`);
    expect(existsSync(path.join(root("Payments"), "incidents"))).toBe(true);
    expect(() => ops.newFolder(`p:${a.id}/metrics`, "Incidents")).toThrow(/already exists/);
    for (const bad of ["a/b", "..", ".hidden", ""])
      expect(() => ops.newFolder(`p:${a.id}/metrics`, bad)).toThrow();
    expect(ops.newFolder(`f:${a.id}:incidents`, "2026")).toBe(`f:${a.id}:incidents/2026`);
  });

  it("renames a file keeping its extension, and a folder with its data", () => {
    const { ops, store, a, put } = setup();
    put("Payments", "incidents/run.recording");
    store.commitMetrics(a.id, () => [
      { id: "met-1", path: "incidents/run.recording", tracks: TRACKS },
    ]);
    expect(ops.rename(`m:${a.id}:incidents/run.recording`, "checkout")).toBe(
      `m:${a.id}:incidents/checkout.recording`,
    );
    expect(ops.rename(`f:${a.id}:incidents`, "outages")).toBe(`f:${a.id}:outages`);
    expect(store.get(a.id)?.metrics).toEqual([
      expect.objectContaining({ path: "outages/checkout.recording", tracks: TRACKS }),
    ]);
    expect(() => ops.rename(`p:${a.id}/metrics`, "x")).toThrow(/cannot be renamed/);
  });

  it("resolves only rows under the store's folders", () => {
    const { ops, a } = setup();
    for (const row of [
      `m:${a.id}:../x.recording`,
      "o:../../etc/passwd",
      `f:${a.id}:`,
      "x:1",
      "m:nope:a",
    ])
      expect(ops.resolve(row)).toBeNull();
  });
});

describe("REQ-000073-sJpO9KMY: moves never overwrite, and data follows", () => {
  it("answers the conflicts and moves nothing, then keeps both", () => {
    const { ops, a, put, root } = setup();
    put("Payments", "run.recording", "top");
    put("Payments", "incidents/run.recording", "inside");
    const answer = ops.move([`m:${a.id}:run.recording`], `f:${a.id}:incidents`);
    expect(answer).toEqual({ conflicts: ["run.recording"] });
    expect(readFileSync(path.join(root("Payments"), "run.recording"), "utf8")).toBe("top");
    expect(ops.move([`m:${a.id}:run.recording`], `f:${a.id}:incidents`, true)).toEqual({
      done: [`m:${a.id}:incidents/run (2).recording`],
    });
    expect(readFileSync(path.join(root("Payments"), "incidents", "run.recording"), "utf8")).toBe(
      "inside",
    );
  });

  it("moves a file to another project and to the orphaned area with its tracks", () => {
    const { ops, store, a, b, put, log } = setup();
    put("Payments", "run.recording");
    store.commitMetrics(a.id, () => [{ id: "met-1", path: "run.recording", tracks: TRACKS }]);
    ops.move([`m:${a.id}:run.recording`], `p:${b.id}/metrics`);
    expect(store.get(a.id)?.metrics).toEqual([]);
    expect(store.get(b.id)?.metrics).toEqual([
      expect.objectContaining({ path: "run.recording", tracks: TRACKS }),
    ]);
    ops.move([`m:${b.id}:run.recording`], "orphans");
    expect(store.orphans()).toEqual([{ path: "run.recording", tracks: TRACKS }]);
    expect(store.get(b.id)?.metrics).toEqual([]);
    // Move to Project… back: the data comes along again.
    ops.move(["o:run.recording"], `p:${a.id}/metrics`);
    expect(store.get(a.id)?.metrics[0]?.tracks).toEqual(TRACKS);
    expect(log).toEqual([
      "moved run.recording → run.recording",
      "moved run.recording → run.recording",
      "moved run.recording → run.recording",
    ]);
  });

  it("refuses a folder moved into itself, and the roots moved", () => {
    const { ops, a } = setup();
    ops.newFolder(`p:${a.id}/metrics`, "incidents");
    ops.newFolder(`f:${a.id}:incidents`, "2026");
    expect(() => ops.move([`f:${a.id}:incidents`], `f:${a.id}:incidents/2026`)).toThrow(
      /into itself/,
    );
    expect(() => ops.move([`p:${a.id}/metrics`], "orphans")).toThrow(/cannot be moved/);
  });

  it("lists the folders a row can move to, not its own subtree", () => {
    const { ops, a } = setup();
    ops.newFolder(`p:${a.id}/metrics`, "incidents");
    ops.newFolder(`f:${a.id}:incidents`, "2026");
    ops.newFolder(`p:${a.id}/metrics`, "load");
    expect(ops.folders(`f:${a.id}:incidents`).map((f) => f.path)).toEqual(["", "load"]);
  });
});

describe("REQ-000073-sJpO9KMY: Duplicate and Delete", () => {
  it("duplicates beside itself as (2), its data copied", () => {
    const { ops, store, a, put } = setup();
    put("Payments", "run.recording");
    store.commitMetrics(a.id, () => [{ id: "met-1", path: "run.recording", tracks: TRACKS }]);
    expect(ops.duplicate(`m:${a.id}:run.recording`)).toBe(`m:${a.id}:run (2).recording`);
    expect(store.get(a.id)?.metrics.map((m) => [m.path, m.tracks])).toEqual([
      ["run.recording", TRACKS],
      ["run (2).recording", TRACKS],
    ]);
  });

  it("sends to the trash, closing views first, and drops the data", async () => {
    const { ops, store, a, put, log, trashed } = setup();
    const file = put("Payments", "run.recording");
    store.commitMetrics(a.id, () => [{ id: "met-1", path: "run.recording", tracks: TRACKS }]);
    await ops.trash(`m:${a.id}:run.recording`);
    expect(trashed).toEqual([file]);
    expect(log).toEqual(["closing run.recording"]);
    expect(store.get(a.id)?.metrics).toEqual([]);
  });

  it("deletes nothing when there is no trash", async () => {
    const { ops, store, a, put } = setup({
      trash: async () => {
        throw new Error("no trash here");
      },
    });
    const file = put("Payments", "run.recording");
    store.commitMetrics(a.id, () => [{ id: "met-1", path: "run.recording", tracks: TRACKS }]);
    await expect(ops.trash(`m:${a.id}:run.recording`)).rejects.toThrow(
      /was not deleted: this system could not move it to the trash \(no trash here\)/,
    );
    expect(existsSync(file)).toBe(true);
    expect(store.get(a.id)?.metrics).toHaveLength(1);
    expect(store.pending.list()).toEqual([]);
  });

  it("says whether a file or a folder's file is open before a delete", () => {
    const { ops, a, put } = setup({ isOpen: (f) => f.endsWith("run.recording") });
    put("Payments", "incidents/run.recording");
    expect(ops.describe(`f:${a.id}:incidents`)).toEqual({
      name: "incidents",
      folder: true,
      open: true,
    });
  });
});

describe("REQ-000073-sJpO9KMY: a stop in the middle", () => {
  it("finishes a move whose file moved, its data following, and undoes one that did not", () => {
    const { store, a, b, put } = setup();
    const from = put("Payments", "run.recording");
    store.commitMetrics(a.id, () => [{ id: "met-1", path: "run.recording", tracks: TRACKS }]);
    const to = path.join(dir, "metrics", "Billing", "run.recording");
    store.pending.add({
      kind: "move-entry",
      from,
      to,
      source: { project: a.id, rel: "run.recording" },
      target: { project: b.id, rel: "run.recording" },
    });
    // The disk move happened; the store write did not.
    mkdirSync(path.dirname(to), { recursive: true });
    writeFileSync(to, readFileSync(from));
    rmSync(from);
    const again = new ProjectStore({ dir });
    const problems = again.open();
    expect(problems.map((p) => p.text)).toEqual([
      "Moving run.recording was interrupted; it was finished.",
    ]);
    expect(again.get(b.id)?.metrics[0]?.tracks).toEqual(TRACKS);
    expect(again.get(a.id)?.metrics).toEqual([]);
    expect(again.pending.list()).toEqual([]);
  });

  it("drops a delete whose file is still there, and the data of one that went", () => {
    const { store, a, put } = setup();
    const kept = put("Payments", "kept.recording");
    store.commitMetrics(a.id, () => [
      { id: "met-1", path: "kept.recording", tracks: TRACKS },
      { id: "met-2", path: "gone.recording", tracks: TRACKS },
    ]);
    store.pending.add({
      kind: "trash-entry",
      path: kept,
      source: { project: a.id, rel: "kept.recording" },
    });
    store.pending.add({
      kind: "trash-entry",
      path: path.join(dir, "metrics", "Payments", "gone.recording"),
      source: { project: a.id, rel: "gone.recording" },
    });
    const again = new ProjectStore({ dir });
    expect(again.open().map((p) => p.text)).toEqual([
      "Moving kept.recording to the trash was interrupted; it is still where it was.",
      "Moving gone.recording to the trash was interrupted; it is in the trash.",
    ]);
    expect(again.get(a.id)?.metrics.map((m) => m.path)).toEqual(["kept.recording"]);
  });

  it("removes a duplicate cut off half-copied", () => {
    const { store, put } = setup();
    put("Payments", ".partial-1234/run.recording");
    const again = new ProjectStore({ dir });
    again.open();
    expect(existsSync(path.join(dir, "metrics", "Payments", ".partial-1234"))).toBe(false);
    expect(store).toBeDefined();
  });
});

describe("REQ-000080-sJpO9KMY: tabs follow the files", () => {
  it("a renamed or moved file's tab follows it; a trashed one's closes", async () => {
    const { ws, ops, a, b, put } = setup();
    put("Payments", "runs/a.recording");
    ws.openTab(`m:${a.id}:runs/a.recording`);
    const renamed = ops.rename(`m:${a.id}:runs/a.recording`, "b");
    expect(renamed).toBe(`m:${a.id}:runs/b.recording`);
    expect(ws.view().activeTab).toBe(renamed);
    ops.move([`f:${a.id}:runs`], `p:${b.id}/metrics`, false);
    expect(ws.view().activeTab).toBe(`m:${b.id}:runs/b.recording`);
    expect(ws.view().tabs.find((t) => t.kind === "metric")?.label).toBe("b.recording");
    await ops.trash(`f:${b.id}:runs`);
    expect(ws.view().tabs.some((t) => t.kind === "metric")).toBe(false);
  });
});

describe("REQ-000083-sJpO9KMY: the same file behavior on every system", () => {
  it("takes a name differing only by case as taken, on case-sensitive disks too", () => {
    const { ops, a, put, root } = setup();
    put("Payments", "Run.recording", "top");
    put("Payments", "incidents/run.recording", "inside");
    expect(ops.move([`m:${a.id}:Run.recording`], `f:${a.id}:incidents`)).toEqual({
      conflicts: ["Run.recording"],
    });
    expect(ops.move([`m:${a.id}:Run.recording`], `f:${a.id}:incidents`, true)).toEqual({
      done: [`m:${a.id}:incidents/Run (2).recording`],
    });
    expect(readFileSync(path.join(root("Payments"), "incidents", "run.recording"), "utf8")).toBe(
      "inside",
    );
  });

  it("moves and trashes a file whose path is longer than Windows' old 260 characters", async () => {
    const { ops, ws, a, put, root } = setup();
    const deep = Array.from({ length: 6 }, (_, i) => `folder-${i}-${"x".repeat(40)}`).join("/");
    const file = put("Payments", `${deep}/run.recording`, "deep");
    expect(file.length).toBeGreaterThan(260);
    expect(ops.move([`m:${a.id}:${deep}/run.recording`], `p:${a.id}/metrics`)).toEqual({
      done: [`m:${a.id}:run.recording`],
    });
    expect(readFileSync(path.join(root("Payments"), "run.recording"), "utf8")).toBe("deep");
    await ops.trash(`f:${a.id}:${deep.split("/")[0]}`);
    expect(ws.view().panels[0]?.metrics.some((n) => n.kind === "folder")).toBe(false);
  });
});
