/**
 * Project archives (REQ-000074-sJpO9KMY; br-PROJ-000007-sJpO9KMY,
 * ADR-000002; design section 11.3): Export Project… writes a ZIP of
 * `project.yaml` and `metrics/` (the project's folders and files, its legacy
 * external files copied in), with no secret: Sumps go as descriptors
 * (label, SSH target and ports, streams, events), never a key, token, host
 * key or vault content. Import Project… reads the whole archive and checks
 * it before writing anything:
 *
 * - entries: relative NFC paths under `metrics/` or `project.yaml` only, no
 *   `..`, absolute or drive paths, backslashes, links, encryption, zip64, or
 *   duplicates ignoring case; metric files of the kinds the app opens;
 * - limits: at most 20,000 entries, 4 GiB unpacked in all, 2 GiB an entry,
 *   and no entry unpacking to more than 200 times its packed size;
 * - `project.yaml`: `schema: correlate-project`, `version: 1` or `2` (a
 *   higher one is refused as made by a newer app). Export writes 2 when the
 *   project has a sub-Sump, 1 otherwise, so an older app still reads those
 *   and refuses the others rather than import a child as an ordinary Sump
 *   (FR-000342-sJpO9KMY, br-PROJ-000002).
 *
 * The files are then written into a staging folder under `metrics/` (named
 * `.partial-…`, so a stop leaves nothing visible and the next start removes
 * it), checked against their CRC-32, and moved into place with the project
 * (`ProjectStore.adoptProject`). Imported Sumps are `needs-reconnect`.
 *
 * Files are read and written one at a time, so the app never holds a whole
 * archive in memory.
 */
