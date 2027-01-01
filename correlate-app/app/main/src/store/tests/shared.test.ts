/**
 * TEST-000430-sJpO9KMY (FR-000426-sJpO9KMY, REQ-000137-sJpO9KMY): the
 * project store shared by the desktop app and the VS Code extension. Each
 * keeps what it has open in a file of its own; a Sump the other app set up
 * shows as needing Reconnect… and is taken on under its own ID; every remote
 * Sump's address is kept for the other app; the second app takes the store
 * over once the first lets go; the extension's own projects come in once.
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OpenFiles } from "../../analysis/ipc.js";
import { registerStoreIpc, STORE_CHANNELS, type StoreAnswer } from "../ipc.js";
import { LOCK_FILE } from "../lock.js";
import { mergeLines, mergeOwnStore } from "../merge.js";
import { parseStore, type SumpRemote } from "../schema.js";
import { startStore } from "../start.js";
import { ProjectStore } from "../store.js";
import { deleteSump, type Outcome } from "../uninstall.js";
import { Workspace, type WorkspaceDeps } from "../workspace.js";

let dir: string;
let shared: string;
let own: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "shared-"));
  shared = path.join(dir, ".correlate");
  own = path.join(dir, ".correlate-vscode");
  mkdirSync(shared);
  mkdirSync(own);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const REMOTE: SumpRemote = { target: "ops@box", sshPort: 22, sumpPort: 8765 };
const sump = (id: string, extra: object = {}) => ({
  id,
  label: `ops@${id}`,
  state: "active" as const,
  streams: [{ id: "self", name: "self" }],
  events: [],
  ...extra,
});
/** The extension's view of the shared store: its catalog has only `known`. */
const extension = (known: string[] = [], deps: WorkspaceDeps = {}) => {
  const store = new ProjectStore({ dir: shared, sessionFile: path.join(own, "session.yaml") });
  store.open();
  return { store, ws: new Workspace(store, { known: (id) => known.includes(id), ...deps }) };
};
const onDisk = () => parseStore(readFileSync(path.join(shared, "store.yaml"), "utf8"));

describe("REQ-000137-sJpO9KMY: what is open is each app's own", () => {
  it("starts from what the other app has open, then keeps its own file, leaving the shared store's as it is", () => {
    const desktop = new ProjectStore({ dir: shared });
    desktop.open();
    const p = desktop.create("Payments");
    desktop.setSession({ panels: [p.id], tabs: [{ kind: "project", id: p.id }], active: 0 });
    const { store } = extension();
    // No file of its own yet: the desktop app's, as a start.
    expect(store.session()).toEqual({
      panels: [p.id],
      tabs: [{ kind: "project", id: p.id }],
      active: 0,
    });
    store.setSession({ panels: [p.id], tabs: [], active: 0, selected: p.id });
    expect(onDisk().session).toEqual({
      panels: [p.id],
      tabs: [{ kind: "project", id: p.id }],
      active: 0,
    });
    const again = extension().store;
    expect(again.session()).toEqual({ panels: [p.id], tabs: [], active: 0, selected: p.id });
  });

  it("keeps it while the shared store is read-only, and leaves out projects removed meanwhile", () => {
    const desktop = new ProjectStore({ dir: shared });
    desktop.open();
    const p = desktop.create("Payments");
    const store = new ProjectStore({ dir: shared, sessionFile: path.join(own, "session.yaml") });
    store.open({ readOnly: true });
    store.setSession({ panels: [p.id], tabs: [{ kind: "project", id: p.id }], active: 0 });
    expect(existsSync(path.join(own, "session.yaml"))).toBe(true);
    desktop.remove(p.id);
    store.refresh();
    expect(store.session()).toMatchObject({ panels: [], tabs: [] });
  });
});

