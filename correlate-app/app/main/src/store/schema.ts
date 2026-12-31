/**
 * The project store's file, `store.yaml` (br-PROJ-000002-sJpO9KMY; design
 * `docs/design/correlate-sidebar.md` section 11.2): `schema: correlate-store`,
 * `version: 2`, the projects with stable IDs, their Sumps (each in one
 * project only, br-PROJ-000004), metrics and external references, the
 * session, and the record of what was migrated (br-PROJ-000003).
 *
 * Version 2 (FR-000323-sJpO9KMY; `docs/design/hierarchical-sumps.md`
 * section 9.4) lets a Sump be a sub-Sump: `parent` (its parent's catalog id)
 * and `child` (the parent's id for it). A sub-Sump is in its parent's
 * project, its parent has no parent, and it is never a project's selected
 * Sump. A version-1 store reads as version 2 with nothing else changed.
 * The state `orphaned` (FR-000341-sJpO9KMY) is part of version 2, as the
 * design's section 9.4 lists it: a sub-Sump whose parent left the project,
 * kept with no parent.
 *
 * Pure: reading and writing the text. Reading is strict: anything that is
 * not a version-1 or version-2 store is refused with the reason, and a
 * higher version is told apart, so the caller keeps the file instead of
 * overwriting it (br-PROJ-000002).
 */
import { randomBytes } from "node:crypto";
import { parse, stringify } from "yaml";

/** The store's schema name. */
export const STORE_SCHEMA = "correlate-store";
/** The store version this app writes; it also reads version 1 (FR-000323-sJpO9KMY). */
export const STORE_VERSION = 2;

/** The oldest store version this app reads, migrated to `STORE_VERSION` as it is read. */
export const OLDEST_STORE_VERSION = 1;

/** A track's settings in the analysis view (as a `.correlator` project's). */
export interface Track {
  /** Seconds its data is shifted by, signed. */
  delaySecs: number;
  hidden: boolean;
}

/** Per container name. */
export type Tracks = Record<string, Track>;

/** A data stream or an event of a Sump, as last known. */
export interface Named {
  id: string;
  name: string;
}

/**
 * Where a Sump is in its life in the store (br-SUMP-000004: `uninstalling`
 * before it goes). `orphaned` (FR-000341-sJpO9KMY): a sub-Sump whose parent
 * was taken out of the project while unreachable; it has no parent any more,
 * keeps running on its host, and is reached again only by Reconnect….
 */
export type SumpState = "active" | "uninstalling" | "needs-reconnect" | "orphaned";

/** A Sump of a project: the catalog's ID; its keys stay in the vault. */
export interface StoreSump {
  id: string;
  /** `user@host`, or the catalog's name for a local Sump. */
  label: string;
  state: SumpState;
  streams: Named[];
  events: Named[];
  /**
   * Where an imported Sump runs, for Reconnect… (REQ-000074-sJpO9KMY): its
   * SSH target (`user@host`), SSH port and HTTP port; never a key. An
   * orphaned sub-Sump's, as its lost parent last reported it (FR-000341-sJpO9KMY).
   */
  remote?: SumpRemote;
  /**
   * A sub-Sump's parent: the catalog ID of a Sump of the same project, itself
   * with no parent (FR-000323-sJpO9KMY, br-PROJ-000004).
   */
  parent?: string;
  /** A sub-Sump's ID at its parent (`ch-<12 hex>`). */
  child?: string;
}

/** A remote Sump's address, as an archive carries it. */
export interface SumpRemote {
  target: string;
  sshPort: number;
  sumpPort: number;
}

/** A metric file the project owns, under its folder in `metrics/`. */
export interface StoreMetric {
  id: string;
  /** Relative to the project's folder, `/`-separated. */
  path: string;
  tracks: Tracks;
}

/**
 * A file in the orphaned area the store keeps per-file data for: it moved
 * there from a project with its tracks (REQ-000073-sJpO9KMY).
 */
export interface StoreOrphan {
  /** Relative to the orphaned area, `/`-separated. */
  path: string;
  tracks: Tracks;
}

/** A file outside the store a migrated project referenced; never moved (br-PROJ-000003). */
export interface StoreExternal {
  id: string;
  /** Absolute. */
  path: string;
  /** The folder it shows in, relative to the project's folder, `/`-separated; "" at the top. */
  folder: string;
  tracks: Tracks;
}

