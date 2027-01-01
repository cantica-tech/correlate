/**
 * What an encrypted project file holds (FR-000454, FR-000456-sJpO9KMY,
 * ADR-000013): a tar.gz of `project.yaml` (as the `.zip`'s), for each Sump
 * `sumps/<n>/` with its `sump.json`, `sources.json`, `events.json` and the
 * `ssh.key` made for its host, the metric files when chosen, and
 * `manifest.json`, last, with the format, the app and each file's SHA-256.
 *
 * Reading checks everything: every chunk's authenticity, names, limits, each
 * file's hash against the manifest, and every definition. The SSH keys are
 * only ever held in memory, here and there.
 */
import { createHash, randomBytes } from "node:crypto";
import {
  createReadStream,
  createWriteStream,
  mkdirSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGunzip, createGzip } from "node:zlib";
import { privateKeyFrom } from "../identity/sshkey.js";
import { kindOf } from "../opened.js";
import {
  ARCHIVE_LIMITS,
  type ArchiveDefinition,
  ArchiveError,
  type ArchiveLimits,
  badName,
  definition,
  type ExportPlan,
} from "../store/archive.js";
import { nameKey } from "../store/names.js";
import { PROJECT_YAML } from "../store/store.js";
import type { TemplateEvent } from "../templates/template.js";
import { seal, unseal } from "./box.js";
import { eventsProblem, type SealedSources, sourcesProblem } from "./sources.js";
import { readTar, type TarFile, writeTar } from "./tar.js";

/** The manifest's file, and the format it names. */
export const MANIFEST = "manifest.json";
const MANIFEST_FORMAT = "correlate-project";
const MANIFEST_VERSION = 1;
/** The most a definition (a JSON file, `project.yaml`, a key) may hold. */
const TEXT_MAX = 8 * 1024 * 1024;
/** What may unpack whatever the file's size: small definitions pack very well. */
const RATIO_FLOOR = 64 * 1024 * 1024;
/** A pinned host key, as the catalog keeps it. */
const HOST_KEY = /^SHA256:[A-Za-z0-9+/]+$/;

/** A Sump as the file holds it, at its place in `project.yaml`. */
export interface SealedSump {
  /** The host key its SSH must show. */
  hostKey?: string;
  /** Reached only with an access key, which the file never holds. */
  private?: boolean;
  /** What it collects and watches; absent when it could not be read at export. */
  sources?: SealedSources;
  events?: TemplateEvent[];
  /** The SSH key made for its host, PEM; absent when the host was not reached. */
  sshKey?: string;
}

/** The manifest. */
interface Manifest {
  format: string;
  version: number;
  app: string;
  created: string;
  files: { name: string; sha256: string }[];
}

/** A file read whole. */
export interface SealedContent {
  definition: ArchiveDefinition;
  /** In the order of `definition.sumps`. */
  sumps: SealedSump[];
}

/** What to write. */
export interface SealedPlan {
  /** `project.yaml`'s text. */
  yaml: string;
  sumps: readonly SealedSump[];
  /** The metric files, none when they are not wanted. */
  files: ExportPlan["files"];
  appVersion: string;
  at: Date;
}

