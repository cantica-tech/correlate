/**
 * Deleting a Sump, or a project with its Sumps (Phase 3 of the
 * correlate-sidebar roadmap, REQ-000071-sJpO9KMY; br-SUMP-000004,
 * br-PROJ-000005, br-PROJ-000009-sJpO9KMY).
 *
 * In order: the recording on the Sump abandoned, discarded unsaved, as the
 * confirmation the user said yes to named it (br-REC-000001-sJpO9KMY,
 * REQ-000107-sJpO9KMY; if that fails, nothing is uninstalled); the Sump marked `uninstalling` on disk
 * (ADR-000009); the uninstall; then, only once it succeeded, the Sump removed
 * from its project. A failed uninstall puts the Sump back, with the error.
 * Deleting a project does this for each of its Sumps, then keeps its metrics
 * in the orphaned area; if any step fails, the project stays.
 *
 * A parent's sub-Sumps first (FR-000340-sJpO9KMY, br-FED-000009,
 * br-PROJ-000005 as narrowed; design section 4.4): each, in turn, uninstalled
 * through the parent ("Uninstall it too", the default) or detached ("Keep it
 * running on its own", FR-000339-sJpO9KMY); the parent is uninstalled only
 * once every one succeeded. At the first failure nothing more runs: the
 * parent and the failed sub-Sump stay, and the steps done and failed are
 * answered. An unreachable parent can only be taken out of its project; its
 * sub-Sumps then stay as orphaned (FR-000341-sJpO9KMY). Upgrade… and Keep
 * Running on Its Own… on one sub-Sump are here too (FR-000338, FR-000339).
 * Delete Project… and a parent's delete take out, the same way, every Sump
 * the confirmation named as not answering, a sub-Sump under a parent that
 * answers included, uninstalling nothing on its host (FR-000344-sJpO9KMY).
 *
 * Remove Log Sump… (FR-000369-sJpO9KMY) takes a shared Sump out of its
 * project once the Sump removed this user; nothing is uninstalled.
 *
 * At start, a Sump still marked was cut off by a stop: retired in the catalog
 * or gone from its host, its removal is finished; still on its host, it is put
 * back; its host not answering, it stays marked and is checked next start.
 */
import type { StoreSump, SumpRemote } from "./schema.js";
import { StoreError } from "./store.js";
import type { Workspace } from "./workspace.js";

/** A step's outcome. */
export type Outcome =
  | { ok: true }
  | {
      ok: false;
      message: string;
      /**
       * Refused because the Sump is kept on its host and this was a Delete,
       * not its deployer's Remove Log Sump… (br-SUMP-000016-sJpO9KMY).
       */
      kept?: true;
    };

/**
 * What becomes of a sub-Sump when its parent is deleted (FR-000340-sJpO9KMY):
 * `takeOut` for one that does not answer, only out of the project
 * (FR-000344-sJpO9KMY).
 */
export type ChildChoice = "uninstall" | "detach" | "takeOut";

