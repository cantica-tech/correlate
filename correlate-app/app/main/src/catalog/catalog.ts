/**
 * The instance catalog (br-SUMP-000001-sJpO9KMY, REQ-000012-sJpO9KMY
 * Requirements 1 and 2): every Sump the app has connected to, one JSON
 * document per Sump in SQLite (`node:sqlite`) at `~/.correlate/catalog.db`,
 * owner-only (decided in FEAT-000013-sJpO9KMY).
 *
 * A Sump is recorded only after a successful connect, deduplicated by id,
 * else by where it is: the local Sump is the one entry with id `local`; a
 * remote one is its SSH target, SSH port and Sump port; a sub-Sump
 * (FR-000323-sJpO9KMY) its parent's catalog id and the parent's id for it,
 * recorded once its parent reports it (br-SUMP-000001, as narrowed for
 * sub-Sumps). Deleting is soft (`retiredAt`), so history stays; retired
 * Sumps are left out of `list()`.
 *
 * A file that is not a database, fails SQLite's integrity check or holds a
 * document that does not validate is refused with `CatalogError("corrupt")`
 * and left untouched. cttc read a corrupt `gateways.json` as empty and saved
 * over it, losing every gateway (cttc BUG-000003-uKKrzikI).
 */
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ensurePrivateDir, restrictToOwner } from "../vault/secure.js";

/** Where the catalog lives unless told otherwise. */
export function defaultCatalogPath(): string {
  return path.join(homedir(), ".correlate", "catalog.db");
}

/** The id of the one local Sump. */
export const LOCAL_ID = "local";

/** The id an uninstalled local Sump is kept under, as history. */
const ARCHIVED_LOCAL = /^local-retired-\d+$/;

/** The catalog's schema version. */
const SCHEMA_VERSION = "1";

/**
 * What a Sump is to this app: on this machine, reached over SSH, or a
 * sub-Sump reached only through its parent (FR-000323-sJpO9KMY).
 */
export type SumpKind = "local" | "remote" | "child";

/** One Sump in the catalog. */
export interface SumpEntry {
  id: string;
  name: string;
  kind: SumpKind;
  /** The Sump's HTTP port on its host (8765 by default). */
  sumpPort: number;
  /** Remote Sumps: `user@host` or `host`, and the SSH port. */
  sshTarget?: string;
  sshPort?: number;
  /** The user name last logged in as. */
  user?: string;
  /** Remote Sumps: the SSH host key pinned at provisioning (`SHA256:...`). */
  hostKey?: string;
  /** Remote Sumps: the vault id of the SSH key (`identity`, or `ssh:<id>`). */
  sshKeyId?: string;
  /**
   * Sub-Sumps (FR-000323-sJpO9KMY): the catalog id of the parent Sump that
   * provisioned it and is the app's only way to it; never SSH of the app's own.
   */
  parentId?: string;
  /** Sub-Sumps: the parent's id for it (`ch-<12 hex>`), as `GET /children` lists it. */
  childId?: string;
  /** Sub-Sumps: the host it runs on, as its parent reaches it. */
  host?: string;
  /** The last audit's finding (br-SUMP-000005-sJpO9KMY). */
  existence?: Existence;
  lastContactAt?: string;
  lastContactResult?: "ok" | "failed";
  addedAt: string;
  lastConnectedAt: string;
  /** Set when retired; the entry stays as history. */
  retiredAt?: string;
}

/** What an audit found about a Sump (br-SUMP-000005-sJpO9KMY). */
export type Existence = "existing" | "unknown" | "absent";

/** What a successful connect tells the catalog. */
export interface ConnectInput {
  id?: string;
  name?: string;
  kind: "local" | "remote";
  sumpPort: number;
  sshTarget?: string;
  sshPort?: number;
  user?: string;
  hostKey?: string;
  sshKeyId?: string;
}

