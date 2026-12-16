/**
 * Deleting a Sump, or a project with its Sumps (Phase 3 of the
 * correlate-sidebar roadmap, REQ-000071-sJpO9KMY; br-SUMP-000004,
 * br-PROJ-000005, br-PROJ-000009-sJpO9KMY).
 *
 * In order: the recording on the Sump stopped and saved into its project (if
 * that fails, nothing is uninstalled); the Sump marked `uninstalling` on disk
 * (ADR-000009); the uninstall; then, only once it succeeded, the Sump removed
 * from its project. A failed uninstall puts the Sump back, with the error.
 * Deleting a project does this for each of its Sumps, then keeps its metrics
 * in the orphaned area; if any step fails, the project stays.
 *
 * At start, a Sump still marked was cut off by a stop: retired in the catalog
 * or gone from its host, its removal is finished; still on its host, it is put
 * back; its host not answering, it stays marked and is checked next start.
 */
import { StoreError } from "./store.js";
import type { Workspace } from "./workspace.js";

/** A step's outcome. */
export type Outcome = { ok: true } | { ok: false; message: string };

/** What deleting needs from the rest of the app. */
export interface UninstallDeps {
  /** Stop and save the recording on `sump`, if one runs there (into its project). */
  stopRecording(sump: string): Promise<Outcome>;
  /** Uninstall the Sump from its host (confirmed: the user already was asked). */
  uninstall(sump: string): Promise<Outcome>;
  /** Tell the windows the store changed. */
  changed(): void;
  /** The catalog's name for a Sump in no project (the status bar's Uninstall Sump…). */
  nameOf?(sump: string): string | undefined;
}

/** What recovery at start needs. */
export interface RecoveryDeps {
  /** The catalog already shows it retired: the uninstall finished. */
  isRetired(sump: string): boolean;
  /** Whether the Sump still runs on its host: answers, refuses, or cannot be told. */
  hostState(sump: string): Promise<"there" | "gone" | "unknown">;
}

/** One step of a project's deletion, for the dialog that lists them. */
export interface Step {
  what: string;
  ok: boolean;
  message?: string;
}

/** The outcome of deleting a project. */
export interface ProjectDeletion {
  ok: boolean;
  steps: Step[];
  /** Where its metrics were kept, once deleted. */
  orphan?: string;
}

const why = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Delete one Sump: stopped, marked, uninstalled, then removed from its project. */
export async function deleteSump(
  workspace: Workspace,
  sump: string,
  deps: UninstallDeps,
): Promise<{ ok: boolean; message: string }> {
  const store = workspace.store;
  const owner = store.ownerOfSump(sump);
  const stored = owner?.sumps.find((s) => s.id === sump);
  if (!owner || !stored) return deleteLoose(sump, deps);
  if (stored.state === "uninstalling")
    throw new StoreError(`${stored.label} is already being uninstalled.`);
  // A parent never leaves a sub-Sump behind (br-FED-000009): until a parent's
  // delete handles them itself, its sub-Sumps are deleted first.
  const children = owner.sumps.filter((s) => s.parent === sump);
  if (children.length > 0)
    return {
      ok: false,
      message: `Nothing was uninstalled: delete ${stored.label}'s sub-Sumps first (${children.map((c) => c.label).join(", ")}).`,
    };
  // An imported Sump never connected here has nothing on this machine to
  // uninstall: it only leaves the project (REQ-000074-sJpO9KMY).
  if (stored.state === "needs-reconnect") {
    store.commitSump(owner.id, sump, () => null);
    deps.changed();
    return {
      ok: true,
      message: `${stored.label} left ${owner.name}; it was never connected here, so nothing was uninstalled.`,
    };
  }
  const stopped = await deps.stopRecording(sump);
  if (!stopped.ok)
    return {
      ok: false,
      message: `Nothing was uninstalled: the recording on ${stored.label} could not be saved: ${stopped.message}`,
    };
  store.commitSump(owner.id, sump, (s) => ({ ...s, state: "uninstalling" }));
  deps.changed();
  let done: Outcome;
  try {
    done = await deps.uninstall(sump);
  } catch (error) {
    done = { ok: false, message: why(error) };
  }
  if (done.ok) store.commitSump(owner.id, sump, () => null);
  else store.commitSump(owner.id, sump, (s) => ({ ...s, state: "active" }));
  deps.changed();
  return done.ok
    ? { ok: true, message: `Uninstalled ${stored.label}; it left ${owner.name}.` }
    : {
        ok: false,
        message: `Could not uninstall ${stored.label}: ${done.message}. It stays in ${owner.name}.`,
      };
}

