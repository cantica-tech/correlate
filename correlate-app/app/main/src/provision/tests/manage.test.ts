import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Catalog } from "../../catalog/catalog.js";
import { Lifecycle } from "../../catalog/lifecycle.js";
import { ActiveSumps } from "../../catalog/windows.js";
import type { SumpReply, SumpRequestMessage } from "../../sump/ipc.js";
import { SessionTokens } from "../../sump/tokens.js";
import { Vault } from "../../vault/vault.js";
import {
  detachChild,
  renameSump,
  replaceSshKey,
  uninstallFailure,
  uninstallSump,
  upgradeChild,
} from "../manage.js";
import { checkRemoteDetails } from "../plan.js";
import {
  type PendingSump,
  provisionRemote,
  REMOTE_DIR,
  type RemoteContext,
  sshKeyIdFor,
} from "../remote.js";
import type { RemoteShell, SshTarget } from "../ssh.js";

// br-SUMP-000002-sJpO9KMY and Edit (REQ-000015-sJpO9KMY Requirements 1 and 2).

const quiet = { info: () => {}, warn: () => {} };
let dir: string;
let catalog: Catalog;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "manage-test-"));
  catalog = Catalog.open(path.join(dir, "catalog.db"));
});
afterEach(() => {
  catalog.close();
  rmSync(dir, { recursive: true, force: true });
});

const pem = () =>
  generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" }) as string;

/** A host that accepts any command; `accept` decides whether a login works. */
function host(accept: (target: SshTarget) => boolean = () => true) {
  const logins: SshTarget[] = [];
  const connect = async (target: SshTarget): Promise<RemoteShell> => {
    logins.push(target);
    if (target.knownHostKey && target.knownHostKey !== "SHA256:host") {
      throw new Error("the host key changed");
    }
    if (!accept(target)) throw new Error("All configured authentication methods failed");
    return {
      hostKey: "SHA256:host",
      exec: async (command) => ({
        code: 0,
        // The health check, and the Docker socket's group (REQ-000024-sJpO9KMY).
        stdout: command.includes("python -c") ? "True\n" : command.includes("'%g'") ? "999\n" : "",
        stderr: "",
        timedOut: false,
      }),
      probePort: async () => "open" as const,
      close: () => {},
    };
  };
  return { connect, logins };
}

function context(connect: RemoteContext["connect"]): RemoteContext {
  const vault = new Vault(path.join(dir, "vault"), undefined, {
    scrypt: { N: 2 ** 10, r: 8, p: 1 },
    logger: quiet,
  });
  if (vault.state === "none") vault.create("a passphrase", "a passphrase");
  else vault.unlock("a passphrase");
  return {
    run: async () => ({ code: 0, stdout: "29\n", stderr: "", timedOut: false }),
    lifecycle: new Lifecycle(catalog, undefined, { info: () => {} }),
    tokens: new SessionTokens(),
    vault,
    env: { CORRELATE_USER: "olivier" },
    appVersion: "0.1.0",
    catalog,
    active: new ActiveSumps(catalog),
    connect,
    pending: new Map<string, PendingSump>(),
    healthTimeoutMs: 1_000,
    pollMs: 10,
    logger: quiet,
  };
}

