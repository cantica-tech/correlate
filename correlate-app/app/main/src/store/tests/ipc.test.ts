/**
 * The workspace's channels (Phase 2, REQ-000064 to REQ-000066-sJpO9KMY):
 * every change answered with the view and heard by every window; a refusal
 * says why and changes nothing; files shown in the main window by their IDs
 * only; captures and cttc imports shown and joining the selected project
 * (br-ANLYS-000009-sJpO9KMY); `.correlator` files migrated once
 * (br-PROJ-000003-sJpO9KMY); tracks kept for the shown file. Phase 3
 * (REQ-000069 to REQ-000071-sJpO9KMY): Sumps asked again, disabled items
 * and missing files taken out, Sumps and projects deleted with their Sumps
 * uninstalled.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ImportResult } from "../../analysis/cttcImport.js";
import { OpenFiles } from "../../analysis/ipc.js";
import { zip } from "../../analysis/tests/zipWriter.js";
import { emptyProject, writeProject } from "../../projects/project.js";
import {
  registerStoreIpc,
  type ShowAnswer,
  STORE_CHANGED_EVENT,
  STORE_CHANNELS,
  STORE_SHOWN_EVENT,
  type StoreAnswer,
} from "../ipc.js";
import { migrate } from "../migrate.js";
import { ProjectStore } from "../store.js";
import type { Outcome } from "../uninstall.js";
import { Workspace } from "../workspace.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "store-ipc-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** A cttc archive of one container's log. */
const archive = () =>
  zip({
    "manifest.json": JSON.stringify({
      version: 3,
      segments: [
        {
          from: 1_000_000,
          to: 2_000_000,
          sources: [{ type: "log", name: "web", file: "l.jsonl" }],
        },
      ],
    }),
    "l.jsonl": JSON.stringify({ ts: 1_500_000, text: "hello" }),
  });

const MAIN = 1;
const DETACHED = 2;

function setup(
  answers: { imports?: string[]; imported?: ImportResult } = {},
  extra: Partial<Parameters<typeof registerStoreIpc>[3]> = {},
) {
  const store = new ProjectStore({ dir: path.join(dir, "data") });
  store.open();
  const workspace = new Workspace(store);
  const files = new OpenFiles();
  const sent: [string, string, unknown][] = [];
  const handlers = new Map<string, (e: object, m?: unknown) => unknown>();
  registerStoreIpc({ handle: (c, l) => void handlers.set(c, l) }, workspace, files, {
    mainWindow: () => MAIN,
    broadcast: (channel, value) => sent.push(["all", channel, value]),
    toMain: (channel, value) => sent.push(["main", channel, value]),
    size: async () => 100,
    read: async (f) => (f.endsWith("bad.recording") ? Buffer.from("no") : archive()),
    askImport: async () => answers.imports ?? [],
    importCttc: () => answers.imported ?? { imported: [], skipped: [] },
    migrate: (paths) =>
      migrate(
        store,
        paths.map((file) => ({ file, isDefault: false })),
      ),
    ...extra,
  });
  const call = <T = StoreAnswer>(channel: string, m?: unknown, window = MAIN) =>
    Promise.resolve(handlers.get(channel)?.({ sender: { id: window } }, m)) as Promise<T>;
  return { store, workspace, files, sent, call };
}
const metricFile = (project: string, name: string) => {
  const file = path.join(dir, "data", "metrics", project, name);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, archive());
  return file;
};

describe("REQ-000064-sJpO9KMY: changes, heard by every window", () => {
  it("answers each change with the view and sends it to every window", async () => {
    const { call, sent } = setup();
    const r = await call(STORE_CHANNELS.create, { name: "Payments" });
    expect(r.ok).toBe(true);
    expect(r.created).toMatch(/^prj-/);
    expect(r.view.panels.map((p) => p.name)).toEqual(["Payments"]);
    expect(sent).toEqual([["all", STORE_CHANGED_EVENT, r.view]]);
  });

  it("refuses with the reason, changing nothing and telling no window", async () => {
    const { call, sent, store } = setup();
    await call(STORE_CHANNELS.create, { name: "Payments" });
    sent.length = 0;
    const text = readFileSync(store.file, "utf8");
    for (const m of [{ name: "payments" }, { name: "" }, {}, null, "Payments"]) {
      const r = await call(STORE_CHANNELS.create, m);
      expect(r.ok).toBe(false);
      expect(r.message).toBeTruthy();
    }
    expect(await call(STORE_CHANNELS.resolve, { id: "x", choice: "both" })).toMatchObject({
      ok: false,
      message: "Keep mine or take the disk's",
    });
    expect(sent).toEqual([]);
    expect(readFileSync(store.file, "utf8")).toBe(text);
  });

  it("selects a project and its Sump, giving the Sump the window should be on", async () => {
    const { call, store } = setup();
    const { created } = await call(STORE_CHANNELS.create, { name: "A" });
    store.addSump(created as string, {
      id: "s1",
      label: "deploy@h",
      state: "active",
      streams: [],
      events: [],
    });
    const r = await call(STORE_CHANNELS.select, { id: created, sump: "s1" });
    expect(r).toMatchObject({ ok: true, sump: "s1" });
  });
});

