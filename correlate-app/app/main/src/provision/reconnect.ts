/**
 * Reconnecting a Sump that came with an imported project (FEAT-000093,
 * REQ-000087-sJpO9KMY): this machine is trusted the way installing a Sump
 * trusts it (`br-SUMP-000007`), over SSH to the Sump's host. There, Docker is
 * checked, the Sump's container found (`correlate-sump-remote`'s `sump`), and
 * this machine's identity key added to the Sump's users with its own
 * `add-key` command (the owner stays); then, as a new Sump's first connect,
 * its SSH forward comes up (`br-SUMP-000008`), the app logs in with that key
 * (`br-CONN-000007`), the Sump is recorded in the catalog and becomes active
 * (`br-SUMP-000011`).
 *
 * Joining a host's running shared Sump (FR-000368-sJpO9KMY) is the same
 * walk: Add Log Sump… found it, and `joining` only changes the words. The Sump
 * is found by its compose file in the SSH user's home folder, or else by
 * Docker, whichever OS user installed it, and the key is added in its running
 * container.
 *
 * Joining a private Sump (FR-000377-sJpO9KMY) needs no Docker on the host:
 * with its access key, the SSH forward comes up first and the key goes to the
 * Sump's `POST /join` through it, which adds this machine's public key for a
 * new user; then the login, as above.
 *
 * Nothing is installed or started on the host. With no Sump there, nothing is
 * changed, there or here. Any failure names its step, deletes a key imported
 * for it, and leaves the catalog as it was.
 */
import { randomUUID } from "node:crypto";
import { userInfo } from "node:os";
import { userName } from "../identity/identity.js";
import { privateKeyFrom } from "../identity/sshkey.js";
import { request } from "../sump/client.js";
import { SumpHttpError } from "../sump/errors.js";
import { login } from "../sump/login.js";
import { unlockedIdentity } from "./local.js";
import {
  composeOf,
  findInstall,
  parseRunningSumps,
  REMOTE_INSTALLS,
  type RemoteContext,
  runningSumpsCommand,
  sshKeyIdFor,
} from "./remote.js";
import { ProvisionError } from "./runner.js";
import { connectSsh, type RemoteShell, shellQuote } from "./ssh.js";

/** Where the imported Sump was, as its project's archive described it. */
export interface ReconnectDetails {
  /** `user@host`. */
  sshTarget: string;
  sshPort: number;
  sumpPort: number;
  /** Its name in the catalog; the target when left out. */
  name?: string;
  /** The host key it must show (an encrypted project file's, ADR-000013); any when left out. */
  hostKey?: string;
}

/**
 * What a reconnect answers: the catalog's ID of the Sump, and whether this
 * machine's key was there already (FR-000368-sJpO9KMY); or the step that failed.
 */
export type ReconnectResult =
  | { ok: true; id: string; already: boolean }
  | { ok: false; step: string; message: string };

/** A host, without its user and brackets. */
function hostPart(target: string): string {
  const at = target.lastIndexOf("@");
  return (at === -1 ? target : target.slice(at + 1)).replace(/^\[|\]$/g, "");
}

/** Run `command` on `shell`; a failure is the step `step`'s. */
async function must(
  shell: RemoteShell,
  step: string,
  command: string,
  options: { input?: string; timeoutMs?: number } = {},
): Promise<string> {
  const result = await shell.exec(command, options);
  if (result.code !== 0) {
    throw new ProvisionError(
      step,
      (result.stderr || result.stdout || `exit ${result.code}`).trim(),
    );
  }
  return result.stdout;
}

/**
 * How to run a command in the Sump serving `sumpPort`, running: by its
 * install's compose file, or else by its container, found through Docker
 * (FR-000368-sJpO9KMY); undefined when none runs.
 */
async function runningSump(shell: RemoteShell, sumpPort: number): Promise<string | undefined> {
  const install = await findInstall(shell, sumpPort);
  if (install) {
    const compose = composeOf(install);
    const up = await shell.exec(`${compose} ps -q sump`, { timeoutMs: 30_000 });
    if (up.code === 0 && up.stdout.trim()) return `${compose} exec -T sump`;
  }
  for (const { project } of REMOTE_INSTALLS) {
    const listed = await shell.exec(runningSumpsCommand(project), { timeoutMs: 30_000 });
    if (listed.code !== 0) continue;
    const found = parseRunningSumps(listed.stdout).find((r) => r.sumpPort === sumpPort);
    if (found) return `docker exec -i ${found.container}`;
  }
  return undefined;
}

/**
 * Join a private Sump through its forward at `baseUrl` with its access key
 * (FR-000377-sJpO9KMY): `user` and this machine's `publicKey` are added there.
 * Each refusal says why, in words for Add Log Sump…'s Join.
 */
async function joinWithKey(
  name: string,
  baseUrl: string,
  user: string,
  publicKey: string,
  accessKey: string,
): Promise<void> {
  try {
    await request({ name, baseUrl }, "POST", "/join", {
      body: { user, public_key: publicKey, access_key: accessKey },
      timeoutMs: 90_000,
    });
  } catch (error) {
    if (error instanceof SumpHttpError) {
      const detail = typeof error.detail === "string" ? error.detail : "";
      if (error.status === 403)
        throw new ProvisionError(
          "join with the access key",
          "the access key is wrong; nothing was changed",
        );
      if (error.status === 404)
        throw new ProvisionError(
          "join with the access key",
          "this Sump has no access key: it is a shared Sump, joined from Add Log Sump…",
        );
      throw new ProvisionError("join with the access key", detail || error.message);
    }
    throw new ProvisionError("join with the access key", (error as Error).message);
  }
}