/** What a parent's report tells the catalog of a sub-Sump (FR-000323-sJpO9KMY). */
export interface ChildInput {
  /** The parent's catalog id. */
  parentId: string;
  /** The parent's id for it. */
  childId: string;
  host: string;
  sumpPort: number;
  name?: string;
}

/** Why the catalog refused. */
export type CatalogErrorCode = "corrupt" | "invalid" | "not-found";

/** A catalog refusal; "corrupt" means the file is left exactly as it was. */
export class CatalogError extends Error {
  override readonly name = "CatalogError";

  constructor(
    readonly code: CatalogErrorCode,
    message: string,
  ) {
    super(message);
  }
}

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;

function port(value: unknown): value is number {
  return Number.isInteger(value) && (value as number) >= 1 && (value as number) <= 65535;
}

function text(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "" && value.length <= 256;
}

/** Why `doc` is not a valid entry, or `undefined` when it is. */
export function entryProblem(doc: unknown): string | undefined {
  if (typeof doc !== "object" || doc === null || Array.isArray(doc)) return "not an object";
  const e = doc as Record<string, unknown>;
  const known = new Set([
    "id",
    "name",
    "kind",
    "sumpPort",
    "sshTarget",
    "sshPort",
    "user",
    "hostKey",
    "sshKeyId",
    "parentId",
    "childId",
    "host",
    "existence",
    "lastContactAt",
    "lastContactResult",
    "addedAt",
    "lastConnectedAt",
    "retiredAt",
  ]);
  const extra = Object.keys(e).find((k) => !known.has(k));
  if (extra) return `unknown field ${extra}`;
  if (!text(e.id)) return "id missing";
  if (!text(e.name)) return "name missing";
  if (e.kind !== "local" && e.kind !== "remote" && e.kind !== "child")
    return "kind must be local, remote or child";
  if (!port(e.sumpPort)) return "sumpPort must be 1-65535";
  if (e.kind === "local" && e.id !== LOCAL_ID) {
    // An uninstalled local Sump is kept as history under an archive id.
    if (!(typeof e.id === "string" && ARCHIVED_LOCAL.test(e.id) && e.retiredAt !== undefined)) {
      return `the local Sump's id must be ${LOCAL_ID}`;
    }
  }
  if (e.kind === "child") {
    // A sub-Sump is reached only through its parent: the app holds no key for it.
    if (!text(e.parentId)) return "a sub-Sump needs parentId";
    if (!text(e.childId)) return "a sub-Sump needs childId";
    if (e.parentId === e.id) return "a sub-Sump is not its own parent";
    if (e.host !== undefined && !text(e.host)) return "host must be text";
    if (
      e.sshTarget !== undefined ||
      e.sshPort !== undefined ||
      e.hostKey !== undefined ||
      e.sshKeyId !== undefined
    ) {
      return "a sub-Sump has no SSH target: it is reached through its parent";
    }
    return common(e);
  }
  if (e.parentId !== undefined || e.childId !== undefined || e.host !== undefined) {
    return "only a sub-Sump has a parent";
  }
  if (e.kind === "remote") {
    if (!text(e.sshTarget)) return "a remote Sump needs sshTarget";
    if (e.sshPort !== undefined && !port(e.sshPort)) return "sshPort must be 1-65535";
    if (e.hostKey !== undefined && !/^SHA256:[A-Za-z0-9+/]+$/.test(String(e.hostKey))) {
      return "hostKey must be a SHA256 fingerprint";
    }
    if (e.sshKeyId !== undefined && !text(e.sshKeyId)) return "sshKeyId must be text";
  } else if (
    e.sshTarget !== undefined ||
    e.sshPort !== undefined ||
    e.hostKey !== undefined ||
    e.sshKeyId !== undefined
  ) {
    return "a local Sump has no SSH target";
  }
  return common(e);
}