/** What deleting needs from the rest of the app. */
export interface UninstallDeps {
  /**
   * Abandon the recording on `sump`, if one is there (in progress, paused or
   * unsaved): discarded, nothing saved (br-REC-000001-sJpO9KMY). Only ever
   * called once the user confirmed a removal that named it.
   */
  abandonRecording(sump: string): Promise<Outcome>;
  /**
   * Uninstall the Sump from its host (confirmed: the user already was asked);
   * a sub-Sump through its parent. `removeKept`: its deployer's Remove from
   * Host… of a kept Sump; otherwise a kept Sump is refused with `kept`
   * (br-SUMP-000016-sJpO9KMY).
   */
  uninstall(sump: string, options?: { removeKept?: boolean }): Promise<Outcome>;
  /** Tell the windows the store changed. */
  changed(): void;
  /** The catalog's name for a Sump in no project (the status bar's Uninstall Log Sump…). */
  nameOf?(sump: string): string | undefined;
  /**
   * Detach a sub-Sump through its parent (FR-000339-sJpO9KMY): it keeps
   * running on its own, the parent forgets it, the catalog retires it.
   */
  detach?(sump: string): Promise<Outcome>;
  /**
   * Upgrade a sub-Sump to its parent's version through the parent
   * (FR-000338-sJpO9KMY); `version`, the version it runs now, when told.
   */
  upgrade?(sump: string): Promise<Outcome & { version?: string | null }>;
  /**
   * Upgrade a Sump of a project to the app's version on its host over SSH
   * (FR-000391-sJpO9KMY); `version`, the version it runs now. With
   * `options.imageFile`, its image comes from that local file
   * (REQ-000130-sJpO9KMY).
   */
  upgradeTop?(
    sump: string,
    options?: { imageFile?: string },
  ): Promise<Outcome & { version?: string | null }>;
  /** Whether a Sump answers now: an unreachable parent can only be taken out (FR-000341-sJpO9KMY). */
  reachable?(sump: string): boolean;
  /** Where a sub-Sump is reached directly, kept with it when it is orphaned, for Reconnect…. */
  address?(sump: string): SumpRemote | undefined;
  /**
   * Retire an orphaned sub-Sump's catalog entry (kind child) once nothing
   * refers to it any more: removed from its project, or reconnected as an
   * ordinary Sump under a new ID (FR-000341-sJpO9KMY).
   */
  retireChild?(sump: string): void;
  /**
   * Leave a shared Sump (br-SUMP-000013-sJpO9KMY, FR-000369-sJpO9KMY): the
   * Sump removes this user and the streams they made; this machine forgets it.
   */
  leave?(sump: string): Promise<Outcome>;
  /**
   * Who use the Sump (FR-000370-sJpO9KMY): how many, its owner, and whether
   * this user is its only one, who alone deletes it or changes its host.
   */
  users?(sump: string): Promise<SumpUsers>;
  /** Keep the Sump on its host, or not: its deployer only (br-SUMP-000016-sJpO9KMY). */
  keep?(sump: string, kept: boolean): Promise<Outcome>;
}

/** What `users` answers: the Sump's user count, or why it could not be told. */
export type SumpUsers =
  | {
      ok: true;
      users: number;
      alone: boolean;
      owner: string | null;
      /** Who installed it, never passed on; null for a Sump from before (br-SUMP-000016-sJpO9KMY). */
      deployer?: string | null;
      /** Kept on its host until its deployer removes it. */
      kept?: boolean;
      /** Whether this user deployed it. */
      deployedByYou?: boolean;
    }
  | { ok: false; message: string };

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

/** The outcome of deleting a Sump. */
export interface SumpDeletion {
  ok: boolean;
  message: string;
  /** A parent's: each sub-Sump's step, then its own, as far as they went (FR-000340-sJpO9KMY). */
  steps?: Step[];
  /** Kept on its host: only taken out of the project (br-SUMP-000016-sJpO9KMY). */
  kept?: true;
}

/**
 * A sub-Sump just detached, for the Reconnect… dialog that opens next
 * (FR-000339-sJpO9KMY): its old ID, its label and where it runs.
 */
export interface DetachedSump {
  id: string;
  label: string;
  remote: SumpRemote;
}

/** How a Sump's deletion goes (FR-000340, FR-000341-sJpO9KMY). */
export interface DeleteOptions {
  /** Per sub-Sump (its ID in the store): what becomes of it; "uninstall" when not said. */
  children?: Readonly<Record<string, ChildChoice>>;
  /** Only take the Sump out of its project: it does not answer (FR-000341-sJpO9KMY). */
  takeOut?: boolean;
  /**
   * Take it out of its project and leave it running (FR-000444-sJpO9KMY,
   * br-SUMP-000004-sJpO9KMY): a kept Sump, or one only this user uses.
   */
  leaveRunning?: boolean;
  /**
   * Its deployer's Remove Log Sump… of a kept Sump (FR-000414-sJpO9KMY):
   * uninstalled, not only taken out of the project.
   */
  removeKept?: boolean;
}

