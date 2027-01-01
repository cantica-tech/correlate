/**
 * Which Sump each catalog entry is (br-PROJ-000008-sJpO9KMY,
 * FR-000367-sJpO9KMY; decided in FEAT-000078-sJpO9KMY decision 2): a Sump
 * reports a lasting identity as `id` on `/health`, and the app keeps the one
 * it learned for each catalog Sump in `sump-ids.yaml`, a file of its own in
 * the app's data folder (`~/.correlate`), so the catalog's format stays as it
 * is.
 *
 * An identity is learned at provisioning (kept whatever was there) and
 * otherwise on the first `/health` answer that carries one. A Sump whose
 * image reports none is not checked. A Sump answering with another identity
 * is a confirmed mismatch: its node is disabled with the reason, until an
 * answer with the kept identity (Check Again) or Review the Change…, which keeps
 * the new one. Nothing else is changed or deleted.
 *
 * A damaged file, or one of a newer version, is left exactly as it was: no
 * Sump is checked, and it is said once.
 */
import { existsSync, readFileSync } from "node:fs";
import { parse, stringify } from "yaml";
import { writeAtomic } from "../atomic.js";

/** The file's name in the app's data folder. */
export const SUMP_IDS_FILE = "sump-ids.yaml";

/** The file version this app writes and reads. */
export const SUMP_IDS_VERSION = 1;

/** What a Sump's identity looks like (`correlate_sump.identity`). */
export const SUMP_IDENTITY = /^sump-[0-9a-f]{32}$/;

/** The identity a `/health` answer carries, or null when it carries none. */
export function identityOf(health: unknown): string | null {
  if (typeof health !== "object" || health === null) return null;
  const id = (health as { id?: unknown }).id;
  return typeof id === "string" && SUMP_IDENTITY.test(id) ? id : null;
}

/** An identity, short enough to read in a sentence. */
export function shortIdentity(id: string): string {
  return id.slice(0, 13);
}

/** What reading the file found. */
type Read = { ok: true; ids: Record<string, string> } | { ok: false; problem: string };

/** The kept identities, by catalog ID, in one file. */
export class SumpIds {
  constructor(private readonly file: string) {}

  /** Read the file: none is no identities; anything else that is not a valid file is a problem. */
  read(): Read {
    if (!existsSync(this.file)) return { ok: true, ids: {} };
    let doc: unknown;
    try {
      doc = parse(readFileSync(this.file, "utf8"));
    } catch (error) {
      return { ok: false, problem: `${this.file} cannot be read: ${(error as Error).message}` };
    }
    if (typeof doc !== "object" || doc === null || Array.isArray(doc)) {
      return { ok: false, problem: `${this.file} is not a Sump identities file` };
    }
    const d = doc as { version?: unknown; sumps?: unknown };
    if (typeof d.version === "number" && d.version > SUMP_IDS_VERSION) {
      return {
        ok: false,
        problem: `${this.file} was written by a newer correlate-app (version ${d.version}); it is left as it is`,
      };
    }
    if (d.version !== SUMP_IDS_VERSION) {
      return { ok: false, problem: `${this.file} has no version this app reads` };
    }
    const sumps = d.sumps ?? {};
    if (typeof sumps !== "object" || sumps === null || Array.isArray(sumps)) {
      return { ok: false, problem: `${this.file} has no map of Sumps` };
    }
    for (const [key, value] of Object.entries(sumps)) {
      if (typeof value !== "string" || !SUMP_IDENTITY.test(value))
        return { ok: false, problem: `${this.file} is damaged: ${key} has no valid identity` };
    }
    return { ok: true, ids: { ...(sumps as Record<string, string>) } };
  }

  /** Keep `identity` for the catalog Sump `id`; false when the file cannot be read (left as it is). */
  set(id: string, identity: string): boolean {
    const read = this.read();
    if (!read.ok) return false;
    if (read.ids[id] === identity) return true;
    writeAtomic(
      this.file,
      stringify({ version: SUMP_IDS_VERSION, sumps: { ...read.ids, [id]: identity } }),
    );
    return true;
  }
}

/** A Sump answering as another one: what was kept and what it said. */
export interface Mismatch {
  expected: string;
  got: string;
}

/** What Review the Change… answers. */
export type AcceptResult = { ok: true } | { ok: false; message: string };

/** The check of each `/health` answer against the kept identities. */
export class IdentityCheck {
  private readonly mismatches = new Map<string, Mismatch>();
  private told = false;

  constructor(
    private readonly ids: SumpIds,
    private readonly deps: {
      /** A Sump's mismatch began or ended: tell the windows. */
      changed?: () => void;
      /** Say something in the status bar (the file cannot be read). */
      notify?: (text: string) => void;
    } = {},
  ) {}

  /** The kept identities, or null (said once) when the file cannot be read. */
  private kept(): Record<string, string> | null {
    const read = this.ids.read();
    if (read.ok) return read.ids;
    if (!this.told) {
      this.told = true;
      this.deps.notify?.(`Sumps are not checked for who answers: ${read.problem}.`);
    }
    return null;
  }

  private settle(id: string, mismatch: Mismatch | null): void {
    const before = this.mismatches.get(id);
    if (mismatch) this.mismatches.set(id, mismatch);
    else this.mismatches.delete(id);
    if (before?.got !== mismatch?.got) this.deps.changed?.();
  }

  /**
   * A `/health` answer from the catalog Sump `id`: its identity learned if
   * none is kept, checked if one is; an answer without one is not checked.
   */
  seen(id: string, health: unknown): void {
    const got = identityOf(health);
    const kept = got === null ? null : this.kept();
    const expected = kept?.[id];
    if (got !== null && kept !== null && expected === undefined) this.ids.set(id, got);
    this.settle(
      id,
      got !== null && expected !== undefined && expected !== got ? { expected, got } : null,
    );
  }

  /** At provisioning: the new Sump's identity kept, whatever was kept before. */
  learn(id: string, health: unknown): void {
    const got = identityOf(health);
    if (got === null || this.kept() === null) return;
    this.ids.set(id, got);
    this.settle(id, null);
  }

  /** The Sump `id`'s mismatch, if it answers as another Sump. */
  mismatch(id: string): Mismatch | null {
    return this.mismatches.get(id) ?? null;
  }

  /** Why the Sump `id`'s node is disabled, in the user's words; null when it is not. */
  reason(id: string): string | null {
    const m = this.mismatches.get(id);
    if (!m) return null;
    return `Answers as another Sump (${shortIdentity(m.got)}…, not ${shortIdentity(m.expected)}…): it was reinstalled, or another Sump took its address. Check Again, or Review the Change… to keep it.`;
  }

  /** Review the Change…: the identity it answered with is kept, and its node enabled. */
  accept(id: string): AcceptResult {
    const m = this.mismatches.get(id);
    if (!m)
      return {
        ok: false,
        message: "That Sump answers as the one kept: there is nothing to accept.",
      };
    if (!this.ids.set(id, m.got))
      return {
        ok: false,
        message: "The Sump identities file cannot be read; it is left as it is.",
      };
    this.settle(id, null);
    return { ok: true };
  }
}