/** A project. */
export interface StoreProject {
  /** Stable: a rename never changes it. */
  id: string;
  /** Also its folder's name under `metrics/`. */
  name: string;
  /** ISO time. */
  created: string;
  sumps: StoreSump[];
  selectedSump: string | null;
  metrics: StoreMetric[];
  external: StoreExternal[];
}

/**
 * An open tab (REQ-000077-sJpO9KMY): a project's (`id` its ID), a metric
 * file's (`id` its tree row, `m:…`, `o:…` or `x:…`), or a Sump's log
 * (`id` `l:<project>:<sump>`, REQ-000123-sJpO9KMY).
 */
export interface StoreTab {
  kind: "project" | "metric" | "sumplog";
  id: string;
  /** A project tab's data stream, to restore (REQ-000080-sJpO9KMY). */
  stream?: string;
}

/** What was open, to restore. */
export interface StoreSession {
  panels: string[];
  tabs: StoreTab[];
  active: number;
  /** The project selected in the tree, apart from the tabs (REQ-000077-sJpO9KMY). */
  selected?: string | null;
}

/** A `.correlator` file migrated, and the content it had (sha-256). */
export interface MigrationRecord {
  source: string;
  sha256: string;
  project: string;
  /** ISO time. */
  at: string;
}

/** The whole store. */
export interface StoreData {
  schema: typeof STORE_SCHEMA;
  version: typeof STORE_VERSION;
  projects: StoreProject[];
  session: StoreSession;
  migrated: MigrationRecord[];
  /** Per-file data of orphaned files; absent in stores written before Phase 4. */
  orphans: StoreOrphan[];
}

/** An empty store. */
export function emptyStore(): StoreData {
  return {
    schema: STORE_SCHEMA,
    version: STORE_VERSION,
    projects: [],
    session: { panels: [], tabs: [], active: 0 },
    migrated: [],
    orphans: [],
  };
}

/** A new ID: `prefix-` and 12 hex digits. */
export function newId(prefix: string): string {
  return `${prefix}-${randomBytes(6).toString("hex")}`;
}

/** Why a text is not a store this app can use. */
export class StoreFormatError extends Error {
  /** True when the store is of a higher version: made by a newer app, to be kept as it is. */
  readonly newer: boolean;
  constructor(message: string, newer = false) {
    super(message);
    this.name = "StoreFormatError";
    this.newer = newer;
  }
}

type Obj = Record<string, unknown>;

function obj(value: unknown, what: string): Obj {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new StoreFormatError(`${what} is not a mapping`);
  return value as Obj;
}

function str(value: unknown, what: string): string {
  if (typeof value !== "string" || value.length === 0)
    throw new StoreFormatError(`${what} is not text`);
  return value;
}

function list(value: unknown, what: string): unknown[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new StoreFormatError(`${what} is not a list`);
  return value;
}

function tracks(value: unknown, what: string): Tracks {
  if (value === undefined || value === null) return {};
  const out: Tracks = {};
  for (const [container, t] of Object.entries(obj(value, what))) {
    const track = obj(t, `${what} ${container}`);
    const delay = Number(track.delaySecs ?? 0);
    out[container] = {
      delaySecs: Number.isFinite(delay) ? delay : 0,
      hidden: track.hidden === true,
    };
  }
  return out;
}

function named(value: unknown, what: string): Named[] {
  return list(value, what).map((n, i) => {
    const o = obj(n, `${what} ${i + 1}`);
    return { id: str(o.id, `${what} ${i + 1}'s id`), name: str(o.name, `${what} ${i + 1}'s name`) };
  });
}

/** A remote Sump's address; ports are whole numbers from 1 to 65535. */
export function remote(value: unknown, what: string): SumpRemote {
  const o = obj(value, `${what}'s address`);
  const port = (v: unknown, which: string) => {
    const n = Number(v);
    if (!Number.isInteger(n) || n < 1 || n > 65535)
      throw new StoreFormatError(`${what}'s ${which} is not a port`);
    return n;
  };
  return {
    target: str(o.target, `${what}'s SSH target`),
    sshPort: port(o.sshPort ?? 22, "SSH port"),
    sumpPort: port(o.sumpPort ?? 8765, "Sump port"),
  };
}