describe("REQ-000137-sJpO9KMY: a Sump the other app set up", () => {
  it("shows as needing Reconnect…, is not asked, and stays active in the store", () => {
    const desktop = new ProjectStore({ dir: shared });
    desktop.open();
    const p = desktop.create("Payments");
    desktop.addSump(p.id, sump("cat-d", { remote: REMOTE }));
    desktop.save(p.id);
    const { ws } = extension();
    ws.load(p.id);
    const shown = ws.view().panels.find((x) => x.id === p.id)?.sumps[0];
    expect(shown).toMatchObject({
      id: "cat-d",
      state: "needs-reconnect",
      elsewhere: true,
      live: null,
      remote: REMOTE,
      streams: [{ id: "self", name: "ops@cat-d Sources" }],
    });
    expect(ws.panelSumps()).toEqual([]);
    expect(ws.importedSump("cat-d")?.sump.id).toBe("cat-d");
    expect(onDisk().projects[0]?.sumps[0]?.state).toBe("active");
  });

  it("is an ordinary Sump in the app whose catalog has it", () => {
    const { store, ws } = extension(["cat-d"]);
    const p = ws.create("Payments");
    store.addSump(p.id, sump("cat-d"));
    store.save(p.id);
    expect(ws.view().panels.find((x) => x.id === p.id)?.sumps[0]).not.toHaveProperty("elsewhere");
    expect(ws.panelSumps()).toEqual(["cat-d"]);
  });

  it("keeps every remote Sump's address for the other app, written once", () => {
    let writes = 0;
    const { store, ws } = extension(["cat-d", "local"], {
      describe: (id) => (id === "cat-d" ? REMOTE : undefined),
    });
    const p = ws.create("Payments");
    store.addSump(p.id, sump("cat-d"));
    store.addSump(p.id, sump("local"));
    store.save(p.id);
    const write = (): boolean => {
      const wrote = ws.recordRemotes();
      if (wrote) writes++;
      return wrote;
    };
    expect(write()).toBe(true);
    expect(write()).toBe(false);
    expect(writes).toBe(1);
    expect(onDisk().projects[0]?.sumps.map((s) => s.remote)).toEqual([REMOTE, undefined]);
  });

  it("only leaves the project when deleted, nothing uninstalled", async () => {
    const desktop = new ProjectStore({ dir: shared });
    desktop.open();
    const p = desktop.create("Payments");
    desktop.addSump(p.id, sump("cat-d", { remote: REMOTE }));
    desktop.save(p.id);
    const { ws } = extension();
    const log: string[] = [];
    const r = await deleteSump(ws, "cat-d", {
      abandonRecording: async (): Promise<Outcome> => ({ ok: true }),
      uninstall: async (s): Promise<Outcome> => {
        log.push(`uninstall ${s}`);
        return { ok: true };
      },
      changed: () => void log.push("changed"),
    });
    expect(r).toMatchObject({ ok: true });
    expect(r.message).toMatch(/in the other correlate app too; .* nothing was uninstalled/);
    expect(log).toEqual(["changed"]);
    expect(onDisk().projects[0]?.sumps).toEqual([]);
  });
});

describe("REQ-000137-sJpO9KMY: Reconnect… takes it on under its own ID", () => {
  const reconnecting = (known: () => string | null = () => null) => {
    const desktop = new ProjectStore({ dir: shared });
    desktop.open();
    const p = desktop.create("Payments");
    desktop.addSump(p.id, sump("cat-d", { remote: REMOTE }));
    desktop.addSump(p.id, sump("cat-other"));
    desktop.save(p.id);
    const catalog = new Set<string>(["cat-other"]);
    const { store, ws } = extension();
    const lookup = new Workspace(store, { known: (id) => catalog.has(id) });
    const calls: unknown[] = [];
    const handlers = new Map<string, (e: object, m?: unknown) => unknown>();
    registerStoreIpc({ handle: (c, l) => void handlers.set(c, l) }, lookup, new OpenFiles(), {
      mainWindow: () => 1,
      broadcast: () => {},
      toMain: () => {},
      size: async () => 0,
      read: async () => Buffer.from(""),
      askImport: async () => [],
      importCttc: () => ({ imported: [], skipped: [] }),
      migrate: () => ({ migrated: [], known: [], renamed: [], unbound: [], failed: [] }),
      reconnect: {
        known,
        local: () => null,
        remote: async (remote, options) => {
          calls.push({ remote, options });
          if (options.id) catalog.add(options.id);
          return { ok: true, id: options.id ?? "cat-new" };
        },
        label: () => "ops@box",
        keyFile: () => "PEM",
      },
    });
    const call = (m: unknown) =>
      Promise.resolve(
        handlers.get(STORE_CHANNELS.reconnectSump)?.({ sender: { id: 1 } }, m),
      ) as Promise<StoreAnswer>;
    void ws;
    return { p, calls, call, lookup };
  };

  it("records it in this app's catalog under the store's ID; the store keeps it as it is", async () => {
    const { p, calls, call, lookup } = reconnecting();
    const r = await call({ sump: "cat-d" });
    expect(r).toMatchObject({ ok: true, message: "ops@box is reconnected in Payments." });
    expect(calls).toEqual([{ remote: REMOTE, options: { name: "ops@cat-d", id: "cat-d" } }]);
    const saved = onDisk().projects.find((x) => x.id === p.id);
    expect(saved?.sumps.map((s) => [s.id, s.state])).toEqual([
      ["cat-d", "active"],
      ["cat-other", "active"],
    ]);
    expect(saved?.selectedSump).toBe("cat-d");
    expect(lookup.elsewhere(saved?.sumps[0] as never)).toBe(false);
  });

  it("refuses when this app has the Sump at that address under another entry", async () => {
    const { call, calls } = reconnecting(() => "cat-mine");
    const r = await call({ sump: "cat-d" });
    expect(r).toMatchObject({ ok: false });
    expect(r.message).toMatch(/already has the Sump at ops@box as another entry/);
    expect(calls).toEqual([]);
  });
});

