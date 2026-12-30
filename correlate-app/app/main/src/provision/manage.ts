/**
 * Edit, Switch and Uninstall (REQ-000015-sJpO9KMY).
 *
 * Every path keeps what works until the new state is proven: a new SSH key
 * replaces the old one only once it logs in (br-VAULT-000007-sJpO9KMY), a
 * window moves only to a Sump that answers (br-SUMP-000003-sJpO9KMY), and
 * uninstall retires a Sump only once its containers, image and data are gone
 * (br-SUMP-000004-sJpO9KMY). A switch never touches a recording: it stays
 * bound to the Sump it started on (br-REC-000001-sJpO9KMY, cttc
 * BUG-000029-uKKrzikI).
 */
import { homedir, userInfo } from "node:os";
import path from "node:path";
import type { SumpEntry } from "../catalog/catalog.js";
import { userName } from "../identity/identity.js";
import { privateKeyFrom } from "../identity/sshkey.js";
import { request } from "../sump/client.js";
import { SumpHttpError } from "../sump/errors.js";
import { LOCAL_PROJECT } from "./local.js";
import { composeOf, findInstall, type RemoteContext, sshKeyIdFor } from "./remote.js";
import { connectSsh, type SshTarget, shellQuote } from "./ssh.js";

/**
 * A Sump's "self" stream reads its host in a container of its own, named
 * this and its Sump's container (its hostname, the ID's first 12
 * characters), which outlives the Sump (BUG-000100-sJpO9KMY).
 */
export const HOST_READER_PREFIX = "correlate-sump-host-";

/** The host reader containers of the Sump containers `ids` (`compose ps -aq`'s lines). */
export function hostReaders(ids: string): string[] {
  return ids
    .split(/\s+/)
    .filter((id) => /^[0-9a-f]{12,64}$/.test(id))
    .map((id) => `${HOST_READER_PREFIX}${id.slice(0, 12)}`);
}

/**
 * Shell, for a remote install's `compose` command: its Sump stopped, then
 * its host reader containers removed, so `down --rmi all` finds the image
 * unused and nothing is left running (BUG-000100-sJpO9KMY). Never fails.
 */
export function hostReadersRemoval(compose: string): string {
  return (
    `ids=$(${compose} ps -aq 2>/dev/null); ${compose} stop >/dev/null 2>&1; ` +
    `for i in $ids; do docker rm -f "${HOST_READER_PREFIX}$(printf %s "$i" | cut -c1-12)" ` +
    ">/dev/null 2>&1; done"
  );
}

/** What every management call answers; never an exception. */
export type ManageResult =
  | { ok: true; [key: string]: unknown }
  | { ok: false; step: string; message: string; [key: string]: unknown };

/** Where a remote Sump's SSH goes, as whom, with which key, checked against its pinned host key. */
export function sshTargetOf(
  ctx: Pick<RemoteContext, "vault">,
  entry: Pick<SumpEntry, "sshTarget" | "sshPort" | "sshKeyId" | "hostKey">,
  keyPem?: string,
): SshTarget {
  const target = entry.sshTarget ?? "";
  const at = target.lastIndexOf("@");
  const keyId = entry.sshKeyId ?? "identity";
  const pem = keyPem ?? ctx.vault?.get(keyId);
  if (!pem) throw new Error(`no SSH key ${keyId} in the vault`);
  return {
    host: (at === -1 ? target : target.slice(at + 1)).replace(/^\[|\]$/g, ""),
    port: entry.sshPort ?? 22,
    username: at === -1 ? userInfo().username : target.slice(0, at),
    key: privateKeyFrom(pem),
    knownHostKey: entry.hostKey,
  };
}

