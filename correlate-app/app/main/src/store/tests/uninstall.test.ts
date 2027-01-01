/**
 * Deleting Sumps and projects (REQ-000071-sJpO9KMY; br-SUMP-000004,
 * br-PROJ-000005, br-PROJ-000009-sJpO9KMY): the recording abandoned first
 * (br-REC-000001-sJpO9KMY, TEST-000357-sJpO9KMY), the
 * mark on disk before the uninstall, the Sump removed only once uninstalled,
 * a project kept when a step fails, and recovery after a stop in between.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseStore } from "../schema.js";
import { ProjectStore } from "../store.js";
import {
  deleteProject,
  deleteSump,
  detachChild,
  leaveSump,
  type Outcome,
  recoverUninstalls,
  type UninstallDeps,
  upgradeChild,
  upgradeSump,
} from "../uninstall.js";
import { type SumpShownState, Workspace } from "../workspace.js";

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

function deps(fail: { abandon?: string; uninstall?: Record<string, string> } = {}) {
  const log: string[] = [];
  return {
    log,
    deps: {
      abandonRecording: async (s: string): Promise<Outcome> => {
        log.push(`abandon ${s}`);
        return fail.abandon ? { ok: false, message: fail.abandon } : { ok: true };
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

describe("REQ-000071-sJpO9KMY: Remove Log Sump…", () => {
  it("TEST-000357-sJpO9KMY: abandons the recording, marks the Sump on disk, uninstalls it, then removes it", async () => {
    const { ws, store, p } = setup();
    const { log, deps: d } = deps();
    expect(await deleteSump(ws, "s1", d)).toEqual({
      ok: true,
      message: "Uninstalled u@s1; it left Payments.",
    });
    expect(log).toEqual(["abandon s1", "changed", "uninstall s1 marked=true", "changed"]);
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

  it("TEST-000357-sJpO9KMY: uninstalls nothing when the recording cannot be abandoned", async () => {
    const { ws, store, p } = setup();
    const { log, deps: d } = deps({ abandon: "still recording" });
    const r = await deleteSump(ws, "s1", d);
    expect(r.message).toBe(
      "Nothing was uninstalled: the recording on u@s1 could not be abandoned: still recording",
    );
    expect(log).toEqual(["abandon s1"]);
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

  it("uninstalls a Sump in no project, its recording abandoned first (the status bar)", async () => {
    const { ws } = setup();
    const { log, deps: d } = deps();
    const r = await deleteSump(ws, "loose", { ...d, nameOf: () => "Lab" });
    expect(r).toEqual({ ok: true, message: "Uninstalled Lab." });
    expect(log).toEqual(["abandon loose", "uninstall loose marked=false", "changed"]);
    const failed = await deleteSump(ws, "loose", deps({ uninstall: { loose: "no host" } }).deps);
    expect(failed).toEqual({ ok: false, message: "Could not uninstall loose: no host." });
  });
});

describe("REQ-000071-sJpO9KMY: deleting a project with its Sumps (br-PROJ-000005)", () => {
  it("abandons the recordings, uninstalls each Sump, then keeps the metrics", async () => {
    const { ws, store, p } = setup(["s1", "s2"]);
    const r = await deleteProject(ws, p.id, deps().deps);
    expect(r.ok).toBe(true);
    expect(r.steps.map((s) => s.what)).toEqual([
      "Uninstall u@s1",
      "Uninstall u@s2",
      "Keep its metrics in Kept Files",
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

describe("TEST-000414-sJpO9KMY: a kept Sump only leaves its project", () => {
  /** The deps, with s1 kept on its host by alice as its Sump answers (br-SUMP-000016-sJpO9KMY). */
  const kept = (answers: "kept" | "unknown" = "kept") => {
    const made = deps();
    const calls: unknown[] = [];
    return {
      ...made,
      calls,
      deps: {
        ...made.deps,
        users: async (s: string) =>
          answers === "kept" && s === "s1"
            ? {
                ok: true as const,
                users: 2,
                alone: false,
                owner: "bob",
                deployer: "alice",
                kept: true,
              }
            : { ok: false as const, message: "no answer" },
        uninstall: async (s: string, options?: { removeKept?: boolean }): Promise<Outcome> => {
          calls.push([s, options]);
          made.log.push(`uninstall ${s}`);
          // Its host refuses a kept Sump's plain Delete.
          return s === "s1" && !options?.removeKept
            ? { ok: false, message: "check its users: kept", kept: true }
            : { ok: true };
        },
      },
    };
  };

  it("Remove Log Sump… takes it out of the project, its recording abandoned, nothing uninstalled", async () => {
    const { ws, store, p } = setup(["s1", "s2"]);
    const { log, deps: d } = kept();
    expect(await deleteSump(ws, "s1", d)).toEqual({
      ok: true,
      kept: true,
      message:
        "u@s1 left Payments; it is kept on its host by alice and keeps running. Nothing was uninstalled.",
    });
    expect(log).toEqual(["abandon s1", "changed"]);
    expect(store.get(p.id)?.sumps.map((s) => s.id)).toEqual(["s2"]);
  });

  it("its host's refusal takes it out too when its Sump could not say it is kept", async () => {
    const { ws, store, p } = setup(["s1"]);
    const { deps: d } = kept("unknown");
    const r = await deleteSump(ws, "s1", d);
    expect(r).toMatchObject({ ok: true, kept: true });
    expect(store.get(p.id)?.sumps).toEqual([]);
  });

  it("Remove Log Sump… uninstalls it, asking its host with removeKept", async () => {
    const { ws, store, p } = setup(["s1"]);
    const { calls, deps: d } = kept();
    const r = await deleteSump(ws, "s1", d, { removeKept: true });
    expect(r).toEqual({ ok: true, message: "Uninstalled u@s1; it left Payments." });
    expect(calls).toEqual([["s1", { removeKept: true }]]);
    expect(store.get(p.id)?.sumps).toEqual([]);
  });

  it("Delete Project… takes a kept Sump out and uninstalls the others", async () => {
    const { ws, store, p } = setup(["s1", "s2"]);
    const { calls, deps: d } = kept();
    const r = await deleteProject(ws, p.id, d);
    expect(r.ok).toBe(true);
    expect(r.steps.map((s) => s.what)).toEqual([
      "Take u@s1 out of the project (kept on its host; nothing uninstalled)",
      "Uninstall u@s2",
      "Keep its metrics in Kept Files",
    ]);
    expect(calls).toEqual([["s2", undefined]]);
    expect(store.get(p.id)).toBeUndefined();
  });
});