describe("br-SUMP-000002-sJpO9KMY: New refuses only hosts with a live Sump", () => {
  it("refuses a host that has a live Sump, whatever the user, and points to Edit", async () => {
    catalog.recordConnect({ kind: "remote", sumpPort: 8765, sshTarget: "ops@Box", name: "box" });
    const ctx = context(host().connect);
    const result = await provisionRemote(ctx, checkRemoteDetails({ sshTarget: "root@box" }));
    expect(result).toMatchObject({ ok: false, step: "check" });
    expect(!result.ok && result.message).toContain("use Edit");
    expect(ctx.lifecycle.states()).toHaveLength(1);
  });

  it("refuses a host already being provisioned", async () => {
    const ctx = context(host().connect);
    const first = await provisionRemote(ctx, checkRemoteDetails({ sshTarget: "box" }));
    expect(first.ok).toBe(true);
    const second = await provisionRemote(ctx, checkRemoteDetails({ sshTarget: "ops@box" }));
    expect(second).toMatchObject({ ok: false, step: "check" });
  });

  it("accepts the same host on another Sump port, and a host whose Sump is retired", async () => {
    const old = catalog.recordConnect({ kind: "remote", sumpPort: 8765, sshTarget: "box" });
    const ctx = context(host().connect);
    expect(
      (await provisionRemote(ctx, checkRemoteDetails({ sshTarget: "box", sumpPort: 9000 }))).ok,
    ).toBe(true);
    ctx.lifecycle.move(old.id, "retired", "uninstalled");
    const again = await provisionRemote(ctx, checkRemoteDetails({ sshTarget: "box" }));
    expect(again.ok).toBe(true);
    expect(again.ok && again.id).not.toBe(old.id);
  });

  it("TEST-000355-sJpO9KMY: allows New Sump beside a sub-Sump, in its own folder, and refuses its port", async () => {
    const parent = catalog.recordConnect({ kind: "remote", sumpPort: 8765, sshTarget: "ops@gw" });
    const child = catalog.recordChild({
      parentId: parent.id,
      childId: "ch-0123456789ab",
      host: "box",
      sumpPort: 8800,
      name: "box (sub-Sump)",
    });
    const commands: string[] = [];
    const { connect } = host();
    const ctx = context(async (target) => {
      const shell = await connect(target);
      return {
        ...shell,
        exec: async (command, ...rest) => {
          commands.push(command);
          return shell.exec(command, ...rest);
        },
      };
    });
    const taken = await provisionRemote(
      ctx,
      checkRemoteDetails({ sshTarget: "ops@Box", sumpPort: 8800 }),
    );
    expect(taken).toMatchObject({ ok: false, step: "check" });
    expect(!taken.ok && taken.message).toContain(`"${child.name}"`);
    expect(commands).toEqual([]);

    const beside = await provisionRemote(ctx, checkRemoteDetails({ sshTarget: "ops@box" }));
    expect(beside.ok).toBe(true);
    // In New Sump's own folder, never the sub-Sump's.
    expect(commands.some((c) => c.includes(REMOTE_DIR))).toBe(true);
    expect(commands.some((c) => c.includes(".correlate-sump-child-"))).toBe(false);
    expect(catalog.get(child.id)?.retiredAt).toBeUndefined();
  });
});

describe("Edit (REQ-000015-sJpO9KMY Requirement 2)", () => {
  it("renames a live Sump, and refuses an empty name or a retired Sump", () => {
    const a = catalog.recordConnect({ kind: "remote", sumpPort: 8765, sshTarget: "box" });
    const ctx = context(host().connect);
    expect(renameSump(ctx, a.id, "  Lab  ")).toEqual({ ok: true, name: "Lab" });
    expect(renameSump(ctx, a.id, " ")).toMatchObject({ ok: false });
    catalog.retire(a.id);
    expect(renameSump(ctx, a.id, "Again")).toMatchObject({ ok: false });
  });

  it("replaces the SSH key only once the new key logs in", async () => {
    const a = catalog.recordConnect({
      kind: "remote",
      sumpPort: 8765,
      sshTarget: "ops@box",
      hostKey: "SHA256:host",
      sshKeyId: "identity",
    });
    const fresh = pem();
    const h = host();
    const ctx = context(h.connect);
    expect(await replaceSshKey(ctx, a.id, fresh)).toEqual({
      ok: true,
      sshKeyId: sshKeyIdFor(a.id),
    });
    expect(h.logins[0]).toMatchObject({
      host: "box",
      username: "ops",
      knownHostKey: "SHA256:host",
    });
    expect(ctx.vault?.get(sshKeyIdFor(a.id))).toBe(fresh);
    expect(catalog.get(a.id)?.sshKeyId).toBe(sshKeyIdFor(a.id));
  });

  it("keeps the working key when the new one is refused, or the host key changed", async () => {
    const working = pem();
    const a = catalog.recordConnect({
      kind: "remote",
      sumpPort: 8765,
      sshTarget: "box",
      hostKey: "SHA256:host",
      sshKeyId: "identity",
    });
    const ctx = context(host(() => false).connect);
    ctx.vault?.put(sshKeyIdFor(a.id), working);
    const refused = await replaceSshKey(ctx, a.id, pem());
    expect(refused).toMatchObject({ ok: false, step: "log in with the new key" });
    expect(ctx.vault?.get(sshKeyIdFor(a.id))).toBe(working);
    expect(catalog.get(a.id)?.sshKeyId).toBe("identity");
    catalog.amend(a.id, { hostKey: "SHA256:other" });
    const moved = await replaceSshKey(context(host().connect), a.id, pem());
    expect(moved).toMatchObject({ ok: false, message: "the host key changed" });
  });
});