/** Rename a live Sump. */
export function renameSump(ctx: RemoteContext, id: string, name: unknown): ManageResult {
  if (typeof name !== "string" || !name.trim() || name.length > 100) {
    return { ok: false, step: "check", message: "a name is 1 to 100 characters" };
  }
  try {
    const entry = ctx.catalog?.amend(id, { name });
    if (!entry) return { ok: false, step: "check", message: "there is no catalog" };
    return { ok: true, name: entry.name };
  } catch (error) {
    return { ok: false, step: "check", message: (error as Error).message };
  }
}

/**
 * Give a remote Sump a new SSH key: it must log in to the Sump's host, whose
 * key must still be the one pinned, before it is stored under `ssh:<id>` and
 * the Sump pointed at it. A failed login changes nothing.
 */
export async function replaceSshKey(
  ctx: RemoteContext,
  id: string,
  keyPem: string,
): Promise<ManageResult> {
  const entry = ctx.catalog?.get(id);
  if (!entry || entry.retiredAt !== undefined || entry.kind !== "remote") {
    return { ok: false, step: "check", message: `no live remote Sump ${id}` };
  }
  const vault = ctx.vault;
  if (vault?.state !== "unlocked") {
    return { ok: false, step: "open the key vault", message: "the key vault is not unlocked" };
  }
  const keyId = sshKeyIdFor(id);
  const connect = ctx.connect ?? connectSsh;
  try {
    await vault.replace(keyId, keyPem, async (pem) => {
      const shell = await connect(sshTargetOf(ctx, entry, pem));
      shell.close();
    });
  } catch (error) {
    return { ok: false, step: "log in with the new key", message: (error as Error).message };
  }
  ctx.catalog?.amend(id, { sshKeyId: keyId });
  (ctx.logger ?? console).info(`Sump ${id}: SSH key replaced`);
  return { ok: true, sshKeyId: keyId };
}

/**
 * Move window `windowId` to Sump `id`, once that Sump answers `/health`
 * (5 s). A Sump that is retired, unknown, not reachable yet or silent is
 * refused, and the window keeps its Sump and its token
 * (br-SUMP-000003-sJpO9KMY). A recording is bound to the Sump it started on:
 * a switch never touches it (br-REC-000001-sJpO9KMY as narrowed 2026-12-15).
 */
export async function switchSump(
  ctx: RemoteContext,
  windowId: number,
  id: string,
): Promise<ManageResult> {
  const state = ctx.lifecycle.get(id)?.state;
  if (state === "retired" || state === "provisioning") {
    return { ok: false, step: "check", message: `Sump ${id} is ${state}` };
  }
  const sump = ctx.resolve?.(id);
  if (!sump) {
    return { ok: false, step: "reach the Sump", message: `Sump ${id} cannot be reached yet` };
  }
  try {
    await request(sump, "GET", "/health", { timeoutMs: 5_000, logger: { warn: () => {} } });
  } catch (error) {
    if (!(error instanceof SumpHttpError)) {
      ctx.lifecycle.unreachable(id, `switch refused: ${(error as Error).message}`);
      return { ok: false, step: "reach the Sump", message: (error as Error).message };
    }
  }
  ctx.lifecycle.reachable(id, "answered before a switch");
  try {
    ctx.active?.set(windowId, id);
  } catch (error) {
    return { ok: false, step: "check", message: (error as Error).message };
  }
  return { ok: true, id };
}

/**
 * Asks the running Sump, in its container, whether `user` may remove it
 * (`may-remove`): exit 3 while others use it (br-SUMP-000013-sJpO9KMY), 5 when
 * it is kept on its host and `user` did not deploy it, 6 when `user` keeps it
 * and `removeKept` (their Remove from Host…) is not set (br-SUMP-000016-sJpO9KMY).
 * A Sump from before `may-remove` (a usage error, exit 2) is asked
 * `only-user` instead. A Sump that does not run answers 0.
 */
