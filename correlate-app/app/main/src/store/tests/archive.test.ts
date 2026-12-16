/**
 * Project archives (REQ-000074-sJpO9KMY; br-PROJ-000007-sJpO9KMY,
 * ADR-000002): an export carries the project's folders, files, per-file data
 * and Sump descriptors with no secret, legacy external files copied in and
 * missing ones listed; an import checks the whole archive first, refuses
 * what ADR-000002 refuses with the check that failed, writes nothing on a
 * refusal or a damaged file, asks for a name when the archive's is taken,
 * and brings Sumps in as needing reconnect.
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
import { zip } from "../../analysis/zipWrite.js";
import {
  ARCHIVE_LIMITS,
  checkArchive,
  importArchive,
  planExport,
  writeArchive,
} from "../archive.js";
import { ProjectStore } from "../store.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "archive-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const TRACKS = { web: { delaySecs: 1.5, hidden: true } };
const REMOTE = { target: "deploy@docker-host", sshPort: 2222, sumpPort: 8765 };

function store(name = "a") {
  const s = new ProjectStore({ dir: path.join(dir, name) });
  s.open();
  return s;
}
const put = (file: string, text = "x") => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
  return file;
};
const yaml = (extra = "") =>
  `schema: correlate-project\nversion: 1\nname: Payments\nsumps: []\nmetrics: []\n${extra}`;
const archive = (entries: Record<string, string | Buffer>, name = "x.zip") => {
  const file = path.join(dir, name);
  writeFileSync(file, zip(entries));
  return file;
};

function exported() {
  const s = store();
  const p = s.create("Payments");
  const root = s.metrics.projectDir("Payments");
  put(path.join(root, "incidents", "checkout.recording"), "checkout");
  put(path.join(root, "top.recording"), "top");
  const outside = put(path.join(dir, "old", "run.recording"), "legacy");
  s.addSump(p.id, {
    id: "sump-1",
    label: "deploy@docker-host",
    state: "active",
    streams: [{ id: "str-api", name: "api" }],
    events: [{ id: "evt-1", name: "slow" }],
  });
  s.update(p.id, (x) => ({
    ...x,
    metrics: [
      { id: "met-1", path: "incidents/checkout.recording", tracks: TRACKS },
      { id: "met-2", path: "gone.recording", tracks: {} },
    ],
    external: [
      { id: "ext-1", path: outside, folder: "incidents", tracks: TRACKS },
      { id: "ext-2", path: path.join(dir, "old", "lost.recording"), folder: "", tracks: {} },
    ],
  }));
  const plan = planExport(s, p.id);
  const target = path.join(dir, "payments.zip");
  writeArchive(
    plan,
    target,
    (id) => (id === "sump-1" ? REMOTE : undefined),
    new Date("2026-12-14T10:00:00Z"),
  );
  return { s, p, plan, target };
}

describe("REQ-000074-sJpO9KMY: Export Project…", () => {
  it("plans the folders, the external files copied in, and what is missing, unsaved changes included", () => {
    const { plan } = exported();
    expect(plan.files.map((f) => f.entry)).toEqual([
      "metrics/incidents/checkout.recording",
      "metrics/top.recording",
      "metrics/incidents/run.recording",
    ]);
    expect(plan.missing).toEqual(["gone.recording", path.join(dir, "old", "lost.recording")]);
  });

  it("writes project.yaml with descriptors and per-file data, and no secret", () => {
    const { target } = exported();
    const checked = checkArchive(target);
    expect(checked.definition).toEqual({
      name: "Payments",
      sumps: [
        {
          label: "deploy@docker-host",
          remote: REMOTE,
          streams: [{ id: "str-api", name: "api" }],
          events: [{ id: "evt-1", name: "slow" }],
        },
      ],
      metrics: [
        { path: "incidents/checkout.recording", tracks: TRACKS },
        { path: "incidents/run.recording", tracks: TRACKS },
      ],
      missing: ["gone.recording", path.join(dir, "old", "lost.recording")],
    });
    const raw = readFileSync(target).toString("latin1");
    for (const secret of ["sshKeyId", "hostKey", "token", "PRIVATE KEY", "sump-1"])
      expect(raw).not.toContain(secret);
  });
});

describe("REQ-000074-sJpO9KMY: Import Project…", () => {
  it("brings the project back in another store, Sumps needing reconnect", () => {
    const { target } = exported();
    const other = store("b");
    const answer = importArchive(other, target);
    if (!answer.ok) throw new Error(answer.reason);
    expect(answer.project.name).toBe("Payments");
    expect(answer.project.sumps).toEqual([
      expect.objectContaining({
        label: "deploy@docker-host",
        state: "needs-reconnect",
        remote: REMOTE,
      }),
    ]);
    expect(answer.project.metrics.map((m) => [m.path, m.tracks])).toEqual([
      ["incidents/checkout.recording", TRACKS],
      ["incidents/run.recording", TRACKS],
    ]);
    const root = other.metrics.projectDir("Payments");
    expect(readFileSync(path.join(root, "incidents", "run.recording"), "utf8")).toBe("legacy");
    expect(readFileSync(path.join(root, "top.recording"), "utf8")).toBe("top");
    expect(new ProjectStore({ dir: path.join(dir, "b") }).list().length).toBe(0); // not opened yet
    const again = store("b");
    expect(again.list().map((p) => p.name)).toEqual(["Payments"]);
  });

  it("asks for a name when the archive's is taken, writing nothing, then imports under the one chosen", () => {
    const { s, target } = exported();
    const asked = importArchive(s, target);
    expect(asked).toEqual({
      ok: false,
      name: "Payments",
      suggested: "Payments (2)",
      reason: "A project named Payments already exists.",
    });
    expect(readdirSync(s.metrics.root).filter((n) => n.startsWith(".partial"))).toEqual([]);
    const answer = importArchive(s, target, "Payments (2)");
    expect(answer.ok && answer.project.name).toBe("Payments (2)");
    expect(existsSync(path.join(s.metrics.projectDir("Payments (2)"), "top.recording"))).toBe(true);
  });

  it.each([
    [{ "project.yaml": yaml(), "metrics/../evil.recording": "x" }, /leaves its folder/],
    [{ "project.yaml": yaml(), "/etc/a.recording": "x" }, /absolute path/],
    [{ "project.yaml": yaml(), "metrics\\a.recording": "x" }, /backslash/],
    [{ "project.yaml": yaml(), "metrics/A.recording": "x", "metrics/a.recording": "y" }, /twice/],
    [{ "project.yaml": yaml(), "metrics/notes.txt": "x" }, /not a metric file/],
    [{ "project.yaml": yaml(), "other/a.recording": "x" }, /not part of a project archive/],
    [{ "metrics/a.recording": "x" }, /no project.yaml/],
    [
      { "project.yaml": "schema: correlate-project\nversion: 2\nname: P\n" },
      /newer correlate-app \(version 2\)/,
    ],
    [{ "project.yaml": "schema: other\nversion: 1\n" }, /not a correlate-app project archive/],
    [{ "project.yaml": yaml(), "metrics/cafe\u0301.recording": "x" }, /not written in NFC/],
  ])("refuses %#, writing nothing", (entries, why) => {
    const s = store();
    expect(() => importArchive(s, archive(entries as Record<string, string>))).toThrow(why);
    expect(s.list()).toEqual([]);
    expect(existsSync(s.metrics.root) ? readdirSync(s.metrics.root) : []).toEqual([]);
  });

  it("refuses what is not a zip, too many entries, too much unpacked, and a bomb", () => {
    const s = store();
    writeFileSync(path.join(dir, "no.zip"), "hello");
    expect(() => importArchive(s, path.join(dir, "no.zip"))).toThrow(/not a zip file/);
    const three = archive({
      "project.yaml": yaml(),
      "metrics/a.recording": "x",
      "metrics/b.recording": "y",
    });
    expect(() => importArchive(s, three, undefined, { ...ARCHIVE_LIMITS, entries: 2 })).toThrow(
      /more than 2 entries/,
    );
    const big = archive(
      { "project.yaml": yaml(), "metrics/a.recording": "x".repeat(5000) },
      "big.zip",
    );
    expect(() =>
      importArchive(s, big, undefined, { ...ARCHIVE_LIMITS, ratio: 1_000_000, totalBytes: 1000 }),
    ).toThrow(/unpacks to more than/);
    const bomb = archive(
      { "project.yaml": yaml(), "metrics/z.recording": Buffer.alloc(1_000_000) },
      "bomb.zip",
    );
    expect(() => importArchive(s, bomb)).toThrow(/more than 200 times its packed size/);
  });

  it("refuses a link, an encrypted entry and a damaged one, leaving no staging folder", () => {
    const s = store();
    const file = archive({ "project.yaml": yaml(), "metrics/a.recording": "hello" });
    const bytes = readFileSync(file);
    const central = bytes.lastIndexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    // A link: made on Unix, mode 0o120777.
    const link = Buffer.from(bytes);
    link.writeUInt16LE(0x0314, central + 4);
    link.writeUInt32LE((0o120777 << 16) >>> 0, central + 38);
    writeFileSync(file, link);
    expect(() => importArchive(s, file)).toThrow(/is a link/);
    // Encrypted.
    const locked = Buffer.from(bytes);
    locked.writeUInt16LE(1, central + 8);
    writeFileSync(file, locked);
    expect(() => importArchive(s, file)).toThrow(/is encrypted/);
    // Damaged: the CRC no longer matches.
    const damaged = Buffer.from(bytes);
    damaged.writeUInt32LE(0xdeadbeef, central + 16);
    writeFileSync(file, damaged);
    expect(() => importArchive(s, file)).toThrow(/a\.recording is damaged/);
    expect(s.list()).toEqual([]);
    expect(readdirSync(s.metrics.root).filter((n) => n.startsWith("."))).toEqual([]);
  });

  it("leaves no half project after a stop: the staging folder is removed at the next start", () => {
    const s = store();
    put(path.join(s.metrics.root, ".partial-import-abcd", "a.recording"));
    store();
    expect(existsSync(path.join(s.metrics.root, ".partial-import-abcd"))).toBe(false);
  });
});

describe("TEST-000323-sJpO9KMY: a sub-Sump travels with its parent in an archive", () => {
  it("TEST-000323-sJpO9KMY: exports it with its parent's place, and imports it under the imported parent", () => {
    const s = store();
    const p = s.create("Payments");
    s.addSump(p.id, { id: "gw", label: "deploy@gw", state: "active", streams: [], events: [] });
    s.addSump(p.id, {
      id: "web1",
      label: "web1 (sub-Sump)",
      state: "active",
      streams: [],
      events: [],
      parent: "gw",
      child: "ch-1",
    });
    const target = path.join(dir, "payments.zip");
    writeArchive(planExport(s, p.id), target, (id) => (id === "gw" ? REMOTE : undefined));
    expect(checkArchive(target).definition?.sumps).toEqual([
      { label: "deploy@gw", remote: REMOTE, streams: [], events: [] },
      { label: "web1 (sub-Sump)", streams: [], events: [], parent: 0, child: "ch-1" },
    ]);
    const answer = importArchive(store("b"), target);
    if (!answer.ok) throw new Error(answer.reason);
    const [parent, child] = answer.project.sumps;
    expect(child).toMatchObject({
      label: "web1 (sub-Sump)",
      state: "needs-reconnect",
      parent: parent?.id,
      child: "ch-1",
    });
    expect(child?.remote).toBeUndefined();
  });

  it("TEST-000323-sJpO9KMY: refuses an archive whose sub-Sump has no parent in it", () => {
    const file = archive({
      "project.yaml": `schema: correlate-project\nversion: 1\nname: Payments\nsumps:\n  - label: web1\n    parent: 3\n    child: ch-1\nmetrics: []\n`,
    });
    const other = store("c");
    expect(() => importArchive(other, file)).toThrow(/no parent in the archive/);
    expect(other.list()).toEqual([]);
  });
});