describe("TEST-000322-sJpO9KMY: a sub-Sump is uninstalled through its parent, never over SSH", () => {
  /** A parent with one sub-Sump; `reply` is the parent's answer to the DELETE. */
  function withChild(reply: SumpReply) {
    const h = host();
    const calls: SumpRequestMessage[] = [];
    const ctx: RemoteContext = {
      ...context(h.connect),
      sumpCall: async (message) => {
        calls.push(message);
        return reply;
      },
    };
    const parent = catalog.recordConnect({ kind: "remote", sumpPort: 8765, sshTarget: "ops@gw" });
    ctx.lifecycle.reachable(parent.id, "start");
    const child = catalog.recordChild({
      parentId: parent.id,
      childId: "ch-5e1a9c03b7d2",
      host: "web1",
      sumpPort: 8775,
    });
    ctx.lifecycle.reachable(child.id, "its parent reports it active");
    return { ctx, calls, parent, child, logins: h.logins };
  }

  it("TEST-000322-sJpO9KMY: calls the parent's DELETE /children/{id}?mode=uninstall and retires it on 204", async () => {
    const { ctx, calls, parent, child, logins } = withChild({ ok: true, value: null });
    const r = await uninstallSump(ctx, child.id, { confirmed: true });
    expect(r).toMatchObject({ ok: true, id: child.id });
    expect(calls).toEqual([
      expect.objectContaining({
        sump: parent.id,
        method: "DELETE",
        path: "/children/ch-5e1a9c03b7d2",
        query: { mode: "uninstall" },
      }),
    ]);
    expect(catalog.get(child.id)?.retiredAt).toBeDefined();
    expect(ctx.lifecycle.get(child.id)?.state).toBe("retired");
    expect(catalog.get(parent.id)?.retiredAt).toBeUndefined();
    expect(logins).toEqual([]);
  });

  it("TEST-000322-sJpO9KMY: keeps it and reports the parent's step, reason and whether the container remains", async () => {
    const { ctx, child, logins } = withChild({
      ok: false,
      error: {
        kind: "http",
        status: 502,
        message: "502",
        detail: {
          detail: {
            step: "take the sub-Sump down",
            message: "docker: permission denied",
            container_remains: true,
          },
        },
      },
    });
    const r = await uninstallSump(ctx, child.id, { confirmed: true });
    expect(r).toEqual({
      ok: false,
      step: "take the sub-Sump down",
      message: "docker: permission denied",
      containerRemains: true,
    });
    expect(uninstallFailure(r)).toBe(
      "take the sub-Sump down: docker: permission denied; its container is still there",
    );
    expect(catalog.get(child.id)?.retiredAt).toBeUndefined();
    expect(ctx.lifecycle.get(child.id)?.state).toBe("active");
    expect(logins).toEqual([]);
  });

  it("BUG-000106-sJpO9KMY: marks the Sump as being uninstalled only while it runs", async () => {
    for (const reply of [
      { ok: true, value: null },
      { ok: false, error: { kind: "http", status: 502, message: "502" } },
    ] as SumpReply[]) {
      const { ctx, child } = withChild(reply);
      const uninstalling = new Set<string>();
      const seen: boolean[] = [];
      const call = ctx.sumpCall;
      ctx.uninstalling = uninstalling;
      ctx.sumpCall = async (message) => {
        seen.push(uninstalling.has(child.id));
        return call ? call(message) : reply;
      };
      await uninstallSump(ctx, child.id, { confirmed: true });
      expect(seen).toEqual([true]);
      expect(uninstalling.size).toBe(0);
    }
  });

  it("TEST-000322-sJpO9KMY: keeps it when the parent does not answer or refuses, saying so", async () => {
    const silent = withChild({ ok: false, error: { kind: "network", message: "ECONNREFUSED" } });
    const r = await uninstallSump(silent.ctx, silent.child.id, { confirmed: true });
    expect(r).toMatchObject({ ok: false, message: "ECONNREFUSED", containerRemains: true });
    expect(catalog.get(silent.child.id)?.retiredAt).toBeUndefined();
    const busy = withChild({
      ok: false,
      error: {
        kind: "http",
        status: 409,
        message: "409",
        detail: { detail: "check: the sub-Sump is being provisioned" },
      },
    });
    const b = await uninstallSump(busy.ctx, busy.child.id, { confirmed: true });
    expect(b).toMatchObject({ ok: false, message: "check: the sub-Sump is being provisioned" });
    expect(silent.logins).toEqual([]);
    expect(busy.logins).toEqual([]);
  });
});