export function mayRemoveCheck(compose: string, user: string, removeKept = false): string {
  const users = `${compose} exec -T sump python -m correlate_sump.users`;
  return (
    `if [ -n "$(${compose} ps -q sump 2>/dev/null)" ]; then ` +
    `${users} may-remove --user ${shellQuote(user)}${removeKept ? " --remove-kept" : ""}; r=$?; ` +
    `if [ $r -eq 2 ]; then ${users} only-user --user ${shellQuote(user)}; r=$?; fi; ` +
    "exit $r; fi"
  );
}

/** The exit of `only-user` while others use the Sump. */
export const OTHERS_USE_IT = 3;

/** The exit of `may-remove` when the Sump is kept by another (br-SUMP-000016-sJpO9KMY). */
export const KEPT_BY_ANOTHER = 5;

/** The exit of `may-remove` when the caller keeps the Sump and only deletes it. */
export const KEPT_BY_YOU = 6;

/** A Delete of a Sump its deployer keeps: refused, `kept`, so it only leaves the project. */
function keptByYou(): ManageResult {
  return {
    ok: false,
    step: "check its users",
    message: "You keep this Sump on its host: Remove from Host… removes it. Nothing was removed",
    containerRemains: true,
    kept: true,
  };
}

/** Why a kept Sump is not removed by someone other than its deployer. */
export function keptByAnother(said: string): ManageResult {
  const deployer = said.match(/kept on its host by (\S+?):/)?.[1];
  return {
    ok: false,
    step: "check its users",
    message:
      `This Sump is kept on its host${deployer ? ` by ${deployer}` : ""}; only they remove it. ` +
      "Delete Log Sump… takes it out of your project. Nothing was removed",
    containerRemains: true,
    kept: true,
  };
}

/** Why a Sump others use is not removed (FR-000370-sJpO9KMY). */
export function othersUseIt(said: string): ManageResult {
  const others = said.match(/(\d+) other user/)?.[1];
  const who =
    others === "1"
      ? "1 other user still uses"
      : others
        ? `${others} other users still use`
        : "other users still use";
  return {
    ok: false,
    step: "check its users",
    message:
      `${who} this Sump; only its last user deletes it. ` +
      "Leave Log Sump… takes it out of your project. Nothing was removed",
    containerRemains: true,
  };
}

/**
 * Remove a local or remote Sump's install (br-SUMP-000004): `docker compose
 * down -v --rmi all` here, or on its host over SSH in the install that serves
 * its port. Undefined once done; otherwise the step that failed.
 */