describe("REQ-000137-sJpO9KMY: the store, one app at a time", () => {
  it("is read-only while the other app holds it, and taken over once it lets go", () => {
    writeFileSync(
      path.join(shared, LOCK_FILE),
      `${JSON.stringify({ pid: process.ppid, started: new Date().toISOString() })}\n`,
    );
    const told: string[] = [];
    const running = startStore({
      dataDir: shared,
      defaultProject: path.join(own, "default.correlator"),
      recent: [],
      notify: (t) => told.push(t),
    });
    expect(running.store.mode).toBe("read-only");
    expect(told.join(" ")).toMatch(/Another correlate app has the projects/);
    expect(running.retake()).toBe(false);
    rmSync(path.join(shared, LOCK_FILE));
    expect(running.retake()).toBe(true);
    expect(running.store.mode).toBe("writable");
    running.store.create("Payments");
    running.close();
    expect(existsSync(path.join(shared, LOCK_FILE))).toBe(false);
  });
});

describe("REQ-000137-sJpO9KMY: the extension's own projects come in once", () => {
  const ownStore = () => {
    const before = new ProjectStore({ dir: own });
    before.open();
    const a = before.create("Payments");
    before.addSump(a.id, sump("cat-v"));
    before.addSump(a.id, sump("cat-both"));
    before.save(a.id);
    before.create("Shop");
    mkdirSync(path.join(own, "metrics", "Payments"), { recursive: true });
    writeFileSync(path.join(own, "metrics", "Payments", "run.recording"), "rec");
    return before;
  };

  it("brings each project in under a free name with its metrics; a Sump already in a project stays there", () => {
    ownStore();
    const desktop = new ProjectStore({ dir: shared });
    desktop.open();
    const d = desktop.create("Payments");
    desktop.addSump(d.id, sump("cat-both"));
    desktop.save(d.id);
    const report = mergeOwnStore(desktop, own, new Date(2026, 11, 31));
    expect(report.merged).toEqual([
      { from: "Payments", to: "Payments (2)" },
      { from: "Shop", to: "Shop" },
    ]);
    expect(report.leftOut).toEqual(["ops@cat-both"]);
    expect(desktop.list().map((p) => [p.name, p.sumps.map((s) => s.id)])).toEqual([
      ["Payments", ["cat-both"]],
      ["Payments (2)", ["cat-v"]],
      ["Shop", []],
    ]);
    expect(
      readFileSync(path.join(shared, "metrics", "Payments (2)", "run.recording"), "utf8"),
    ).toBe("rec");
    expect(existsSync(path.join(own, "store.yaml"))).toBe(false);
    expect(readdirSync(own).some((n) => n.startsWith("store.yaml.merged-"))).toBe(true);
    expect(existsSync(path.join(own, "metrics", "Payments", "run.recording"))).toBe(true);
    expect(mergeLines(report)).toEqual([
      "The project Payments of the VS Code extension is now with the desktop app's projects, as Payments (2).",
      "The project Shop of the VS Code extension is now with the desktop app's projects.",
      "Already in a project of the desktop app, left there: ops@cat-both.",
    ]);
    // Once only.
    expect(mergeOwnStore(desktop, own).merged).toEqual([]);
  });

  it("waits while the shared store is read-only, and runs when the store starts writable", () => {
    ownStore();
    const desktop = new ProjectStore({ dir: shared });
    desktop.open({ readOnly: true });
    expect(mergeOwnStore(desktop, own)).toEqual({ merged: [], leftOut: [] });
    expect(existsSync(path.join(own, "store.yaml"))).toBe(true);
    const told: string[] = [];
    const running = startStore({
      dataDir: shared,
      mergeFrom: own,
      sessionFile: path.join(own, "session.yaml"),
      defaultProject: path.join(own, "default.correlator"),
      recent: [],
      notify: (t) => told.push(t),
    });
    expect(running.store.list().map((p) => p.name)).toEqual(["Payments", "Shop"]);
    expect(told.some((t) => /Payments of the VS Code extension/.test(t))).toBe(true);
    running.close();
  });
});