/** The checks every kind shares. */
function common(e: Record<string, unknown>): string | undefined {
  if (e.user !== undefined && !text(e.user)) return "user must be text";
  if (
    e.existence !== undefined &&
    !["existing", "unknown", "absent"].includes(e.existence as string)
  ) {
    return "existence must be existing, unknown or absent";
  }
  if (
    e.lastContactAt !== undefined &&
    (typeof e.lastContactAt !== "string" || !ISO.test(e.lastContactAt))
  ) {
    return "lastContactAt must be a time";
  }
  if (
    e.lastContactResult !== undefined &&
    e.lastContactResult !== "ok" &&
    e.lastContactResult !== "failed"
  ) {
    return "lastContactResult must be ok or failed";
  }
  for (const field of ["addedAt", "lastConnectedAt"]) {
    if (typeof e[field] !== "string" || !ISO.test(e[field] as string)) return `${field} missing`;
  }
  if (e.retiredAt !== undefined && (typeof e.retiredAt !== "string" || !ISO.test(e.retiredAt))) {
    return "retiredAt must be a time";
  }
  return undefined;
}

/** Whether an entry is a sub-Sump: never probed, forwarded or SSHed to by the app. */
export function isChild(entry: Pick<SumpEntry, "kind"> | undefined): boolean {
  return entry?.kind === "child";
}

/** Where a remote Sump is, for deduplication. */
function place(e: { sshTarget?: string; sshPort?: number; sumpPort: number }): string {
  return `${(e.sshTarget ?? "").toLowerCase()}|${e.sshPort ?? 22}|${e.sumpPort}`;
}

export class Catalog {
  private constructor(
    private readonly db: DatabaseSync,
    readonly file: string,
  ) {}

  /**
   * Open (or create) the catalog at `file`. A corrupt file is refused and
   * left as it is.
   */
  static open(file: string = defaultCatalogPath()): Catalog {
    const fresh = !existsSync(file);
    ensurePrivateDir(path.dirname(file));
    let db: DatabaseSync;
    try {
      db = new DatabaseSync(file);
    } catch (error) {
      throw corrupt(file, error);
    }
    try {
      const check = db.prepare("PRAGMA quick_check").all() as { quick_check: string }[];
      if (check.length !== 1 || check[0]?.quick_check !== "ok") {
        throw new Error(check.map((row) => row.quick_check).join("; "));
      }
      const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as {
        name: string;
      }[];
      const names = new Set(tables.map((t) => t.name));
      if (!fresh && names.size > 0 && !(names.has("meta") && names.has("sumps"))) {
        throw new Error(`unexpected tables: ${[...names].join(", ")}`);
      }
    } catch (error) {
      db.close();
      throw corrupt(file, error);
    }
    db.exec(`
      CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS sumps (id TEXT PRIMARY KEY, document TEXT NOT NULL) STRICT;
    `);
    const version = db.prepare("SELECT value FROM meta WHERE key = 'schema'").get() as
      | { value: string }
      | undefined;
    if (version === undefined) {
      db.prepare("INSERT INTO meta (key, value) VALUES ('schema', ?)").run(SCHEMA_VERSION);
    } else if (version.value !== SCHEMA_VERSION) {
      db.close();
      throw new CatalogError(
        "corrupt",
        `The catalog ${file} has schema ${version.value}; this app reads ${SCHEMA_VERSION}. It is left as is.`,
      );
    }
    if (fresh) restrictToOwner(file, "file");
    const catalog = new Catalog(db, file);
    try {
      catalog.list({ retired: true }); // Every document must read back, or it is refused.
    } catch (error) {
      db.close();
      throw error;
    }
    return catalog;
  }

  /** The Sumps in the catalog; retired ones only when asked. */
  list(options: { retired?: boolean } = {}): SumpEntry[] {
    const rows = this.db.prepare("SELECT id, document FROM sumps ORDER BY id").all() as {
      id: string;
      document: string;
    }[];
    const entries = rows.map((row) => this.parse(row.id, row.document));
    return options.retired ? entries : entries.filter((e) => e.retiredAt === undefined);
  }