const why = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Run a dependency's step; a throw is a failure with its message. */
async function attempt(step: () => Promise<Outcome>): Promise<Outcome> {
  try {
    return await step();
  } catch (error) {
    return { ok: false, message: why(error) };
  }
}

/**
 * Delete one Sump: stopped, marked, uninstalled, then removed from its
 * project. A parent's sub-Sumps are handled first, each as `options.children`
 * says (FR-000340-sJpO9KMY); `options.takeOut` only takes an unreachable
 * Sump out, its sub-Sumps left orphaned (FR-000341-sJpO9KMY). An orphaned
 * sub-Sump, like an imported Sump never connected here, only leaves.
 */
export async function deleteSump(
  workspace: Workspace,
  sump: string,
  deps: UninstallDeps,
  options: DeleteOptions = {},
): Promise<SumpDeletion> {
  const store = workspace.store;
  const owner = store.ownerOfSump(sump);
  const stored = owner?.sumps.find((s) => s.id === sump);
  if (!owner || !stored) return deleteLoose(sump, deps, options);
  if (stored.state === "uninstalling")
    throw new StoreError(`${stored.label} is already being uninstalled.`);
  if (workspace.busyWith(sump))
    throw new StoreError(`${stored.label} is ${workspace.busyWith(sump)}: wait until it is done.`);
  const children = owner.sumps.filter((s) => s.parent === sump);
  // An orphaned sub-Sump runs on its own, owned by the user: it only leaves (FR-000341-sJpO9KMY).
  if (stored.state === "orphaned") {
    store.commitSump(owner.id, sump, () => null);
    // Nothing else refers to its child entry now: nothing is left behind.
    if (!store.ownerOfSump(sump)) deps.retireChild?.(sump);
    deps.changed();
    return {
      ok: true,
      message: `${stored.label} left ${owner.name}; it keeps running on its host, and nothing was uninstalled.`,
    };
  }
  // An imported Sump never connected here has nothing on this machine to
  // uninstall: it only leaves the project (REQ-000074-sJpO9KMY), with its
  // sub-Sumps, imported with it and never connected here either.
  if (stored.state === "needs-reconnect") {
    store.commitSumps(owner.id, (sumps) => sumps.filter((s) => s.id !== sump && s.parent !== sump));
    deps.changed();
    const along =
      children.length > 0
        ? ` Its sub-Sumps left with it: ${children.map((c) => c.label).join(", ")}.`
        : "";
    return {
      ok: true,
      message: `${stored.label} left ${owner.name}; it was never connected here, so nothing was uninstalled.${along}`,
    };
  }
  // Set up by the other app sharing the store and not reconnected here
  // (REQ-000137-sJpO9KMY): nothing here to uninstall it with; it only leaves
  // the project, which is the other app's too.
  if (workspace.elsewhere(stored)) {
    store.commitSumps(owner.id, (sumps) => sumps.filter((s) => s.id !== sump && s.parent !== sump));
    deps.changed();
    return {
      ok: true,
      message: `${stored.label} left ${owner.name}, in the other correlate app too; it keeps running on its host, and nothing was uninstalled.`,
    };
  }
  if (options.takeOut) return takeOut(workspace, owner.name, stored, children, deps);
  // A kept Sump only leaves the project, unless its deployer removes it
  // (br-SUMP-000016-sJpO9KMY); the Sump's own check refuses it anyway.
  if (!options.removeKept) {
    const shared = await deps.users?.(sump).catch(() => undefined);
    if (shared?.ok && shared.kept)
      return detachKept(workspace, owner.name, stored, deps, shared.deployer ?? null);
    // Others use it: this user leaves it instead (br-SUMP-000013-sJpO9KMY).
    if (options.leaveRunning && shared?.ok && !shared.alone)
      return {
        ok: false,
        message: `Nothing was changed: others use ${stored.label}, so you stop using it instead of leaving it running.`,
      };
    if (options.leaveRunning) return detachKept(workspace, owner.name, stored, deps, undefined);
  }
  const abandoned = await deps.abandonRecording(sump);
  if (!abandoned.ok)
    return {
      ok: false,
      message: `Nothing was uninstalled: the recording on ${stored.label} could not be abandoned: ${abandoned.message}`,
    };
  // Its sub-Sumps first, in turn; nothing after a failure (FR-000340-sJpO9KMY).
  const steps: Step[] = [];
  for (const child of children) {
    const step = await handleChild(workspace, owner.id, stored, child, deps, options);
    steps.push(step);
    if (!step.ok)
      return {
        ok: false,
        steps,
        message: `${stored.label} was not uninstalled: ${step.what} failed: ${step.message}. ${stored.label} and ${child.label} stay in ${owner.name}.`,
      };
  }
  store.commitSump(owner.id, sump, (s) => ({ ...s, state: "uninstalling" }));
  deps.changed();
  const done = await attempt(() =>
    deps.uninstall(sump, options.removeKept ? { removeKept: true } : undefined),
  );
  if (done.ok) store.commitSump(owner.id, sump, () => null);
  else store.commitSump(owner.id, sump, (s) => ({ ...s, state: "active" }));
  deps.changed();
  // Kept, as its host said though its menu could not tell: only out of the project.
  if (!done.ok && done.kept) return detachKept(workspace, owner.name, stored, deps, null);
  const own: Step = {
    what: `Uninstall ${stored.label}`,
    ok: done.ok,
    ...(done.ok ? {} : { message: done.message }),
  };
  const withSteps = children.length > 0 ? { steps: [...steps, own] } : {};
  return done.ok
    ? { ok: true, message: `Uninstalled ${stored.label}; it left ${owner.name}.`, ...withSteps }
    : {
        ok: false,
        message: `Could not uninstall ${stored.label}: ${done.message}. It stays in ${owner.name}.`,
        ...withSteps,
      };
}

