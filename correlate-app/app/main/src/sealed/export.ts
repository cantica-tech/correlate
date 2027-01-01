/**
 * Exporting a project as an encrypted file (FR-000454, FR-000455-sJpO9KMY,
 * ADR-000013). First every Sump is asked what it collects and every host is
 * logged in to, which changes nothing; a host that does not answer is named,
 * and the user decides whether to go on without its key. Only then is a key
 * made on each host and the file written; if any of that fails, the keys
 * already added are taken off their hosts.
 */
import type { SumpEntry } from "../catalog/catalog.js";
import { archiveYaml, type DescribeSump, type ExportPlan } from "../store/archive.js";
import type { StoreSump } from "../store/schema.js";
import { ask, type SumpCall } from "../templates/sump.js";
import { type SealedSump, writeSealed } from "./content.js";
import {
  addExportKey,
  type ExportMark,
  type HostContext,
  hostOfEntry,
  newExportId,
  reachHost,
  removeExportKey,
} from "./hostkeys.js";
import { formatProjectKey, newProjectKey } from "./key.js";
import { readSetup, type SumpSetup } from "./sources.js";

/** What exporting needs of the rest of the app. */
export interface SealedExportDeps {
  hosts: HostContext;
  /** A live Sump of this app's catalog. */
  entry(id: string): SumpEntry | undefined;
  call: SumpCall;
  describe: DescribeSump;
  appVersion: string;
}

/** A Sump as it was found before anything is changed. */
export interface Surveyed {
  sump: StoreSump;
  /** Its catalog entry, for one reached over SSH. */
  entry?: SumpEntry;
  /** Why the file cannot hold a key for it, if it runs on another machine. */
  unreached?: string;
  setup?: SumpSetup;
  /** Why what it collects could not be read. */
  unread?: string;
  private: boolean;
}

async function surveyOne(deps: SealedExportDeps, sump: StoreSump): Promise<Surveyed> {
  // A sub-Sump is reached through its parent, and has no key of its own.
  if (sump.parent !== undefined) return { sump, private: false };
  const entry = deps.entry(sump.id);
  if (!entry || sump.state !== "active") {
    const unread = "it is not connected in this app";
    return { sump, private: false, unread, unreached: unread };
  }
  const remote = entry.kind === "remote";
  const [host, setup, users] = await Promise.all([
    remote
      ? reachHost(deps.hosts, entry).then(
          () => undefined,
          (error: unknown) => (error as Error).message,
        )
      : undefined,
    readSetup(deps.call, sump.id),
    ask<{ private?: boolean }>(deps.call, sump.id, "GET", "/users/summary"),
  ]);
  return {
    sump,
    ...(remote ? { entry } : {}),
    ...(host === undefined ? {} : { unreached: host }),
    ...(setup.ok ? { setup: setup.value } : { unread: setup.message }),
    private: users.ok && users.value.private === true,
  };
}

/** Ask every Sump of the project, and log in to every host; nothing is changed. */
export function surveySumps(
  deps: SealedExportDeps,
  sumps: readonly StoreSump[],
): Promise<Surveyed[]> {
  return Promise.all(sumps.map((s) => surveyOne(deps, s)));
}

/** What an export did. */
export interface SealedExport {
  /** The file's key, as it is shown. */
  key: string;
  /** What the file does not hold, in words. */
  notes: string[];
}

/** Take the keys of `mark` off `hosts`; those that could not be are named. */
async function rollBack(
  deps: SealedExportDeps,
  hosts: readonly SumpEntry[],
  mark: ExportMark,
): Promise<string[]> {
  const left = await Promise.all(
    hosts.map((entry) =>
      removeExportKey(deps.hosts, entry, mark.id).then(
        () => [],
        () => [entry.name],
      ),
    ),
  );
  return left.flat();
}

/**
 * Write the planned project to `target` with a key for each host `surveyed`
 * found. A failure leaves no file, and no key on a host that still answers.
 */
export async function exportSealed(
  deps: SealedExportDeps,
  plan: ExportPlan,
  surveyed: readonly Surveyed[],
  target: string,
  at = new Date(),
): Promise<SealedExport> {
  const mark: ExportMark = { id: newExportId(), project: plan.project.name, at };
  const hosts = new Map<string, SumpEntry>();
  for (const s of surveyed)
    if (s.entry && s.unreached === undefined && !hosts.has(hostOfEntry(s.entry)))
      hosts.set(hostOfEntry(s.entry), s.entry);
  const keys = new Map<string, string>();
  const made = await Promise.allSettled(
    [...hosts].map(async ([host, entry]) => {
      try {
        keys.set(host, await addExportKey(deps.hosts, entry, mark));
      } catch (error) {
        throw new Error(`${entry.name}: ${(error as Error).message}`);
      }
    }),
  );
  const key = newProjectKey();
  try {
    const failed = made.find((m) => m.status === "rejected");
    if (failed) throw new Error(`No key could be added on ${(failed.reason as Error).message}`);
    await writeSealed(target, key, {
      yaml: archiveYaml(plan, deps.describe, at),
      sumps: surveyed.map((s): SealedSump => {
        const sshKey = s.entry ? keys.get(hostOfEntry(s.entry)) : undefined;
        return {
          ...(s.entry?.hostKey ? { hostKey: s.entry.hostKey } : {}),
          ...(s.private ? { private: true } : {}),
          ...(s.setup ?? {}),
          ...(sshKey ? { sshKey } : {}),
        };
      }),
      files: plan.files,
      appVersion: deps.appVersion,
      at,
    });
  } catch (error) {
    const added = [...hosts].filter(([host]) => keys.has(host)).map(([, entry]) => entry);
    const left = await rollBack(deps, added, mark);
    throw new Error(
      `${(error as Error).message}. Nothing was exported.${
        left.length > 0
          ? ` The key made for it is still on the host of ${left.join(", ")}: revoke it in Sump Settings….`
          : ""
      }`,
    );
  }
  const notes = surveyed.flatMap((s) => {
    const label = s.sump.label;
    if (s.sump.parent !== undefined) return [];
    const out: string[] = [];
    if (s.unreached !== undefined) out.push(`${label}: without an SSH key.`);
    else if (!s.entry) out.push(`${label} runs on this computer: others cannot reach it.`);
    if (s.unread !== undefined)
      out.push(`${label}: only the names of its data sources and events.`);
    if (s.private) out.push(`${label} is private: give its access key too.`);
    if (s.setup?.sources.streams.some((x) => x.kind === "logsump"))
      out.push(`${label} collects from a log-sump server: its API key is asked for at import.`);
    return out;
  });
  return { key: formatProjectKey(key), notes };
}