/** Write `plan` to `target`, encrypted under `key`: whole, or not at all. */
export async function writeSealed(target: string, key: Buffer, plan: SealedPlan): Promise<void> {
  const files: Manifest["files"] = [];
  const text = (name: string, body: string): TarFile => {
    const bytes = Buffer.from(body, "utf8");
    files.push({ name, sha256: createHash("sha256").update(bytes).digest("hex") });
    return { name, size: bytes.length, body: [bytes] };
  };
  async function* hashed(name: string, file: string): AsyncGenerator<Buffer, void, void> {
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(file)) {
      hash.update(chunk as Buffer);
      yield chunk as Buffer;
    }
    files.push({ name, sha256: hash.digest("hex") });
  }
  async function* entries(): AsyncGenerator<TarFile, void, void> {
    yield text(PROJECT_YAML, plan.yaml);
    for (const [i, sump] of plan.sumps.entries()) {
      const { sources, events, sshKey, ...about } = sump;
      const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;
      yield text(`sumps/${i}/sump.json`, json(about));
      if (sources) yield text(`sumps/${i}/sources.json`, json(sources));
      if (events) yield text(`sumps/${i}/events.json`, json(events));
      if (sshKey) yield text(`sumps/${i}/ssh.key`, sshKey);
    }
    for (const f of plan.files)
      yield { name: f.entry, size: statSync(f.abs).size, body: hashed(f.entry, f.abs) };
    const manifest: Manifest = {
      format: MANIFEST_FORMAT,
      version: MANIFEST_VERSION,
      app: plan.appVersion,
      created: plan.at.toISOString(),
      files: [...files],
    };
    yield text(MANIFEST, JSON.stringify(manifest, null, 2));
  }
  const temp = path.join(
    path.dirname(target),
    `.${path.basename(target)}.${randomBytes(4).toString("hex")}.partial`,
  );
  try {
    await pipeline(
      Readable.from(writeTar(entries())),
      createGzip(),
      (source: AsyncIterable<Buffer>) => seal(source, key),
      createWriteStream(temp, { flags: "wx", mode: 0o600 }),
    );
    renameSync(temp, target);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}

/** The manifest's text, checked. */
function manifestOf(text: string): Map<string, string> {
  const raw = json(text, MANIFEST) as Partial<Manifest> | null;
  if (raw?.format !== MANIFEST_FORMAT || typeof raw.version !== "number")
    throw new ArchiveError("its manifest is damaged");
  if (raw.version > MANIFEST_VERSION)
    throw new ArchiveError(`it was made by a newer correlate-app (version ${raw.version})`);
  if (!Array.isArray(raw.files)) throw new ArchiveError("its manifest is damaged");
  return new Map(raw.files.map((f) => [String(f?.name), String(f?.sha256)]));
}

function json(text: string, name: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new ArchiveError(`its ${name} is damaged`);
  }
}

/** One Sump's files, checked. */
function sealedSump(texts: ReadonlyMap<string, string>, i: number): SealedSump {
  const at = (file: string) => texts.get(`sumps/${i}/${file}`);
  const about = at("sump.json");
  if (about === undefined) throw new ArchiveError(`its Sump ${i + 1} has no sump.json`);
  const a = (json(about, `sumps/${i}/sump.json`) ?? {}) as Record<string, unknown>;
  if (a.hostKey !== undefined && !(typeof a.hostKey === "string" && HOST_KEY.test(a.hostKey)))
    throw new ArchiveError(`its Sump ${i + 1} has a damaged host key`);
  const sump: SealedSump = {
    ...(a.hostKey === undefined ? {} : { hostKey: a.hostKey as string }),
    ...(a.private === true ? { private: true } : {}),
  };
  const sources = at("sources.json");
  if (sources !== undefined) {
    const value = json(sources, `sumps/${i}/sources.json`);
    const problem = sourcesProblem(value);
    if (problem) throw new ArchiveError(`its Sump ${i + 1}: ${problem}`);
    sump.sources = value as SealedSources;
  }
  const events = at("events.json");
  if (events !== undefined) {
    const value = json(events, `sumps/${i}/events.json`);
    const problem = eventsProblem(value);
    if (problem) throw new ArchiveError(`its Sump ${i + 1}: ${problem}`);
    sump.events = value as TemplateEvent[];
  }
  const sshKey = at("ssh.key");
  if (sshKey !== undefined) {
    try {
      privateKeyFrom(sshKey);
    } catch {
      throw new ArchiveError(`its Sump ${i + 1} has a damaged SSH key`);
    }
    sump.sshKey = sshKey;
  }
  return sump;
}

/**
 * Read `file` whole and check it. Nothing is written without `staged`; with
 * it, the metric files go there as they are read, under their paths below
 * `metrics/`, and the caller removes that folder if this throws.
 */