describe("TEST-000449-sJpO9KMY: a Sump taken out of its project and left running (FR-000444)", () => {
  /** What the Sump says of its users. */
  const used = (alone: boolean) => {
    const made = deps();
    const users = async () => ({ ok: true as const, users: alone ? 1 : 2, alone, owner: "me" });
    return { ...made, deps: { ...made.deps, users } };
  };

  it("leaves with its sub-Sumps, its recording abandoned, nothing uninstalled", async () => {
    const { ws, store, p } = setup(["s1", "s2"]);
    store.commitSumps(p.id, (all) =>
      all.map((s) => (s.id === "s2" ? { ...s, parent: "s1", child: "ch-1" } : s)),
    );
    const { log, deps: d } = used(true);
    expect(await deleteSump(ws, "s1", d, { leaveRunning: true })).toMatchObject({
      ok: true,
      message: "u@s1 left Payments; it keeps running on its host. Nothing was uninstalled.",
    });
    expect(log).toEqual(["abandon s1", "changed"]);
    expect(store.get(p.id)?.sumps).toEqual([]);
  });

  it("stays when others use it: this user stops using it instead", async () => {
    const { ws, store, p } = setup(["s1"]);
    const { log, deps: d } = used(false);
    const r = await deleteSump(ws, "s1", d, { leaveRunning: true });
    expect(r.ok).toBe(false);
    expect(r.message).toContain("others use u@s1");
    expect(log).toEqual([]);
    expect(store.get(p.id)?.sumps).toHaveLength(1);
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

describe("TEST-000322-sJpO9KMY: Remove Sub-Sump… and a parent's sub-Sumps", () => {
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

/**
 * A project with a parent `gw` and sub-Sumps (`web1`, `web2`, …), the
 * parent's stream `str-web1` collected "via" web1; `fail` makes a step fail.
 */
function family(
  children = ["web1"],
  fail: {
    uninstall?: Record<string, string>;
    detach?: Record<string, string>;
    upgrade?: string;
    /** Whether every Sump answers, or, per Sump, which do (FR-000344-sJpO9KMY). */
    reachable?: boolean | Record<string, boolean>;
  } = {},
) {
  const store = openStore();
  const shown = new Map<string, SumpShownState>();
  const ws = new Workspace(store, { sumpState: (id) => shown.get(id) });
  const p = ws.create("Payments");
  store.addSump(p.id, { id: "gw", label: "u@gw", state: "active", streams: [], events: [] });
  store.save(p.id);
  for (const c of children) {
    ws.adoptChild("gw", `ch-${c}`, c, `${c} (sub-Sump)`);
    shown.set(c, { state: "active", reason: "", stream: `str-${c}`, host: c });
  }
  ws.applyLists("gw", {
    streams: children.map((c) => ({ id: `str-${c}`, name: c })),
    events: [],
    via: Object.fromEntries(children.map((c) => [`str-${c}`, c])),
  });
  const log: string[] = [];
  /** What the view showed of a sub-Sump while each step ran. */
  const seen: Record<string, string | undefined> = {};
  const busyOf = (id: string) =>
    ws.view().panels[0]?.sumps.find((s) => s.id === id)?.busy ?? undefined;
  const deps: UninstallDeps = {
    abandonRecording: async (id) => {
      log.push(`abandon ${id}`);
      return { ok: true };
    },
    uninstall: async (id) => {
      log.push(`uninstall ${id}`);
      const message = fail.uninstall?.[id];
      return message ? { ok: false, message } : { ok: true };
    },
    detach: async (id) => {
      log.push(`detach ${id}`);
      seen[id] = busyOf(id);
      const message = fail.detach?.[id];
      return message ? { ok: false, message } : { ok: true };
    },
    upgrade: async (id) => {
      log.push(`upgrade ${id}`);
      seen[id] = busyOf(id);
      return fail.upgrade ? { ok: false, message: fail.upgrade } : { ok: true, version: "0.9.1" };
    },
    reachable: (id) =>
      typeof fail.reachable === "object" ? (fail.reachable[id] ?? true) : (fail.reachable ?? true),
    address: (id) => ({ target: `ops@${id}`, sshPort: 22, sumpPort: 8775 }),
    retireChild: (id) => void log.push(`retire ${id}`),
    changed: () => {},
  };
  const ids = () => store.get(p.id)?.sumps.map((s) => s.id);
  return { store, ws, p, deps, log, seen, ids };
}

describe("TEST-000338-sJpO9KMY: Upgrade… a sub-Sump", () => {
  it("TEST-000338-sJpO9KMY: is busy during the call, then says it was upgraded, its data kept", async () => {
    const { ws, deps, log, seen } = family();
    const r = await upgradeChild(ws, "web1", deps);
    expect(r).toEqual({
      ok: true,
      message: "Upgraded web1 (sub-Sump) to u@gw's version (0.9.1); its data was kept.",
    });
    expect(log).toEqual(["upgrade web1"]);
    expect(seen.web1).toBe("being upgraded");
    expect(ws.view().panels[0]?.sumps.find((s) => s.id === "web1")?.busy).toBeUndefined();
  });

  it("TEST-000338-sJpO9KMY: a failure says the parent's reason; nothing changes, and a busy one is refused", async () => {
    const { ws, deps, ids } = family(["web1"], { upgrade: "pull the image on web1: denied" });
    expect(await upgradeChild(ws, "web1", deps)).toEqual({
      ok: false,
      message:
        "Could not upgrade web1 (sub-Sump): pull the image on web1: denied. It stays as it was.",
    });
    expect(ids()).toEqual(["gw", "web1"]);
    ws.markBusy("web1", "being detached");
    await expect(upgradeChild(ws, "web1", deps)).rejects.toThrow(/is being detached/);
    await expect(upgradeChild(ws, "gw", deps)).rejects.toThrow(/not in a project/);
  });
});

describe("TEST-000392-sJpO9KMY: Upgrade… a Sump of a project", () => {
  it("is busy during the upgrade, then says its version and that its records were kept", async () => {
    const { ws, deps, seen } = family();
    const log: string[] = [];
    deps.upgradeTop = async (id) => {
      log.push(`upgrade ${id}`);
      seen[id] = ws.view().panels[0]?.sumps.find((s) => s.id === id)?.busy;
      return { ok: true, version: "0.1.0" };
    };
    expect(await upgradeSump(ws, "gw", deps)).toEqual({
      ok: true,
      message: "Upgraded u@gw to 0.1.0; its records were kept.",
    });
    expect(log).toEqual(["upgrade gw"]);
    expect(seen.gw).toBe("being upgraded");
    expect(ws.view().panels[0]?.sumps[0]?.busy).toBeUndefined();
  });

  it("TEST-000408-sJpO9KMY: passes the chosen image file on, and none for the registry's", async () => {
    const { ws, deps } = family();
    const asked: unknown[] = [];
    deps.upgradeTop = async (_id, options) => {
      asked.push(options);
      return { ok: true, version: "0.1.0" };
    };
    await upgradeSump(ws, "gw", deps, { imageFile: "/images/sump.tar" });
    await upgradeSump(ws, "gw", deps);
    expect(asked).toEqual([{ imageFile: "/images/sump.tar" }, undefined]);
  });

  it("says why it failed; refuses a sub-Sump, a busy Sump, and one not offered", async () => {
    const { ws, deps } = family();
    deps.upgradeTop = async () => ({
      ok: false,
      message: "wait for the Sump: no healthy answer on the host; it was put back as it was",
    });
    expect(await upgradeSump(ws, "gw", deps)).toEqual({
      ok: false,
      message:
        "Could not upgrade u@gw: wait for the Sump: no healthy answer on the host; it was put back as it was.",
    });
    await expect(upgradeSump(ws, "web1", deps)).rejects.toThrow(/not in a project/);
    ws.markBusy("gw", "being upgraded");
    await expect(upgradeSump(ws, "gw", deps)).rejects.toThrow(/is being upgraded/);
    ws.clearBusy("gw");
    deps.upgradeTop = undefined;
    await expect(upgradeSump(ws, "gw", deps)).rejects.toThrow(/not available/);
  });

  it("shows a top Sump's version against the app's, as its live state says", () => {
    const store = openStore();
    const ws = new Workspace(store, {
      sumpState: () => ({ state: "active", reason: "", version: "0.0.9", needsUpgrade: true }),
    });
    const p = ws.create("Payments");
    store.addSump(p.id, { id: "gw", label: "u@gw", state: "active", streams: [], events: [] });
    expect(ws.view().panels[0]?.sumps[0]).toMatchObject({ version: "0.0.9", needsUpgrade: true });
  });
});

describe("TEST-000339-sJpO9KMY: Remove Sub-Sump…", () => {
  it("TEST-000339-sJpO9KMY: detaches it through its parent; it leaves the project and its stream no longer shows via", async () => {
    const { ws, deps, log, seen, ids } = family();
    const via = () => ws.view().panels[0]?.sumps[0]?.streams.find((n) => n.id === "str-web1")?.via;
    expect(via()).toBe("via web1 (sub-Sump)");
    const r = await detachChild(ws, "web1", deps);
    expect(r.ok).toBe(true);
    expect(r.message).toBe(
      "web1 (sub-Sump) keeps running on its own, no longer fed into u@gw; it left Payments. Reconnect… adds it back as an ordinary Sump.",
    );
    expect(log).toEqual(["detach web1"]);
    expect(seen.web1).toBe("being detached");
    expect(ids()).toEqual(["gw"]);
    expect(onDisk()).not.toMatch(/- id: web1$/m);
    expect(via()).toBeUndefined();
  });

  it("TEST-000339-sJpO9KMY: a failure keeps it under its parent, with the reason", async () => {
    const { ws, deps, ids } = family(["web1"], {
      detach: { web1: "detach the sub-Sump: refused" },
    });
    const r = await detachChild(ws, "web1", deps);
    expect(r).toEqual({
      ok: false,
      message:
        "Could not detach web1 (sub-Sump): detach the sub-Sump: refused. It stays in Payments, under u@gw.",
    });
    expect(ids()).toEqual(["gw", "web1"]);
    expect(ws.view().panels[0]?.sumps.find((s) => s.id === "web1")).toMatchObject({
      parent: "gw",
      state: "active",
    });
  });
});

describe("TEST-000340-sJpO9KMY: deleting a parent handles its sub-Sumps first", () => {
  it("TEST-000340-sJpO9KMY: uninstalls each sub-Sump by default, or detaches it as chosen, then the parent", async () => {
    const { ws, deps, log, ids } = family(["web1", "web2"]);
    const r = await deleteSump(ws, "gw", deps, { children: { web2: "detach" } });
    expect(r.ok).toBe(true);
    expect(log).toEqual(["abandon gw", "uninstall web1", "detach web2", "uninstall gw"]);
    expect(r.steps).toEqual([
      { what: "Uninstall web1 (sub-Sump) through u@gw", ok: true },
      { what: "Keep web2 (sub-Sump) running on its own", ok: true },
      { what: "Uninstall u@gw", ok: true },
    ]);
    expect(ids()).toEqual([]);
  });

  it("TEST-000340-sJpO9KMY: at a failure the parent and the failed sub-Sump stay, the steps say so, and nothing after it runs", async () => {
    const { ws, deps, log, ids, store, p } = family(["web1", "web2", "web3"], {
      uninstall: { web2: "take the sub-Sump down: refused; its container is still there" },
    });
    const r = await deleteSump(ws, "gw", deps);
    expect(r.ok).toBe(false);
    expect(log).toEqual(["abandon gw", "uninstall web1", "uninstall web2"]);
    expect(r.steps).toEqual([
      { what: "Uninstall web1 (sub-Sump) through u@gw", ok: true },
      {
        what: "Uninstall web2 (sub-Sump) through u@gw",
        ok: false,
        message: "take the sub-Sump down: refused; its container is still there",
      },
    ]);
    expect(r.message).toMatch(/u@gw and web2 \(sub-Sump\) stay in Payments/);
    expect(ids()).toEqual(["gw", "web2", "web3"]);
    expect(store.get(p.id)?.sumps.every((s) => s.state === "active")).toBe(true);
  });

  it("TEST-000340-sJpO9KMY: a failed detach stops the same way", async () => {
    const { ws, deps, log, ids } = family(["web1", "web2"], { detach: { web1: "refused" } });
    const r = await deleteSump(ws, "gw", deps, { children: { web1: "detach" } });
    expect(r.ok).toBe(false);
    expect(log).toEqual(["abandon gw", "detach web1"]);
    expect(ids()).toEqual(["gw", "web1", "web2"]);
  });

  it("TEST-000340-sJpO9KMY: Delete Project… does the same for each parent before the project's own removal", async () => {
    const ok = family(["web1", "web2"]);
    const r = await deleteProject(ok.ws, ok.p.id, ok.deps, { children: { web1: "detach" } });
    expect(r.ok).toBe(true);
    expect(ok.log.filter((l) => !l.startsWith("abandon"))).toEqual([
      "detach web1",
      "uninstall web2",
      "uninstall gw",
    ]);
    expect(r.steps.map((s) => s.what)).toEqual([
      "Keep web1 (sub-Sump) running on its own",
      "Uninstall web2 (sub-Sump) through u@gw",
      "Uninstall u@gw",
      "Keep its metrics in Kept Files",
    ]);
    rmSync(dir, { recursive: true, force: true });
    const bad = family(["web1", "web2"], { uninstall: { web1: "refused" } });
    const failed = await deleteProject(bad.ws, bad.p.id, bad.deps);
    expect(failed.ok).toBe(false);
    expect(failed.steps).toEqual([
      { what: "Uninstall web1 (sub-Sump) through u@gw", ok: false, message: "refused" },
    ]);
    expect(bad.store.get(bad.p.id)?.sumps.map((s) => s.id)).toEqual(["gw", "web1", "web2"]);
  });
});

describe("TEST-000341-sJpO9KMY: a lost parent's sub-Sumps are listed as orphaned", () => {
  it("TEST-000341-sJpO9KMY: an unreachable parent taken out leaves its sub-Sumps in the project, orphaned, with no parent", async () => {
    const { ws, deps, log, store, p } = family(["web1", "web2"], { reachable: false });
    const r = await deleteSump(ws, "gw", deps, { takeOut: true });
    expect(r).toEqual({
      ok: true,
      message:
        "u@gw left Payments; nothing was uninstalled. Its sub-Sumps stay in Payments as orphaned sub-Sumps: web1 (sub-Sump), web2 (sub-Sump).",
    });
    expect(log).toEqual(["abandon gw"]);
    expect(store.get(p.id)?.sumps).toEqual([
      expect.objectContaining({
        id: "web1",
        state: "orphaned",
        remote: { target: "ops@web1", sshPort: 22, sumpPort: 8775 },
      }),
      expect.objectContaining({ id: "web2", state: "orphaned" }),
    ]);
    expect(store.get(p.id)?.sumps.some((s) => s.parent || s.child)).toBe(false);
    // Kept on disk at once, and read back by parseStore.
    expect(onDisk()).toMatch(/state: orphaned/);
    expect(parseStore(onDisk()).projects[0]?.sumps.map((s) => s.state)).toEqual([
      "orphaned",
      "orphaned",
    ]);
    const panel = ws.view().panels[0];
    expect(panel?.sumps.find((s) => s.id === "web1")).toMatchObject({
      state: "orphaned",
      host: "web1",
      remote: { target: "ops@web1" },
    });
    expect(panel?.sumps.find((s) => s.id === "web1")?.parent).toBeUndefined();
    // Never selected, never monitored.
    expect(store.get(p.id)?.selectedSump).toBeNull();
    expect(ws.panelSumps()).toEqual([]);
  });

  it("TEST-000341-sJpO9KMY: taking out is refused while the parent answers", async () => {
    const { ws, deps, ids } = family(["web1"], { reachable: true });
    const r = await deleteSump(ws, "gw", deps, { takeOut: true });
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(/u@gw answers/);
    expect(ids()).toEqual(["gw", "web1"]);
  });

  it("TEST-000341-sJpO9KMY: Remove from Project takes an orphan out; Reconnect… makes it an ordinary Sump", async () => {
    const { ws, deps, log, store, p } = family(["web1", "web2"], { reachable: false });
    await deleteSump(ws, "gw", deps, { takeOut: true });
    log.length = 0;
    expect(await deleteSump(ws, "web2", deps)).toEqual({
      ok: true,
      message:
        "web2 (sub-Sump) left Payments; it keeps running on its host, and nothing was uninstalled.",
    });
    // Nothing uninstalled; its old sub-Sump catalog entry retired.
    expect(log).toEqual(["retire web2"]);
    expect(ws.importedSump("web1")?.sump.state).toBe("orphaned");
    ws.relinkSump(p.id, "web1", "cat-web1", "ops@web1");
    expect(store.get(p.id)?.sumps).toEqual([
      { id: "cat-web1", label: "ops@web1", state: "active", streams: [], events: [] },
    ]);
    expect(store.get(p.id)?.selectedSump).toBe("cat-web1");
  });
});

describe("TEST-000339-sJpO9KMY: after Remove Sub-Sump…, Reconnect… adds it back as an ordinary Sump", () => {
  it("TEST-000339-sJpO9KMY: a detach answers where it runs; reconnected, it joins the same project as an ordinary active Sump", async () => {
    const { ws, deps, store, p } = family(["web1"]);
    const r = await detachChild(ws, "web1", deps);
    expect(r.reconnect).toEqual({
      id: "web1",
      label: "web1 (sub-Sump)",
      remote: { target: "ops@web1", sshPort: 22, sumpPort: 8775 },
    });
    expect(store.get(p.id)?.sumps.map((s) => s.id)).toEqual(["gw"]);
    // Offered to Reconnect… on this run, in no project.
    expect(ws.importedSump("web1")).toMatchObject({
      project: { id: p.id },
      sump: { id: "web1", remote: { target: "ops@web1" } },
    });
    ws.relinkSump(p.id, "web1", "cat-web1", "ops@web1");
    expect(store.get(p.id)?.sumps).toEqual([
      expect.objectContaining({ id: "gw", state: "active" }),
      { id: "cat-web1", label: "ops@web1", state: "active", streams: [], events: [] },
    ]);
    expect(onDisk()).toMatch(/- id: cat-web1$/m);
    // Offered once only.
    expect(ws.importedSump("web1")).toBeNull();
  });

  it("TEST-000339-sJpO9KMY: not reconnected, it is gone from the app; a failed detach offers nothing", async () => {
    const ok = family(["web1"]);
    await detachChild(ok.ws, "web1", ok.deps);
    expect(ok.store.get(ok.p.id)?.sumps.map((s) => s.id)).toEqual(["gw"]);
    rmSync(dir, { recursive: true, force: true });
    const bad = family(["web1"], { detach: { web1: "refused" } });
    const r = await detachChild(bad.ws, "web1", bad.deps);
    expect(r.reconnect).toBeUndefined();
    expect(bad.ws.importedSump("web1")).toBeNull();
  });
});

describe("TEST-000341-sJpO9KMY: any Sump that does not answer is only taken out", () => {
  it("TEST-000341-sJpO9KMY: an unreachable ordinary Sump leaves its project, nothing uninstalled; refused while it answers", async () => {
    const down = family([], { reachable: false });
    const r = await deleteSump(down.ws, "gw", down.deps, { takeOut: true });
    expect(r).toEqual({ ok: true, message: "u@gw left Payments; nothing was uninstalled." });
    expect(down.log).toEqual(["abandon gw"]);
    expect(down.ids()).toEqual([]);
    rmSync(dir, { recursive: true, force: true });
    const up = family([], { reachable: true });
    expect((await deleteSump(up.ws, "gw", up.deps, { takeOut: true })).ok).toBe(false);
    expect(up.ids()).toEqual(["gw"]);
  });
});

describe("TEST-000344-sJpO9KMY: Delete Project… and a parent's delete only take unreachable Sumps out", () => {
  it("TEST-000344-sJpO9KMY: an unreachable parent is taken out and its sub-Sumps leave with the project, nothing uninstalled", async () => {
    const { ws, deps, log, store, p } = family(["web1", "web2"], { reachable: false });
    const r = await deleteProject(ws, p.id, deps, { takeOut: ["gw"] });
    expect(r.ok).toBe(true);
    expect(r.steps.map((s) => s.what)).toEqual([
      "Take u@gw out of the project (it does not answer; nothing uninstalled)",
      "Take web1 (sub-Sump) out of the project",
      "Take web2 (sub-Sump) out of the project",
      "Keep its metrics in Kept Files",
    ]);
    expect(log.some((l) => l.startsWith("uninstall"))).toBe(false);
    // Each sub-Sump's catalog entry retired once it left.
    expect(log.filter((l) => l.startsWith("retire"))).toEqual(["retire web1", "retire web2"]);
    expect(store.get(p.id)).toBeUndefined();
  });

  it("TEST-000344-sJpO9KMY: a sub-Sump that does not answer is only taken out; its parent, answering, is uninstalled", async () => {
    const { ws, deps, log, store, p } = family(["web1", "web2"], { reachable: { web1: false } });
    const r = await deleteProject(ws, p.id, deps, { children: { web1: "takeOut" } });
    expect(r.ok).toBe(true);
    expect(log.filter((l) => !l.startsWith("abandon"))).toEqual([
      "retire web1",
      "uninstall web2",
      "uninstall gw",
    ]);
    expect(r.steps.map((s) => s.what)).toEqual([
      "Take web1 (sub-Sump) out of the project (it does not answer; nothing uninstalled)",
      "Uninstall web2 (sub-Sump) through u@gw",
      "Uninstall u@gw",
      "Keep its metrics in Kept Files",
    ]);
    expect(store.get(p.id)).toBeUndefined();
    rmSync(dir, { recursive: true, force: true });
    // The same on Remove Log Sump… of the parent.
    const one = family(["web1"], { reachable: { web1: false } });
    const d = await deleteSump(one.ws, "gw", one.deps, { children: { web1: "takeOut" } });
    expect(d.ok).toBe(true);
    expect(one.log.filter((l) => !l.startsWith("abandon"))).toEqual([
      "retire web1",
      "uninstall gw",
    ]);
    expect(one.ids()).toEqual([]);
  });

  it("TEST-000344-sJpO9KMY: a Sump confirmed for taking out that answers by then is refused; nothing more runs and the project stays", async () => {
    const top = family(["web1"], { reachable: true });
    const r = await deleteProject(top.ws, top.p.id, top.deps, { takeOut: ["gw"] });
    expect(r.ok).toBe(false);
    expect(r.steps).toEqual([
      expect.objectContaining({ ok: false, message: expect.stringMatching(/u@gw answers/) }),
    ]);
    expect(top.log.filter((l) => !l.startsWith("abandon"))).toEqual([]);
    expect(top.ids()).toEqual(["gw", "web1"]);
    rmSync(dir, { recursive: true, force: true });
    const child = family(["web1", "web2"], { reachable: true });
    const c = await deleteProject(child.ws, child.p.id, child.deps, {
      children: { web1: "takeOut" },
    });
    expect(c.ok).toBe(false);
    expect(c.steps).toEqual([
      {
        what: "Take web1 (sub-Sump) out of the project (it does not answer; nothing uninstalled)",
        ok: false,
        message: "web1 (sub-Sump) answers now: delete again to uninstall it",
      },
    ]);
    expect(child.log.filter((l) => !l.startsWith("abandon"))).toEqual([]);
    expect(child.ids()).toEqual(["gw", "web1", "web2"]);
  });
});

describe("FR-000369-sJpO9KMY: Remove Log Sump…", () => {
  const leaving = (answer: Outcome) => {
    const { log, deps: d } = deps();
    return {
      log,
      deps: {
        ...d,
        leave: async (s: string): Promise<Outcome> => {
          log.push(`leave ${s}`);
          return answer;
        },
      },
    };
  };

  it("abandons the recording, asks the Sump to remove this user, then takes it out; nothing uninstalled", async () => {
    const { ws, store, p } = setup();
    const { log, deps: d } = leaving({ ok: true });
    expect(await leaveSump(ws, "s1", d)).toEqual({
      ok: true,
      message:
        "You left u@s1; your data sources on it are removed, and it left Payments. It keeps running for its other users.",
    });
    expect(log).toEqual(["abandon s1", "leave s1", "changed"]);
    expect(store.get(p.id)?.sumps).toEqual([]);
  });

  it("keeps the Sump when the Sump refuses (its last user)", async () => {
    const { ws, store, p } = setup();
    const { log, deps: d } = leaving({
      ok: false,
      message: "leave it: you are this Sump's last user: delete it instead of leaving it",
    });
    expect(await leaveSump(ws, "s1", d)).toEqual({
      ok: false,
      message:
        "Could not leave u@s1: leave it: you are this Sump's last user: delete it instead of leaving it. It stays in Payments.",
    });
    expect(log).not.toContain("changed");
    expect(store.get(p.id)?.sumps.map((s) => s.id)).toEqual(["s1"]);
  });

  it("does not leave a Sump with sub-Sumps, asking nothing of it", async () => {
    const { ws, deps: d, log, ids } = family(["web1"]);
    let asked = false;
    const r = await leaveSump(ws, "gw", {
      ...d,
      leave: async () => {
        asked = true;
        return { ok: true };
      },
    });
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(
      /^u@gw has sub-Sumps \(web1 \(sub-Sump\)\): delete them or keep them running/,
    );
    expect(asked).toBe(false);
    expect(log).toEqual([]);
    expect(ids()).toEqual(["gw", "web1"]);
  });
});