/**
 * One sub-Sump of a parent being deleted (FR-000340-sJpO9KMY): uninstalled
 * through the parent (marked first, as any uninstall), or detached; one
 * imported and never connected here only leaves. The step, done or failed;
 * a failed one is put back as it was.
 */
async function handleChild(
  workspace: Workspace,
  project: string,
  parent: StoreSump,
  child: StoreSump,
  deps: UninstallDeps,
  options: DeleteOptions,
): Promise<Step> {
  const store = workspace.store;
  const choice = options.children?.[child.id] ?? "uninstall";
  const what =
    choice === "detach"
      ? `Keep ${child.label} running on its own`
      : choice === "takeOut"
        ? `Take ${child.label} out of the project (it does not answer; nothing uninstalled)`
        : `Uninstall ${child.label} through ${parent.label}`;
  if (child.state === "needs-reconnect") {
    store.commitSump(project, child.id, () => null);
    deps.changed();
    return { what: `${child.label} leaves the project (never connected here)`, ok: true };
  }
  if (child.state === "uninstalling" || workspace.busyWith(child.id))
    return { what, ok: false, message: `${child.label} is already busy` };
  // One that does not answer only leaves, its catalog entry retired (FR-000344-sJpO9KMY).
  if (choice === "takeOut") {
    if (deps.reachable?.(child.id))
      return {
        what,
        ok: false,
        message: `${child.label} answers now: delete again to uninstall it`,
      };
    store.commitSump(project, child.id, () => null);
    if (!store.ownerOfSump(child.id)) deps.retireChild?.(child.id);
    deps.changed();
    return { what, ok: true };
  }
  if (choice === "detach") {
    const detach = deps.detach;
    if (!detach) return { what, ok: false, message: "detaching is not available here" };
    workspace.markBusy(child.id, "being detached");
    deps.changed();
    const done = await attempt(() => detach(child.id));
    workspace.clearBusy(child.id);
    if (done.ok) workspace.detached(child.id);
    deps.changed();
    return done.ok ? { what, ok: true } : { what, ok: false, message: done.message };
  }
  store.commitSump(project, child.id, (s) => ({ ...s, state: "uninstalling" }));
  deps.changed();
  const done = await attempt(() => deps.uninstall(child.id));
  if (done.ok) store.commitSump(project, child.id, () => null);
  else store.commitSump(project, child.id, (s) => ({ ...s, state: "active" }));
  deps.changed();
  return done.ok ? { what, ok: true } : { what, ok: false, message: done.message };
}