describe("REQ-000064-sJpO9KMY: showing files by their IDs", () => {
  it("shows a tree's file in the main window, even when the detached sidebar asks", async () => {
    const { call, sent } = setup();
    const { created } = await call(STORE_CHANNELS.create, { name: "Payments" });
    const file = metricFile("Payments", "a.recording");
    sent.length = 0;
    const r = await call<ShowAnswer>(
      STORE_CHANNELS.open,
      { id: `m:${created}:a.recording` },
      DETACHED,
    );
    expect(r.ok).toBe(true);
    expect(r.open.active).toBe(file);
    expect(sent).toEqual([["main", STORE_SHOWN_EVENT, r.open]]);
  });

  it("refuses an ID that is not in the tree, reading nothing", async () => {
    const { call } = setup();
    const { created } = await call(STORE_CHANNELS.create, { name: "Payments" });
    for (const id of [`m:${created}:../../x.recording`, "o:../store.yaml", 7]) {
      const r = await call<ShowAnswer>(STORE_CHANNELS.open, { id });
      expect(r).toMatchObject({ ok: false, message: expect.stringMatching(/not in the tree/) });
    }
  });

  it("shows captures, which join the selected project, and refuses an unreadable one", async () => {
    const { call, workspace } = setup();
    await call(STORE_CHANNELS.create, { name: "Payments" });
    const outside = path.join(dir, "run.recording");
    writeFileSync(outside, archive());
    const r = await call<ShowAnswer>(STORE_CHANNELS.addPaths, [
      outside,
      path.join(dir, "bad.recording"),
      "/not/a/capture.txt",
    ]);
    expect(r.ok).toBe(true);
    expect(r.refused).toEqual([expect.stringMatching(/^Could not open .*bad\.recording/)]);
    expect(workspace.selectedProject()?.external.map((x) => x.path)).toEqual([outside]);
    expect(workspace.view().panels[0]?.dirty).toBe(true);
  });

  it("keeps the shown file's tracks in the selected project, refused with none shown", async () => {
    const { call } = setup();
    const { created } = await call(STORE_CHANNELS.create, { name: "Payments" });
    expect(await call(STORE_CHANNELS.setTrack, { container: "web", hidden: true })).toMatchObject({
      ok: false,
      message: "No file is shown.",
    });
    metricFile("Payments", "a.recording");
    await call(STORE_CHANNELS.open, { id: `m:${created}:a.recording` });
    expect(await call(STORE_CHANNELS.setTrack, { container: "web", delaySecs: "x" })).toMatchObject(
      { ok: false },
    );
    const r = await call(STORE_CHANNELS.setTrack, { container: "web", delaySecs: 2 });
    expect(r.ok).toBe(true);
    expect(await call(STORE_CHANNELS.tracks)).toMatchObject({
      kept: true,
      tracks: { web: { delaySecs: 2, hidden: false } },
    });
  });
});

describe("br-ANLYS-000009-sJpO9KMY: importing cttc's files", () => {
  it("shows the imported files, joining the selected project, and says what the import did", async () => {
    const to = path.join(dir, "trip.recording");
    writeFileSync(to, archive());
    const { call, workspace } = setup({
      imports: [path.join(dir, "trip.cttc-record")],
      imported: {
        imported: [{ from: path.join(dir, "trip.cttc-record"), to, warnings: [] }],
        skipped: [{ path: path.join(dir, "x.cttc-metric"), reason: "not a zip" }],
      },
    });
    await call(STORE_CHANNELS.create, { name: "Payments" });
    const r = await call<ShowAnswer>(STORE_CHANNELS.importCttc);
    expect(r.ok).toBe(true);
    expect(r.open.active).toBe(to);
    expect(r.message).toBe("Imported 1 cttc file; x.cttc-metric skipped: not a zip");
    expect(workspace.selectedProject()?.external.map((x) => x.path)).toEqual([to]);
  });

  it("imports nothing on a cancel, and says when nothing could be imported", async () => {
    expect(await setup().call<ShowAnswer>(STORE_CHANNELS.importCttc)).toMatchObject({
      ok: false,
      cancelled: true,
    });
    const { call } = setup({
      imports: [path.join(dir, "x.cttc-metric")],
      imported: {
        imported: [],
        skipped: [{ path: path.join(dir, "x.cttc-metric"), reason: "not a zip" }],
      },
    });
    expect(await call<ShowAnswer>(STORE_CHANNELS.importCttc)).toMatchObject({
      ok: false,
      message: "No cttc file imported; x.cttc-metric skipped: not a zip",
    });
  });
});