async function uninstallInstall(
  ctx: RemoteContext,
  entry: SumpEntry,
  removeKept = false,
): Promise<ManageResult | undefined> {
  // Only its last user removes it (FR-000370-sJpO9KMY): the Sump is asked first.
  const user = entry.user ?? userName(ctx.env);
  try {
    if (entry.kind === "local") {
      const dir = ctx.localDir ?? path.join(homedir(), ".correlate", "sumps", "local");
      const compose = [
        "compose",
        "-f",
        path.join(dir, "docker-compose.yml"),
        "-p",
        ctx.localProject ?? LOCAL_PROJECT,
      ];
      const up = await ctx.run("docker", [...compose, "ps", "-q", "sump"], { timeoutMs: 30_000 });
      if (up.code === 0 && up.stdout.trim()) {
        const users = [...compose, "exec", "-T", "sump", "python", "-m", "correlate_sump.users"];
        const asked = [...users, "may-remove", "--user", user];
        let only = await ctx.run("docker", removeKept ? [...asked, "--remove-kept"] : asked, {
          timeoutMs: 30_000,
        });
        // A Sump from before `may-remove` (br-SUMP-000016-sJpO9KMY).
        if (only.code === 2) {
          only = await ctx.run("docker", [...users, "only-user", "--user", user], {
            timeoutMs: 30_000,
          });
        }
        if (only.code === OTHERS_USE_IT) return othersUseIt(only.stderr);
        if (only.code === KEPT_BY_ANOTHER) return keptByAnother(only.stderr);
        if (only.code === KEPT_BY_YOU) return keptByYou();
      }
      // Its host reader containers first, its Sump stopped so it starts none
      // again (BUG-000100-sJpO9KMY).
      const ids = await ctx.run("docker", [...compose, "ps", "-aq"], { timeoutMs: 30_000 });
      const readers = hostReaders(ids.code === 0 ? ids.stdout : "");
      if (readers.length > 0) {
        await ctx.run("docker", [...compose, "stop"], { timeoutMs: 2 * 60_000 });
        await ctx.run("docker", ["rm", "-f", ...readers], { timeoutMs: 60_000 });
      }
      const down = await ctx.run("docker", [...compose, "down", "-v", "--rmi", "all"], {
        timeoutMs: 5 * 60_000,
      });
      if (down.code !== 0) {
        const ps = await ctx.run("docker", [...compose, "ps", "-q"], { timeoutMs: 30_000 });
        return {
          ok: false,
          step: "remove the Sump",
          message: (down.stderr || down.stdout).trim() || `exit ${down.code}`,
          containerRemains: ps.code !== 0 || ps.stdout.trim() !== "",
        };
      }
    } else {
      let shell: Awaited<ReturnType<NonNullable<RemoteContext["connect"]>>> | undefined;
      try {
        shell = await (ctx.connect ?? connectSsh)(sshTargetOf(ctx, entry));
      } catch (error) {
        return {
          ok: false,
          step: "connect over SSH",
          message: (error as Error).message,
          containerRemains: true,
        };
      }
      try {
        // Only the install that serves this Sump's port: a host may also hold
        // another Sump, in its own folder (BUG-000002-sJpO9KMY).
        const install = await findInstall(shell, entry.sumpPort);
        if (!install) {
          return {
            ok: false,
            step: "find the Sump",
            message: `no Sump on ${entry.sshTarget} serves port ${entry.sumpPort}; nothing was removed`,
            containerRemains: true,
          };
        }
        const compose = composeOf(install);
        const only = await shell.exec(mayRemoveCheck(compose, user, removeKept), {
          timeoutMs: 30_000,
        });
        if (only.code === OTHERS_USE_IT) return othersUseIt(only.stderr);
        if (only.code === KEPT_BY_ANOTHER) return keptByAnother(only.stderr);
        if (only.code === KEPT_BY_YOU) return keptByYou();
        const down = await shell.exec(
          `${hostReadersRemoval(compose)}; ${compose} down -v --rmi all && rm -rf ${install.dir}`,
          { timeoutMs: 5 * 60_000 },
        );
        if (down.code !== 0) {
          const ps = await shell.exec(`${compose} ps -q`, { timeoutMs: 30_000 });
          return {
            ok: false,
            step: "remove the Sump",
            message: (down.stderr || down.stdout).trim() || `exit ${down.code}`,
            containerRemains: ps.code !== 0 || ps.stdout.trim() !== "",
          };
        }
      } finally {
        shell.close();
      }
    }
  } catch (error) {
    return {
      ok: false,
      step: "remove the Sump",
      message: (error as Error).message,
      containerRemains: true,
    };
  }
  return undefined;
}

/** What a call through a sub-Sump's parent answers: the parent's reply, or the step that failed first. */
type ParentReply =
  | { ok: true; value: unknown; parent: SumpEntry }
  | { ok: false; failed: ManageResult & { ok: false } };

/**
 * Ask sub-Sump `entry`'s parent, through the parent's session, never SSH of
 * the app's own (Decision 2; FR-000322, FR-000338, FR-000339-sJpO9KMY):
 * `method` on `/children/{childId}` and `suffix`. A parent gone from the
 * catalog, no way to call, or a refusal is the step that failed, with the
 * parent's reason (its `detail`: a text, or `{step, message,
 * container_remains}`); `step` names the step when the parent does not.
 */