/**
 * Take a Sump that does not answer out of its project, uninstalling nothing
 * (FR-000341-sJpO9KMY): its recording abandoned first; its sub-Sumps stay, as
 * orphaned, with no parent and the address each last had. Refused while it
 * answers: then Remove Log Sump… uninstalls it.
 */
async function takeOut(
  workspace: Workspace,
  projectName: string,
  stored: StoreSump,
  children: readonly StoreSump[],
  deps: UninstallDeps,
): Promise<SumpDeletion> {
  if (deps.reachable?.(stored.id))
    return {
      ok: false,
      message: `${stored.label} answers: delete it to uninstall it, with its sub-Sumps; nothing was changed.`,
    };
  const abandoned = await deps.abandonRecording(stored.id);
  if (!abandoned.ok)
    return {
      ok: false,
      message: `Nothing was changed: the recording on ${stored.label} could not be abandoned: ${abandoned.message}`,
    };
  const orphans = workspace.takeOutParent(stored.id, (id) => deps.address?.(id));
  deps.changed();
  const kept =
    children.length > 0
      ? ` Its sub-Sumps stay in ${projectName} as orphaned sub-Sumps: ${orphans.join(", ")}.`
      : "";
  return {
    ok: true,
    message: `${stored.label} left ${projectName}; nothing was uninstalled.${kept}`,
  };
}

/**
 * Remove Log Sump… (br-SUMP-000013-sJpO9KMY, FR-000369-sJpO9KMY): the
 * recording on it abandoned, as the confirmation named it, then the Sump asked
 * to remove this user, and only once it did, the Sump taken out of its
 * project. A Sump with sub-Sumps is not left: they are deleted or kept
 * running on their own first, as the Sump itself requires.
 */
export async function leaveSump(
  workspace: Workspace,
  sump: string,
  deps: UninstallDeps,
): Promise<SumpDeletion> {
  const store = workspace.store;
  const owner = store.ownerOfSump(sump);
  const stored = owner?.sumps.find((s) => s.id === sump);
  if (!owner || !stored) throw new StoreError("That Sump is in no project.");
  if (!deps.leave) throw new StoreError("Leaving a Sump is not available here.");
  if (stored.state !== "active" || stored.parent !== undefined)
    throw new StoreError(`${stored.label} cannot be left now: it is not a connected Sump.`);
  if (workspace.busyWith(sump))
    throw new StoreError(`${stored.label} is ${workspace.busyWith(sump)}: wait until it is done.`);
  const children = owner.sumps.filter((s) => s.parent === sump);
  if (children.length > 0)
    return {
      ok: false,
      message: `${stored.label} has sub-Sumps (${children.map((c) => c.label).join(", ")}): delete them or keep them running on their own first. Nothing was changed.`,
    };
  const abandoned = await deps.abandonRecording(sump);
  if (!abandoned.ok)
    return {
      ok: false,
      message: `Nothing was changed: the recording on ${stored.label} could not be abandoned: ${abandoned.message}`,
    };
  const left = await attempt(() => deps.leave?.(sump) ?? Promise.resolve({ ok: true as const }));
  if (!left.ok)
    return {
      ok: false,
      message: `Could not leave ${stored.label}: ${left.message}. It stays in ${owner.name}.`,
    };
  store.commitSump(owner.id, sump, () => null);
  deps.changed();
  return {
    ok: true,
    message: `You left ${stored.label}; your data sources on it are removed, and it left ${owner.name}. It keeps running for its other users.`,
  };
}

