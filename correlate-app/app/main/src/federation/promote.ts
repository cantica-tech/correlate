/**
 * Create Sub-Sump on This Host… (br-FED-000001 and br-FED-000004-sJpO9KMY as
 * narrowed for sub-Sumps, FR-000324-sJpO9KMY; design
 * `docs/design/hierarchical-sumps.md` sections 2 to 4): after the user's
 * consent in the app, the window's Sump (the parent) provisions a sub-Sump
 * on the host of one of its SSH data streams, owned by this app's user (only
 * the public key is sent, br-VAULT-000001), through `POST /children`.
 *
 * The sub-Sump then joins the catalog as `kind: "child"` under its parent,
 * and the project store under the parent, in the parent's project. The app
 * makes no connection of its own to it, over SSH or otherwise (Decision 2):
 * its data, state and management all go through the parent. Secondaries
 * promoted before sub-Sumps, already in the catalog as remote Sumps, are left
 * as they are.
 */
import type { Catalog, SumpEntry } from "../catalog/catalog.js";
import type { Child } from "../catalog/children.js";
import type { Lifecycle } from "../catalog/lifecycle.js";
import type { Sump } from "../sump/client.js";
import type { IpcEventLike, IpcMainLike } from "../sump/ipc.js";

export type { Child } from "../catalog/children.js";

/** Whether the sub-Sump joined the catalog, and as what, or why not. */
export type Joined = { ok: true; id: string; name: string } | { ok: false; message: string };

/** What Create Sub-Sump answers. */
export type PromoteResult =
  | { ok: true; child: Child; catalog: Joined }
  | { ok: false; message: string };

/** What creating a sub-Sump needs. */
export interface PromoteDeps {
  /** The window's Sump (its `name` is its catalog id), or undefined when it has none. */
  sump: () => Sump | undefined;
  /** This app's user's public key (an OpenSSH line); throws when the vault is locked. */
  publicKey: () => string;
  /** POST to the Sump; throws its refusal. */
  post: (sump: Sump, path: string, body: unknown) => Promise<unknown>;
  /** Add the sub-Sump to the catalog and the store under its parent; never throws. */
  join: (parentId: string, child: Child) => Promise<Joined> | Joined;
}

/** How long a creation may take: the image may be pulled on the host. */
export const PROMOTE_TIMEOUT_MS = 15 * 60_000;

/** The name a sub-Sump is shown under: "<host> (sub-Sump)" (FR-000324-sJpO9KMY). */
export function childName(child: Pick<Child, "host">): string {
  return `${child.host} (sub-Sump)`;
}

/** A failure's words: the Sump's `detail` when it gave one. */
function said(error: unknown): string {
  const detail = (error as { detail?: { detail?: unknown } }).detail?.detail;
  return typeof detail === "string" ? detail : String((error as Error).message ?? error);
}

/**
 * Create a sub-Sump for `streamId` on the window's Sump; never throws. Sends
 * the stream and the user's public key, nothing else.
 */
export async function promoteStream(deps: PromoteDeps, streamId: unknown): Promise<PromoteResult> {
  if (typeof streamId !== "string" || !streamId.startsWith("ssh:")) {
    return { ok: false, message: "only a data stream over SSH can have a sub-Sump" };
  }
  const sump = deps.sump();
  if (!sump) return { ok: false, message: "this window has no Sump" };
  let ownerKey: string;
  try {
    ownerKey = deps.publicKey();
  } catch (error) {
    return { ok: false, message: said(error) };
  }
  let child: Child;
  try {
    const answer = (await deps.post(sump, "/children", {
      stream: streamId,
      owner_key: ownerKey,
    })) as { child?: Child };
    if (!answer?.child || typeof answer.child.id !== "string") {
      return { ok: false, message: "the Sump did not say which sub-Sump it created" };
    }
    child = answer.child;
  } catch (error) {
    return { ok: false, message: said(error) };
  }
  let catalog: Joined;
  try {
    catalog = await deps.join(sump.name, child);
  } catch (error) {
    catalog = { ok: false, message: said(error) };
  }
  return { ok: true, child, catalog };
}

/** What joining a sub-Sump needs. */
export interface JoinContext {
  catalog?: Catalog;
  lifecycle: Lifecycle;
  /** Put it under its parent in the parent's project, when it is in none. */
  adopt?: (child: SumpEntry, parentId: string) => void;
  logger?: { warn(message: string): void };
}

/**
 * Add a sub-Sump its parent just created to the catalog as `kind: "child"`
 * under `parentId`, and to the store under the parent; never throws. No SSH,
 * no forward, no login: the parent is the only way to it (FR-000323-sJpO9KMY).
 */
export function joinChild(ctx: JoinContext, parentId: string, child: Child): Joined {
  if (!ctx.catalog) return { ok: false, message: "there is no Sump catalog here" };
  const parent = ctx.catalog.get(parentId);
  if (!parent || parent.retiredAt !== undefined || parent.kind === "child") {
    return { ok: false, message: `no parent Sump ${parentId} in the catalog` };
  }
  try {
    const entry = ctx.catalog.recordChild({
      parentId,
      childId: child.id,
      host: child.host,
      sumpPort: child.sump_port,
      name: childName(child),
    });
    const current = ctx.lifecycle.get(entry.id)?.state;
    const why = `${parent.name} reports it ${child.state}`;
    if (child.state === "provisioning") {
      if (current === undefined) ctx.lifecycle.provision(entry.id, why);
    } else if (child.state === "active") {
      if (current === "provisioning") ctx.lifecycle.move(entry.id, "active", why);
      else ctx.lifecycle.reachable(entry.id, why);
    } else if (current !== "provisioning") {
      ctx.lifecycle.unreachable(entry.id, child.error ?? why);
    }
    ctx.adopt?.(entry, parentId);
    return { ok: true, id: entry.id, name: entry.name };
  } catch (error) {
    const message = (error as Error).message ?? String(error);
    (ctx.logger ?? console).warn(`sub-Sump ${child.id} not added to the catalog: ${message}`);
    return { ok: false, message };
  }
}

export const PROMOTE_CHANNEL = "streams:promote";

/** Answer `streams:promote` with the calling window's deps. */
export function registerPromoteIpc(
  ipcMain: IpcMainLike,
  depsFor: (event: IpcEventLike) => PromoteDeps,
): void {
  ipcMain.handle(PROMOTE_CHANNEL, (event, message) =>
    promoteStream(depsFor(event), (message as { stream?: unknown } | undefined)?.stream),
  );
}