/**
 * Uninstall a Sump in no project (the status bar's Uninstall Sump…,
 * REQ-000070-sJpO9KMY): its recording stopped and saved first, as for one in
 * a project, with nothing to take it out of.
 */
async function deleteLoose(
  sump: string,
  deps: UninstallDeps,
): Promise<{ ok: boolean; message: string }> {
  const name = deps.nameOf?.(sump) ?? sump;
  const stopped = await deps.stopRecording(sump);
  if (!stopped.ok)
    return {
      ok: false,
      message: `Nothing was uninstalled: the recording on ${name} could not be saved: ${stopped.message}`,
    };
  let done: Outcome;
  try {
    done = await deps.uninstall(sump);
  } catch (error) {
    done = { ok: false, message: why(error) };
  }
  deps.changed();
  return done.ok
    ? { ok: true, message: `Uninstalled ${name}.` }
    : { ok: false, message: `Could not uninstall ${name}: ${done.message}.` };
}

/**
 * Delete a project (br-PROJ-000005): its recording stopped and saved, each
 * of its Sumps uninstalled in turn, then its metrics kept in the orphaned
 * area. Stops at the first failure: the project stays, without the Sumps
 * already uninstalled.
 */
export async function deleteProject(
  workspace: Workspace,
  id: string,
  deps: UninstallDeps,
): Promise<ProjectDeletion> {
  const project = workspace.store.get(id);
  if (!project) throw new StoreError("That project is not in the store any more.");
  const steps: Step[] = [];
  // Each parent's sub-Sumps before the parent (br-PROJ-000005 as narrowed).
  const ordered = [
    ...project.sumps.filter((s) => s.parent !== undefined),
    ...project.sumps.filter((s) => s.parent === undefined),
  ];
  for (const s of ordered) {
    const stopped = await deps.stopRecording(s.id);
    if (!stopped.ok) {
      steps.push({ what: `Save the recording on ${s.label}`, ok: false, message: stopped.message });
      return { ok: false, steps };
    }
  }
  for (const s of ordered) {
    const r = await deleteSump(workspace, s.id, deps);
    steps.push({ what: `Uninstall ${s.label}`, ok: r.ok, ...(r.ok ? {} : { message: r.message }) });
    if (!r.ok) return { ok: false, steps };
  }
  try {
    const orphan = workspace.remove(id);
    steps.push({ what: "Keep its metrics in Orphaned metrics", ok: true });
    deps.changed();
    return { ok: true, steps, orphan };
  } catch (error) {
    steps.push({ what: "Keep its metrics in Orphaned metrics", ok: false, message: why(error) });
    return { ok: false, steps };
  }
}

/** Settle the Sumps a stop left marked `uninstalling`; what the user is told. */
export async function recoverUninstalls(
  workspace: Workspace,
  deps: RecoveryDeps,
): Promise<string[]> {
  const store = workspace.store;
  if (store.mode !== "writable") return [];
  const told: string[] = [];
  for (const project of store.list())
    for (const s of project.sumps) {
      if (s.state !== "uninstalling") continue;
      const state = deps.isRetired(s.id) ? "gone" : await deps.hostState(s.id);
      if (state === "gone") {
        store.commitSump(project.id, s.id, () => null);
        told.push(`Finished removing ${s.label} from ${project.name}: it was uninstalled.`);
      } else if (state === "there") {
        store.commitSump(project.id, s.id, (x) => ({ ...x, state: "active" }));
        told.push(
          `The uninstall of ${s.label} was interrupted: it is still on its host; delete it again.`,
        );
      } else
        told.push(
          `${s.label} is still marked as being uninstalled: its host did not answer; it is checked again at the next start.`,
        );
    }
  return told;
}