describe("TEST-000338-sJpO9KMY and TEST-000339-sJpO9KMY: Upgrade… and Keep Running on Its Own… go through the parent", () => {
  /** A parent with one sub-Sump; `reply` is the parent's answer. */
  function withChild(reply: SumpReply) {
    const h = host();
    const calls: SumpRequestMessage[] = [];
    const ctx: RemoteContext = {
      ...context(h.connect),
      sumpCall: async (message) => {
        calls.push(message);
        return reply;
      },
    };
    const parent = catalog.recordConnect({ kind: "remote", sumpPort: 8765, sshTarget: "ops@gw" });
    ctx.lifecycle.reachable(parent.id, "start");
    const child = catalog.recordChild({
      parentId: parent.id,
      childId: "ch-5e1a9c03b7d2",
      host: "web1",
      sumpPort: 8775,
    });
    ctx.lifecycle.reachable(child.id, "its parent reports it active");
    return { ctx, calls, parent, child, logins: h.logins };
  }
  const refused = (status: number, detail: unknown): SumpReply => ({
    ok: false,
    error: { kind: "http", status, message: String(status), detail: { detail } },
  });

  it("TEST-000338-sJpO9KMY: Upgrade… calls the parent's POST /children/{id}/upgrade and answers the child, with no connection to it", async () => {
    const recreated = { id: "ch-5e1a9c03b7d2", host: "web1", state: "active", version: "0.9.1" };
    const { ctx, calls, parent, child, logins } = withChild({
      ok: true,
      value: { child: recreated },
    });
    const r = await upgradeChild(ctx, child.id);
    expect(r).toEqual({ ok: true, id: child.id, parentId: parent.id, child: recreated });
    expect(calls).toEqual([
      expect.objectContaining({
        sump: parent.id,
        method: "POST",
        path: "/children/ch-5e1a9c03b7d2/upgrade",
      }),
    ]);
    // Only the parent was called: no SSH, no call to the child itself.
    expect(calls.every((c) => c.sump === parent.id)).toBe(true);
    expect(logins).toEqual([]);
    expect(catalog.get(child.id)?.retiredAt).toBeUndefined();
  });

  it("TEST-000338-sJpO9KMY: a failed upgrade says the parent's reason and changes nothing", async () => {
    const busy = withChild(refused(409, "another step is running on this sub-Sump"));
    expect(await upgradeChild(busy.ctx, busy.child.id)).toEqual({
      ok: false,
      step: "upgrade the sub-Sump",
      message: "another step is running on this sub-Sump",
    });
    const pull = withChild(
      refused(502, { step: "pull the image on web1", message: "manifest unknown" }),
    );
    expect(await upgradeChild(pull.ctx, pull.child.id)).toEqual({
      ok: false,
      step: "pull the image on web1",
      message: "manifest unknown",
    });
    expect(catalog.get(pull.child.id)?.retiredAt).toBeUndefined();
    expect(busy.logins).toEqual([]);
    // Not a sub-Sump: refused before any call.
    expect(await upgradeChild(busy.ctx, busy.parent.id)).toMatchObject({
      ok: false,
      step: "check",
    });
  });

  it("TEST-000339-sJpO9KMY: Keep Running on Its Own… calls DELETE /children/{id}?mode=detach and retires it from the catalog", async () => {
    const { ctx, calls, parent, child, logins } = withChild({ ok: true, value: null });
    const r = await detachChild(ctx, child.id);
    expect(r).toEqual({ ok: true, id: child.id, parentId: parent.id });
    expect(calls).toEqual([
      expect.objectContaining({
        sump: parent.id,
        method: "DELETE",
        path: "/children/ch-5e1a9c03b7d2",
        query: { mode: "detach" },
      }),
    ]);
    expect(catalog.get(child.id)?.retiredAt).toBeDefined();
    expect(catalog.childrenOf(parent.id)).toEqual([]);
    expect(catalog.get(parent.id)?.retiredAt).toBeUndefined();
    expect(logins).toEqual([]);
  });

  it("TEST-000339-sJpO9KMY: a refused detach keeps it in the catalog, with the parent's reason", async () => {
    const { ctx, child } = withChild(refused(403, "only the owner may detach a sub-Sump"));
    expect(await detachChild(ctx, child.id)).toEqual({
      ok: false,
      step: "detach the sub-Sump",
      message: "only the owner may detach a sub-Sump",
    });
    expect(catalog.get(child.id)?.retiredAt).toBeUndefined();
    expect(ctx.lifecycle.get(child.id)?.state).toBe("active");
  });
});