import { randomBytes } from "node:crypto";
import {
  closeSync,
  existsSync,
  fstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import path from "node:path";
import { crc32, deflateRawSync, inflateRawSync } from "node:zlib";
import { parse, stringify } from "yaml";
import { kindOf } from "../opened.js";
import { freeEntry } from "./metrics.js";
import { checkName, freeName, nameKey } from "./names.js";
import {
  type Named,
  newId,
  remote,
  type StoreProject,
  type StoreSump,
  type SumpRemote,
  type Tracks,
} from "./schema.js";
import { PROJECT_YAML, type ProjectStore, StoreError } from "./store.js";

/** The archive's definition file and its format. */
export const ARCHIVE_SCHEMA = "correlate-project";
/** The highest `project.yaml` version this app reads and writes (FR-000342-sJpO9KMY). */
export const ARCHIVE_VERSION = 2;
/** The oldest version it reads. */
export const OLDEST_ARCHIVE_VERSION = 1;

/**
 * The version a project's archive is written as (FR-000342-sJpO9KMY): 2 when
 * one of its Sumps is a sub-Sump (an older app must refuse it), else 1.
 */
export function archiveVersionFor(sumps: readonly { parent?: unknown }[]): 1 | 2 {
  return sumps.some((s) => s.parent !== undefined) ? 2 : 1;
}

/** The import's limits (FEAT-000080-sJpO9KMY's decision). */
export interface ArchiveLimits {
  entries: number;
  totalBytes: number;
  entryBytes: number;
  ratio: number;
}
export const ARCHIVE_LIMITS: ArchiveLimits = {
  entries: 20_000,
  totalBytes: 4 * 1024 ** 3,
  entryBytes: 2 * 1024 ** 3,
  ratio: 200,
};

/** The largest size a zip without zip64 holds. */
const ZIP32_MAX = 0xffff_ffff;

/** What the archive says of a Sump: never a secret. */
export interface SumpDescriptor {
  label: string;
  /** A remote Sump's address; absent for a local one. */
  remote?: SumpRemote;
  streams: Named[];
  events: Named[];
  /**
   * A sub-Sump: its parent's place in the archive's Sumps, and its ID at the
   * parent; it travels with its parent, never alone (FR-000323-sJpO9KMY,
   * br-PROJ-000004).
   */
  parent?: number;
  child?: string;
}

/** A Sump's address, from the catalog, when exporting. */
export type DescribeSump = (sumpId: string) => SumpRemote | undefined;

// ---------------------------------------------------------------- writing

/** A zip written to a file entry by entry, stored or deflated, no zip64. */
class ZipOut {
  private readonly fd: number;
  private offset = 0;
  private readonly central: Buffer[] = [];
  private count = 0;

  constructor(readonly file: string) {
    this.fd = openSync(file, "wx", 0o644);
  }

  add(name: string, raw: Buffer): void {
    if (raw.length > ZIP32_MAX)
      throw new StoreError(`${name} is larger than 4 GiB, more than an archive can hold.`);
    const deflated = deflateRawSync(raw);
    const stored = deflated.length >= raw.length;
    const data = stored ? raw : deflated;
    const nameBytes = Buffer.from(name, "utf8");
    const crc = crc32(raw);
    if (this.offset + 30 + nameBytes.length + data.length > ZIP32_MAX)
      throw new StoreError("The project is larger than 4 GiB, more than an archive can hold.");
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(stored ? 0 : 8, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(0x0314, 4); // made on Unix, so the attributes below read as a mode
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(stored ? 0 : 8, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE((0o100644 << 16) >>> 0, 38);
    central.writeUInt32LE(this.offset, 42);
    for (const part of [local, nameBytes, data]) writeSync(this.fd, part);
    this.central.push(central, nameBytes);
    this.offset += 30 + nameBytes.length + data.length;
    this.count++;
  }

  finish(): void {
    const dir = Buffer.concat(this.central);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(this.count, 8);
    end.writeUInt16LE(this.count, 10);
    end.writeUInt32LE(dir.length, 12);
    end.writeUInt32LE(this.offset, 16);
    writeSync(this.fd, dir);
    writeSync(this.fd, end);
    closeSync(this.fd);
  }

  abandon(): void {
    try {
      closeSync(this.fd);
    } catch {}
    rmSync(this.file, { force: true });
  }
}

/** What an export will write: the files, and the ones missing. */
export interface ExportPlan {
  project: StoreProject;
  files: { entry: string; abs: string }[];
  /** Files the project lists that are not on disk, by their path in the project. */
  missing: string[];
  /** The per-file data, by path under `metrics/`. */
  metrics: { path: string; tracks: Tracks }[];
}

/** Plan exporting a project as the panel shows it, unsaved changes included. */
export function planExport(store: ProjectStore, projectId: string): ExportPlan {
  const project = store.get(projectId);
  if (!project) throw new StoreError("That project is not in the store any more.");
  const root = store.metrics.projectDir(project.name);
  const files: { entry: string; abs: string }[] = [];
  const taken = new Set<string>();
  const walk = (dir: string, rel: string) => {
    let names: string[] = [];
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of names.sort()) {
      if (name.startsWith(".")) continue;
      const abs = path.join(dir, name);
      const r = rel ? `${rel}/${name}` : name;
      const st = statSync(abs);
      if (st.isDirectory()) walk(abs, r);
      else if (st.isFile() && kindOf(name) === "capture") {
        files.push({ entry: `metrics/${r}`, abs });
        taken.add(nameKey(r));
      }
    }
  };
  walk(root, "");
  const missing: string[] = [];
  const metrics: { path: string; tracks: Tracks }[] = [];
  for (const m of project.metrics) {
    if (!existsSync(path.join(root, ...m.path.split("/")))) missing.push(m.path);
    else if (Object.keys(m.tracks).length > 0) metrics.push({ path: m.path, tracks: m.tracks });
  }
  // Legacy external files are copied in, under the folder they show in.
  for (const x of project.external) {
    if (!existsSync(x.path)) {
      missing.push(x.path);
      continue;
    }
    const folder = x.folder.split("/").filter(Boolean).join("/");
    let name = path.basename(x.path);
    const ext = path.extname(name);
    const stem = ext ? name.slice(0, -ext.length) : name;
    for (let n = 2; taken.has(nameKey(folder ? `${folder}/${name}` : name)); n++)
      name = `${stem} (${n})${ext}`;
    const r = folder ? `${folder}/${name}` : name;
    taken.add(nameKey(r));
    files.push({ entry: `metrics/${r}`, abs: x.path });
    if (Object.keys(x.tracks).length > 0) metrics.push({ path: r, tracks: x.tracks });
  }
  return { project, files, missing, metrics };
}

/** The archive's `project.yaml`. */
export function archiveYaml(plan: ExportPlan, describe: DescribeSump, at: Date): string {
  const sumps: SumpDescriptor[] = plan.project.sumps.map((s) => {
    const address = s.parent === undefined ? (describe(s.id) ?? s.remote) : undefined;
    const parent =
      s.parent === undefined ? -1 : plan.project.sumps.findIndex((x) => x.id === s.parent);
    return {
      label: s.label,
      ...(address ? { remote: address } : {}),
      streams: s.streams,
      events: s.events,
      ...(parent >= 0 && s.child ? { parent, child: s.child } : {}),
    };
  });
  return stringify(
    {
      schema: ARCHIVE_SCHEMA,
      version: archiveVersionFor(sumps),
      name: plan.project.name,
      created: plan.project.created,
      exported: at.toISOString(),
      sumps,
      metrics: plan.metrics,
      missing: plan.missing,
    },
    { aliasDuplicateObjects: false, lineWidth: 0 },
  );
}

/**
 * Write the planned archive to `target`: a temporary file beside it, renamed
 * over it when complete (the save dialog already asked about replacing it).
 */
export function writeArchive(
  plan: ExportPlan,
  target: string,
  describe: DescribeSump,
  at = new Date(),
): void {
  const temp = path.join(
    path.dirname(target),
    `.${path.basename(target)}.${randomBytes(4).toString("hex")}.partial`,
  );
  const out = new ZipOut(temp);
  try {
    out.add(PROJECT_YAML, Buffer.from(archiveYaml(plan, describe, at), "utf8"));
    for (const f of plan.files) out.add(f.entry, readFileSync(f.abs));
    out.finish();
    renameSync(temp, target);
  } catch (error) {
    out.abandon();
    throw error;
  }
}

// ---------------------------------------------------------------- reading

/** One entry of an archive's central directory. */
interface ZipEntry {
  name: string;
  method: number;
  crc: number;
  packed: number;
  size: number;
  offset: number;
  folder: boolean;
}

/** Why an archive was refused: which check failed. */
export class ArchiveError extends StoreError {
  constructor(message: string) {
    super(`The archive was not imported: ${message}`);
    this.name = "ArchiveError";
  }
}

const readAt = (fd: number, at: number, length: number): Buffer => {
  const buf = Buffer.alloc(length);
  let done = 0;
  while (done < length) {
    const n = readSync(fd, buf, done, length - done, at + done);
    if (n === 0) throw new ArchiveError("it ends early");
    done += n;
  }
  return buf;
};

/** An entry's name refused, or null when it is fine. */
export function badName(name: string): string | null {
  if (name !== name.normalize("NFC")) return `${name} is not written in NFC`;
  if (name.includes("\\")) return `${name} has a backslash`;
  if (name.startsWith("/") || /^[a-zA-Z]:/.test(name)) return `${name} is an absolute path`;
  const parts = name.replace(/\/$/, "").split("/");
  if (parts.some((p) => p === "" || p === "." || p === "..")) return `${name} leaves its folder`;
  if (parts.some((p) => p.startsWith("."))) return `${name} has a hidden name`;
  return null;
}

/** Read and check an archive's directory; nothing is written. */
function readDirectory(fd: number, limits: ArchiveLimits): ZipEntry[] {
  const size = fstatSync(fd).size;
  const tail = Math.min(size, 22 + 0xffff);
  const end = readAt(fd, size - tail, tail);
  let at = -1;
  for (let i = end.length - 22; i >= 0; i--)
    if (end.readUInt32LE(i) === 0x06054b50) {
      at = i;
      break;
    }
  if (at < 0) throw new ArchiveError("it is not a zip file");
  const count = end.readUInt16LE(at + 10);
  const dirSize = end.readUInt32LE(at + 12);
  const dirAt = end.readUInt32LE(at + 16);
  if (count === 0xffff || dirAt === ZIP32_MAX)
    throw new ArchiveError("it is a zip64 archive, which is not read");
  if (count > limits.entries) throw new ArchiveError(`it has more than ${limits.entries} entries`);
  if (dirAt + dirSize > size) throw new ArchiveError("its directory is damaged");
  const dir = readAt(fd, dirAt, dirSize);
  const entries: ZipEntry[] = [];
  const seen = new Set<string>();
  let total = 0;
  let p = 0;
  for (let i = 0; i < count; i++) {
    if (p + 46 > dir.length || dir.readUInt32LE(p) !== 0x02014b50)
      throw new ArchiveError("its directory is damaged");
    const flags = dir.readUInt16LE(p + 8);
    const method = dir.readUInt16LE(p + 10);
    const crc = dir.readUInt32LE(p + 16);
    const packed = dir.readUInt32LE(p + 20);
    const unpacked = dir.readUInt32LE(p + 24);
    const nameLen = dir.readUInt16LE(p + 28);
    const extraLen = dir.readUInt16LE(p + 30);
    const commentLen = dir.readUInt16LE(p + 32);
    const madeBy = dir.readUInt16LE(p + 4) >> 8;
    const attrs = dir.readUInt32LE(p + 38);
    const offset = dir.readUInt32LE(p + 42);
    const name = dir.subarray(p + 46, p + 46 + nameLen).toString("utf8");
    p += 46 + nameLen + extraLen + commentLen;
    if (flags & 1) throw new ArchiveError(`${name} is encrypted`);
    if (packed === ZIP32_MAX || unpacked === ZIP32_MAX || offset === ZIP32_MAX)
      throw new ArchiveError("it is a zip64 archive, which is not read");
    if (madeBy === 3 && ((attrs >>> 16) & 0o170000) === 0o120000)
      throw new ArchiveError(`${name} is a link`);
    const why = badName(name);
    if (why) throw new ArchiveError(why);
    const key = nameKey(name.replace(/\/$/, ""));
    if (seen.has(key)) throw new ArchiveError(`${name} is in it twice (ignoring case)`);
    seen.add(key);
    const folder = name.endsWith("/");
    if (!folder && name !== PROJECT_YAML) {
      if (!name.startsWith("metrics/"))
        throw new ArchiveError(`${name} is not part of a project archive`);
      if (kindOf(name) !== "capture") throw new ArchiveError(`${name} is not a metric file`);
    }
    if (folder && name !== "metrics/" && !name.startsWith("metrics/"))
      throw new ArchiveError(`${name} is not part of a project archive`);
    if (method !== 0 && method !== 8)
      throw new ArchiveError(`${name} is packed in a way that is not read`);
    if (unpacked > limits.entryBytes)
      throw new ArchiveError(`${name} is larger than ${limits.entryBytes / 1024 ** 3} GiB`);
    if (unpacked > Math.max(packed, 1) * limits.ratio)
      throw new ArchiveError(`${name} unpacks to more than ${limits.ratio} times its packed size`);
    total += unpacked;
    if (total > limits.totalBytes)
      throw new ArchiveError(`it unpacks to more than ${limits.totalBytes / 1024 ** 3} GiB`);
    entries.push({ name, method, crc, packed, size: unpacked, offset, folder });
  }
  return entries;
}

/** One entry's content, checked against its size and CRC-32. */
function readEntry(fd: number, e: ZipEntry): Buffer {
  const local = readAt(fd, e.offset, 30);
  if (local.readUInt32LE(0) !== 0x04034b50) throw new ArchiveError(`${e.name} is damaged`);
  const start = e.offset + 30 + local.readUInt16LE(26) + local.readUInt16LE(28);
  const packed = readAt(fd, start, e.packed);
  let data: Buffer;
  try {
    data =
      e.method === 0 ? packed : inflateRawSync(packed, { maxOutputLength: Math.max(e.size, 1) });
  } catch {
    throw new ArchiveError(`${e.name} is damaged`);
  }
  if (data.length !== e.size || crc32(data) !== e.crc)
    throw new ArchiveError(`${e.name} is damaged`);
  return data;
}

/** An archive's definition, read and checked. */
export interface ArchiveDefinition {
  name: string;
  sumps: SumpDescriptor[];
  metrics: { path: string; tracks: Tracks }[];
  missing: string[];
}

/** Why an archive's sub-Sumps cannot come in under their parents, or `undefined`. */
function childProblem(sumps: readonly SumpDescriptor[]): string | undefined {
  for (const [i, s] of sumps.entries()) {
    if (s.parent === undefined) continue;
    const parent = sumps[s.parent];
    if (!parent || s.parent === i) return `its sub-Sump ${s.label} has no parent in the archive`;
    if (parent.parent !== undefined)
      return `its sub-Sump ${s.label} has a parent that itself has a parent`;
  }
  return undefined;
}

/** An archive's `project.yaml`, read and checked. */
export function definition(text: string): ArchiveDefinition {
  let raw: unknown;
  try {
    raw = parse(text, { uniqueKeys: true, maxAliasCount: 0 });
  } catch {
    throw new ArchiveError("its project.yaml is not YAML");
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    throw new ArchiveError("its project.yaml is not a mapping");
  const r = raw as Record<string, unknown>;
  if (r.schema !== ARCHIVE_SCHEMA)
    throw new ArchiveError("it is not a correlate-app project archive");
  if (typeof r.version !== "number" || !Number.isInteger(r.version))
    throw new ArchiveError("its version is not a number");
  if (r.version > ARCHIVE_VERSION)
    throw new ArchiveError(`it was made by a newer correlate-app (version ${r.version})`);
  if (r.version < OLDEST_ARCHIVE_VERSION)
    throw new ArchiveError(`its version ${r.version} is not read`);
  if (typeof r.name !== "string" || !r.name) throw new ArchiveError("its project has no name");
  const list = (v: unknown, what: string): unknown[] => {
    if (v == null) return [];
    if (!Array.isArray(v)) throw new ArchiveError(`its ${what} is not a list`);
    return v;
  };
  const named = (v: unknown, what: string): Named[] =>
    list(v, what).map((n) => {
      const o = (n ?? {}) as Record<string, unknown>;
      if (typeof o.id !== "string" || typeof o.name !== "string")
        throw new ArchiveError(`its ${what} are damaged`);
      return { id: o.id, name: o.name };
    });
  const tracks = (v: unknown): Tracks => {
    const out: Tracks = {};
    if (!v || typeof v !== "object") return out;
    for (const [k, t] of Object.entries(v as Record<string, Record<string, unknown>>)) {
      const delay = Number(t?.delaySecs ?? 0);
      out[k] = { delaySecs: Number.isFinite(delay) ? delay : 0, hidden: t?.hidden === true };
    }
    return out;
  };
  const sumps: SumpDescriptor[] = list(r.sumps, "Sumps").map((s, i) => {
    const o = (s ?? {}) as Record<string, unknown>;
    if (typeof o.label !== "string" || !o.label)
      throw new ArchiveError(`its Sump ${i + 1} has no label`);
    let address: SumpRemote | undefined;
    try {
      address = o.remote == null ? undefined : remote(o.remote, `Sump ${o.label}`);
    } catch (error) {
      throw new ArchiveError((error as Error).message);
    }
    const parent = o.parent;
    if (parent != null && (!Number.isInteger(parent) || typeof o.child !== "string" || !o.child))
      throw new ArchiveError(`its sub-Sump ${o.label} is damaged`);
    return {
      label: o.label,
      ...(address ? { remote: address } : {}),
      streams: named(o.streams, "streams"),
      events: named(o.events, "events"),
      ...(parent != null ? { parent: parent as number, child: o.child as string } : {}),
    };
  });
  const problem = childProblem(sumps);
  if (problem) throw new ArchiveError(problem);
  return {
    name: r.name,
    sumps,
    metrics: list(r.metrics, "metrics").flatMap((m) => {
      const o = (m ?? {}) as Record<string, unknown>;
      return typeof o.path === "string" && !badName(o.path)
        ? [{ path: o.path, tracks: tracks(o.tracks) }]
        : [];
    }),
    missing: list(r.missing, "missing files").filter((x): x is string => typeof x === "string"),
  };
}

/** What reading an archive found: its definition and entries, checked. */
export interface CheckedArchive {
  file: string;
  definition: ArchiveDefinition;
  entries: number;
}

/** Read and check a whole archive; nothing is written. */
export function checkArchive(file: string, limits = ARCHIVE_LIMITS): CheckedArchive {
  let fd: number;
  try {
    fd = openSync(file, "r");
  } catch (error) {
    throw new ArchiveError(`it could not be read (${(error as Error).message})`);
  }
  try {
    const entries = readDirectory(fd, limits);
    const yaml = entries.find((e) => e.name === PROJECT_YAML);
    if (!yaml) throw new ArchiveError("it has no project.yaml");
    return {
      file,
      definition: definition(readEntry(fd, yaml).toString("utf8")),
      entries: entries.length,
    };
  } finally {
    closeSync(fd);
  }
}

/** An import's answer: the project made, or the name to ask for. */
export type ImportAnswer =
  | { ok: true; project: StoreProject; missing: string[] }
  | { ok: false; name: string; suggested: string; reason: string };

/** Why an import cannot be named `wanted`, with a free name to propose; undefined when it can. */
export function nameRefused(
  store: ProjectStore,
  wanted: string,
): Extract<ImportAnswer, { ok: false }> | undefined {
  const names = store.names();
  const check = checkName(wanted, names);
  return check.ok
    ? undefined
    : { ok: false, name: wanted, suggested: freeName(wanted, names), reason: check.reason };
}

/** A new folder an import's files are written in before the project exists. */
export function stagingFolder(store: ProjectStore): string {
  const root = store.metrics.root;
  mkdirSync(root, { recursive: true });
  const staged = path.join(root, `.partial-import-${randomBytes(4).toString("hex")}`);
  mkdirSync(staged);
  return staged;
}

/** New IDs for an import's Sumps, in the archive's order. */
export function importedIds(def: ArchiveDefinition): string[] {
  return def.sumps.map(() => newId("imp"));
}

/**
 * The project `wanted` made of an archive's definition and its files in
 * `staged`, in one commit; its Sumps, under `ids`, need reconnecting. On a
 * failure the staging folder goes and nothing is kept.
 */
export function adoptStaged(
  store: ProjectStore,
  def: ArchiveDefinition,
  wanted: string,
  staged: string,
  ids: readonly string[] = importedIds(def),
): Extract<ImportAnswer, { ok: true }> {
  const sumps: StoreSump[] = def.sumps.map((s, i) => {
    // A sub-Sump comes in under its imported parent, to be reconnected through it.
    const parent = s.parent === undefined ? undefined : ids[s.parent];
    return {
      id: ids[i] as string,
      label: s.label,
      state: "needs-reconnect",
      streams: s.streams,
      events: s.events,
      ...(s.remote && parent === undefined ? { remote: s.remote } : {}),
      ...(parent !== undefined ? { parent, child: s.child } : {}),
    };
  });
  const present = new Set<string>();
  const walk = (dir: string, rel: string) => {
    for (const n of readdirSync(dir)) {
      const at = path.join(dir, n);
      const r = rel ? `${rel}/${n}` : n;
      if (statSync(at).isDirectory()) walk(at, r);
      else present.add(r);
    }
  };
  walk(staged, "");
  try {
    const project = store.adoptProject(
      {
        sumps,
        metrics: def.metrics
          .filter((m) => present.has(m.path))
          .map((m) => ({ id: newId("met"), path: m.path, tracks: m.tracks })),
        external: [],
      },
      wanted,
      staged,
    );
    return { ok: true, project, missing: def.missing };
  } catch (error) {
    rmSync(staged, { recursive: true, force: true });
    throw error;
  }
}

/**
 * Import an archive as a new project, under `name` (the archive's own when
 * none is given). A name taken answers a free one to propose, and nothing
 * is written.
 */
export function importArchive(
  store: ProjectStore,
  file: string,
  name?: string,
  limits = ARCHIVE_LIMITS,
): ImportAnswer {
  if (store.mode !== "writable")
    throw new StoreError("The project store cannot be changed here: the status bar says why.");
  const checked = checkArchive(file, limits);
  const def = checked.definition;
  const wanted = (name ?? def.name).normalize("NFC");
  const refused = nameRefused(store, wanted);
  if (refused) return refused;
  const staged = stagingFolder(store);
  const fd = openSync(file, "r");
  try {
    const entries = readDirectory(fd, limits);
    for (const e of entries) {
      if (!e.name.startsWith("metrics/") || e.name === "metrics/") continue;
      const rel = e.name.slice("metrics/".length).replace(/\/$/, "");
      const abs = path.join(staged, ...rel.split("/"));
      if (e.folder) {
        mkdirSync(abs, { recursive: true });
        continue;
      }
      mkdirSync(path.dirname(abs), { recursive: true });
      writeFileSync(abs, readEntry(fd, e), { flag: "wx" });
    }
  } catch (error) {
    rmSync(staged, { recursive: true, force: true });
    throw error;
  } finally {
    closeSync(fd);
  }
  return adoptStaged(store, def, wanted, staged);
}

/** A file name free in a folder, for the save dialog's default. */
export function archiveName(dir: string, project: string): string {
  return freeEntry(dir, `${project}.zip`);
}
