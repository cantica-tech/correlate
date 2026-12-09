/**
 * The workspace over the store (Phase 2, REQ-000064 to REQ-000066-sJpO9KMY):
 * panels and selection kept in the session, each project's tree as on disk,
 * files named by IDs that cannot leave the tree, tracks kept unsaved, the
 * selected project's Sumps (br-PROJ-000004, br-SUMP-000010), deletion
 * refused while recording, and Refresh's conflicts.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ORPHANED } from "../metrics.js";
import { ProjectStore, StoreError } from "../store.js";
import { type TreeFile, type TreeFolder, Workspace } from "../workspace.js";

let dir: string;
const NOW = new Date(2026, 11, 9, 15, 4, 0);
const openStore = (readOnly = false) => {
  const store = new ProjectStore({ dir, now: () => NOW });
  store.open({ readOnly });
  return store;
};
const sump = (id: string) => ({
  id,
  label: `deploy@${id}`,
  state: "active" as const,
  streams: [],
  events: [],
});
const metrics = (...parts: string[]) => path.join(dir, "metrics", ...parts);
const touch = (file: string, text = "x") => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
};

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "workspace-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("panels and the selection", () => {
  it("creates a project in a new panel, selected, and keeps both across a restart", () => {
    const ws = new Workspace(openStore());
    const a = ws.create("Payments");
    const b = ws.create("Billing");
    expect(ws.view()).toMatchObject({
      mode: "writable",
      why: null,
      panels: [{ name: "Payments" }, { name: "Billing" }],
      selected: b.id,
    });
    const again = new Workspace(openStore());
    expect(again.panels()).toEqual([a.id, b.id]);
    expect(again.selected()).toBe(b.id);
  });

  it("loads a stored project without creating one, and closes a panel without deleting it", () => {
    const ws = new Workspace(openStore());
    const a = ws.create("Payments");
    ws.close(a.id);
    expect(ws.view().panels).toEqual([]);
    expect(ws.view().projects).toEqual([{ id: a.id, name: "Payments" }]);
    ws.load(a.id);
    expect(ws.view().panels.map((p) => p.id)).toEqual([a.id]);
    expect(ws.view().projects).toHaveLength(1);
    expect(() => ws.load("prj-gone")).toThrow(StoreError);
  });

  it("refuses an invalid or taken name with the reason, writing nothing", () => {
    const ws = new Workspace(openStore());
    ws.create("Payments");
    const before = readFileSync(path.join(dir, "store.yaml"), "utf8");
    for (const name of ["payments", "default", "a/b", " x", "x.", "CON", "y".repeat(101)])
      expect(() => ws.create(name)).toThrow(StoreError);
    expect(readFileSync(path.join(dir, "store.yaml"), "utf8")).toBe(before);
  });

  it("shows the panels read-only, saying why, and writes nothing", () => {
    new Workspace(openStore()).create("Payments");
    const before = readFileSync(path.join(dir, "store.yaml"), "utf8");
    const ws = new Workspace(openStore(true));
    expect(ws.view()).toMatchObject({ mode: "read-only", panels: [{ name: "Payments" }] });
    expect(ws.view().why).toMatch(/read-only/);
    expect(() => ws.create("Other")).toThrow(StoreError);
    expect(readFileSync(path.join(dir, "store.yaml"), "utf8")).toBe(before);
  });
});

describe("the tree", () => {
  it("shows metric folders and files as on disk, dot entries and other files left out", () => {
    const ws = new Workspace(openStore());
    const p = ws.create("Payments");
    touch(metrics("Payments", "incidents", "b.recording"));
    touch(metrics("Payments", "a.recording"));
    touch(metrics("Payments", ".partial-x.recording"));
    touch(metrics("Payments", "notes.txt"));
    const [panel] = ws.view().panels;
    expect(panel?.metrics).toEqual([
      {
        kind: "folder",
        path: "incidents",
        name: "incidents",
        children: [{ kind: "file", id: `m:${p.id}:incidents/b.recording`, name: "b.recording" }],
      },
      { kind: "file", id: `m:${p.id}:a.recording`, name: "a.recording" },
    ]);
  });

  it("shows a project's external files in their folders, a missing one marked", () => {
    const store = openStore();
    const ws = new Workspace(store);
    const p = ws.create("Payments");
    const here = path.join(dir, "elsewhere", "run.recording");
    touch(here);
    store.update(p.id, (x) => ({
      ...x,
      external: [
        { id: "ext-1", path: here, folder: "old", tracks: {} },
        { id: "ext-2", path: path.join(dir, "gone.recording"), folder: "", tracks: {} },
      ],
    }));
    const [panel] = ws.view().panels;
    const old = panel?.metrics[0] as TreeFolder;
    expect(old).toMatchObject({ kind: "folder", name: "old" });
    expect(old.children).toEqual([
      { kind: "file", id: `x:${p.id}:ext-1`, name: "run.recording", external: true },
    ]);
    const gone = panel?.metrics[1] as TreeFile;
    expect(gone.missing).toMatch(/not on disk/);
    expect(ws.fileOf(`x:${p.id}:ext-1`)).toBe(here);
  });

  it("names files by IDs that never leave the tree", () => {
    const ws = new Workspace(openStore());
    const p = ws.create("Payments");
    touch(metrics("Payments", "a.recording"));
    touch(path.join(dir, "secret.recording"));
    expect(ws.fileOf(`m:${p.id}:a.recording`)).toBe(metrics("Payments", "a.recording"));
    for (const id of [
      `m:${p.id}:../../secret.recording`,
      `m:${p.id}:/etc/passwd`,
      `m:${p.id}:.partial-a.recording`,
      `m:${p.id}:missing.recording`,
      `m:prj-none:a.recording`,
      `o:../store.yaml`,
      "z:anything",
    ])
      expect(ws.fileOf(id)).toBeNull();
  });

  it("shows the orphaned area, a deleted project's folder in it", () => {
    const ws = new Workspace(openStore());
    const p = ws.create("Payments");
    touch(metrics("Payments", "a.recording"));
    ws.remove(p.id);
    const [folder] = ws.view().orphans as TreeFolder[];
    expect(folder?.name).toBe("Payments (deleted 2026-12-09 15-04)");
    expect(folder?.children).toEqual([
      { kind: "file", id: `o:${folder?.name}/a.recording`, name: "a.recording" },
    ]);
    expect(ws.fileOf(`o:${folder?.name}/a.recording`)).toBe(
      metrics(ORPHANED, folder?.name as string, "a.recording"),
    );
  });
});

describe("tracks and files joining the project", () => {
  it("keeps a metric file's tracks unsaved until Save", () => {
    const ws = new Workspace(openStore());
    const p = ws.create("Payments");
    const file = metrics("Payments", "a.recording");
    touch(file);
    ws.setTrack(file, "api", { hidden: true });
    ws.setTrack(file, "api", { delaySecs: 2 });
    expect(ws.tracksOf(file)).toEqual({ api: { delaySecs: 2, hidden: true } });
    expect(ws.view().panels[0]?.dirty).toBe(true);
    ws.save(p.id);
    expect(ws.view().panels[0]?.dirty).toBe(false);
    expect(new Workspace(openStore()).tracksOf(file)).toEqual({
      api: { delaySecs: 2, hidden: true },
    });
  });

  it("adds a file saved elsewhere as an external file, and one in its folder as it is", () => {
    const ws = new Workspace(openStore());
    ws.create("Payments");
    const inside = metrics("Payments", "a.recording");
    const outside = path.join(dir, "out", "b.recording");
    touch(inside);
    touch(outside);
    ws.addFile(inside);
    expect(ws.selectedProject()?.external).toEqual([]);
    ws.addFile(outside);
    expect(ws.selectedProject()?.external).toMatchObject([{ path: outside, folder: "" }]);
    expect(ws.hasFile(outside)).toBe(true);
    expect(ws.metricsDir()).toBe(metrics("Payments"));
  });

  it("does nothing with no project selected", () => {
    const ws = new Workspace(openStore());
    ws.addFile(path.join(dir, "x.recording"));
    expect(ws.metricsDir()).toBeNull();
    expect(ws.tracksOf(path.join(dir, "x.recording"))).toEqual({});
    expect(() => ws.setTrack(path.join(dir, "x.recording"), "api", { hidden: true })).toThrow(
      StoreError,
    );
  });
});

describe("Sumps (br-PROJ-000004-sJpO9KMY, br-SUMP-000010-sJpO9KMY)", () => {
  it("offers the selected project's Sumps and free ones, never another project's", () => {
    const store = openStore();
    const ws = new Workspace(store);
    const a = ws.create("A");
    store.addSump(a.id, sump("s1"));
    const b = ws.create("B");
    store.addSump(b.id, sump("s2"));
    expect(ws.selected()).toBe(b.id);
    expect(ws.allowedSump("s2")).toBe("project");
    expect(ws.allowedSump("s1")).toBe("other");
    expect(ws.allowedSump("s3")).toBe("free");
  });

  it("selecting a project or one of its Sumps gives the Sump the window should be on", () => {
    const store = openStore();
    const ws = new Workspace(store);
    const a = ws.create("A");
    store.addSump(a.id, sump("s1"));
    store.addSump(a.id, sump("s2"));
    store.save(a.id);
    ws.create("B");
    expect(ws.select(a.id)).toBe("s1");
    expect(ws.select(a.id, "s2")).toBe("s2");
    expect(store.isDirty(a.id)).toBe(false);
    expect(ws.view().panels[0]?.sumps.map((s) => s.selected)).toEqual([false, true]);
    expect(() => ws.select(a.id, "s9")).toThrow(StoreError);
  });

  it("a free Sump chosen joins the selected project", () => {
    const ws = new Workspace(openStore());
    ws.create("A");
    expect(ws.adoptSump("s1", "deploy@h")).toBe(true);
    expect(ws.selectedProject()?.sumps.map((s) => s.label)).toEqual(["deploy@h"]);
    expect(ws.selectedSump()).toBe("s1");
    expect(ws.adoptSump("s1", "deploy@h")).toBe(false);
  });
});

describe("deletion and Refresh", () => {
  it("refuses to delete a project while a recording runs on one of its Sumps", () => {
    const store = openStore();
    const ws = new Workspace(store, {
      recordingOn: (ids) => (ids.includes("s1") ? "deploy@s1" : null),
    });
    const a = ws.create("A");
    store.addSump(a.id, sump("s1"));
    expect(() => ws.remove(a.id)).toThrow("Stop the recording on deploy@s1 first.");
    expect(ws.view().panels).toHaveLength(1);
  });

  it("deletes a project, its panel gone and the next one selected", () => {
    const ws = new Workspace(openStore());
    const a = ws.create("A");
    const b = ws.create("B");
    ws.select(a.id);
    const orphan = ws.remove(a.id);
    expect(orphan).toBe(metrics(ORPHANED, "A (deleted 2026-12-09 15-04)"));
    expect(ws.panels()).toEqual([b.id]);
    expect(ws.selected()).toBe(b.id);
  });

  it("Refresh takes a change made outside, and asks about a project with unsaved changes", () => {
    const store = openStore();
    const ws = new Workspace(store);
    const a = ws.create("A");
    touch(metrics("A", "a.recording"));
    ws.setTrack(metrics("A", "a.recording"), "api", { hidden: true });
    // Another writer changes A on disk.
    const other = openStore();
    other.update(a.id, (p) => ({ ...p, selectedSump: null, external: [] }));
    other.addSump(a.id, sump("s9"));
    other.save(a.id);
    const { conflicts } = ws.refresh();
    expect(conflicts).toEqual([{ id: a.id, name: "A" }]);
    ws.resolve(a.id, "disk");
    expect(ws.selectedProject()?.sumps.map((s) => s.id)).toEqual(["s9"]);
    expect(ws.view().panels[0]?.dirty).toBe(false);
  });
});