describe("br-PROJ-000003-sJpO9KMY: a .correlator file the OS hands the app", () => {
  it("is migrated once and its panel shown; again, only shown", async () => {
    const { call } = setup();
    const source = path.join(dir, "work.correlator");
    writeFileSync(source, writeProject(emptyProject("Work"), source));
    const text = readFileSync(source, "utf8");
    const r = await call(STORE_CHANNELS.adopt, [source, "/x.txt"]);
    expect(r.ok).toBe(true);
    expect(r.view.panels.map((p) => p.name)).toEqual(["Work"]);
    expect(r.message).toMatch(/added to the project store/);
    await call(STORE_CHANNELS.close, { id: r.view.panels[0]?.id });
    const again = await call(STORE_CHANNELS.adopt, [source]);
    expect(again.view.panels.map((p) => p.name)).toEqual(["Work"]);
    expect(again.view.projects).toHaveLength(1);
    expect(readFileSync(source, "utf8")).toBe(text);
  });
});

describe("REQ-000069 to REQ-000071-sJpO9KMY: the tree's Sump channels", () => {
  const sumpIn = (store: ProjectStore, project: string, id = "s1") => {
    store.addSump(project, {
      id,
      label: `u@${id}`,
      state: "active",
      streams: [{ id: "st1", name: "web" }],
      events: [],
    });
    store.save(project);
  };
  const uninstalled: string[] = [];
  const uninstall = (fails?: string) => ({
    stopRecording: async (): Promise<Outcome> => ({ ok: true }),
    uninstall: async (sump: string): Promise<Outcome> => {
      uninstalled.push(sump);
      return fails ? { ok: false, message: fails } : { ok: true };
    },
    changed: () => {},
  });
  beforeEach(() => {
    uninstalled.length = 0;
  });

  it("asks one Sump again on Revalidate, every Sump with none named", async () => {
    const passes: (string[] | undefined)[] = [];
    const monitor = { pass: async (only?: string[]) => void passes.push(only) };
    const { call } = setup({}, { monitor: monitor as never });
    expect((await call(STORE_CHANNELS.revalidate, { sump: "s1" })).ok).toBe(true);
    expect((await call(STORE_CHANNELS.revalidate, {})).ok).toBe(true);
    expect(passes).toEqual([["s1"], undefined]);
    expect(await call(STORE_CHANNELS.revalidate, { sump: 3 })).toMatchObject({ ok: false });
  });

  it("refuses to take out a stream the Sump still has, and anything not a stream or event", async () => {
    const { call, workspace, store } = setup();
    const p = workspace.create("Payments");
    sumpIn(store, p.id);
    const r = await call(STORE_CHANNELS.removeNamed, { sump: "s1", kind: "stream", id: "st1" });
    expect(r).toMatchObject({ ok: false });
    expect(r.message).toMatch(/Remove Data Stream/);
    expect(
      await call(STORE_CHANNELS.removeNamed, { sump: "s1", kind: "file", id: "st1" }),
    ).toMatchObject({ ok: false, message: "A stream or an event" });
    expect(store.get(p.id)?.sumps[0]?.streams).toHaveLength(1);
  });

  it("deletes a Sump, uninstalled first, and says so; refused when uninstalling is not here", async () => {
    const without = setup();
    expect(await without.call(STORE_CHANNELS.deleteSump, { sump: "s1" })).toMatchObject({
      ok: false,
      message: "uninstalling is not available here",
    });
    const { call, workspace, store, sent } = setup({}, { uninstall: uninstall() });
    const p = workspace.create("Payments");
    sumpIn(store, p.id);
    sent.length = 0;
    const r = await call(STORE_CHANNELS.deleteSump, { sump: "s1" });
    expect(r).toMatchObject({ ok: true, message: "Uninstalled u@s1; it left Payments." });
    expect(uninstalled).toEqual(["s1"]);
    expect(store.get(p.id)?.sumps).toEqual([]);
    expect(sent.at(-1)?.[1]).toBe(STORE_CHANGED_EVENT);
  });

  it("keeps a project whose Sump would not uninstall, with the steps done and failed", async () => {
    const { call, workspace, store } = setup({}, { uninstall: uninstall("host down") });
    const p = workspace.create("Payments");
    sumpIn(store, p.id);
    const r = await call(STORE_CHANNELS.remove, { id: p.id });
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(/^Payments was not deleted: /);
    expect(r.steps?.some((step) => !step.ok)).toBe(true);
    expect(store.get(p.id)?.name).toBe("Payments");
  });
});
