/**
 * The workspace over the store (Phase 2, REQ-000064 to REQ-000066-sJpO9KMY):
 * panels and selection kept in the session, each project's tree as on disk,
 * files named by IDs that cannot leave the tree, tracks kept unsaved, the
 * selected project's Sumps (br-PROJ-000004, br-SUMP-000010), deletion
 * refused while recording, and Refresh's conflicts.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ORPHANED } from "../metrics.js";
import { ProjectStore, StoreError } from "../store.js";
import { followsOf, type TreeFile, type TreeFolder, Workspace } from "../workspace.js";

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

  it("copies a file from outside into Kept Files, and keeps one in the store where it is (REQ-000073)", () => {
    const ws = new Workspace(openStore());
    const p = ws.create("Payments");
    const inside = metrics("Payments", "a.recording");
    const outside = path.join(dir, "out", "b.recording");
    touch(inside);
    touch(outside);
    expect(ws.importFile(inside)).toBe(inside);
    const copy = ws.importFile(outside);
    expect(copy).toBe(metrics(".orphaned", "b.recording"));
    expect(existsSync(outside)).toBe(true);
    expect(ws.selectedProject()?.external).toEqual([]);
    expect(ws.rowOfFile(copy)).toBe("o:b.recording");
    expect(ws.rowOfFile(inside)).toBe(`m:${p.id}:a.recording`);
    // A second copy of the same name never overwrites the first.
    expect(ws.importFile(outside)).toBe(metrics(".orphaned", "b (2).recording"));
    expect(ws.metricsDir()).toBe(metrics("Payments"));
  });

  it("keeps an orphaned file's tracks at once, with no project selected", () => {
    const store = openStore();
    const ws = new Workspace(store);
    const copy = metrics(".orphaned", "c.recording");
    touch(copy);
    expect(ws.hasFile(copy)).toBe(true);
    ws.setTrack(copy, "api", { hidden: true });
    expect(new Workspace(openStore()).tracksOf(copy)).toEqual({
      api: { delaySecs: 0, hidden: true },
    });
  });

  it("does nothing with no project selected", () => {
    const ws = new Workspace(openStore());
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

describe("Phase 3: a Sump's streams and events (REQ-000069, br-PROJ-000008-sJpO9KMY)", () => {
  const lists = (streams: string[], events: string[] = []) => ({
    streams: streams.map((s) => ({ id: `str-${s}`, name: s })),
    events: events.map((e) => ({ id: `evt-${e}`, name: e })),
  });
  const setup = (deps = {}) => {
    const store = openStore();
    const ws = new Workspace(store, deps);
    const p = ws.create("Payments");
    store.addSump(p.id, sump("s1"));
    store.save(p.id);
    return { store, ws, p };
  };
  const sumpOf = (ws: Workspace) => ws.view().panels[0]?.sumps[0];

  it("shows the last known lists, stale, until the Sump answers; what it adds is kept at once", () => {
    const { ws, store, p } = setup();
    expect(sumpOf(ws)).toMatchObject({ stale: true, streams: [], events: [] });
    expect(ws.applyLists("s1", lists(["api", "db"], ["slow"]))).toBe(true);
    expect(sumpOf(ws)).toMatchObject({
      stale: false,
      streams: [{ name: "api" }, { name: "db" }],
      events: [{ name: "slow" }],
    });
    expect(store.isDirty(p.id)).toBe(false);
    expect(new Workspace(openStore()).view().panels[0]?.sumps[0]?.streams).toHaveLength(2);
  });

  it("TEST-000440-sJpO9KMY: calls the Sump's own-host stream after the Sump, a rename included", () => {
    const { ws } = setup();
    const self = { id: "self", name: "This Sump's host" };
    ws.applyLists("s1", { streams: [self, { id: "str-api", name: "api" }], events: [] });
    const names = () => sumpOf(ws)?.streams.map((n) => n.name);
    expect(names()).toEqual(["deploy@s1 Sources", "api"]);
    ws.relabelSump("s1", "edge");
    expect(names()).toEqual(["edge Sources", "api"]);
    expect(ws.sumpName("s1")).toBe("edge");
    expect(ws.sumpName("nope")).toBeUndefined();
  });

  it("shows disabled, never deletes, what the Sump no longer has; back once it answers with it", () => {
    const { ws } = setup();
    ws.applyLists("s1", lists(["api", "db"], ["slow"]));
    ws.applyLists("s1", lists(["api"]));
    const s = sumpOf(ws);
    expect(s?.streams.map((n) => [n.name, Boolean(n.disabled)])).toEqual([
      ["api", false],
      ["db", true],
    ]);
    expect(s?.streams[1]?.disabled).toMatch(
      /deploy@s1 no longer has this data source: Check Again/,
    );
    expect(s?.events[0]?.disabled).toBeTruthy();
    ws.applyLists("s1", lists(["api", "db"], ["slow"]));
    expect(sumpOf(ws)?.streams.every((n) => !n.disabled)).toBe(true);
  });

  it("TEST-000396-sJpO9KMY: marks an event its Sump turned off, not once it is on again", () => {
    const { ws, store, p } = setup();
    ws.applyLists("s1", { ...lists(["api"], ["slow", "fast"]), off: ["evt-slow"] });
    expect(sumpOf(ws)?.events.map((n) => [n.name, n.off === true])).toEqual([
      ["slow", true],
      ["fast", false],
    ]);
    expect(store.isDirty(p.id)).toBe(false);
    ws.applyLists("s1", lists(["api"], ["slow", "fast"]));
    expect(sumpOf(ws)?.events.some((n) => n.off)).toBe(false);
  });

  it("TEST-000442-sJpO9KMY: carries what each data source collects, never into the store, none for one it no longer has", () => {
    const { ws, store, p } = setup();
    const follows = followsOf([
      { id: "str-api", kind: "ssh", followed: { containers: ["web", 3, ""], services: null } },
      { id: "str-db", paused: true },
    ]);
    const api = { kind: "ssh", containers: ["web"], services: [], paused: false };
    expect(follows).toEqual({
      "str-api": api,
      "str-db": { kind: "", containers: [], services: [], paused: true },
    });
    ws.applyLists("s1", { ...lists(["api", "db"]), follows });
    expect(sumpOf(ws)?.streams.map((n) => n.collected)).toEqual([api, follows["str-db"]]);
    expect(JSON.stringify(store.list())).not.toContain("collected");
    expect(JSON.stringify(store.list())).not.toContain("web");
    expect(store.isDirty(p.id)).toBe(false);
    ws.applyLists("s1", { ...lists(["db"]), follows });
    expect(sumpOf(ws)?.streams.find((n) => n.id === "str-api")?.collected).toBeUndefined();
  });

  it("deletes a disabled stream from the project only, and refuses one the Sump still has", () => {
    const { ws } = setup();
    ws.applyLists("s1", lists(["api", "db"]));
    expect(() => ws.removeNamed("s1", "stream", "str-api")).toThrow(/Remove Data Source/);
    ws.applyLists("s1", lists(["api"]));
    ws.removeNamed("s1", "stream", "str-db");
    expect(sumpOf(ws)?.streams.map((n) => n.name)).toEqual(["api"]);
  });

  it("says why a Sump could not be asked, and its lifecycle's state and recording", () => {
    let recordingOn: string | null = null;
    const { ws } = setup({
      sumpState: () => ({ state: "unreachable", reason: "timed out after 5 s" }),
      recordingSump: () => recordingOn,
    });
    expect(sumpOf(ws)).toMatchObject({
      live: "unreachable",
      problem: "Not answering: timed out after 5 s",
      recording: false,
    });
    ws.sumpProblem("s1", "Could not log in: key refused");
    recordingOn = "s1";
    expect(sumpOf(ws)).toMatchObject({ problem: "Could not log in: key refused", recording: true });
  });

  it("TEST-000368-sJpO9KMY: shows a Sump answering as another one disabled, before any other problem", () => {
    let mismatch: string | null = "Answers as another Sump (sump-bbbbbbbb…, not sump-aaaaaaaa…)";
    const { ws } = setup({ sumpMismatch: () => mismatch });
    ws.sumpProblem("s1", "Could not log in: key refused");
    expect(sumpOf(ws)).toMatchObject({ problem: mismatch, mismatch: true, stale: true });
    mismatch = null;
    expect(sumpOf(ws)).toMatchObject({ problem: "Could not log in: key refused" });
    expect(sumpOf(ws)?.mismatch).toBeUndefined();
  });

  it("shows a kept metric file gone from disk, which can then be taken out of the project", () => {
    const { ws, store, p } = setup();
    touch(metrics("Payments", "a.recording"));
    ws.setTrack(metrics("Payments", "a.recording"), "web", { delaySecs: 2 });
    store.save(p.id);
    rmSync(metrics("Payments", "a.recording"));
    const file = ws.view().panels[0]?.metrics[0] as TreeFile;
    expect(file).toMatchObject({
      name: "a.recording",
      missing: "a.recording is not on disk any more",
    });
    expect(ws.fileOf(file.id)).toBeNull();
    ws.removeMissing(file.id);
    expect(ws.view().panels[0]?.metrics).toEqual([]);
    touch(metrics("Payments", "b.recording"));
    expect(() => ws.removeMissing(`m:${p.id}:b.recording`)).toThrow(/not missing/);
  });
});

describe("Phase 3: where captures and recordings are saved (REQ-000068-sJpO9KMY)", () => {
  it("into the Sump's own project under a free name, else the selected project's, else nowhere", () => {
    const store = openStore();
    const ws = new Workspace(store);
    expect(ws.saveTarget("s1", "run.recording")).toBeNull();
    const a = ws.create("Payments");
    store.addSump(a.id, sump("s1"));
    ws.create("Billing");
    touch(metrics("Payments", "run.recording"));
    expect(ws.saveTarget("s1", "run.recording")).toBe(metrics("Payments", "run (2).recording"));
    expect(ws.saveTarget(null, "cut.recording")).toBe(metrics("Billing", "cut.recording"));
    expect(ws.saveTarget("free", "cut.recording")).toBe(metrics("Billing", "cut.recording"));
  });

  it("never adds a file saved in another project's folder to the selected one", () => {
    const store = openStore();
    const ws = new Workspace(store);
    ws.create("Payments");
    const b = ws.create("Billing");
    touch(metrics("Payments", "run.recording"));
    expect(ws.importFile(metrics("Payments", "run.recording"))).toBe(
      metrics("Payments", "run.recording"),
    );
    expect(store.get(b.id)?.external).toEqual([]);
  });
});

describe("Phase 5: tabs (REQ-000077, REQ-000080-sJpO9KMY)", () => {
  const keys = (ws: Workspace) => ws.view().tabs.map((t) => t.key);

  it("opens a tab per project and file, focusing one already open, its project selected", () => {
    const ws = new Workspace(openStore());
    const a = ws.create("Payments");
    const b = ws.create("Billing");
    touch(metrics("Payments", "run.recording"));
    expect(keys(ws)).toEqual([`p:${a.id}`, `p:${b.id}`]);
    ws.openTab(`m:${a.id}:run.recording`);
    ws.openTab(`p:${a.id}`);
    expect(keys(ws)).toEqual([`p:${a.id}`, `p:${b.id}`, `m:${a.id}:run.recording`]);
    expect(ws.view()).toMatchObject({ activeTab: `p:${a.id}`, selected: a.id });
    expect(() => ws.openTab(`m:${a.id}:gone.recording`)).toThrow(StoreError);
    expect(() => ws.openTab(`s:${a.id}:s1`)).toThrow(StoreError);
  });

  it("tells apart two open files of the same name by their project", () => {
    const ws = new Workspace(openStore());
    const a = ws.create("Payments");
    const b = ws.create("Billing");
    touch(metrics("Payments", "run.recording"));
    touch(metrics("Billing", "run.recording"));
    ws.openTab(`m:${a.id}:run.recording`);
    ws.openTab(`m:${b.id}:run.recording`);
    expect(
      ws
        .view()
        .tabs.filter((t) => t.kind === "metric")
        .map((t) => t.label),
    ).toEqual(["run.recording — Payments", "run.recording — Billing"]);
  });

  it("selecting a project in the tree changes no tab; the view's project is the active tab's", () => {
    const ws = new Workspace(openStore());
    const a = ws.create("Payments");
    ws.store.addSump(a.id, sump("s1"));
    const b = ws.create("Billing");
    ws.select(a.id);
    expect(ws.view()).toMatchObject({ selected: a.id, activeTab: `p:${b.id}` });
    expect(ws.viewProject()).toBe(b.id);
    expect(ws.allowedSump("s1")).toBe("other");
    ws.activateTab(`p:${a.id}`);
    expect(ws.allowedSump("s1")).toBe("project");
  });

  it("closes to the right, else the left, else none; Close Project closes its project's tabs", () => {
    const ws = new Workspace(openStore());
    const a = ws.create("Payments");
    const b = ws.create("Billing");
    const c = ws.create("Ops");
    touch(metrics("Payments", "run.recording"));
    ws.openTab(`m:${a.id}:run.recording`);
    ws.activateTab(`p:${b.id}`);
    ws.closeTab(`p:${b.id}`);
    expect(ws.view().activeTab).toBe(`p:${c.id}`);
    ws.activateTab(`m:${a.id}:run.recording`);
    ws.closeTab(`m:${a.id}:run.recording`);
    expect(ws.view().activeTab).toBe(`p:${c.id}`);
    ws.openTab(`m:${a.id}:run.recording`);
    ws.close(a.id);
    expect(keys(ws)).toEqual([`p:${c.id}`]);
    ws.closeTab(`p:${c.id}`);
    expect(ws.view()).toMatchObject({ tabs: [], activeTab: null });
    expect(ws.panels()).toEqual([b.id, c.id]);
  });

  it("keeps the tabs, the active one and a project tab's stream across a restart, at once", () => {
    const ws = new Workspace(openStore());
    const a = ws.create("Payments");
    touch(metrics("Payments", "run.recording"));
    ws.openTab(`p:${a.id}`, { stream: "api" });
    ws.openTab(`m:${a.id}:run.recording`);
    const again = new Workspace(openStore());
    expect(again.restoreTabs()).toEqual([]);
    expect(again.view()).toMatchObject({
      tabs: [
        { key: `p:${a.id}`, stream: "api" },
        { key: `m:${a.id}:run.recording`, path: metrics("Payments", "run.recording") },
      ],
      activeTab: `m:${a.id}:run.recording`,
    });
  });

  it("leaves out at start a file gone since, saying so once", () => {
    const ws = new Workspace(openStore());
    const a = ws.create("Payments");
    touch(metrics("Payments", "run.recording"));
    ws.openTab(`m:${a.id}:run.recording`);
    rmSync(metrics("Payments", "run.recording"));
    const again = new Workspace(openStore());
    expect(again.restoreTabs()).toEqual(["run.recording is gone: its tab was not restored."]);
    expect(again.view()).toMatchObject({ tabs: [{ key: `p:${a.id}` }], activeTab: `p:${a.id}` });
    expect(new Workspace(openStore()).restoreTabs()).toEqual([]);
  });

  it("follows a moved folder's files and closes the tabs of files trashed", () => {
    const ws = new Workspace(openStore());
    const a = ws.create("Payments");
    touch(metrics("Payments", "runs", "a.recording"));
    ws.openTab(`m:${a.id}:runs/a.recording`);
    rmSync(metrics("Payments", "runs"), { recursive: true });
    touch(metrics("Payments", "old", "a.recording"));
    expect(ws.tabsMoved(metrics("Payments", "runs"), metrics("Payments", "old"))).toBe(true);
    expect(ws.view().activeTab).toBe(`m:${a.id}:old/a.recording`);
    expect(ws.tabsClosedUnder(metrics("Payments", "old"))).toBe(true);
    expect(ws.view().activeTab).toBe(`p:${a.id}`);
  });

  it("a deleted project's tab closes; its files' tabs follow to the orphan folder", () => {
    const ws = new Workspace(openStore());
    const a = ws.create("Payments");
    touch(metrics("Payments", "run.recording"));
    ws.openTab(`m:${a.id}:run.recording`);
    ws.activateTab(`p:${a.id}`);
    const orphan = ws.remove(a.id);
    const view = ws.view();
    expect(view.tabs.map((t) => t.key)).toEqual([`o:${path.basename(orphan)}/run.recording`]);
    expect(view.activeTab).toBe(`o:${path.basename(orphan)}/run.recording`);
    expect(view.tabs[0]).toMatchObject({ project: null, label: "run.recording" });
  });
});

describe("REQ-000086-sJpO9KMY: the window's Sump, in no project, joins the shown project", () => {
  it("joins the active tab's project, selected and unsaved; refused saying why otherwise", () => {
    let windowSump: string | null = null;
    const ws = new Workspace(openStore(), {
      windowSump: () => windowSump,
      sumpLabel: (id) => `deploy@${id}`,
    });
    expect(() => ws.adoptWindowSump()).toThrow("There is no Sump in this window.");
    windowSump = "s9";
    expect(() => ws.adoptWindowSump()).toThrow("Show a project's tab first");
    const a = ws.create("Payments");
    expect(ws.view().windowSump).toEqual({ id: "s9", label: "deploy@s9", project: null });
    expect(ws.adoptWindowSump()).toBe("deploy@s9 joined Payments; Save keeps it.");
    expect(ws.store.get(a.id)).toMatchObject({ selectedSump: "s9", sumps: [{ id: "s9" }] });
    expect(ws.store.isDirty(a.id)).toBe(true);
    expect(ws.view().windowSump?.project).toBe("Payments");
    ws.create("Billing");
    expect(() => ws.adoptWindowSump()).toThrow("deploy@s9 is already in Payments.");
  });
});

describe("TEST-000382-sJpO9KMY: a Sump's log tab (REQ-000123-sJpO9KMY)", () => {
  it("opens once per Sump, labelled by it, kept across a restart, closed with its panel", () => {
    const store = openStore();
    const ws = new Workspace(store);
    const a = ws.create("Payments");
    store.addSump(a.id, sump("s1"));
    const key = ws.openTab(Workspace.sumpLogKey(a.id, "s1"));
    expect(key).toBe(`l:${a.id}:s1`);
    expect(ws.openTab(key)).toBe(key);
    const view = ws.view();
    expect(view.tabs?.filter((t) => t.kind === "sumplog")).toEqual([
      {
        key,
        kind: "sumplog",
        label: "Sump Log — deploy@s1",
        title: "deploy@s1's own log, live (Payments)",
        project: a.id,
        path: null,
        stream: null,
      },
    ]);
    expect(view.activeTab).toBe(key);
    const again = new Workspace(openStore());
    expect(again.view().tabs?.map((t) => t.key)).toContain(key);
    again.close(a.id);
    expect(again.view().tabs ?? []).toEqual([]);
  });

  it("refuses a Sump not in the project, or a project not shown", () => {
    const store = openStore();
    const ws = new Workspace(store);
    const a = ws.create("Payments");
    expect(() => ws.openTab(Workspace.sumpLogKey(a.id, "s9"))).toThrow(/not in this project/);
    ws.close(a.id);
    expect(() => ws.openTab(Workspace.sumpLogKey(a.id, "s1"))).toThrow(/not shown/);
  });
});
