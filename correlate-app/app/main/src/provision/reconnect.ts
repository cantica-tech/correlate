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
 * Nothing is installed or started on the host. With no Sump there, nothing is
 * changed, there or here. Any failure names its step, deletes a key imported
 * for it, and leaves the catalog as it was.
 */
import { randomUUID } from "node:crypto";
import { userInfo } from "node:os";
import { userName } from "../identity/identity.js";
import { privateKeyFrom } from "../identity/sshkey.js";
import { login } from "../sump/login.js";
import { unlockedIdentity } from "./local.js";
import { composeOf, findInstall, type RemoteContext, sshKeyIdFor } from "./remote.js";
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
}

/** What a reconnect answers: the catalog's ID of the Sump, or the step that failed. */
export type ReconnectResult =
  | { ok: true; id: string }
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
 * Reconnect to the Sump on `details.sshTarget`; `keyPem`, when given, is the
 * key that opens the host, imported into the vault for this Sump, otherwise
 * the identity key.
 */
export async function reconnectRemote(
  ctx: RemoteContext,
  details: ReconnectDetails,
  options: { keyPem?: string } = {},
): Promise<ReconnectResult> {
  const log = ctx.logger ?? console;
  const id = randomUUID();
  const sshKeyId = options.keyPem ? sshKeyIdFor(id) : "identity";
  const host = hostPart(details.sshTarget);
  const at = details.sshTarget.lastIndexOf("@");
  const username = at === -1 ? userInfo().username : details.sshTarget.slice(0, at);
  let imported = false;
  let shell: RemoteShell | undefined;
  ctx.lifecycle.provision(id, `reconnecting on ${details.sshTarget}`);
  try {
    const identity = unlockedIdentity(ctx);
    let key = identity.key;
    if (options.keyPem) {
      key = privateKeyFrom(options.keyPem);
      ctx.vault?.put(sshKeyId, options.keyPem);
      imported = true;
    }
    try {
      shell = await (ctx.connect ?? connectSsh)({ host, port: details.sshPort, username, key });
    } catch (error) {
      throw new ProvisionError("connect over SSH", (error as Error).message);
    }
    const hostKey = shell.hostKey;
    log.info(`reconnecting ${details.sshTarget} (host key ${hostKey})`);
    await must(shell, "check Docker on the host", "docker version --format '{{.Server.Version}}'", {
      timeoutMs: 20_000,
    });
    // The install that serves this Sump's port: a host may also hold a
    // secondary, in its own folder (BUG-000002-sJpO9KMY).
    const install = await findInstall(shell, details.sumpPort);
    if (!install) {
      throw new ProvisionError(
        "find the Sump",
        `no Sump on ${details.sshTarget} serves port ${details.sumpPort}; New Log Sump… installs one`,
      );
    }
    const composeCommand = composeOf(install);
    const running = await must(shell, "find the Sump", `${composeCommand} ps -q sump`, {
      timeoutMs: 30_000,
    });
    if (!running.trim()) {
      throw new ProvisionError(
        "find the Sump",
        `no Sump runs on ${details.sshTarget}; New Log Sump… installs one`,
      );
    }
    const user = userName(ctx.env);
    await must(
      shell,
      "let this machine in",
      `${composeCommand} exec -T sump python -m correlate_sump.users add-key --user ${shellQuote(user)}`,
      { input: `${identity.publicKey}\n`, timeoutMs: 30_000 },
    );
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
    ctx.lifecycle.move(id, "active", `reconnected through SSH and logged in as ${user}`);
    ctx.afterConnect?.();
    return { ok: true, id };
  } catch (error) {
    const step = error instanceof ProvisionError ? error.step : "reconnect";
    const message =
      error instanceof ProvisionError ? error.reason : String((error as Error).message ?? error);
    log.warn(`reconnecting ${details.sshTarget} failed at "${step}": ${message}`);
    ctx.forwards?.stop(id);
    ctx.tokens.forget(id);
    if (imported) ctx.vault?.remove(sshKeyId);
    ctx.lifecycle.move(id, "retired", `reconnecting failed at "${step}"`);
    return { ok: false, step, message };
  } finally {
    shell?.close();
  }
}