const SUMP_STATES: readonly SumpState[] = ["active", "uninstalling", "needs-reconnect", "orphaned"];

function project(value: unknown, n: number): StoreProject {
  const p = obj(value, `project ${n}`);
  const name = str(p.name, `project ${n}'s name`);
  const sumps = list(p.sumps, `${name}'s sumps`).map((s, i) => {
    const o = obj(s, `${name}'s Sump ${i + 1}`);
    const state = String(o.state ?? "active") as SumpState;
    if (!SUMP_STATES.includes(state))
      throw new StoreFormatError(`${name}'s Sump ${i + 1} has the state ${state}`);
    return {
      id: str(o.id, `${name}'s Sump ${i + 1}'s id`),
      label: str(o.label, `${name}'s Sump ${i + 1}'s label`),
      state,
      streams: named(o.streams, `${name}'s streams`),
      events: named(o.events, `${name}'s events`),
      ...(o.remote == null ? {} : { remote: remote(o.remote, `${name}'s Sump ${i + 1}`) }),
      ...(o.parent == null ? {} : { parent: str(o.parent, `${name}'s Sump ${i + 1}'s parent`) }),
      ...(o.child == null ? {} : { child: str(o.child, `${name}'s Sump ${i + 1}'s child id`) }),
    };
  });
  const selected = p.selectedSump == null ? null : str(p.selectedSump, `${name}'s selected Sump`);
  const problem = hierarchyProblem({ name, sumps, selectedSump: selected });
  if (problem) throw new StoreFormatError(problem);
  return {
    id: str(p.id, `project ${n}'s id`),
    name,
    created: str(p.created, `${name}'s creation time`),
    sumps,
    selectedSump: selected && sumps.some((s) => s.id === selected) ? selected : null,
    metrics: list(p.metrics, `${name}'s metrics`).map((m, i) => {
      const o = obj(m, `${name}'s metric ${i + 1}`);
      return {
        id: str(o.id, `${name}'s metric ${i + 1}'s id`),
        path: str(o.path, `${name}'s metric ${i + 1}'s path`),
        tracks: tracks(o.tracks, `${name}'s metric ${i + 1}'s tracks`),
      };
    }),
    external: list(p.external, `${name}'s external files`).map((e, i) => {
      const o = obj(e, `${name}'s external file ${i + 1}`);
      return {
        id: str(o.id, `${name}'s external file ${i + 1}'s id`),
        path: str(o.path, `${name}'s external file ${i + 1}'s path`),
        folder: typeof o.folder === "string" ? o.folder : "",
        tracks: tracks(o.tracks, `${name}'s external file ${i + 1}'s tracks`),
      };
    }),
  };
}

/**
 * Why a project's Sumps break the hierarchy (FR-000323-sJpO9KMY,
 * br-PROJ-000004): a sub-Sump whose parent is not in the same project, a
 * parent that itself has a parent, a sub-Sump without its ID at the parent
 * (or that ID on a Sump with no parent), a selected Sump that has a
 * parent, or an orphaned sub-Sump that still has a parent (FR-000341-sJpO9KMY:
 * orphaned means its parent is gone). `undefined` when there is none.
 */
export function hierarchyProblem(
  project: Pick<StoreProject, "name" | "sumps" | "selectedSump">,
): string | undefined {
  const byId = new Map(project.sumps.map((s) => [s.id, s]));
  for (const s of project.sumps) {
    if (s.state === "orphaned" && s.parent !== undefined)
      return `${project.name}'s Sump ${s.label} is orphaned but has a parent`;
    if (s.parent === undefined) {
      if (s.child !== undefined)
        return `${project.name}'s Sump ${s.label} has a child id but no parent`;
      continue;
    }
    if (s.child === undefined)
      return `${project.name}'s sub-Sump ${s.label} has no child id at its parent`;
    const parent = byId.get(s.parent);
    if (!parent)
      return `${project.name}'s sub-Sump ${s.label} has its parent ${s.parent} outside the project`;
    if (parent.id === s.id) return `${project.name}'s sub-Sump ${s.label} is its own parent`;
    if (parent.parent !== undefined)
      return `${project.name}'s sub-Sump ${s.label} has a parent, ${parent.label}, that itself has a parent`;
  }
  const selected = project.selectedSump ? byId.get(project.selectedSump) : undefined;
  if (selected?.parent !== undefined)
    return `${project.name}'s selected Sump ${selected.label} is a sub-Sump`;
  return undefined;
}