async function askParent(
  ctx: RemoteContext,
  entry: SumpEntry,
  call: {
    method: "POST" | "DELETE";
    suffix?: string;
    query?: Record<string, string>;
    timeoutMs: number;
    step: string;
  },
): Promise<ParentReply> {
  const parent = entry.parentId ? ctx.catalog?.get(entry.parentId) : undefined;
  if (!parent || parent.retiredAt !== undefined) {
    return {
      ok: false,
      failed: {
        ok: false,
        step: "reach its parent",
        message: `its parent Sump ${entry.parentId ?? ""} is not in the catalog any more`,
        containerRemains: true,
      },
    };
  }
  if (!ctx.sumpCall) {
    return {
      ok: false,
      failed: {
        ok: false,
        step: "reach its parent",
        message: "no call to a Sump can be made here",
        containerRemains: true,
      },
    };
  }
  const reply = await ctx.sumpCall({
    sump: parent.id,
    method: call.method,
    path: `/children/${encodeURIComponent(entry.childId ?? "")}${call.suffix ?? ""}`,
    ...(call.query ? { query: call.query } : {}),
    timeoutMs: call.timeoutMs,
  });
  if (reply.ok) return { ok: true, value: reply.value, parent };
  const error = reply.error;
  const detail =
    error.kind === "http" ? (error.detail as { detail?: unknown } | null)?.detail : null;
  if (detail && typeof detail === "object") {
    const d = detail as { step?: unknown; message?: unknown; container_remains?: unknown };
    return {
      ok: false,
      failed: {
        ok: false,
        step: typeof d.step === "string" ? d.step : call.step,
        message: typeof d.message === "string" ? d.message : error.message,
        containerRemains: d.container_remains !== false,
      },
    };
  }
  return {
    ok: false,
    failed: {
      ok: false,
      step: error.kind === "http" ? call.step : `ask ${parent.name}`,
      message: typeof detail === "string" ? detail : error.message,
      // The parent did not say: it may still run.
      containerRemains: true,
    },
  };
}

/**
 * Uninstall a sub-Sump through its parent (FR-000322-sJpO9KMY, br-FED-000008):
 * the parent's `DELETE /children/{id}?mode=uninstall`, through the parent's
 * session; never SSH of the app's own. Undefined once the parent answered
 * 204; otherwise the step that failed, the parent's reason, and whether the
 * child's container is still there.
 */
async function uninstallChild(
  ctx: RemoteContext,
  entry: SumpEntry,
): Promise<ManageResult | undefined> {
  const r = await askParent(ctx, entry, {
    method: "DELETE",
    query: { mode: "uninstall" },
    timeoutMs: 10 * 60_000,
    step: "remove the sub-Sump",
  });
  return r.ok ? undefined : r.failed;
}

/** How long an upgrade may take: the parent pulls its image on the host, then waits for health. */
export const UPGRADE_TIMEOUT_MS = 15 * 60_000;

/** A live sub-Sump of the catalog, or the check that failed. */
function liveChild(ctx: RemoteContext, id: string): SumpEntry | (ManageResult & { ok: false }) {
  const entry = ctx.catalog?.get(id);
  if (!entry || entry.retiredAt !== undefined || entry.kind !== "child")
    return { ok: false, step: "check", message: `no live sub-Sump ${id}` };
  return entry;
}

/**
 * Upgrade… a sub-Sump (FR-000338-sJpO9KMY, br-FED-000010; design section
 * 4.4): its parent's `POST /children/{id}/upgrade`, through the parent's
 * session; the parent pulls its own image on the host and recreates the
 * child with it, keeping its data. Answers the child as the parent reports
 * it once recreated and healthy, or the step that failed and the parent's
 * reason. No connection is made to the child itself.
 */