describe("REQ-000139-sJpO9KMY: a Sump the other app set up, while that app has the projects", () => {
  /** The extension on a store the desktop app holds: read-only, its catalog empty. */
  const readOnly = (sumps: object[] = [sump("cat-d")]) => {
    const desktop = new ProjectStore({ dir: shared });
    desktop.open();
    const p = desktop.create("Payments");
    for (const s of sumps) desktop.addSump(p.id, s as never);
    desktop.save(p.id);
    const catalog = new Set<string>();
    const open = () => {
      const store = new ProjectStore({ dir: shared, sessionFile: path.join(own, "session.yaml") });
      store.open({ readOnly: true });
      return new Workspace(store, { known: (id) => catalog.has(id) });
    };
    const ws = open();
    ws.load(p.id);
    const before = readFileSync(path.join(shared, "store.yaml"), "utf8");
    const unchanged = () =>
      expect(readFileSync(path.join(shared, "store.yaml"), "utf8")).toBe(before);
    const panel = (w: Workspace) => w.view().panels.find((x) => x.id === p.id);
    return { p, ws, open, catalog, desktop, panel, unchanged };
  };
  /** The store's channels over `ws`; a reconnect records the ID it is given. */
  const channels = (ws: Workspace, catalog: Set<string>) => {
    const calls: unknown[] = [];
    const handlers = new Map<string, (e: object, m?: unknown) => unknown>();
    registerStoreIpc({ handle: (c, l) => void handlers.set(c, l) }, ws, new OpenFiles(), {
      mainWindow: () => 1,
      broadcast: () => {},
      toMain: () => {},
      size: async () => 0,
      read: async () => Buffer.from(""),
      askImport: async () => [],
      importCttc: () => ({ imported: [], skipped: [] }),
      migrate: () => ({ migrated: [], known: [], renamed: [], unbound: [], failed: [] }),
      reconnect: {
        known: () => null,
        local: () => null,
        remote: async (remote, options) => {
          calls.push(remote);
          if (options.id) catalog.add(options.id);
          return { ok: true, id: options.id ?? "cat-new" };
        },
        label: () => "ops@box",
        keyFile: () => "PEM",
      },
    });
    const call = (channel: string, m: unknown) =>
      Promise.resolve(handlers.get(channel)?.({ sender: { id: 1 } }, m)) as Promise<StoreAnswer>;
    return { call, calls };
  };

  it("TEST-000434: is removed from this app only, kept so at the next start, and shown again", async () => {
    const { p, ws, open, catalog, panel, unchanged } = readOnly([
      sump("cat-d"),
      sump("cat-child", { parent: "cat-d", child: "c1", streams: [] }),
      sump("cat-e"),
    ]);
    const { call } = channels(ws, catalog);
    const r = await call(STORE_CHANNELS.hideSump, { sump: "cat-d" });
    expect(r).toMatchObject({ ok: true });
    expect(r.message).toMatch(/removed from this app only; the other correlate app keeps it/);
    // Its sub-Sump goes with it; the other Sump stays.
    expect(panel(ws)?.sumps.map((s) => s.id)).toEqual(["cat-e"]);
    expect(panel(ws)?.hiddenSumps).toEqual(["ops@cat-d"]);
    unchanged();
    const again = open();
    expect(panel(again)?.sumps.map((s) => s.id)).toEqual(["cat-e"]);
    // Opening or closing something keeps it removed.
    again.openTab(`p:${p.id}`);
    expect(panel(again)?.hiddenSumps).toEqual(["ops@cat-d"]);
    await channels(again, catalog).call(STORE_CHANNELS.showSumps, { project: p.id });
    expect(panel(again)?.sumps.map((s) => s.id)).toEqual(["cat-d", "cat-child", "cat-e"]);
    expect(panel(again)).not.toHaveProperty("hiddenSumps");
    unchanged();
  });

  it("TEST-000434: is refused for a Sump this app has, or one in no project", async () => {
    const { ws, catalog, panel } = readOnly();
    catalog.add("cat-d");
    const { call } = channels(ws, catalog);
    expect(await call(STORE_CHANNELS.hideSump, { sump: "cat-d" })).toMatchObject({
      ok: false,
      message: "ops@cat-d is connected in this app: use Remove Log Sump….",
    });
    expect(await call(STORE_CHANNELS.hideSump, { sump: "nope" })).toMatchObject({ ok: false });
    expect(panel(ws)?.sumps).toHaveLength(1);
  });

  it("TEST-000434: the desktop app keeps its own the same way, whatever the extension saves meanwhile", () => {
    const { p, ws, panel, desktop: holder } = readOnly();
    // Here the extension holds the store: the desktop app has no session file.
    const store = new ProjectStore({ dir: shared });
    store.open({ readOnly: true });
    const second = new Workspace(store, { known: () => false });
    if (!second.panels().includes(p.id)) second.load(p.id);
    second.hideSump("cat-d");
    holder.addSump(p.id, sump("cat-e"));
    holder.save(p.id);
    store.refresh();
    expect(store.hidden()).toEqual(["cat-d"]);
    store.open({ readOnly: false });
    expect(store.hidden()).toEqual(["cat-d"]);
    // The other app's list is its own: nothing is removed there.
    expect(panel(ws)?.sumps.map((s) => s.id)).toContain("cat-d");
    expect(ws.store.hidden()).toEqual([]);
  });

  it("TEST-000435: is reconnected without writing the projects, at the address given when they have none", async () => {
    const { ws, catalog, panel, unchanged } = readOnly();
    const { call, calls } = channels(ws, catalog);
    await call(STORE_CHANNELS.hideSump, { sump: "cat-d" });
    const none = await call(STORE_CHANNELS.reconnectSump, { sump: "cat-d" });
    expect(none).toMatchObject({ ok: false });
    expect(none.message).toMatch(/give its SSH target/);
    const bad = { sump: "cat-d", target: "ops@box", sumpPort: 70000 };
    expect(await call(STORE_CHANNELS.reconnectSump, bad)).toMatchObject({ ok: false });
    expect(calls).toEqual([]);
    const r = await call(STORE_CHANNELS.reconnectSump, {
      sump: "cat-d",
      target: "ops@box",
      sshPort: 2222,
      sumpPort: 8775,
    });
    expect(r).toMatchObject({ ok: true, message: "ops@box is reconnected in Payments." });
    expect(calls).toEqual([{ target: "ops@box", sshPort: 2222, sumpPort: 8775 }]);
    // Connected here now: an ordinary Sump, no longer removed.
    expect(panel(ws)?.sumps[0]).not.toHaveProperty("elsewhere");
    expect(ws.store.hidden()).toEqual([]);
    unchanged();
  });

  it("TEST-000435: a recorded Sump's port is the projects', whatever is sent", async () => {
    const { ws, catalog } = readOnly([sump("cat-d", { remote: REMOTE })]);
    const { call, calls } = channels(ws, catalog);
    await call(STORE_CHANNELS.reconnectSump, { sump: "cat-d", sumpPort: 9999 });
    expect(calls).toEqual([REMOTE]);
  });
});