/**
 * A Sump taken out of its project and left running: a kept one
 * (FR-000413-sJpO9KMY), or, with `deployer` undefined, one its last user
 * leaves running (FR-000444-sJpO9KMY). Its recording
 * abandoned, then it and its sub-Sumps leave the project; it keeps running
 * on its host and stays among the Sumps in no project, nothing uninstalled
 * (br-SUMP-000016-sJpO9KMY).
 */
async function detachKept(
  workspace: Workspace,
  projectName: string,
  stored: StoreSump,
  deps: UninstallDeps,
  deployer: string | null | undefined,
): Promise<SumpDeletion> {
  const abandoned = await deps.abandonRecording(stored.id);
  if (!abandoned.ok)
    return {
      ok: false,
      message: `Nothing was changed: the recording on ${stored.label} could not be abandoned: ${abandoned.message}`,
    };
  const owner = workspace.store.ownerOfSump(stored.id);
  if (owner)
    workspace.store.commitSumps(owner.id, (sumps) =>
      sumps.filter((s) => s.id !== stored.id && s.parent !== stored.id),
    );
  deps.changed();
  const by = deployer ? ` by ${deployer}` : "";
  return {
    ok: true,
    kept: true,
    message:
      deployer === undefined
        ? `${stored.label} left ${projectName}; it keeps running on its host. Nothing was uninstalled.`
        : `${stored.label} left ${projectName}; it is kept on its host${by} and keeps running. Nothing was uninstalled.`,
  };
}

/**
 * Uninstall a Sump in no project (the status bar's Uninstall Log Sump…,
 * REQ-000070-sJpO9KMY): its recording abandoned first, as for one in a
 * project, with nothing to take it out of.
 */
async function deleteLoose(
  sump: string,
  deps: UninstallDeps,
  options: DeleteOptions = {},
): Promise<SumpDeletion> {
  const name = deps.nameOf?.(sump) ?? sump;
  const abandoned = await deps.abandonRecording(sump);
  if (!abandoned.ok)
    return {
      ok: false,
      message: `Nothing was uninstalled: the recording on ${name} could not be abandoned: ${abandoned.message}`,
    };
  const done = await attempt(() =>
    deps.uninstall(sump, options.removeKept ? { removeKept: true } : undefined),
  );
  deps.changed();
  if (!done.ok && done.kept)
    return {
      ok: false,
      message: `${name} is kept on its host: only its deployer removes it. Nothing was uninstalled.`,
    };
  return done.ok
    ? { ok: true, message: `Uninstalled ${name}.` }
    : { ok: false, message: `Could not uninstall ${name}: ${done.message}.` };
}

/**
 * Upgrade… a Sump of a project (FR-000391-sJpO9KMY): marked busy, recreated
 * on its host with the app's image, then the outcome said; a failure says
 * why and that it runs as it was. `options.imageFile`, a local image file
 * the image comes from instead of the registry (REQ-000130-sJpO9KMY).
 */
