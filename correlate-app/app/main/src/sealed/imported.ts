/**
 * Importing an encrypted project file (FR-000456, FR-000457-sJpO9KMY,
 * ADR-000013), and what its Sumps wait for until they are connected. The file
 * is read whole and checked before anything is written. Each Sump's SSH key
 * then goes into this app's vault under the imported Sump's ID, and what the
 * Sump collects and watches (never a secret) into `imported/` beside the
 * project store, until it is connected or leaves the project.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { writeAtomic } from "../atomic.js";
import { sshKeyIdFor } from "../provision/remote.js";
import {
  adoptStaged,
  type ImportAnswer,
  importedIds,
  nameRefused,
  stagingFolder,
} from "../store/archive.js";
import { type ProjectStore, StoreError } from "../store/store.js";
import type { Vault } from "../vault/vault.js";
import { readSealed, type SealedSump } from "./content.js";
import { parseProjectKey } from "./key.js";
import { eventsProblem, type SumpSetup, sourcesProblem } from "./sources.js";

/** The folder beside the store. */
export const IMPORTED_DIR = "imported";
const FILE = /^(imp-[0-9a-f]{12})\.json$/;

/** What an imported Sump waits for, besides its key. */
export interface ImportedSetup {
  hostKey?: string;
  private?: boolean;
  setup?: SumpSetup;
}

/** An imported Sump as its panel shows it. */
export interface ImportedView {
  /** This app holds the SSH key it came with. */
  key: boolean;
  /** It is joined with its access key. */
  private: boolean;
  /** The log-sump servers whose API key is asked for, by address. */
  servers: string[];
}

/** The imported Sumps not connected yet. */
export class ImportedSumps {
  private readonly dir: string;

  constructor(
    storeDir: string,
    private readonly vault: Vault | undefined,
  ) {
    this.dir = path.join(storeDir, IMPORTED_DIR);
  }

  private file(id: string): string {
    return path.join(this.dir, `${id}.json`);
  }

  /** Throws when the vault cannot take a key now. */
  ready(): Vault {
    const vault = this.vault;
    if (!vault) throw new StoreError("The key vault is not available.");
    if (vault.state === "none" && !vault.needsPassphrase()) vault.create();
    if (vault.state !== "unlocked")
      throw new StoreError("The key vault is locked: unlock it to import the project's keys.");
    return vault;
  }

  /** Keep what an imported Sump came with. */
  keep(id: string, sump: SealedSump): void {
    if (sump.sshKey) this.ready().put(sshKeyIdFor(id), sump.sshKey);
    const setup: ImportedSetup = {
      ...(sump.hostKey ? { hostKey: sump.hostKey } : {}),
      ...(sump.private ? { private: true } : {}),
      ...(sump.sources ? { setup: { sources: sump.sources, events: sump.events ?? [] } } : {}),
    };
    // With its file, its key is found again when it leaves the project.
    if (!sump.sshKey && Object.keys(setup).length === 0) return;
    mkdirSync(this.dir, { recursive: true });
    writeAtomic(this.file(id), `${JSON.stringify(setup, null, 2)}\n`);
  }

  /** What it waits for; nothing for a Sump that did not come so, or a damaged file. */
  get(id: string): ImportedSetup {
    if (!FILE.test(`${id}.json`) || !existsSync(this.file(id))) return {};
    try {
      const raw = JSON.parse(readFileSync(this.file(id), "utf8")) as ImportedSetup;
      const setup = raw.setup;
      if (setup && (sourcesProblem(setup.sources) || eventsProblem(setup.events))) return {};
      return raw;
    } catch {
      return {};
    }
  }

  private hasKey(id: string): boolean {
    return (this.vault?.state ?? "none") !== "none" && this.vault?.has(sshKeyIdFor(id)) === true;
  }

  /** The SSH key it came with, or undefined. */
  key(id: string): string | undefined {
    return FILE.test(`${id}.json`) && this.hasKey(id)
      ? this.ready().get(sshKeyIdFor(id))
      : undefined;
  }

  /** What its panel shows; undefined when it came without a key. */
  view(id: string): ImportedView | undefined {
    if (!FILE.test(`${id}.json`) || !this.hasKey(id)) return undefined;
    const kept = this.get(id);
    const streams = kept.setup?.sources.streams ?? [];
    return {
      key: true,
      private: kept.private === true,
      servers: [...new Set(streams.flatMap((s) => (s.kind === "logsump" ? [s.url] : [])))],
    };
  }

  /** Forget a Sump: its key and what it waited for. */
  forget(id: string): void {
    if (!FILE.test(`${id}.json`)) return;
    if (this.hasKey(id)) this.vault?.remove(sshKeyIdFor(id));
    rmSync(this.file(id), { force: true });
  }

  /** Forget those of `ids` no project holds any more: connected, or taken out. */
  sweep(store: ProjectStore, ids: Iterable<string> = this.kept()): void {
    if (store.mode !== "writable") return;
    for (const id of ids) if (!store.ownerOfSump(id)) this.forget(id);
  }

  private kept(): string[] {
    if (!existsSync(this.dir)) return [];
    return readdirSync(this.dir).flatMap((f) => FILE.exec(f)?.[1] ?? []);
  }
}

/**
 * Import the encrypted `file` with its key, as `importArchive` does a `.zip`:
 * a name taken answers a free one, and nothing is written.
 */
export async function importSealed(
  store: ProjectStore,
  imported: ImportedSumps,
  file: string,
  keyText: string,
  name?: string,
): Promise<ImportAnswer> {
  if (store.mode !== "writable")
    throw new StoreError("The project store cannot be changed here: the status bar says why.");
  const key = parseProjectKey(keyText);
  const { definition: def, sumps } = await readSealed(file, key);
  const wanted = (name ?? def.name).normalize("NFC");
  const refused = nameRefused(store, wanted);
  if (refused) return refused;
  if (sumps.some((s) => s.sshKey)) imported.ready();
  const ids = importedIds(def);
  const staged = stagingFolder(store);
  try {
    // Read again, each chunk checked again, its metric files now written.
    await readSealed(file, key, { staged });
    for (const [i, sump] of sumps.entries()) imported.keep(ids[i] as string, sump);
    return adoptStaged(store, def, wanted, staged, ids);
  } catch (error) {
    rmSync(staged, { recursive: true, force: true });
    for (const id of ids) imported.forget(id);
    throw error;
  }
}