  /** One Sump, retired or not, or `undefined`. */
  get(id: string): SumpEntry | undefined {
    const row = this.db.prepare("SELECT document FROM sumps WHERE id = ?").get(id) as
      | { document: string }
      | undefined;
    return row ? this.parse(id, row.document) : undefined;
  }

  /**
   * Record a successful connect: update the Sump it matches (by id, else by
   * where it is), or add it. Reconnecting to a retired Sump by id brings it
   * back.
   */
  recordConnect(input: ConnectInput, now: Date = new Date()): SumpEntry {
    const at = now.toISOString();
    return this.transaction(() => {
      let existing: SumpEntry | undefined;
      if (input.id !== undefined) existing = this.get(input.id);
      else if (input.kind === "local") existing = this.get(LOCAL_ID);
      else existing = this.list().find((e) => e.kind === "remote" && place(e) === place(input));
      const id = existing?.id ?? input.id ?? (input.kind === "local" ? LOCAL_ID : randomUUID());
      const entry: SumpEntry = {
        id,
        name:
          input.name ??
          existing?.name ??
          (input.kind === "local" ? "This machine" : (input.sshTarget as string)),
        kind: input.kind,
        sumpPort: input.sumpPort,
        addedAt: existing?.addedAt ?? at,
        lastConnectedAt: at,
      };
      if (input.kind === "remote") {
        entry.sshTarget = input.sshTarget;
        if (input.sshPort !== undefined) entry.sshPort = input.sshPort;
        const hostKey = input.hostKey ?? existing?.hostKey;
        if (hostKey !== undefined) entry.hostKey = hostKey;
        const sshKeyId = input.sshKeyId ?? existing?.sshKeyId;
        if (sshKeyId !== undefined) entry.sshKeyId = sshKeyId;
      }
      const user = input.user ?? existing?.user;
      if (user !== undefined) entry.user = user;
      // A connect is a contact: the Sump exists.
      entry.existence = "existing";
      entry.lastContactAt = at;
      entry.lastContactResult = "ok";
      this.write(entry);
      return entry;
    });
  }

  /**
   * Record a sub-Sump its parent reports (FR-000323-sJpO9KMY): the live entry
   * with the same parent and child id is updated, else one is added (a
   * retired one stays history: a child id is never reused). No connect of
   * the app's own is involved: the parent is the only way to it.
   */
  recordChild(input: ChildInput, now: Date = new Date()): SumpEntry {
    const at = now.toISOString();
    return this.transaction(() => {
      const existing = this.childOf(input.parentId, input.childId);
      const entry: SumpEntry = {
        id: existing?.id ?? randomUUID(),
        name: existing?.name ?? input.name ?? `${input.host} (sub-Sump)`,
        kind: "child",
        sumpPort: input.sumpPort,
        parentId: input.parentId,
        childId: input.childId,
        host: input.host,
        addedAt: existing?.addedAt ?? at,
        lastConnectedAt: at,
      };
      if (existing?.existence !== undefined) entry.existence = existing.existence;
      this.write(entry);
      return entry;
    });
  }

  /** The live sub-Sump `childId` of parent `parentId`, if the catalog has it. */
  childOf(parentId: string, childId: string): SumpEntry | undefined {
    return this.list().find(
      (e) => e.kind === "child" && e.parentId === parentId && e.childId === childId,
    );
  }

  /** The live sub-Sumps of parent `parentId`. */
  childrenOf(parentId: string): SumpEntry[] {
    return this.list().filter((e) => e.kind === "child" && e.parentId === parentId);
  }

