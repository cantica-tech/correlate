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
import { generateKeyPairSync } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ImportResult } from "../../analysis/cttcImport.js";
import { OpenFiles } from "../../analysis/ipc.js";
import { zip } from "../../analysis/tests/zipWriter.js";
import { emptyProject, writeProject } from "../../projects/project.js";
import { writeSealed } from "../../sealed/content.js";
import { ImportedSumps } from "../../sealed/imported.js";
import { formatProjectKey, newProjectKey } from "../../sealed/key.js";
import { Vault } from "../../vault/vault.js";
import { archiveYaml } from "../archive.js";
import { FileOps } from "../files.js";
import {
  childChoices,
  registerStoreIpc,
  type ShowAnswer,
  STORE_CHANGED_EVENT,
  STORE_CHANNELS,
  STORE_SHOWN_EVENT,
  type StoreAnswer,
  sumpIds,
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
  extra:
    | Partial<Parameters<typeof registerStoreIpc>[3]>
    | ((workspace: Workspace) => Partial<Parameters<typeof registerStoreIpc>[3]>) = {},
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
    ...(typeof extra === "function" ? extra(workspace) : extra),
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
    // Its tab opened and active (REQ-000077-sJpO9KMY), every window told; then the main window's list.
    const view = sent.find(
      ([, channel]) => channel === STORE_CHANGED_EVENT,
    )?.[2] as StoreAnswer["view"];
    expect(view.activeTab).toBe(`m:${created}:a.recording`);
    expect(sent.at(-1)).toEqual(["main", STORE_SHOWN_EVENT, r.open]);
  });

  it("refuses an ID that is not in the tree, reading nothing", async () => {
    const { call } = setup();
    const { created } = await call(STORE_CHANNELS.create, { name: "Payments" });
    for (const id of [`m:${created}:../../x.recording`, "o:../store.yaml", 7]) {
      const r = await call<ShowAnswer>(STORE_CHANNELS.open, { id });
      expect(r).toMatchObject({ ok: false, message: expect.stringMatching(/not in the tree/) });
    }
  });

  it("copies captures from outside into Kept Files and shows them, refusing an unreadable one (REQ-000073)", async () => {
    const { call, workspace } = setup();
    await call(STORE_CHANNELS.create, { name: "Payments" });
    const outside = path.join(dir, "run.recording");
    writeFileSync(outside, archive());
    writeFileSync(path.join(dir, "bad.recording"), "no");
    const r = await call<ShowAnswer>(STORE_CHANNELS.addPaths, [
      outside,
      path.join(dir, "bad.recording"),
      "/not/a/capture.txt",
    ]);
    expect(r.ok).toBe(true);
    expect(r.refused).toEqual([expect.stringMatching(/^Could not open .*bad\.recording/)]);
    expect(r.row).toBe("o:run.recording");
    expect(r.message).toBe("Copied it into Kept Files; Move to Project… gives it to Payments.");
    expect(r.open.active).toBe(path.join(dir, "data", "metrics", ".orphaned", "run.recording"));
    expect(workspace.view().orphans.map((n) => n.name)).toEqual(["run.recording"]);
    expect(workspace.selectedProject()?.external).toEqual([]);
    expect(readFileSync(outside)).toEqual(archive());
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
    expect(r.open.active).toBe(path.join(dir, "data", "metrics", ".orphaned", "trip.recording"));
    expect(r.message).toBe(
      "Imported 1 cttc file; x.cttc-metric skipped: not a zip. Copied it into Kept Files; Move to Project… gives it to Payments.",
    );
    expect(workspace.selectedProject()?.external).toEqual([]);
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

describe("TEST-000393-sJpO9KMY: Edit…'s name for a Sump, kept in its project", () => {
  it("renames the Sump the tree shows, unsaved until Save; refuses a bad name or a Sump in no project", async () => {
    const { call, workspace } = setup();
    await call(STORE_CHANNELS.create, { name: "Payments" });
    expect(workspace.adoptSump("s1", "deploy@host")).toBe(true);
    const r = await call(STORE_CHANNELS.relabelSump, { sump: "s1", label: "  edge  " });
    expect(r.ok).toBe(true);
    const panel = r.view.panels.find((p) => p.name === "Payments");
    expect(panel?.sumps.find((s) => s.id === "s1")?.label).toBe("edge");
    expect(panel?.dirty).toBe(true);
    expect(await call(STORE_CHANNELS.relabelSump, { sump: "s1", label: " " })).toMatchObject({
      ok: false,
      message: "A Sump's name is 1 to 100 characters.",
    });
    expect(await call(STORE_CHANNELS.relabelSump, { sump: "nope", label: "x" })).toMatchObject({
      ok: false,
      message: "That Sump is not in a project.",
    });
  });
});

describe("TEST-000388-sJpO9KMY: Import Metrics File… into the folder it was chosen on", () => {
  const withOps = (answers: { imports?: string[] } = {}) =>
    setup(answers, (workspace) => ({
      fileOps: new FileOps(workspace, { trash: async () => {} }),
    }));

  it("copies into a project's Metrics, saying where, and selects the copy there", async () => {
    const outside = path.join(dir, "run.recording");
    writeFileSync(outside, archive());
    const { call } = withOps({ imports: [outside] });
    const { created } = await call(STORE_CHANNELS.create, { name: "Payments" });
    const r = await call<ShowAnswer>(STORE_CHANNELS.importCttc, `p:${created}/metrics`);
    expect(r.ok).toBe(true);
    expect(r.row).toBe(`m:${created}:run.recording`);
    expect(r.message).toBe("Copied it into Payments's Metrics.");
    expect(readFileSync(path.join(dir, "data", "metrics", "Payments", "run.recording"))).toEqual(
      readFileSync(outside),
    );
  });

  it("copies into a project's folder, and into Kept Files as before", async () => {
    const outside = path.join(dir, "run.recording");
    writeFileSync(outside, archive());
    const { call } = withOps({ imports: [outside] });
    const { created } = await call(STORE_CHANNELS.create, { name: "Payments" });
    const folder = await call<StoreAnswer & { row?: string }>(STORE_CHANNELS.newFolder, {
      row: `p:${created}/metrics`,
      name: "old",
    });
    expect(folder.ok).toBe(true);
    const r = await call<ShowAnswer>(STORE_CHANNELS.importCttc, `f:${created}:old`);
    expect(r.row).toBe(`m:${created}:old/run.recording`);
    expect(r.message).toBe("Copied it into Payments's old.");
    const o = await call<ShowAnswer>(STORE_CHANNELS.importCttc, "orphans");
    expect(o.row).toBe("o:run.recording");
    expect(o.message).toBe("Copied it into Kept Files; Move to Project… gives it to Payments.");
  });

  it("refuses a folder no longer in the tree, copying nothing", async () => {
    const outside = path.join(dir, "run.recording");
    writeFileSync(outside, archive());
    const { call } = withOps({ imports: [outside] });
    await call(STORE_CHANNELS.create, { name: "Payments" });
    const r = await call<ShowAnswer>(STORE_CHANNELS.importCttc, "f:prj-gone:x");
    expect(r).toMatchObject({
      ok: false,
      message: expect.stringMatching(/not in the tree any more/),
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
    abandonRecording: async (): Promise<Outcome> => ({ ok: true }),
    uninstall: async (sump: string): Promise<Outcome> => {
      uninstalled.push(sump);
      return fails ? { ok: false, message: fails } : { ok: true };
    },
    changed: () => {},
  });
  beforeEach(() => {
    uninstalled.length = 0;
  });

  it("asks one Sump again on Check Again, every Sump with none named", async () => {
    const passes: (string[] | undefined)[] = [];
    const monitor = { pass: async (only?: string[]) => void passes.push(only) };
    const { call } = setup({}, { monitor: monitor as never });
    expect((await call(STORE_CHANNELS.revalidate, { sump: "s1" })).ok).toBe(true);
    expect((await call(STORE_CHANNELS.revalidate, {})).ok).toBe(true);
    expect(passes).toEqual([["s1"], undefined]);
    expect(await call(STORE_CHANNELS.revalidate, { sump: 3 })).toMatchObject({ ok: false });
  });

  it("TEST-000368-sJpO9KMY: Check Again asks who answers first; Use This Sump keeps it and asks again", async () => {
    const steps: string[] = [];
    const monitor = { pass: async (only?: string[]) => void steps.push(`pass ${only}`) };
    let accepts: { ok: true } | { ok: false; message: string } = { ok: true };
    const identity = {
      recheck: async (id: string) => void steps.push(`recheck ${id}`),
      accept: (id: string) => {
        steps.push(`accept ${id}`);
        return accepts;
      },
    };
    const { call } = setup({}, { monitor: monitor as never, identity });
    expect((await call(STORE_CHANNELS.revalidate, { sump: "s1" })).ok).toBe(true);
    expect((await call(STORE_CHANNELS.acceptSump, { sump: "s1" })).ok).toBe(true);
    expect(steps).toEqual(["recheck s1", "pass s1", "accept s1", "pass s1"]);
    accepts = { ok: false, message: "nothing to accept" };
    expect(await call(STORE_CHANNELS.acceptSump, { sump: "s1" })).toMatchObject({
      ok: false,
      message: "nothing to accept",
    });
    expect(await call(STORE_CHANNELS.acceptSump, {})).toMatchObject({ ok: false });
  });

  it("refuses to take out a stream the Sump still has, and anything not a stream or event", async () => {
    const { call, workspace, store } = setup();
    const p = workspace.create("Payments");
    sumpIn(store, p.id);
    const r = await call(STORE_CHANNELS.removeNamed, { sump: "s1", kind: "stream", id: "st1" });
    expect(r).toMatchObject({ ok: false });
    expect(r.message).toMatch(/Remove Data Source/);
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

  it("moves a deleted project's open views to its orphan folder (REQ-000076-sJpO9KMY)", async () => {
    const moved: [string, string][] = [];
    const { call, workspace, store } = setup(
      {},
      { uninstall: uninstall(), moved: (from, to) => void moved.push([from, to]) },
    );
    const p = workspace.create("Payments");
    const r = await call(STORE_CHANNELS.remove, { id: p.id });
    expect(r.ok).toBe(true);
    expect(moved).toEqual([[store.metrics.projectDir("Payments"), r.orphan]]);
  });
});

describe("REQ-000073-sJpO9KMY: the file explorer's channels", () => {
  const explorer = () => {
    const trashed: string[] = [];
    const t = setup({}, (workspace) => ({
      fileOps: new FileOps(workspace, {
        trash: async (f) => {
          trashed.push(f);
          rmSync(f, { recursive: true });
        },
      }),
    }));
    return { ...t, trashed };
  };

  it("answers the new row of a folder made, a rename and a duplicate, refusing a bad name", async () => {
    const { call, workspace } = explorer();
    const p = workspace.create("Payments");
    const made = await call(STORE_CHANNELS.newFolder, {
      row: `p:${p.id}/metrics`,
      name: "incidents",
    });
    expect(made).toMatchObject({ ok: true, row: `f:${p.id}:incidents` });
    expect(made.view.panels[0]?.metrics.map((n) => n.name)).toEqual(["incidents"]);
    expect(
      await call(STORE_CHANNELS.newFolder, { row: `p:${p.id}/metrics`, name: "a/b" }),
    ).toMatchObject({ ok: false, message: expect.stringMatching(/none of/) });
    expect(
      await call(STORE_CHANNELS.renameEntry, { row: `f:${p.id}:incidents`, name: "outages" }),
    ).toMatchObject({ ok: true, row: `f:${p.id}:outages` });
    expect(await call(STORE_CHANNELS.duplicate, { row: `f:${p.id}:outages` })).toMatchObject({
      ok: true,
      row: `f:${p.id}:outages (2)`,
    });
  });

  it("answers the names taken and moves nothing, then keeps both", async () => {
    const { call, workspace } = explorer();
    const p = workspace.create("Payments");
    const file = metricFile("Payments", "run.recording");
    await call(STORE_CHANNELS.newFolder, { row: `p:${p.id}/metrics`, name: "incidents" });
    writeFileSync(path.join(path.dirname(file), "incidents", "run.recording"), "other");
    const rows = [`m:${p.id}:run.recording`];
    expect(
      await call(STORE_CHANNELS.moveEntries, { rows, target: `f:${p.id}:incidents` }),
    ).toMatchObject({ ok: false, taken: ["run.recording"] });
    expect(
      await call(STORE_CHANNELS.moveEntries, {
        rows,
        target: `f:${p.id}:incidents`,
        keepBoth: true,
      }),
    ).toMatchObject({ ok: true, row: `f:${p.id}:incidents/run (2).recording`.replace("f:", "m:") });
    expect(await call(STORE_CHANNELS.moveEntries, { rows: [], target: "orphans" })).toMatchObject({
      ok: false,
    });
  });

  it("describes, lists folders, and sends to the trash", async () => {
    const { call, workspace, trashed } = explorer();
    const p = workspace.create("Payments");
    const file = metricFile("Payments", "run.recording");
    expect(await call(STORE_CHANNELS.describe, { row: `m:${p.id}:run.recording` })).toEqual({
      ok: true,
      name: "run.recording",
      folder: false,
      open: false,
    });
    expect(await call(STORE_CHANNELS.folders, { row: `m:${p.id}:run.recording` })).toEqual({
      ok: true,
      folders: [{ row: `p:${p.id}/metrics`, path: "" }],
    });
    expect((await call(STORE_CHANNELS.trash, { row: `m:${p.id}:run.recording` })).ok).toBe(true);
    expect(trashed).toEqual([file]);
    expect((await call(STORE_CHANNELS.trash, { row: `m:${p.id}:run.recording` })).ok).toBe(false);
  });
});

describe("TEST-000397-sJpO9KMY: store:reveal shows a metric file or folder on disk", () => {
  it("reveals a file and a Metrics folder, and says a file gone from disk", async () => {
    const shown: string[] = [];
    const { call, workspace } = setup({}, (ws) => ({
      fileOps: new FileOps(ws, { trash: async () => {} }),
      reveal: (file: string) => shown.push(file),
    }));
    const p = workspace.create("Payments");
    const file = metricFile("Payments", "run.recording");
    expect(await call(STORE_CHANNELS.reveal, { row: `m:${p.id}:run.recording` })).toEqual({
      ok: true,
    });
    expect(await call(STORE_CHANNELS.reveal, { row: `p:${p.id}/metrics` })).toEqual({ ok: true });
    expect(shown).toEqual([file, path.dirname(file)]);
    rmSync(file);
    expect(await call(STORE_CHANNELS.reveal, { row: `m:${p.id}:run.recording` })).toEqual({
      ok: false,
      message: "run.recording is not on disk any more.",
    });
    expect(shown).toHaveLength(2);
  });
});

describe("REQ-000074-sJpO9KMY: the archive channels", () => {
  it("asks before exporting without missing files, exports, then imports under a free name", async () => {
    const target = path.join(dir, "out.zip");
    let asked = "";
    const { call, workspace, store } = setup(
      {},
      {
        askExportPath: async (_e, suggested) => {
          asked = suggested;
          return target;
        },
        askImportArchive: async () => target,
      },
    );
    const p = workspace.create("Payments");
    metricFile("Payments", "run.recording");
    store.update(p.id, (x) => ({
      ...x,
      metrics: [{ id: "met-1", path: "gone.recording", tracks: {} }],
    }));
    const first = await call(STORE_CHANNELS.exportProject, { id: p.id });
    expect(first).toMatchObject({ ok: false, missing: ["gone.recording"] });
    const done = await call(STORE_CHANNELS.exportProject, { id: p.id, goOn: true });
    expect(done.message).toBe(
      "Exported Payments to out.zip, unsaved changes included; 1 missing file(s) listed in it.",
    );
    expect(asked).toBe("Payments.zip");
    const taken = await call(STORE_CHANNELS.importProject, {});
    expect(taken).toMatchObject({
      ok: false,
      needsName: { file: target, name: "Payments", suggested: "Payments (2)" },
    });
    const imported = await call(STORE_CHANNELS.importProject, {
      file: target,
      name: "Payments (2)",
    });
    expect(imported.ok).toBe(true);
    expect(imported.message).toBe(
      "Imported Payments (2). 1 file(s) were missing when it was exported.",
    );
    expect(imported.view.panels.map((x) => x.name)).toEqual(["Payments", "Payments (2)"]);
    expect(imported.view.selected).toBe(imported.imported);
  });

  it("answers a cancel and a refused archive without changing anything", async () => {
    const bad = path.join(dir, "bad.zip");
    writeFileSync(bad, "nope");
    const { call } = setup({}, { askImportArchive: async () => null });
    expect(await call(STORE_CHANNELS.importProject, {})).toMatchObject({
      ok: false,
      cancelled: true,
    });
    expect(await call(STORE_CHANNELS.importProject, { file: bad })).toMatchObject({
      ok: false,
      message: "The archive was not imported: it is not a zip file",
    });
  });
});

describe("REQ-000077, REQ-000080-sJpO9KMY: the tabs' channels", () => {
  it("opens, activates and closes tabs, every window told; the detached sidebar brings the main window forward", async () => {
    let focused = 0;
    const { call, sent, files } = setup({}, { focusMain: () => void focused++ });
    const { created } = await call(STORE_CHANNELS.create, { name: "Payments" });
    const file = metricFile("Payments", "a.recording");
    const shown = await call<ShowAnswer>(STORE_CHANNELS.open, { id: `m:${created}:a.recording` });
    expect(shown.open.active).toBe(file);
    expect(focused).toBe(0);
    sent.length = 0;
    const opened = await call(STORE_CHANNELS.openTab, { row: `p:${created}` }, DETACHED);
    expect(opened).toMatchObject({ ok: true, row: `p:${created}` });
    expect(opened.view.activeTab).toBe(`p:${created}`);
    expect(focused).toBe(1);
    expect(sent[0]?.[1]).toBe(STORE_CHANGED_EVENT);
    const back = await call(STORE_CHANNELS.activateTab, { key: `m:${created}:a.recording` });
    expect(back.view.activeTab).toBe(`m:${created}:a.recording`);
    // Closing a file's tab lets its data go.
    const closed = await call(STORE_CHANNELS.closeTab, { key: `m:${created}:a.recording` });
    expect(closed.view.tabs?.map((t) => t.key)).toEqual([`p:${created}`]);
    expect(files.has(MAIN, file)).toBe(false);
    expect(await call(STORE_CHANNELS.activateTab, { key: "p:nope" })).toMatchObject({ ok: false });
    expect(await call(STORE_CHANNELS.openTab, { row: "s:x:y" })).toMatchObject({ ok: false });
  });

  it("shows a file for its tab without reopening a tab closed meanwhile", async () => {
    const { call, files } = setup();
    const { created } = await call(STORE_CHANNELS.create, { name: "Payments" });
    const file = metricFile("Payments", "a.recording");
    const row = `m:${created}:a.recording`;
    await call(STORE_CHANNELS.openTab, { row });
    await call(STORE_CHANNELS.closeTab, { key: row });
    const shown = await call<ShowAnswer>(STORE_CHANNELS.open, { id: row, tab: false });
    expect(shown.open.active).toBe(file);
    expect(files.has(MAIN, file)).toBe(true);
    const view = (await call(STORE_CHANNELS.get)) as unknown as StoreAnswer["view"];
    expect(view.tabs?.map((t) => t.key)).toEqual([`p:${created}`]);
  });
});

describe("REQ-000086-sJpO9KMY: store:adoptSump", () => {
  it("adds the main window's Sump to the shown project, or says why not", async () => {
    let windowSump: string | null = "s9";
    const store = new ProjectStore({ dir: path.join(dir, "data") });
    store.open();
    const workspace = new Workspace(store, { windowSump: () => windowSump });
    const handlers = new Map<string, (e: object, m?: unknown) => unknown>();
    registerStoreIpc({ handle: (c, l) => void handlers.set(c, l) }, workspace, new OpenFiles(), {
      mainWindow: () => MAIN,
      broadcast: () => {},
      toMain: () => {},
    });
    const call = () =>
      Promise.resolve(
        handlers.get(STORE_CHANNELS.adoptSump)?.({ sender: { id: MAIN } }),
      ) as Promise<StoreAnswer>;
    expect(await call()).toMatchObject({
      ok: false,
      message: expect.stringMatching(/project's tab/),
    });
    workspace.create("Payments");
    expect(await call()).toMatchObject({ ok: true, message: "s9 joined Payments; Save keeps it." });
    windowSump = null;
    expect(await call()).toMatchObject({ ok: false, message: "There is no Sump in this window." });
  });
});

describe("REQ-000087-sJpO9KMY: store:reconnectSump", () => {
  const REMOTE = { target: "ops@box", sshPort: 22, sumpPort: 8765 };
  const reconnectSetup = (
    over: Partial<NonNullable<Parameters<typeof registerStoreIpc>[3]["reconnect"]>> = {},
  ) => {
    const calls: unknown[] = [];
    const t = setup(
      {},
      {
        reconnect: {
          known: () => null,
          local: () => null,
          remote: async (remote, options) => {
            calls.push({ remote, options });
            return { ok: true, id: "cat-1" };
          },
          label: (id) => (id === "cat-1" ? "ops@box" : undefined),
          keyFile: () => "PEM",
          ...over,
        },
      },
    );
    const p = t.workspace.create("Payments");
    t.store.addSump(p.id, {
      id: "imp-1",
      label: "ops@box",
      state: "needs-reconnect",
      remote: REMOTE,
      streams: [],
      events: [],
    });
    t.store.save(p.id);
    return { ...t, p, calls };
  };

  it("reconnects over SSH with the dialog's target and key file; the entry becomes the catalog's, active and selected, at once", async () => {
    const { call, store, p, calls } = reconnectSetup();
    const r = await call(STORE_CHANNELS.reconnectSump, {
      sump: "imp-1",
      target: "me@box",
      sshPort: 2222,
      keyFile: "/k",
    });
    expect(r).toMatchObject({ ok: true, message: "ops@box is reconnected in Payments." });
    expect(calls).toEqual([
      {
        remote: { target: "me@box", sshPort: 2222, sumpPort: 8765 },
        options: { name: "ops@box", keyPem: "PEM" },
      },
    ]);
    const saved = new ProjectStore({ dir: path.join(dir, "data") });
    saved.open({ readOnly: true });
    expect(saved.get(p.id)).toMatchObject({
      selectedSump: "cat-1",
      sumps: [{ id: "cat-1", label: "ops@box", state: "active" }],
    });
    expect(saved.get(p.id)?.sumps[0]?.remote).toBeUndefined();
    expect(store.isDirty(p.id)).toBe(false);
  });

  it("says why and changes nothing when the reconnect fails", async () => {
    const { call, store, p } = reconnectSetup({
      remote: async () => ({
        ok: false,
        step: "find the Sump",
        message: "no Sump runs on ops@box",
      }),
    });
    const r = await call(STORE_CHANNELS.reconnectSump, { sump: "imp-1" });
    expect(r).toMatchObject({
      ok: false,
      message: "Could not find the Sump: no Sump runs on ops@box",
    });
    expect(store.get(p.id)?.sumps[0]).toMatchObject({ id: "imp-1", state: "needs-reconnect" });
  });

  it("links a Sump this machine knows without SSH, and refuses one another project holds", async () => {
    const { call, store, workspace, p, calls } = reconnectSetup({ known: () => "cat-1" });
    const other = workspace.create("Billing");
    store.addSump(other.id, {
      id: "cat-1",
      label: "ops@box",
      state: "active",
      streams: [],
      events: [],
    });
    store.save(other.id);
    const refused = await call(STORE_CHANNELS.reconnectSump, { sump: "imp-1" });
    expect(refused).toMatchObject({
      ok: false,
      message: "That Sump is already in the project Billing.",
    });
    store.commitSump(other.id, "cat-1", () => null);
    expect(await call(STORE_CHANNELS.reconnectSump, { sump: "imp-1" })).toMatchObject({ ok: true });
    expect(calls).toEqual([]);
    expect(store.get(p.id)?.sumps.map((s) => s.id)).toEqual(["cat-1"]);
  });

  it("links an imported local Sump to this machine's local Sump, or says there is none", async () => {
    const { call, store, p } = reconnectSetup();
    store.addSump(p.id, {
      id: "imp-2",
      label: "local",
      state: "needs-reconnect",
      streams: [],
      events: [],
    });
    const none = await call(STORE_CHANNELS.reconnectSump, { sump: "imp-2" });
    expect(none).toMatchObject({
      ok: false,
      message: expect.stringMatching(/no local Sump: Add Log Sump/),
    });
    expect(await call(STORE_CHANNELS.reconnectSump, { sump: "nope" })).toMatchObject({
      ok: false,
      message: "That Sump does not need reconnecting.",
    });
  });
});

describe("TEST-000340-sJpO9KMY: what becomes of each sub-Sump, as the renderer sends it", () => {
  it("TEST-000340-sJpO9KMY: takes uninstall or detach per sub-Sump, and refuses anything else", () => {
    expect(childChoices(undefined)).toEqual({});
    expect(childChoices({ web1: "uninstall", web2: "detach" })).toEqual({
      web1: "uninstall",
      web2: "detach",
    });
    expect(() => childChoices({ web1: "keep" })).toThrow(/uninstalled, kept running/);
    // TEST-000344-sJpO9KMY: one that does not answer is only taken out.
    expect(childChoices({ web1: "takeOut" })).toEqual({ web1: "takeOut" });
    expect(sumpIds(undefined)).toEqual([]);
    expect(sumpIds(["s1"])).toEqual(["s1"]);
    expect(() => sumpIds("s1")).toThrow(/not understood/);
    expect(() => childChoices(["web1"])).toThrow(/not understood/);
  });
});

describe("TEST-000341-sJpO9KMY: an orphan's child catalog entry is not left behind", () => {
  /** A project holding the orphan `web1`; `retired` records the child entries retired. */
  function orphanSetup() {
    const retired: string[] = [];
    const uninstall = {
      abandonRecording: async (): Promise<Outcome> => ({ ok: true }),
      uninstall: async (): Promise<Outcome> => ({ ok: true }),
      changed: () => {},
      retireChild: (id: string) => void retired.push(id),
    };
    const t = setup(
      {},
      {
        uninstall,
        reconnect: {
          known: () => null,
          local: () => null,
          remote: async () => ({ ok: true, id: "cat-web1" }),
          label: () => "ops@web1",
          keyFile: () => "PEM",
        },
      },
    );
    const p = t.workspace.create("Payments");
    t.store.addSump(p.id, {
      id: "web1",
      label: "web1 (sub-Sump)",
      state: "orphaned",
      remote: { target: "ops@web1", sshPort: 22, sumpPort: 8775 },
      streams: [],
      events: [],
    });
    t.store.save(p.id);
    return { ...t, p, retired };
  }

  it("TEST-000341-sJpO9KMY: FR-000341: an orphan reconnected as an ordinary Sump retires its old child entry", async () => {
    const { call, store, p, retired } = orphanSetup();
    const r = await call(STORE_CHANNELS.reconnectSump, { sump: "web1" });
    expect(r).toMatchObject({ ok: true });
    expect(store.get(p.id)?.sumps.map((s) => [s.id, s.state])).toEqual([["cat-web1", "active"]]);
    expect(retired).toEqual(["web1"]);
  });

  it("TEST-000341-sJpO9KMY: FR-000341: an orphan removed from its project retires its child entry", async () => {
    const { call, store, p, retired } = orphanSetup();
    const r = await call(STORE_CHANNELS.deleteSump, { sump: "web1" });
    expect(r).toMatchObject({ ok: true });
    expect(store.get(p.id)?.sumps).toEqual([]);
    expect(retired).toEqual(["web1"]);
  });

  it("TEST-000341-sJpO9KMY: FR-000341: an imported Sump reconnected retires nothing", async () => {
    const { call, store, p, retired } = orphanSetup();
    store.addSump(p.id, {
      id: "imp-1",
      label: "ops@box",
      state: "needs-reconnect",
      remote: { target: "ops@box", sshPort: 22, sumpPort: 8765 },
      streams: [],
      events: [],
    });
    store.save(p.id);
    expect(await call(STORE_CHANNELS.reconnectSump, { sump: "imp-1" })).toMatchObject({ ok: true });
    expect(retired).toEqual([]);
  });
});

describe("TEST-000459, TEST-000460, TEST-000461-sJpO9KMY: the encrypted project file's channels", () => {
  const REMOTE = { target: "ops@box", sshPort: 22, sumpPort: 8765 };
  const PEM = generateKeyPairSync("ed25519").privateKey.export({
    type: "pkcs8",
    format: "pem",
  }) as string;
  const HOST_KEY = "SHA256:abc";

  /** The channels over a real file and vault; the hosts and Sumps answered here. */
  const sealedSetup = (reached = true) => {
    const target = path.join(dir, "out.correlate-project");
    const vault = new Vault(path.join(dir, "vault"), undefined, {
      scrypt: { N: 2 ** 10, r: 8, p: 1 },
      logger: { info: () => {}, warn: () => {} },
    });
    vault.create("a passphrase", "a passphrase");
    const imported = new ImportedSumps(path.join(dir, "data"), vault);
    const asked: string[] = [];
    const remotes: unknown[] = [];
    const applied: unknown[] = [];
    const t = setup(
      {},
      {
        askExportPath: async (_e, suggested) => {
          asked.push(suggested);
          return target;
        },
        describeSump: () => REMOTE,
        reconnect: {
          known: () => null,
          local: () => null,
          remote: async (remote, options) => {
            remotes.push({ remote, options });
            return { ok: true, id: "cat-1" };
          },
          label: () => "ops@box",
          keyFile: () => "FILE",
        },
        sealed: {
          survey: async (sumps) =>
            sumps.map((sump) => ({
              sump,
              private: true,
              ...(reached ? {} : { unreached: "no answer" }),
            })),
          write: async (plan, surveyed, file) => {
            const key = newProjectKey();
            await writeSealed(file, key, {
              yaml: archiveYaml(plan, () => REMOTE, new Date()),
              sumps: surveyed.map(() => ({
                hostKey: HOST_KEY,
                private: true,
                sshKey: PEM,
                sources: { self: null, streams: [] },
                events: [{ name: "slow", stream: "self" }],
              })),
              files: plan.files,
              appVersion: "1",
              at: new Date(),
            });
            return { key: formatProjectKey(key), notes: ["a note"] };
          },
          imported,
          apply: async (...given) => {
            applied.push(given);
            return { applied: [], failed: ["event slow: refused"] };
          },
          keys: async () => [],
          revoke: async () => {
            throw new Error("no answer");
          },
        },
      },
    );
    const p = t.workspace.create("Payments");
    t.store.addSump(p.id, {
      id: "s1",
      label: "ops@box",
      state: "active",
      streams: [],
      events: [],
    });
    metricFile("Payments", "run.recording");
    return { ...t, p, target, asked, remotes, applied, imported };
  };

  it("names a host not reached before asking where to write, then goes on without it", async () => {
    const { call, p, asked } = sealedSetup(false);
    const first = await call(STORE_CHANNELS.exportSealed, { id: p.id });
    expect(first).toMatchObject({
      ok: false,
      unreached: [{ id: "s1", label: "ops@box", reason: "no answer" }],
    });
    expect(asked).toEqual([]);
    const done = await call(STORE_CHANNELS.exportSealed, { id: p.id, without: ["s1"] });
    expect(done).toMatchObject({ ok: true, sealed: { file: "out.correlate-project" } });
    expect(asked).toEqual(["Payments.correlate-project"]);
    // What the status bar keeps never has the key.
    expect(done.message).not.toContain(done.sealed?.key);
  });

  it("asks for the key, says a wrong one, imports under a free name, then connects with what came", async () => {
    const { call, p, target, remotes, applied, imported, store } = sealedSetup();
    const done = await call(STORE_CHANNELS.exportSealed, { id: p.id });
    const key = done.sealed?.key as string;
    expect(await call(STORE_CHANNELS.importProject, { file: target })).toMatchObject({
      ok: false,
      needsKey: { file: target },
    });
    const other = formatProjectKey(newProjectKey());
    expect(await call(STORE_CHANNELS.importProject, { file: target, key: other })).toMatchObject({
      needsKey: { reason: "That key does not open this file." },
    });
    expect(
      await call(STORE_CHANNELS.importProject, { file: target, key: key.slice(0, -2) }),
    ).toMatchObject({ needsKey: { reason: expect.stringMatching(/not complete/) } });
    expect(await call(STORE_CHANNELS.importProject, { file: target, key })).toMatchObject({
      needsName: { suggested: "Payments (2)" },
    });
    const answer = await call(STORE_CHANNELS.importProject, {
      file: target,
      key,
      name: "Payments (2)",
    });
    const project = store.get(answer.imported as string);
    // Metrics were not chosen, so none came.
    expect(project?.metrics).toEqual([]);
    const id = project?.sumps[0]?.id as string;
    expect(imported.key(id)).toBe(PEM);

    const keyless = await call(STORE_CHANNELS.reconnectSump, { sump: id, imported: true });
    expect(keyless).toMatchObject({ ok: false, message: expect.stringMatching(/access key/) });
    const connected = await call(STORE_CHANNELS.reconnectSump, {
      sump: id,
      imported: true,
      accessKey: " ak ",
      apiKeys: { "https://logs": "k", bad: 3 },
    });
    expect(connected).toMatchObject({
      ok: true,
      message: "ops@box is reconnected in Payments (2). Not set up: event slow: refused.",
    });
    expect(remotes).toEqual([
      {
        remote: REMOTE,
        options: { name: "ops@box", keyPem: PEM, hostKey: HOST_KEY, accessKey: "ak" },
      },
    ]);
    expect(applied).toEqual([
      [
        "cat-1",
        { sources: { self: null, streams: [] }, events: [{ name: "slow", stream: "self" }] },
        { "https://logs": "k" },
      ],
    ]);
    // Connected: nothing waits any more.
    expect(imported.key(id)).toBeUndefined();
  });

  it("includes the metric files when chosen, and says why a key was not revoked", async () => {
    const { call, p, target } = sealedSetup();
    const done = await call(STORE_CHANNELS.exportSealed, { id: p.id, metrics: true });
    const answer = await call(STORE_CHANNELS.importProject, {
      file: target,
      key: done.sealed?.key,
      name: "Other",
    });
    expect(answer.ok).toBe(true);
    expect(
      readFileSync(path.join(dir, "data", "metrics", "Other", "run.recording")).length,
    ).toBeGreaterThan(0);
    expect(await call(STORE_CHANNELS.exportedKeys, { sump: "s1" })).toEqual({ ok: true, keys: [] });
    expect(await call(STORE_CHANNELS.revokeKey, { sump: "s1", key: "x" })).toEqual({
      ok: false,
      message: "no answer",
    });
  });
});