/**
 * Reconnect to the Sump on `details.sshTarget`; `keyPem`, when given, is the
 * key that opens the host, imported into the vault for this Sump, otherwise
 * the identity key.
 */
export async function reconnectRemote(
  ctx: RemoteContext,
  details: ReconnectDetails,
  options: {
    keyPem?: string;
    joining?: boolean;
    /** A private Sump's access key: joined through its `POST /join` (FR-000377-sJpO9KMY). */
    accessKey?: string;
    /**
     * The catalog ID to record it under: the one the project store already
     * has, for a Sump the other app sharing the store set up (REQ-000137-sJpO9KMY).
     */
    id?: string;
  } = {},
): Promise<ReconnectResult> {
  const doing = options.joining || options.accessKey ? "joining" : "reconnecting";
  const log = ctx.logger ?? console;
  const id = options.id ?? randomUUID();
  const sshKeyId = options.keyPem ? sshKeyIdFor(id) : "identity";
  const host = hostPart(details.sshTarget);
  const at = details.sshTarget.lastIndexOf("@");
  const username = at === -1 ? userInfo().username : details.sshTarget.slice(0, at);
  let imported = false;
  let shell: RemoteShell | undefined;
  ctx.lifecycle.provision(id, `${doing} on ${details.sshTarget}`);
  try {
    const identity = unlockedIdentity(ctx);
    let key = identity.key;
    if (options.keyPem) {
      key = privateKeyFrom(options.keyPem);
      ctx.vault?.put(sshKeyId, options.keyPem);
      imported = true;
    }
    try {
      shell = await (ctx.connect ?? connectSsh)({
        host,
        port: details.sshPort,
        username,
        key,
        ...(details.hostKey ? { knownHostKey: details.hostKey } : {}),
      });
    } catch (error) {
      throw new ProvisionError("connect over SSH", (error as Error).message);
    }
    const hostKey = shell.hostKey;
    log.info(`${doing} ${details.sshTarget} (host key ${hostKey})`);
    const user = userName(ctx.env);
    let already = false;
    if (!options.accessKey) {
      await must(
        shell,
        "check Docker on the host",
        "docker version --format '{{.Server.Version}}'",
        { timeoutMs: 20_000 },
      );
      // The install that serves this Sump's port: a host may also hold a
      // secondary, in its own folder (BUG-000002-sJpO9KMY), and a shared Sump
      // may be another OS user's (FR-000368-sJpO9KMY).
      const inSump = await runningSump(shell, details.sumpPort);
      if (!inSump) {
        throw new ProvisionError(
          "find the Sump",
          `no Sump runs on ${details.sshTarget} on port ${details.sumpPort}; Add Log Sump… installs one`,
        );
      }
      const added = await must(
        shell,
        "let this machine in",
        `${inSump} python -m correlate_sump.users add-key --user ${shellQuote(user)}`,
        { input: `${identity.publicKey}\n`, timeoutMs: 30_000 },
      );
      already = added.includes("already had this key");
    }
    shell.close();
    shell = undefined;
    if (!ctx.forwards) throw new ProvisionError("connect", "no SSH forward can be opened here");
    // The first connect, through its own SSH forward, then the login.
    const forward = ctx.forwards.ensure({
      id,
      sumpPort: details.sumpPort,
      ssh: { host, port: details.sshPort, username, key, knownHostKey: hostKey },
    });
    if (!(await forward.waitUp(ctx.firstConnectTimeoutMs ?? 30_000))) {
      throw new ProvisionError(
        "connect for the first time",
        forward.lastError ?? "the SSH forward did not come up",
      );
    }
    if (options.accessKey) {
      await joinWithKey(id, forward.url as string, user, identity.publicKey, options.accessKey);
    }
    try {
      await login({ name: id, baseUrl: forward.url as string }, user, identity.key, ctx.tokens);
    } catch (error) {
      throw new ProvisionError("log in", (error as Error).message);
    }
    ctx.catalog?.recordConnect({
      id,
      kind: "remote",
      name: details.name ?? details.sshTarget,
      sshTarget: details.sshTarget,
      sshPort: details.sshPort,
      sumpPort: details.sumpPort,
      user,
      hostKey,
      sshKeyId,
    });
    const done = options.joining || options.accessKey ? "joined" : "reconnected";
    ctx.lifecycle.move(id, "active", `${done} through SSH and logged in as ${user}`);
    ctx.afterConnect?.();
    return { ok: true, id, already };
  } catch (error) {
    const step =
      error instanceof ProvisionError
        ? error.step
        : options.joining || options.accessKey
          ? "join"
          : "reconnect";
    const message =
      error instanceof ProvisionError ? error.reason : String((error as Error).message ?? error);
    log.warn(`${doing} ${details.sshTarget} failed at "${step}": ${message}`);
    ctx.forwards?.stop(id);
    ctx.tokens.forget(id);
    if (imported) ctx.vault?.remove(sshKeyId);
    ctx.lifecycle.move(id, "retired", `${doing} failed at "${step}"`);
    return { ok: false, step, message };
  } finally {
    shell?.close();
  }
}
