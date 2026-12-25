/**
 * Upgrade… on a Sump of a project (FR-000391-sJpO9KMY): the version each
 * Sump answers `/health` with, set against the app's, and the upgrade
 * itself, over SSH on the Sump's host.
 *
 * The upgrade recreates the Sump's container with the app's image and
 * nothing else changed: its compose file keeps its ports, the Docker
 * socket's group and its data volume, only its `image:` line rewritten.
 * The image is on the host before anything changes there (pulled, or
 * streamed from this computer as at the install, or loaded from an image
 * file the user chose, which must hold exactly the app's image,
 * REQ-000130-sJpO9KMY). If the new Sump does not
 * come up healthy, the old compose file is put back and the Sump recreated
 * as it was; its data volume is never removed. The host reader containers
 * of the Sump containers replaced (named after each container's ID, and
 * outliving it) are removed once the Sump runs again.
 */
import { existsSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import type { SumpEntry } from "../catalog/catalog.js";
import { userName } from "../identity/identity.js";
import { isNewer } from "../update/release.js";
import { checkComposeLoopback, sumpImage } from "./local.js";
import { hostReaders, type ManageResult, sshTargetOf } from "./manage.js";
import {
  checkImageChoice,
  composeOf,
  findInstall,
  loadImageFile,
  type RemoteContext,
  streamImageOverSsh,
} from "./remote.js";
import { connectSsh, type RemoteShell, shellQuote } from "./ssh.js";
import type { UpgradeNotice } from "./upgrading.js";

/** The version a Sump last answered `/health` with, by Sump ID (this run only). */
export class SumpVersions {
  private readonly versions = new Map<string, string>();

  /** A `/health` answer of `id`: its `version`, if it has one. */
  seen(id: string, health: unknown): void {
    const version = (health as { version?: unknown } | null)?.version;
    if (typeof version === "string" && version.trim()) this.versions.set(id, version.trim());
  }

  /** The version `id` last answered with, if known. */
  get(id: string): string | undefined {
    return this.versions.get(id);
  }

  /** Forget `id`'s version: after an upgrade, until it answers again. */
  forget(id: string): void {
    this.versions.delete(id);
  }
}

/** What the tree shows of a Sump's version, and why Upgrade… cannot act on it. */
export interface UpgradeState {
  version: string | null;
  needsUpgrade: boolean;
  /** Why Upgrade… is not offered for it, beyond its state (a Sump of this computer). */
  cannotUpgrade?: string;
}

/**
 * A top-level Sump's version against the app's: it needs upgrading when it
 * answered with another version, unless that version is newer than the
 * app's: a Sump is never taken back to an older version (FEAT-000102-sJpO9KMY),
 * the app is updated instead. Only a remote Sump is upgraded here, over
 * SSH; this computer's Sump is not (its own settings install it).
 */
export function upgradeState(
  entry: Pick<SumpEntry, "kind"> | undefined,
  version: string | undefined,
  appVersion: string,
): UpgradeState | undefined {
  if (!entry || entry.kind === "child") return undefined;
  const newer = version !== undefined && isNewer(version, appVersion);
  const state: UpgradeState = {
    version: version ?? null,
    needsUpgrade: version !== undefined && version !== appVersion && !newer,
  };
  if (newer)
    state.cannotUpgrade = `It runs ${version}, newer than this app (${appVersion}): update the app (Help > Check for Updates…)`;
  else if (entry.kind !== "remote")
    state.cannotUpgrade =
      "This computer's Sump is not upgraded from here: Upgrade… recreates a Sump on its host over SSH";
  return state;
}

/** How long the upgrade waits after its notice is taken: the apps on the Sump ask `/health` every 5 s. */
export const NOTICE_WAIT_MS = 6_000;

/** How long an upgrade may take: an image pulled or copied to the host, then the health wait. */
export const TOP_UPGRADE_TIMEOUT_MS = 20 * 60_000;

/** The compose file's Sump `image:` line, as written by `composeFile`. */
const IMAGE_LINE = /^( {4}image: )(.+)$/m;

/** The image a compose file runs, or undefined when it has no `image:` line. */
export function composeImage(compose: string): string | undefined {
  const raw = IMAGE_LINE.exec(compose)?.[2]?.trim();
  if (!raw) return undefined;
  try {
    return raw.startsWith('"') ? (JSON.parse(raw) as string) : raw;
  } catch {
    return undefined;
  }
}

/** The same compose file running `image`: only its `image:` line changes. */
export function withImage(compose: string, image: string): string {
  if (!IMAGE_LINE.test(compose)) throw new Error("its compose file has no image line");
  return compose.replace(IMAGE_LINE, (_m, head: string) => `${head}${JSON.stringify(image)}`);
}

/** A failed step: the step's name and the host's reason. */
class StepError extends Error {
  constructor(
    readonly step: string,
    message: string,
  ) {
    super(message);
  }
}

/** The Sump's container IDs on the host now (`compose ps -aq`), none when it cannot say. */
async function containerIds(shell: RemoteShell, compose: string): Promise<string[]> {
  const r = await shell.exec(`${compose} ps -aq`, { timeoutMs: 30_000 });
  return r.code === 0 ? r.stdout.split(/\s+/).filter(Boolean) : [];
}

/**
 * Remove the host readers of the containers `gone` that no longer run as
 * the Sump (`now`): each named after its container's ID; never fails.
 */
async function removeStaleReaders(
  shell: RemoteShell,
  gone: readonly string[],
  now: readonly string[],
): Promise<void> {
  const kept = new Set(now.map((id) => id.slice(0, 12)));
  const stale = hostReaders(gone.filter((id) => !kept.has(id.slice(0, 12))).join("\n"));
  if (stale.length === 0) return;
  await shell.exec(`docker rm -f ${stale.map(shellQuote).join(" ")} >/dev/null 2>&1; true`, {
    timeoutMs: 60_000,
  });
}

/** Run `command` on the host; a non-zero exit is `StepError(step)` with its reason. */
async function must(
  shell: RemoteShell,
  step: string,
  command: string,
  options: { input?: string; timeoutMs?: number } = {},
) {
  const r = await shell.exec(command, { timeoutMs: 60_000, ...options });
  if (r.code !== 0)
    throw new StepError(step, r.timedOut ? "timed out" : r.stderr.trim() || `exit ${r.code}`);
  return r;
}

/**
 * Upgrade… a remote Sump (FR-000391-sJpO9KMY): on its host over SSH, the
 * app's image made present, the compose file's image replaced, the Sump
 * recreated and waited for. Answers the version it then runs, or the step
 * that failed; a failure after the compose file changed puts it back and
 * says whether the Sump runs as it was.
 *
 * Once the image is on the host, just before the Sump stops, the upgrade is
 * announced to it (`POST /upgrade/notice`, FEAT-000102-sJpO9KMY): every
 * user's app then pauses its views on the Sump until it answers again, and
 * `hooks.paused` pauses this app's. The new Sump drops the notice itself; a
 * failed upgrade withdraws it. Once the Sump took the notice, the upgrade
 * waits `NOTICE_WAIT_MS` so the apps on it hear it first. A Sump too old
 * for the notice is upgraded all the same, at once.
 *
 * With `hooks.imageFile` (REQ-000130-sJpO9KMY) the image comes from that
 * file (`docker save` output, plain or gzipped), streamed over SSH into
 * `docker load` on the host instead of pulled; the upgrade goes on only if
 * the file held exactly the app's image, so nothing on the Sump changes
 * otherwise.
 */
export async function upgradeRemote(
  ctx: RemoteContext,
  id: string,
  hooks: {
    /** Called with the notice once announced, and with null when the upgrade ends. */
    paused?: (notice: UpgradeNotice | null) => void;
    /** How long to wait once the Sump took the notice; `NOTICE_WAIT_MS` by default. */
    noticeWaitMs?: number;
    /** A local `.tar`/`.tar.gz` image file to load on the host instead of pulling. */
    imageFile?: string;
  } = {},
): Promise<ManageResult> {
  const log = ctx.logger ?? console;
  const entry = ctx.catalog?.get(id);
  if (!entry || entry.retiredAt !== undefined || entry.kind !== "remote")
    return { ok: false, step: "check", message: `no remote Sump ${id} installed here` };
  const image = sumpImage(ctx.env, ctx.appVersion);
  if (hooks.imageFile !== undefined) {
    try {
      checkImageChoice({ kind: "file", path: hooks.imageFile }, existsSync);
    } catch (error) {
      return { ok: false, step: "check", message: (error as Error).message };
    }
  }
  let shell: RemoteShell;
  try {
    shell = await (ctx.connect ?? connectSsh)(sshTargetOf(ctx, entry));
  } catch (error) {
    return { ok: false, step: "connect over SSH", message: (error as Error).message };
  }
  let file = "";
  let compose = "";
  let changed = false;
  /** The Sump's containers before, and those the upgrade made: their readers go afterwards. */
  let before: string[] = [];
  let made: string[] = [];
  /** The upgrade as announced, once it is. */
  let notice: UpgradeNotice | null = null;
  try {
    const install = await findInstall(shell, entry.sumpPort);
    if (!install)
      throw new StepError(
        "find the Sump on its host",
        `no Sump of this app publishes port ${entry.sumpPort} there`,
      );
    file = `${install.dir}/docker-compose.yml`;
    compose = composeOf(install);
    const original = (await must(shell, "read its compose file", `cat ${file}`)).stdout;
    const after = withImage(original, image);
    checkComposeLoopback(after);
    // The image first: nothing changes on the host until it is there.
    if (hooks.imageFile !== undefined) {
      // From the chosen file, which must hold this app's image (REQ-000130-sJpO9KMY).
      let loaded: string;
      try {
        loaded = await (ctx.loadImage ?? loadImageFile)(shell, hooks.imageFile);
      } catch (error) {
        throw new StepError("load the image file on the host", (error as Error).message);
      }
      if (loaded !== image)
        throw new StepError(
          "load the image file on the host",
          `the file holds ${loaded}, not this app's image ${image}; choose the file of version ${ctx.appVersion}`,
        );
    }
    const quoted = shellQuote(image);
    const have = await shell.exec(
      `docker image inspect ${quoted} >/dev/null 2>&1 || docker pull ${quoted}`,
      { timeoutMs: 10 * 60_000 },
    );
    if (have.code !== 0) {
      log.warn(`the host could not pull ${image} (${have.stderr.trim()}); copying it over SSH`);
      try {
        await (ctx.streamImage ?? streamImageOverSsh)(shell, image, have.stderr);
      } catch (error) {
        throw new StepError("get the app's image on the host", (error as Error).message);
      }
    }
    log.info(`upgrading Sump ${id} on ${entry.sshTarget} to ${image}`);
    notice = {
      to: ctx.appVersion,
      by: entry.user ?? userName(ctx.env),
      since: new Date().toISOString(),
    };
    hooks.paused?.(notice);
    // Taken: the apps on the Sump (asking /health every 5 s) hear it before it stops.
    if (await announce(ctx, id, notice)) await sleep(hooks.noticeWaitMs ?? NOTICE_WAIT_MS);
    before = await containerIds(shell, compose);
    await must(shell, "keep its compose file", `cp ${file} ${file}.previous`);
    changed = true;
    await must(shell, "write its compose file", `cat > ${file}`, { input: after });
    try {
      await must(shell, "recreate the Sump", `${compose} up -d --force-recreate`, {
        timeoutMs: 5 * 60_000,
      });
    } finally {
      made = await containerIds(shell, compose);
    }
    const version = await waitHealthy(ctx, shell, compose);
    await shell.exec(`rm -f ${file}.previous`, { timeoutMs: 30_000 });
    await removeStaleReaders(shell, before, made);
    log.info(`Sump ${id} upgraded to ${version}; its data was kept`);
    return { ok: true, id, version };
  } catch (error) {
    const step = error instanceof StepError ? error.step : "upgrade";
    let message = (error as Error).message;
    log.warn(`upgrading Sump ${id} failed at "${step}": ${message}`);
    if (changed) {
      // Put back as it was: the old compose file, the Sump recreated with it.
      const back = await shell.exec(
        `mv -f ${file}.previous ${file} && ${compose} up -d --force-recreate`,
        { timeoutMs: 5 * 60_000 },
      );
      message +=
        back.code === 0
          ? "; it was put back as it was"
          : `; putting it back failed too: ${back.stderr.trim() || `exit ${back.code}`}`;
      await removeStaleReaders(shell, [...before, ...made], await containerIds(shell, compose));
    }
    if (notice) await announce(ctx, id, null);
    return { ok: false, step, message };
  } finally {
    if (notice) hooks.paused?.(null);
    shell.close();
  }
}

/**
 * Tell the Sump its upgrade starts (`notice`) or is withdrawn (null), for
 * every user's app (FEAT-000102-sJpO9KMY). Never fails the upgrade: a Sump
 * without the route (older than 0.1.10), or not answering, is upgraded all
 * the same.
 */
async function announce(
  ctx: RemoteContext,
  id: string,
  notice: UpgradeNotice | null,
): Promise<boolean> {
  if (!ctx.sumpCall) return false;
  const r = await ctx
    .sumpCall({
      sump: id,
      method: notice ? "POST" : "DELETE",
      path: "/upgrade/notice",
      ...(notice ? { body: { to: notice.to, by: notice.by } } : {}),
      timeoutMs: 10_000,
    })
    .catch((error: Error) => ({ ok: false as const, error: { message: error.message } }));
  if (!r.ok)
    (ctx.logger ?? console).info(`the upgrade notice was not taken by ${id}: ${r.error.message}`);
  return r.ok;
}

/** Wait for the recreated Sump to answer healthy on its host; the version it answers. */
async function waitHealthy(ctx: RemoteContext, shell: RemoteShell, compose: string) {
  const healthy = `${compose} exec -T sump python -c ${shellQuote(
    "import json,urllib.request;h=json.load(urllib.request.urlopen('http://127.0.0.1:8765/health'));print(h['redis'], h.get('version',''))",
  )}`;
  const deadline = Date.now() + (ctx.healthTimeoutMs ?? 60_000);
  for (;;) {
    const r = await shell.exec(healthy, { timeoutMs: 10_000 });
    const [redis, version] = r.stdout.trim().split(/\s+/);
    if (r.code === 0 && redis === "True") return version ?? "";
    if (Date.now() > deadline)
      throw new StepError("wait for the Sump", "no healthy answer on the host");
    await sleep(ctx.pollMs ?? 2_000);
  }
}