  /** Change a live Sump's name, or a remote Sump's pinned host key or SSH key id. */
  amend(
    id: string,
    patch: {
      name?: string;
      hostKey?: string;
      sshKeyId?: string;
      existence?: Existence;
      lastContactAt?: string;
      lastContactResult?: "ok" | "failed";
    },
  ): SumpEntry {
    return this.transaction(() => {
      const entry = this.get(id);
      if (!entry || entry.retiredAt !== undefined) {
        throw new CatalogError("not-found", `No live Sump ${id} in the catalog.`);
      }
      const next: SumpEntry = { ...entry };
      if (patch.name !== undefined) next.name = patch.name.trim();
      if (patch.hostKey !== undefined) next.hostKey = patch.hostKey;
      if (patch.sshKeyId !== undefined) next.sshKeyId = patch.sshKeyId;
      if (patch.existence !== undefined) next.existence = patch.existence;
      if (patch.lastContactAt !== undefined) next.lastContactAt = patch.lastContactAt;
      if (patch.lastContactResult !== undefined) next.lastContactResult = patch.lastContactResult;
      this.write(next);
      return next;
    });
  }

  /**
   * Keep a retired local Sump as history under `local-retired-<time>`, so a
   * new local Sump can be provisioned (br-SUMP-000002-sJpO9KMY). Returns the
   * archive id, or `undefined` when there is no retired local Sump.
   */
  archiveRetiredLocal(now: Date = new Date()): string | undefined {
    return this.transaction(() => {
      const entry = this.get(LOCAL_ID);
      if (!entry || entry.retiredAt === undefined) return undefined;
      const id = `local-retired-${now.getTime()}`;
      this.write({ ...entry, id });
      this.db.prepare("DELETE FROM sumps WHERE id = ?").run(LOCAL_ID);
      return id;
    });
  }

  /** Retire a Sump: hidden from pickers, kept as history. */
  retire(id: string, now: Date = new Date()): SumpEntry {
    return this.transaction(() => {
      const entry = this.get(id);
      if (!entry) throw new CatalogError("not-found", `No Sump ${id} in the catalog.`);
      if (entry.retiredAt === undefined) entry.retiredAt = now.toISOString();
      this.write(entry);
      return entry;
    });
  }

  /** The Sump the last window was on, if it is still in the catalog and not retired. */
  lastActive(): string | undefined {
    const row = this.db.prepare("SELECT value FROM meta WHERE key = 'last_active'").get() as
      | { value: string }
      | undefined;
    const entry = row ? this.get(row.value) : undefined;
    return entry && entry.retiredAt === undefined ? entry.id : undefined;
  }

  /** Remember the Sump a window made active, for the next window. */
  setLastActive(id: string): void {
    this.db
      .prepare(
        "INSERT INTO meta (key, value) VALUES ('last_active', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      )
      .run(id);
  }

  close(): void {
    this.db.close();
  }

  private write(entry: SumpEntry): void {
    const problem = entryProblem(entry);
    if (problem) throw new CatalogError("invalid", `Sump ${entry.id}: ${problem}.`);
    this.db
      .prepare(
        "INSERT INTO sumps (id, document) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET document = excluded.document",
      )
      .run(entry.id, JSON.stringify(entry));
  }

  private parse(id: string, document: string): SumpEntry {
    let doc: unknown;
    try {
      doc = JSON.parse(document);
    } catch {
      throw new CatalogError(
        "corrupt",
        `The catalog ${this.file}: Sump ${id} is not JSON; it is left as is.`,
      );
    }
    const problem = entryProblem(doc) ?? ((doc as SumpEntry).id !== id ? "id mismatch" : undefined);
    if (problem) {
      throw new CatalogError(
        "corrupt",
        `The catalog ${this.file}: Sump ${id}: ${problem}; it is left as is.`,
      );
    }
    return doc as SumpEntry;
  }

  private transaction<T>(work: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = work();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
}

function corrupt(file: string, error: unknown): CatalogError {
  const why = error instanceof Error ? error.message : String(error);
  return new CatalogError(
    "corrupt",
    `The catalog ${file} cannot be read (${why}); it is left as is.`,
  );
}