/**
 * A session (what was open) as a store or an app's own session file holds
 * it; nothing there is lost by reading it: unknown tabs are left out, and an
 * active tab out of range is the first.
 */
export function parseSession(raw: unknown): StoreSession {
  const sess = raw == null ? {} : obj(raw, "the session");
  const tabs = list(sess.tabs, "the tabs").flatMap((t) => {
    const o = obj(t, "a tab");
    if (o.kind !== "project" && o.kind !== "metric" && o.kind !== "sumplog") return [];
    const tab: StoreTab = { kind: o.kind, id: str(o.id, "a tab's id") };
    if (typeof o.stream === "string" && o.stream) tab.stream = o.stream;
    return [tab];
  }) as StoreTab[];
  const active = Number(sess.active ?? 0);
  return {
    panels: list(sess.panels, "the panels").filter((p): p is string => typeof p === "string"),
    tabs,
    active:
      Number.isInteger(active) && active >= 0 && active < Math.max(tabs.length, 1) ? active : 0,
    ...(typeof sess.selected === "string" ? { selected: sess.selected } : {}),
  };
}

/**
 * Read a store's text, and the version it was written as (1 is migrated to
 * 2 as it is read, nothing else changing; FR-000323-sJpO9KMY). Throws
 * `StoreFormatError` when it is not a store this app reads.
 */
export function parseStoreVersioned(text: string): { data: StoreData; from: number } {
  let raw: unknown;
  try {
    raw = parse(text, { uniqueKeys: true, maxAliasCount: 0 });
  } catch (error) {
    throw new StoreFormatError(`not YAML: ${(error as Error).message.split("\n")[0]}`);
  }
  const r = obj(raw, "the store");
  if (r.schema !== STORE_SCHEMA) throw new StoreFormatError(`not a ${STORE_SCHEMA} file`);
  if (typeof r.version !== "number" || !Number.isInteger(r.version))
    throw new StoreFormatError("its version is not a number");
  if (r.version > STORE_VERSION)
    throw new StoreFormatError(`made by a newer correlate-app (version ${r.version})`, true);
  if (r.version < OLDEST_STORE_VERSION)
    throw new StoreFormatError(
      `version ${r.version} is not read (${OLDEST_STORE_VERSION} to ${STORE_VERSION} are)`,
    );
  const from = r.version;
  const projects = list(r.projects, "projects").map((p, i) => project(p, i + 1));
  const ids = new Set<string>();
  const sumps = new Map<string, string>();
  for (const p of projects) {
    if (ids.has(p.id)) throw new StoreFormatError(`two projects have the id ${p.id}`);
    ids.add(p.id);
    for (const s of p.sumps) {
      const other = sumps.get(s.id);
      if (other) throw new StoreFormatError(`the Sump ${s.label} is in ${other} and ${p.name}`);
      sumps.set(s.id, p.name);
    }
  }
  const data: StoreData = {
    schema: STORE_SCHEMA,
    version: STORE_VERSION,
    projects,
    session: parseSession(r.session),
    migrated: list(r.migrated, "the migrations").map((m, i) => {
      const o = obj(m, `migration ${i + 1}`);
      return {
        source: str(o.source, `migration ${i + 1}'s source`),
        sha256: str(o.sha256, `migration ${i + 1}'s sha256`),
        project: str(o.project, `migration ${i + 1}'s project`),
        at: str(o.at, `migration ${i + 1}'s time`),
      };
    }),
    orphans: list(r.orphans, "the orphaned files").map((m, i) => {
      const o = obj(m, `orphaned file ${i + 1}`);
      return {
        path: str(o.path, `orphaned file ${i + 1}'s path`),
        tracks: tracks(o.tracks, `orphaned file ${i + 1}'s tracks`),
      };
    }),
  };
  return { data, from };
}

/**
 * Read a store's text (version 1 or 2, read as 2); throws `StoreFormatError`
 * when it is not a store this app reads.
 */
export function parseStore(text: string): StoreData {
  return parseStoreVersioned(text).data;
}

/** A store's text: plain YAML 1.2, no custom tags or aliases. */
export function writeStore(data: StoreData): string {
  return stringify(data, { aliasDuplicateObjects: false, lineWidth: 0 });
}
