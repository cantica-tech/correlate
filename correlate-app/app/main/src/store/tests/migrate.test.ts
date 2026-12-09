/**
 * br-PROJ-000003-sJpO9KMY: migration never changes the original files, runs
 * once per content, and follows a source that changed (FEAT-000067-sJpO9KMY's
 * decisions); br-PROJ-000004 for a bound Sump.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_PROJECT_NAME, migrate, reportLines } from "../migrate.js";
import type { StoreProject } from "../schema.js";
import { ProjectStore } from "../store.js";

let dir: string;
let data: string;
const open = () => {
  const store = new ProjectStore({ dir: data });
  store.open();
  return store;
};

/** A `.correlator` project's text. */
function correlator(name: string, extra: Record<string, unknown> = {}): string {
  return `${JSON.stringify({ version: 1, name, folders: [], items: [], sump: null, tracks: {}, ...extra }, null, 2)}\n`;
}

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "migrate-"));
  data = path.join(dir, ".correlate");
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("br-PROJ-000003-sJpO9KMY: migrating .correlator projects", () => {
  it("brings in a project's files as external references in real folders, the originals byte for byte unchanged", () => {
    const run = path.join(dir, "runs", "run.recording");
    const proj = path.join(dir, "work.correlator");
    mkdirSync(path.dirname(run), { recursive: true });
    writeFileSync(run, "recording");
    const text = correlator("Work", {
      folders: [
        { id: "d1", name: "incidents", parent: null },
        { id: "d2", name: "a/b", parent: "d1" },
      ],
      items: [{ id: "f1", path: "runs/run.recording", folder: "d2" }],
      tracks: { f1: { api: { delaySecs: 3, hidden: true } } },
    });
    writeFileSync(proj, text);
    const before = { proj: statSync(proj).mtimeMs, run: statSync(run).mtimeMs };
    const store = open();
    const report = migrate(store, [{ file: proj, isDefault: false }]);
    expect(report.migrated).toMatchObject([{ source: proj, name: "Work" }]);
    const [p] = store.list() as [StoreProject];
    expect(p.external).toEqual([
      {
        id: expect.stringMatching(/^ext-/),
        path: run,
        folder: "incidents/a_b",
        tracks: { api: { delaySecs: 3, hidden: true } },
      },
    ]);
    expect(statSync(path.join(data, "metrics", "Work", "incidents", "a_b")).isDirectory()).toBe(
      true,
    );
    expect(readFileSync(proj, "utf8")).toBe(text);
    expect(readFileSync(run, "utf8")).toBe("recording");
    expect(statSync(proj).mtimeMs).toBe(before.proj);
    expect(statSync(run).mtimeMs).toBe(before.run);
  });

  it("migrates the default project as Default project, only when it holds anything", () => {
    const def = path.join(data, "default.correlator");
    mkdirSync(data, { recursive: true });
    writeFileSync(def, correlator("Default"));
    const store = open();
    expect(migrate(store, [{ file: def, isDefault: true }]).migrated).toEqual([]);
    writeFileSync(def, correlator("Default", { folders: [{ id: "d1", name: "x", parent: null }] }));
    expect(migrate(store, [{ file: def, isDefault: true }]).migrated[0]?.name).toBe(
      DEFAULT_PROJECT_NAME,
    );
  });

  it("runs once: a second run with the same files changes nothing", () => {
    const proj = path.join(dir, "work.correlator");
    writeFileSync(proj, correlator("Work"));
    const store = open();
    migrate(store, [{ file: proj, isDefault: false }]);
    const text = readFileSync(path.join(data, "store.yaml"), "utf8");
    const again = migrate(open(), [{ file: proj, isDefault: false }]);
    expect(again).toMatchObject({ migrated: [], renamed: [], unbound: [], failed: [] });
    expect(again.known).toHaveLength(1);
    expect(readFileSync(path.join(data, "store.yaml"), "utf8")).toBe(text);
  });

  it("FEAT-000071-sJpO9KMY: migrates a source once, and leaves it alone once changed", () => {
    const proj = path.join(dir, "work.correlator");
    writeFileSync(proj, correlator("Work"));
    const store = open();
    migrate(store, [{ file: proj, isDefault: false }]);
    const id = (store.list()[0] as StoreProject).id;
    const text = readFileSync(path.join(data, "store.yaml"), "utf8");
    writeFileSync(
      proj,
      correlator("Work renamed", { items: [{ id: "f1", path: "/abs/x.recording", folder: null }] }),
    );
    const report = migrate(store, [{ file: proj, isDefault: false }]);
    expect(report.migrated).toEqual([]);
    expect(report.known).toEqual([{ source: proj, project: id }]);
    expect(store.list()).toMatchObject([{ id, name: "Work", external: [] }]);
    expect(readFileSync(path.join(data, "store.yaml"), "utf8")).toBe(text);
  });

  it("takes a free name when the name is taken, and says so", () => {
    const a = path.join(dir, "a.correlator");
    const b = path.join(dir, "b.correlator");
    writeFileSync(a, correlator("Work"));
    writeFileSync(b, correlator("work"));
    const report = migrate(open(), [
      { file: a, isDefault: false },
      { file: b, isDefault: false },
    ]);
    expect(report.renamed).toEqual([{ source: b, wanted: "work", name: "work (2)" }]);
    expect(reportLines(report)).toContain(
      `A project named work already existed: ${b} came in as work (2).`,
    );
  });

  it("br-PROJ-000004-sJpO9KMY: a bound Sump joins the first project only, the other told", () => {
    const sump = { id: "s1", stream: "api" };
    const a = path.join(dir, "a.correlator");
    const b = path.join(dir, "b.correlator");
    writeFileSync(a, correlator("A", { sump }));
    writeFileSync(b, correlator("B", { sump }));
    const store = open();
    const report = migrate(
      store,
      [
        { file: a, isDefault: false },
        { file: b, isDefault: false },
      ],
      {
        labelOf: (id) => (id === "s1" ? "deploy@host" : undefined),
      },
    );
    const [pa, pb] = store.list();
    expect(pa?.sumps).toEqual([
      {
        id: "s1",
        label: "deploy@host",
        state: "active",
        streams: [{ id: "api", name: "api" }],
        events: [],
      },
    ]);
    expect(pa?.selectedSump).toBe("s1");
    expect(pb?.sumps).toEqual([]);
    expect(report.unbound).toEqual([{ source: b, sump: "s1", owner: "A" }]);
  });

  it("reports a file it cannot read as a project, skips one that is gone, and goes on", () => {
    const bad = path.join(dir, "bad.correlator");
    const good = path.join(dir, "good.correlator");
    writeFileSync(bad, "{ not json");
    writeFileSync(good, correlator("Good"));
    const report = migrate(open(), [
      { file: path.join(dir, "gone.correlator"), isDefault: false },
      { file: bad, isDefault: false },
      { file: good, isDefault: false },
    ]);
    expect(report.failed).toEqual([{ source: bad, reason: "not JSON" }]);
    expect(report.migrated.map((m) => m.name)).toEqual(["Good"]);
    expect(readFileSync(bad, "utf8")).toBe("{ not json");
  });
});