export async function upgradeChild(ctx: RemoteContext, id: string): Promise<ManageResult> {
  const entry = liveChild(ctx, id);
  if ("ok" in entry) return entry;
  const r = await askParent(ctx, entry, {
    method: "POST",
    suffix: "/upgrade",
    timeoutMs: UPGRADE_TIMEOUT_MS,
    step: "upgrade the sub-Sump",
  });
  if (!r.ok) {
    const { containerRemains: _kept, ...failed } = r.failed;
    return failed;
  }
  const child = (r.value as { child?: unknown } | null)?.child;
  (ctx.logger ?? console).info(`sub-Sump ${id} upgraded through ${r.parent.id}`);
  return { ok: true, id, parentId: r.parent.id, child: child ?? null };
}

/**
 * Keep Running on Its Own… (FR-000339-sJpO9KMY, br-FED-000009; design
 * section 4.4): the parent's `DELETE /children/{id}?mode=detach`, through the
 * parent's session. On 204 the child keeps running on its host, owned by the
 * user, no longer fed into the parent: it is retired in the catalog (the app
 * reaches it again only by Reconnect…, as an ordinary Sump). A refusal keeps
 * it, with the parent's reason.
 */
export async function detachChild(ctx: RemoteContext, id: string): Promise<ManageResult> {
  const entry = liveChild(ctx, id);
  if ("ok" in entry) return entry;
  const r = await askParent(ctx, entry, {
    method: "DELETE",
    query: { mode: "detach" },
    timeoutMs: 5 * 60_000,
    step: "detach the sub-Sump",
  });
  if (!r.ok) {
    const { containerRemains: _kept, ...failed } = r.failed;
    return failed;
  }
  if (ctx.lifecycle.get(id)) ctx.lifecycle.move(id, "retired", "detached: it runs on its own");
  else ctx.catalog?.retire(id);
  ctx.tokens.forget(id);
  (ctx.logger ?? console).info(`sub-Sump ${id} detached from ${r.parent.id}; it runs on its own`);
  return { ok: true, id, parentId: r.parent.id };
}

/**
 * A failed uninstall, for people: the step, the reason, and whether the
 * container is still there (FR-000322-sJpO9KMY).
 */
export function uninstallFailure(result: ManageResult): string {
  if (result.ok) return "";
  const remains =
    result.containerRemains === true
      ? "; its container is still there"
      : result.containerRemains === false
        ? "; its container is gone"
        : "";
  return `${result.step}: ${result.message}${remains}`;
}

/** What uninstalling a Sump removes, for the confirmation the screens show. */
export const UNINSTALL_REMOVES = [
  "the Sump's containers",
  "its image",
  "its data: users, keys and stored records",
];

/**
 * Uninstall Sump `id`, once confirmed: `docker compose down -v --rmi all`
 * here or on its host (whose install folder is then deleted), then the Sump
 * retired, its own SSH key and its token forgotten, and every window on it
 * moved to the most recently connected active Sump, or to none
 * (br-SUMP-000004-sJpO9KMY). A sub-Sump is uninstalled by its parent,
 * asked through the parent's session, never over SSH (FR-000322-sJpO9KMY). A
 * failure retires nothing and says whether the container is still there.
 */