export async function upgradeSump(
  workspace: Workspace,
  id: string,
  deps: UninstallDeps,
  options: { imageFile?: string } = {},
): Promise<{ ok: boolean; message: string }> {
  const owner = workspace.store.ownerOfSump(id);
  const sump = owner?.sumps.find((s) => s.id === id);
  if (!owner || !sump || sump.parent !== undefined)
    throw new StoreError("That Sump is not in a project.");
  if (sump.state === "uninstalling")
    throw new StoreError(`${sump.label} is already being uninstalled.`);
  if (sump.state !== "active") throw new StoreError(`Reconnect ${sump.label} first.`);
  const upgrade = deps.upgradeTop;
  if (!upgrade) throw new StoreError("Upgrading a Sump is not available here.");
  if (!workspace.markBusy(id, "being upgraded"))
    throw new StoreError(`${sump.label} is ${workspace.busyWith(id)}: wait until it is done.`);
  deps.changed();
  let done: Outcome & { version?: string | null };
  try {
    done = await upgrade(id, options.imageFile === undefined ? undefined : options);
  } catch (error) {
    done = { ok: false, message: why(error) };
  }
  workspace.clearBusy(id);
  deps.changed();
  if (!done.ok) return { ok: false, message: `Could not upgrade ${sump.label}: ${done.message}.` };
  const version = done.version ? ` ${done.version}` : " the app's version";
  return { ok: true, message: `Upgraded ${sump.label} to${version}; its records were kept.` };
}

/** A sub-Sump of a project, still under its parent, for Upgrade… and Remove Sub-Sump…. */
function subSump(
  workspace: Workspace,
  id: string,
): { project: string; child: StoreSump; parent: StoreSump } {
  const owner = workspace.store.ownerOfSump(id);
  const child = owner?.sumps.find((s) => s.id === id);
  const parent = owner?.sumps.find((s) => s.id === child?.parent);
  if (!owner || !child || !parent) throw new StoreError("That sub-Sump is not in a project.");
  if (child.state === "uninstalling")
    throw new StoreError(`${child.label} is already being uninstalled.`);
  if (child.state === "needs-reconnect")
    throw new StoreError(
      `${child.label} was never connected here: reconnect ${parent.label} first.`,
    );
  const busy = workspace.busyWith(id);
  if (busy) throw new StoreError(`${child.label} is ${busy}: wait until it is done.`);
  return { project: owner.name, child, parent };
}

/**
 * Upgrade… a sub-Sump (FR-000338-sJpO9KMY): marked busy, upgraded through its
 * parent, then the outcome said; a failure, with the parent's reason,
 * changes nothing.
 */
export async function upgradeChild(
  workspace: Workspace,
  id: string,
  deps: UninstallDeps,
): Promise<{ ok: boolean; message: string }> {
  const { child, parent } = subSump(workspace, id);
  const upgrade = deps.upgrade;
  if (!upgrade) throw new StoreError("Upgrading a sub-Sump is not available here.");
  workspace.markBusy(id, "being upgraded");
  deps.changed();
  let done: Outcome & { version?: string | null };
  try {
    done = await upgrade(id);
  } catch (error) {
    done = { ok: false, message: why(error) };
  }
  workspace.clearBusy(id);
  deps.changed();
  if (!done.ok)
    return {
      ok: false,
      message: `Could not upgrade ${child.label}: ${done.message}. It stays as it was.`,
    };
  const version = done.version ? ` (${done.version})` : "";
  return {
    ok: true,
    message: `Upgraded ${child.label} to ${parent.label}'s version${version}; its data was kept.`,
  };
}

/**
 * Remove Sub-Sump… (FR-000339-sJpO9KMY): marked busy, detached
 * through its parent, then out of the project (and, by `deps.detach`, the
 * catalog); a failure keeps it, with the parent's reason. On success,
 * `reconnect` says where it runs, for the Reconnect… dialog that opens next.
 */
export async function detachChild(
  workspace: Workspace,
  id: string,
  deps: UninstallDeps,
): Promise<{ ok: boolean; message: string; reconnect?: DetachedSump }> {
  const { project, child, parent } = subSump(workspace, id);
  const detach = deps.detach;
  if (!detach) throw new StoreError("Detaching a sub-Sump is not available here.");
  // Where it runs, read while its parent still lists it, for Reconnect….
  const remote = deps.address?.(id);
  workspace.markBusy(id, "being detached");
  deps.changed();
  const done = await attempt(() => detach(id));
  workspace.clearBusy(id);
  if (done.ok) workspace.detached(id, remote);
  deps.changed();
  return done.ok
    ? {
        ok: true,
        message: `${child.label} keeps running on its own, no longer fed into ${parent.label}; it left ${project}. Reconnect… adds it back as an ordinary Sump.`,
        ...(remote ? { reconnect: { id, label: child.label, remote } } : {}),
      }
    : {
        ok: false,
        message: `Could not detach ${child.label}: ${done.message}. It stays in ${project}, under ${parent.label}.`,
      };
}