export async function readSealed(
  file: string,
  key: Buffer,
  options: { staged?: string; limits?: ArchiveLimits } = {},
): Promise<SealedContent> {
  const limits = options.limits ?? ARCHIVE_LIMITS;
  const most = Math.max(RATIO_FLOOR, statSync(file).size * limits.ratio);
  const texts = new Map<string, string>();
  const hashes = new Map<string, string>();
  const seen = new Set<string>();
  let total = 0;
  const take = async (
    name: string,
    size: number,
    body: AsyncGenerator<Buffer, void, void>,
  ): Promise<void> => {
    const why = badName(name);
    if (why) throw new ArchiveError(why);
    if (seen.has(nameKey(name))) throw new ArchiveError(`${name} is in it twice (ignoring case)`);
    seen.add(nameKey(name));
    if (seen.size > limits.entries)
      throw new ArchiveError(`it has more than ${limits.entries} entries`);
    total += size;
    if (total > limits.totalBytes)
      throw new ArchiveError(`it unpacks to more than ${limits.totalBytes / 1024 ** 3} GiB`);
    if (total > most)
      throw new ArchiveError(`it unpacks to more than ${limits.ratio} times its packed size`);
    const hash = createHash("sha256");
    const metric = name.startsWith("metrics/");
    if (metric) {
      if (kindOf(name) !== "capture") throw new ArchiveError(`${name} is not a metric file`);
      if (size > limits.entryBytes)
        throw new ArchiveError(`${name} is larger than ${limits.entryBytes / 1024 ** 3} GiB`);
      async function* through(): AsyncGenerator<Buffer, void, void> {
        for await (const chunk of body) {
          hash.update(chunk);
          yield chunk;
        }
      }
      if (options.staged) {
        const abs = path.join(options.staged, ...name.split("/").slice(1));
        mkdirSync(path.dirname(abs), { recursive: true });
        await pipeline(Readable.from(through()), createWriteStream(abs, { flags: "wx" }));
      } else for await (const _chunk of through());
    } else {
      if (
        name !== MANIFEST &&
        name !== PROJECT_YAML &&
        !/^sumps\/(0|[1-9]\d{0,4})\/(sump\.json|sources\.json|events\.json|ssh\.key)$/.test(name)
      )
        throw new ArchiveError(`${name} is not part of a project file`);
      if (size > TEXT_MAX) throw new ArchiveError(`${name} is too large`);
      const chunks: Buffer[] = [];
      for await (const chunk of body) chunks.push(chunk);
      const whole = Buffer.concat(chunks);
      hash.update(whole);
      texts.set(name, whole.toString("utf8"));
    }
    if (name !== MANIFEST) hashes.set(name, hash.digest("hex"));
  };
  try {
    await pipeline(
      Readable.from(unseal(file, key)),
      createGunzip(),
      async (source: AsyncIterable<Buffer>) => readTar(source, take),
    );
  } catch (error) {
    // What zlib says of a damaged stream is not for people.
    if (String((error as { code?: unknown }).code).startsWith("Z_"))
      throw new ArchiveError("its content is damaged");
    throw error;
  }
  const manifest = texts.get(MANIFEST);
  if (manifest === undefined) throw new ArchiveError("it has no manifest.json");
  const listed = manifestOf(manifest);
  for (const [name, sha256] of hashes)
    if (listed.get(name) !== sha256) throw new ArchiveError(`${name} is not as its manifest says`);
  for (const name of listed.keys())
    if (!hashes.has(name)) throw new ArchiveError(`${name} is missing from it`);
  const yaml = texts.get(PROJECT_YAML);
  if (yaml === undefined) throw new ArchiveError("it has no project.yaml");
  const def = definition(yaml);
  for (const name of texts.keys()) {
    const n = /^sumps\/(\d+)\//.exec(name)?.[1];
    if (n !== undefined && Number(n) >= def.sumps.length)
      throw new ArchiveError(`${name} is of no Sump in it`);
  }
  return { definition: def, sumps: def.sumps.map((_s, i) => sealedSump(texts, i)) };
}
