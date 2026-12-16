/**
 * Deleting Sumps and projects (REQ-000071-sJpO9KMY; br-SUMP-000004,
 * br-PROJ-000005, br-PROJ-000009-sJpO9KMY): the recording saved first, the
 * mark on disk before the uninstall, the Sump removed only once uninstalled,
 * a project kept when a step fails, and recovery after a stop in between.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ProjectStore } from "../store.js";
import { deleteProject, deleteSump, type Outcome, recoverUninstalls } from "../uninstall.js";
import { Workspace } from "../workspace.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "uninstall-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const openStore = () => {
  const store = new ProjectStore({ dir });
  store.open();
  return store;
};
function setup(sumps = ["s1"]) {
  const store = openStore();
  const ws = new Workspace(store);
  const p = ws.create("Payments");
  for (const id of sumps)
    store.addSump(p.id, { id, label: `u@${id}`, state: "active", streams: [], events: [] });
  store.save(p.id);
  return { store, ws, p };
}
const onDisk = () => readFileSync(path.join(dir, "store.yaml"), "utf8");

function deps(fail: { save?: string; uninstall?: Record<string, string> } = {}) {
  const log: string[] = [];
  return {
    log,
    deps: {
      stopRecording: async (s: string): Promise<Outcome> => {
        log.push(`stop ${s}`);
        return fail.save ? { ok: false, message: fail.save } : { ok: true };
      },
      uninstall: async (s: string): Promise<Outcome> => {
        // The mark is on disk before the uninstall runs (ADR-000009).
        log.push(`uninstall ${s} marked=${/state: uninstalling/.test(onDisk())}`);
        const message = fail.uninstall?.[s];
        return message ? { ok: false, message } : { ok: true };
      },
      changed: () => void log.push("changed"),
    },
  };
}

describe("REQ-000071-sJpO9KMY: Delete Log Sump…", () => {
  it("saves the recording, marks the Sump on disk, uninstalls it, then removes it", async () => {
    const { ws, store, p } = setup();
    const { log, deps: d } = deps();
    expect(await deleteSump(ws, "s1", d)).toEqual({
      ok: true,
      message: "Uninstalled u@s1; it left Payments.",
    });
    expect(log).toEqual(["stop s1", "changed", "uninstall s1 marked=true", "changed"]);
    expect(store.get(p.id)?.sumps).toEqual([]);
    expect(onDisk()).not.toMatch(/u@s1/);
  });

  it("keeps the Sump, back to normal, when the uninstall fails", async () => {
    const { ws, store, p } = setup();
    const r = await deleteSump(
      ws,
      "s1",
      deps({ uninstall: { s1: "docker: permission denied" } }).deps,
    );
    expect(r).toEqual({
      ok: false,
      message: "Could not uninstall u@s1: docker: permission denied. It stays in Payments.",
    });
    expect(store.get(p.id)?.sumps[0]?.state).toBe("active");
    expect(onDisk()).toMatch(/state: active/);
  });

  it("uninstalls nothing when the recording cannot be saved", async () => {
    const { ws, store, p } = setup();
    const { log, deps: d } = deps({ save: "disk full" });
    const r = await deleteSump(ws, "s1", d);
    expect(r.message).toBe(
      "Nothing was uninstalled: the recording on u@s1 could not be saved: disk full",
    );
    expect(log).toEqual(["stop s1"]);
    expect(store.get(p.id)?.sumps).toHaveLength(1);
  });

  it("marks and removes on disk without saving the project's other unsaved changes", async () => {
    const { ws, store, p } = setup(["s1", "s2"]);
    store.update(p.id, (x) => ({
      ...x,
      external: [{ id: "e", path: "/x.recording", folder: "", tracks: {} }],
    }));
    await deleteSump(ws, "s1", deps().deps);
    expect(onDisk()).not.toMatch(/x\.recording/);
    expect(store.isDirty(p.id)).toBe(true);
    expect(store.get(p.id)?.sumps.map((s) => s.id)).toEqual(["s2"]);
  });
  it("only takes an imported Sump never connected here out of its project (REQ-000074)", async () => {
    const { ws, store, p } = setup([]);
    store.addSump(p.id, {
      id: "imp-1",
      label: "u@far",
      state: "needs-reconnect",
      streams: [],
      events: [],
    });
    store.save(p.id);
    const { log, deps: d } = deps();
    expect(await deleteSump(ws, "imp-1", d)).toEqual({
      ok: true,
      message: "u@far left Payments; it was never connected here, so nothing was uninstalled.",
    });
    expect(log).toEqual(["changed"]);
    expect(store.get(p.id)?.sumps).toEqual([]);
  });

  it("uninstalls a Sump in no project, its recording saved first (the status bar)", async () => {
    const { ws } = setup();
    const { log, deps: d } = deps();
    const r = await deleteSump(ws, "loose", { ...d, nameOf: () => "Lab" });
    expect(r).toEqual({ ok: true, message: "Uninstalled Lab." });
    expect(log).toEqual(["stop loose", "uninstall loose marked=false", "changed"]);
    const failed = await deleteSump(ws, "loose", deps({ uninstall: { loose: "no host" } }).deps);
    expect(failed).toEqual({ ok: false, message: "Could not uninstall loose: no host." });
  });
});

describe("REQ-000071-sJpO9KMY: deleting a project with its Sumps (br-PROJ-000005)", () => {
  it("saves the recordings, uninstalls each Sump, then keeps the metrics", async () => {
    const { ws, store, p } = setup(["s1", "s2"]);
    const r = await deleteProject(ws, p.id, deps().deps);
    expect(r.ok).toBe(true);
    expect(r.steps.map((s) => s.what)).toEqual([
      "Uninstall u@s1",
      "Uninstall u@s2",
      "Keep its metrics in Orphaned metrics",
    ]);
    expect(store.get(p.id)).toBeUndefined();
    expect(existsSync(r.orphan as string)).toBe(true);
  });

  it("stays when an uninstall fails, without the Sumps already uninstalled", async () => {
    const { ws, store, p } = setup(["s1", "s2"]);
    const r = await deleteProject(ws, p.id, deps({ uninstall: { s2: "host refused" } }).deps);
    expect(r.ok).toBe(false);
    expect(r.steps.map((s) => [s.what, s.ok])).toEqual([
      ["Uninstall u@s1", true],
      ["Uninstall u@s2", false],
    ]);
    expect(store.get(p.id)?.sumps.map((s) => [s.id, s.state])).toEqual([["s2", "active"]]);
  });
});

describe("REQ-000071-sJpO9KMY: a stop between the uninstall and the store write", () => {
  it("finishes, puts back or keeps each marked Sump, as its host says", async () => {
    const { store, p } = setup(["gone", "there", "silent", "retired"]);
    for (const id of ["gone", "there", "silent", "retired"])
      store.commitSump(p.id, id, (s) => ({ ...s, state: "uninstalling" }));
    const ws = new Workspace(openStore());
    const told = await recoverUninstalls(ws, {
      isRetired: (id) => id === "retired",
      hostState: async (id) => (id === "there" ? "there" : id === "gone" ? "gone" : "unknown"),
    });
    expect(told).toEqual([
      "Finished removing u@gone from Payments: it was uninstalled.",
      "The uninstall of u@there was interrupted: it is still on its host; delete it again.",
      "u@silent is still marked as being uninstalled: its host did not answer; it is checked again at the next start.",
      "Finished removing u@retired from Payments: it was uninstalled.",
    ]);
    expect(ws.store.get(p.id)?.sumps.map((s) => [s.id, s.state])).toEqual([
      ["there", "active"],
      ["silent", "uninstalling"],
    ]);
  });
});

describe("TEST-000322-sJpO9KMY: Delete Sub-Sump… and a parent's sub-Sumps", () => {
  function withChild() {
    const s = setup(["gw"]);
    s.ws.adoptChild("gw", "ch-1", "web1", "web1 (sub-Sump)");
    return s;
  }

  it("TEST-000322-sJpO9KMY: marks the sub-Sump, uninstalls it, then removes it from its parent's project", async () => {
    const { ws, store, p } = withChild();
    const { log, deps: d } = deps();
    expect(await deleteSump(ws, "web1", d)).toEqual({
      ok: true,
      message: "Uninstalled web1 (sub-Sump); it left Payments.",
    });
    expect(log).toContain("uninstall web1 marked=true");
    expect(store.get(p.id)?.sumps.map((s) => s.id)).toEqual(["gw"]);
  });

  it("TEST-000322-sJpO9KMY: keeps the sub-Sump, with the reason, when its parent fails", async () => {
    const { ws, store, p } = withChild();
    const r = await deleteSump(
      ws,
      "web1",
      deps({
        uninstall: { web1: "take the sub-Sump down: refused; its container is still there" },
      }).deps,
    );
    expect(r.ok).toBe(false);
    expect(r.message).toContain("its container is still there");
    expect(store.get(p.id)?.sumps.find((s) => s.id === "web1")?.state).toBe("active");
  });

  it("TEST-000322-sJpO9KMY: refuses to delete a parent before its sub-Sumps, uninstalling nothing", async () => {
    const { ws, store, p } = withChild();
    const { log, deps: d } = deps();
    const r = await deleteSump(ws, "gw", d);
    expect(r).toEqual({
      ok: false,
      message: "Nothing was uninstalled: delete u@gw's sub-Sumps first (web1 (sub-Sump)).",
    });
    expect(log).toEqual([]);
    expect(store.get(p.id)?.sumps.map((s) => s.id)).toEqual(["gw", "web1"]);
  });

  it("TEST-000322-sJpO9KMY: deleting a project uninstalls each sub-Sump before its parent", async () => {
    const { ws, p } = withChild();
    const { log, deps: d } = deps();
    const r = await deleteProject(ws, p.id, d);
    expect(r.ok).toBe(true);
    expect(log.filter((l) => l.startsWith("uninstall"))).toEqual([
      "uninstall web1 marked=true",
      "uninstall gw marked=true",
    ]);
  });
});