/** How a project's deletion goes (FR-000340, FR-000344-sJpO9KMY). */
export interface ProjectDeleteOptions {
  /** Per sub-Sump (its ID in the store): what becomes of it; "uninstall" when not said. */
  children?: Readonly<Record<string, ChildChoice>>;
  /** The top Sumps the confirmation named as not answering: only taken out (FR-000344-sJpO9KMY). */
  takeOut?: readonly string[];
}

/**
 * Delete a project (br-PROJ-000005): its recording abandoned, each
 * of its Sumps uninstalled in turn (a parent's sub-Sumps first, each as
 * `options.children` says, FR-000340-sJpO9KMY), then its metrics kept in the
 * orphaned area. A Sump in `options.takeOut` does not answer: it is only
 * taken out, and an unreachable parent's sub-Sumps, orphaned by that, leave
 * with the project, nothing uninstalled (FR-000344-sJpO9KMY). Stops at the
 * first failure: the project stays, without the Sumps already uninstalled,
 * detached or taken out.
 */
export async function deleteProject(
  workspace: Workspace,
  id: string,
  deps: UninstallDeps,
  options: ProjectDeleteOptions = {},
): Promise<ProjectDeletion> {
  const project = workspace.store.get(id);
  if (!project) throw new StoreError("That project is not in the store any more.");
  const steps: Step[] = [];
  // Each parent handles its sub-Sumps itself, before its own uninstall.
  const tops = project.sumps.filter((s) => s.parent === undefined);
  for (const s of tops) {
    const abandoned = await deps.abandonRecording(s.id);
    if (!abandoned.ok) {
      steps.push({
        what: `Abandon the recording on ${s.label}`,
        ok: false,
        message: abandoned.message,
      });
      return { ok: false, steps };
    }
  }
  const takeOut = new Set(options.takeOut ?? []);
  for (const s of tops) {
    const out = takeOut.has(s.id) && s.state !== "orphaned" && s.state !== "needs-reconnect";
    const r = await deleteSump(workspace, s.id, deps, {
      children: options.children,
      ...(out ? { takeOut: true } : {}),
    });
    if (r.steps) steps.push(...r.steps);
    else
      steps.push({
        what: out
          ? `Take ${s.label} out of the project (it does not answer; nothing uninstalled)`
          : r.kept
            ? `Take ${s.label} out of the project (kept on its host; nothing uninstalled)`
            : s.state === "orphaned"
              ? `Take ${s.label} out of the project`
              : `Uninstall ${s.label}`,
        ok: r.ok,
        ...(r.ok ? {} : { message: r.message }),
      });
    if (!r.ok) return { ok: false, steps };
  }
  // The sub-Sumps an unreachable parent left orphaned leave with the project.
  const left = workspace.store.get(id)?.sumps.filter((s) => s.state === "orphaned") ?? [];
  for (const s of left) {
    const r = await deleteSump(workspace, s.id, deps);
    steps.push({
      what: `Take ${s.label} out of the project`,
      ok: r.ok,
      ...(r.ok ? {} : { message: r.message }),
    });
    if (!r.ok) return { ok: false, steps };
  }
  try {
    const orphan = workspace.remove(id);
    steps.push({ what: "Keep its metrics in Kept Files", ok: true });
    deps.changed();
    return { ok: true, steps, orphan };
  } catch (error) {
    steps.push({ what: "Keep its metrics in Kept Files", ok: false, message: why(error) });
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