export async function uninstallSump(
  ctx: RemoteContext,
  id: string,
  options: { confirmed?: boolean; removeKept?: boolean } = {},
): Promise<ManageResult> {
  const entry = ctx.catalog?.get(id);
  if (!entry || entry.retiredAt !== undefined) {
    return { ok: false, step: "check", message: `no live Sump ${id}` };
  }
  const windows = ctx.active?.windowsOn(id) ?? [];
  if (!options.confirmed) {
    return {
      ok: false,
      step: "confirm",
      message: `Uninstalling "${entry.name}" removes ${UNINSTALL_REMOVES.join(", ")}. Confirm to go on.`,
      removes: UNINSTALL_REMOVES,
    };
  }
  const log = ctx.logger ?? console;
  // Marked while it runs: its probe failing as it stops says nothing
  // (BUG-000106-sJpO9KMY). Retired at the end, or unmarked on a failure.
  ctx.uninstalling?.add(id);
  try {
    const failed =
      entry.kind === "child"
        ? await uninstallChild(ctx, entry)
        : await uninstallInstall(ctx, entry, options.removeKept === true);
    if (failed) return failed;
    ctx.forwards?.stop(id);
    if (ctx.lifecycle.get(id)) ctx.lifecycle.move(id, "retired", "uninstalled");
    else ctx.catalog?.retire(id);
  } finally {
    ctx.uninstalling?.delete(id);
  }
  const movedTo = forgetHere(ctx, entry, windows);
  log.info(`Sump ${id} uninstalled; ${windows.length} window(s) moved to ${movedTo ?? "none"}`);
  return { ok: true, id, movedTo };
}

/**
 * What this machine keeps of a Sump that is gone for it, uninstalled or left:
 * its own SSH key and its token forgotten, and the windows on it moved to the
 * most recently connected active Sump, or to none. Answers where they went.
 */
function forgetHere(ctx: RemoteContext, entry: SumpEntry, windows: number[]): string | null {
  const id = entry.id;
  if (entry.sshKeyId?.startsWith("ssh:")) ctx.vault?.remove(entry.sshKeyId);
  ctx.tokens.forget(id);
  ctx.pending.delete(id);
  const fallback = (ctx.catalog?.list() ?? [])
    .filter((e) => e.id !== id && e.kind !== "child" && ctx.lifecycle.get(e.id)?.state === "active")
    .sort((a, b) => b.lastConnectedAt.localeCompare(a.lastConnectedAt))[0];
  for (const window of windows) {
    if (fallback) ctx.active?.set(window, fallback.id);
    else ctx.active?.clear(window);
  }
  return fallback?.id ?? null;
}

/**
 * Leave Log Sump… (br-SUMP-000013-sJpO9KMY, FR-000369-sJpO9KMY): the Sump
 * removes this user, their keys and the streams they made (`DELETE
 * /users/me`); then, here, its forward stops, it is retired, and its key and
 * token are forgotten, as after an uninstall. Nothing changes on its host
 * beyond that. The Sump refuses its last user, who deletes it instead, and a
 * user whose stream has a sub-Sump; that refusal is answered, nothing changed.
 */
export async function leaveSump(ctx: RemoteContext, id: string): Promise<ManageResult> {
  const entry = ctx.catalog?.get(id);
  if (!entry || entry.retiredAt !== undefined || entry.kind === "child") {
    return { ok: false, step: "check", message: `no Sump ${id} to leave` };
  }
  if (!ctx.sumpCall) return { ok: false, step: "check", message: "no Sump can be called here" };
  const windows = ctx.active?.windowsOn(id) ?? [];
  const reply = await ctx.sumpCall({
    sump: id,
    method: "DELETE",
    path: "/users/me",
    timeoutMs: 60_000,
  });
  if (!reply.ok) {
    const error = reply.error;
    const detail =
      error.kind === "http" ? (error.detail as { detail?: unknown } | null)?.detail : undefined;
    return {
      ok: false,
      step: "leave it",
      message: typeof detail === "string" ? detail : error.message,
    };
  }
  ctx.forwards?.stop(id);
  if (ctx.lifecycle.get(id)) ctx.lifecycle.move(id, "retired", "left");
  else ctx.catalog?.retire(id);
  const movedTo = forgetHere(ctx, entry, windows);
  const newOwner = (reply.value as { new_owner?: unknown } | null)?.new_owner;
  (ctx.logger ?? console).info(
    `Sump ${id} left${typeof newOwner === "string" ? `; ${newOwner} owns it now` : ""}; ` +
      `${windows.length} window(s) moved to ${movedTo ?? "none"}`,
  );
  return { ok: true, id, movedTo };
}
