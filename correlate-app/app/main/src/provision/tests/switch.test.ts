import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Catalog } from "../../catalog/catalog.js";
import { Lifecycle } from "../../catalog/lifecycle.js";
import { ActiveSumps } from "../../catalog/windows.js";
import { neverAnswers, serve, type TestServer } from "../../sump/tests/servers.js";
import { SessionTokens } from "../../sump/tokens.js";
import { Vault } from "../../vault/vault.js";
import { LOCAL_PROJECT } from "../local.js";
import {
  hostReadersRemoval,
  leaveSump,
  mayRemoveCheck,
  switchSump,
  uninstallSump,
} from "../manage.js";
import {
  type PendingSump,
  PRIVATE_INSTALLS_COMMAND,
  type RemoteContext,
  sshKeyIdFor,
} from "../remote.js";
import type { CommandResult } from "../runner.js";
import type { RemoteShell, SshTarget } from "../ssh.js";

// br-SUMP-000003-sJpO9KMY, br-SUMP-000004-sJpO9KMY and the recording check
// (REQ-000015-sJpO9KMY Requirements 3 to 5).

const quiet = { info: () => {}, warn: () => {} };
const ok: CommandResult = { code: 0, stdout: "", stderr: "", timedOut: false };
let dir: string;
let catalog: Catalog;
const servers: TestServer[] = [];

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "switch-test-"));
  catalog = Catalog.open(path.join(dir, "catalog.db"));
});
afterEach(async () => {
  catalog.close();
  await Promise.all(servers.splice(0).map((s) => s.close()));
  rmSync(dir, { recursive: true, force: true });
});

async function answering() {
  const s = await serve((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end('{"status":"ok","redis":true}');
  });
  servers.push(s);
  return s;
}

function context(extra: Partial<RemoteContext> = {}): RemoteContext & { commands: string[][] } {
  const vault = new Vault(path.join(dir, "vault"), undefined, {
    scrypt: { N: 2 ** 10, r: 8, p: 1 },
    logger: quiet,
  });
  if (vault.state === "none") vault.create("a passphrase", "a passphrase");
  else vault.unlock("a passphrase");
  const commands: string[][] = [];
  return {
    commands,
    run: async (command, args) => {
      commands.push([command, ...args]);
      return ok;
    },
    lifecycle: new Lifecycle(catalog, undefined, { info: () => {} }),
    tokens: new SessionTokens(),
    vault,
    env: { CORRELATE_USER: "olivier" },
    appVersion: "0.1.0",
    catalog,
    active: new ActiveSumps(catalog),
    pending: new Map<string, PendingSump>(),
    localDir: path.join(dir, "local"),
    logger: quiet,
    ...extra,
  };
}

describe("br-SUMP-000003-sJpO9KMY: a switch moves a window only to a Sump that answers", () => {
  it("moves the asking window, and no other, once the target answers", async () => {
    const up = await answering();
    const target = catalog.recordConnect({ kind: "remote", sumpPort: 1, sshTarget: "other" });
    const ctx = context({ resolve: (id) => (id === target.id ? up.sump : undefined) });
    ctx.active?.open(1);
    ctx.active?.open(2);
    expect(await switchSump(ctx, 1, target.id)).toEqual({ ok: true, id: target.id });
    expect([ctx.active?.get(1), ctx.active?.get(2)]).toEqual([target.id, "local"]);
    expect(ctx.lifecycle.get(target.id)?.state).toBe("active");
  });

  it.each([
    ["silent", "reach the Sump"],
    ["not reachable yet", "reach the Sump"],
    ["retired", "check"],
  ])(
    "keeps the window and its token when the target is %s",
    async (kind, step) => {
      const silent = await serve(neverAnswers);
      servers.push(silent);
      const target = catalog.recordConnect({ kind: "remote", sumpPort: 1, sshTarget: "other" });
      const ctx = context({
        resolve: (id) => (kind === "silent" && id === target.id ? silent.sump : undefined),
      });
      if (kind === "retired") ctx.lifecycle.move(target.id, "retired", "uninstalled");
      ctx.active?.open(1);
      ctx.tokens.set("local", "working");
      const original = setTimeout;
      const result = await switchSump(ctx, 1, target.id);
      expect(original).toBe(setTimeout);
      expect(result).toMatchObject({ ok: false, step });
      expect(ctx.active?.get(1)).toBe("local");
      expect(ctx.tokens.get("local")).toBe("working");
    },
    15_000,
  );
});

/** A compose file publishing the Sump on `port`, as Add Log Sump and promote.py write it. */
const composeOn = (port: number) =>
  `services:\n  sump:\n    ports:\n      - "127.0.0.1:${port}:8765"\n      - "127.0.0.1:5140:5140"\n`;

/**
 * A host recording each command; `downFails` makes the uninstall fail;
 * `installs` maps an install folder to the Sump port its compose file
 * publishes (Add Log Sump's on 8765 by default).
 */
function host(
  downFails = false,
  containerLeft = true,
  installs: Record<string, number> = { "~/.correlate-sump": 8765 },
) {
  const commands: string[] = [];
  const logins: SshTarget[] = [];
  const connect = async (target: SshTarget): Promise<RemoteShell> => {
    logins.push(target);
    return {
      hostKey: "SHA256:host",
      exec: async (command) => {
        commands.push(command);
        // The SSH user's private Sumps' folders (FR-000375-sJpO9KMY).
        if (command === PRIVATE_INSTALLS_COMMAND) {
          const names = Object.keys(installs)
            .filter((dir) => /^~\/\.correlate-sump-[0-9a-f]{12}$/.test(dir))
            .map((dir) => dir.slice(2));
          return { ...ok, stdout: names.map((n) => `${n}\n`).join("") };
        }
        const cat = command.match(/^cat (\S+)\/docker-compose\.yml$/);
        if (cat) {
          const port = installs[cat[1] as string];
          return port === undefined
            ? { code: 1, stdout: "", stderr: "No such file or directory", timedOut: false }
            : { ...ok, stdout: composeOn(port) };
        }
        if (downFails && command.includes(" down "))
          return { code: 1, stdout: "", stderr: "busy", timedOut: false };
        if (command.endsWith(" ps -q")) return { ...ok, stdout: containerLeft ? "abc123\n" : "" };
        return ok;
      },
      probePort: async () => "open" as const,
      close: () => {},
    };
  };
  return { connect, commands, logins };
}

describe("br-SUMP-000004-sJpO9KMY: uninstall fully removes a Sump", () => {
  it("asks for a confirmation that names what will be lost, and does nothing", async () => {
    catalog.recordConnect({ kind: "local", sumpPort: 8765 });
    const ctx = context();
    const result = await uninstallSump(ctx, "local");
    expect(result).toMatchObject({ ok: false, step: "confirm" });
    expect(!result.ok && result.message).toContain("its data");
    expect(ctx.commands).toEqual([]);
  });

  it("removes a local Sump, its token, and moves its windows to the latest active Sump", async () => {
    catalog.recordConnect({ kind: "local", sumpPort: 8765 }, new Date("2026-11-21T09:00:00Z"));
    const a = catalog.recordConnect(
      { kind: "remote", sumpPort: 1, sshTarget: "a" },
      new Date("2026-11-21T10:00:00Z"),
    );
    const b = catalog.recordConnect(
      { kind: "remote", sumpPort: 1, sshTarget: "b" },
      new Date("2026-11-21T11:00:00Z"),
    );
    const ctx = context();
    ctx.lifecycle.reachable(a.id, "up");
    ctx.lifecycle.reachable(b.id, "up");
    ctx.lifecycle.unreachable(b.id, "down");
    ctx.active?.open(1);
    ctx.active?.open(2);
    ctx.active?.set(2, a.id);
    ctx.tokens.set("local", "t");
    const result = await uninstallSump(ctx, "local", { confirmed: true });
    expect(result).toEqual({ ok: true, id: "local", movedTo: a.id });
    const compose = [
      "docker",
      "compose",
      "-f",
      path.join(dir, "local", "docker-compose.yml"),
      "-p",
      LOCAL_PROJECT,
    ];
    // Not running: no user to ask; no container: no host reader to remove.
    expect(ctx.commands).toEqual([
      [...compose, "ps", "-q", "sump"],
      [...compose, "ps", "-aq"],
      [...compose, "down", "-v", "--rmi", "all"],
    ]);
    expect(catalog.get("local")?.retiredAt).toBeDefined();
    expect(ctx.lifecycle.get("local")?.state).toBe("retired");
    expect(ctx.tokens.get("local")).toBeUndefined();
    expect([ctx.active?.get(1), ctx.active?.get(2)]).toEqual([a.id, a.id]);
  });

  it("BUG-000100-sJpO9KMY: stops a local Sump and removes its host reader container before its images", async () => {
    catalog.recordConnect({ kind: "local", sumpPort: 8765 });
    const id = "0123456789ab".padEnd(64, "f");
    const ctx = context();
    const run = ctx.run;
    ctx.run = async (command, args, options) => {
      const answer = await run(command, args, options);
      return args.at(-1) === "-aq" ? { ...answer, stdout: `${id}\n` } : answer;
    };
    const result = await uninstallSump(ctx, "local", { confirmed: true });
    expect(result).toMatchObject({ ok: true, id: "local" });
    const compose = [
      "docker",
      "compose",
      "-f",
      path.join(dir, "local", "docker-compose.yml"),
      "-p",
      LOCAL_PROJECT,
    ];
    expect(ctx.commands).toEqual([
      [...compose, "ps", "-q", "sump"],
      [...compose, "ps", "-aq"],
      [...compose, "stop"],
      ["docker", "rm", "-f", "correlate-sump-host-0123456789ab"],
      [...compose, "down", "-v", "--rmi", "all"],
    ]);
  });

  it("puts windows on no Sump when none other is active", async () => {
    catalog.recordConnect({ kind: "local", sumpPort: 8765 });
    const ctx = context();
    ctx.active?.open(1);
    await uninstallSump(ctx, "local", { confirmed: true });
    expect(ctx.active?.describe(1)).toBeNull();
    const fresh = new ActiveSumps(catalog);
    expect(fresh.open(9)).toBeNull();
  });

  it("removes a remote Sump over SSH, its install folder and its own key", async () => {
    const h = host();
    const a = catalog.recordConnect({
      kind: "remote",
      sumpPort: 8765,
      sshTarget: "ops@box",
      hostKey: "SHA256:host",
      sshKeyId: "identity",
    });
    const ctx = context({ connect: h.connect });
    const { generateKeyPairSync } = await import("node:crypto");
    const keyPem = generateKeyPairSync("ed25519").privateKey.export({
      type: "pkcs8",
      format: "pem",
    }) as string;
    ctx.vault?.put("identity", keyPem);
    ctx.vault?.put(sshKeyIdFor(a.id), keyPem);
    catalog.amend(a.id, { sshKeyId: sshKeyIdFor(a.id) });
    const result = await uninstallSump(ctx, a.id, { confirmed: true });
    expect(result).toMatchObject({ ok: true, id: a.id });
    expect(h.logins[0]).toMatchObject({
      host: "box",
      username: "ops",
      knownHostKey: "SHA256:host",
    });
    const compose = "docker compose -f ~/.correlate-sump/docker-compose.yml -p correlate-sump";
    expect(h.commands).toEqual([
      PRIVATE_INSTALLS_COMMAND,
      "cat ~/.correlate-sump/docker-compose.yml",
      mayRemoveCheck(compose, "olivier"),
      `${hostReadersRemoval(compose)}; ${compose} down -v --rmi all && rm -rf ~/.correlate-sump`,
    ]);
    expect(ctx.vault?.has(sshKeyIdFor(a.id))).toBe(false);
    expect(ctx.vault?.has("identity")).toBe(true);
  });

  it.each([
    [true, true],
    [true, false],
  ])(
    "on failure retires nothing and says whether the container remains (%s, %s)",
    async (_fails, left) => {
      const h = host(true, left);
      const a = catalog.recordConnect({
        kind: "remote",
        sumpPort: 8765,
        sshTarget: "box",
        hostKey: "SHA256:host",
      });
      const ctx = context({ connect: h.connect });
      const { generateKeyPairSync } = await import("node:crypto");
      ctx.vault?.put(
        "identity",
        generateKeyPairSync("ed25519").privateKey.export({
          type: "pkcs8",
          format: "pem",
        }) as string,
      );
      const result = await uninstallSump(ctx, a.id, { confirmed: true });
      expect(result).toMatchObject({ ok: false, step: "remove the Sump", containerRemains: left });
      expect(catalog.get(a.id)?.retiredAt).toBeUndefined();
    },
  );

  it("FR-000370-sJpO9KMY: removes nothing from a remote host while others use the Sump", async () => {
    const h = host();
    const connect = async (target: SshTarget): Promise<RemoteShell> => {
      const shell = await h.connect(target);
      return {
        ...shell,
        exec: async (command, options) => {
          const answer = await shell.exec(command, options);
          return command.includes("only-user --user 'bob'")
            ? {
                code: 3,
                stdout: "",
                stderr: "error: 2 other user(s) use this Sump\n",
                timedOut: false,
              }
            : answer;
        },
      };
    };
    const a = catalog.recordConnect({
      kind: "remote",
      sumpPort: 8765,
      sshTarget: "ops@box",
      hostKey: "SHA256:host",
      sshKeyId: "identity",
      user: "bob",
    });
    const ctx = context({ connect });
    const { generateKeyPairSync } = await import("node:crypto");
    ctx.vault?.put(
      "identity",
      generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" }) as string,
    );
    const result = await uninstallSump(ctx, a.id, { confirmed: true });
    expect(result).toEqual({
      ok: false,
      step: "check its users",
      message:
        "2 other users still use this Sump; only its last user deletes it. " +
        "Remove Log Sump… takes it out of your project. Nothing was removed",
      containerRemains: true,
    });
    expect(h.commands.some((c) => c.includes(" down "))).toBe(false);
    expect(catalog.get(a.id)?.retiredAt).toBeUndefined();
  });

  it("FR-000370-sJpO9KMY: removes nothing here while others use the local Sump", async () => {
    catalog.recordConnect({ kind: "local", sumpPort: 8765, user: "olivier" });
    const ctx = context();
    const run = ctx.run;
    ctx.run = async (command, args, options) => {
      const answer = await run(command, args, options);
      if (args.at(-1) === "sump" && args.includes("ps")) return { ...answer, stdout: "abc123\n" };
      if (args.includes("may-remove"))
        return { ...answer, code: 3, stderr: "error: 1 other user(s) use this Sump\n" };
      return answer;
    };
    const result = await uninstallSump(ctx, "local", { confirmed: true });
    expect(result).toMatchObject({ ok: false, step: "check its users" });
    expect(!result.ok && result.message).toMatch(/^1 other user still uses this Sump;/);
    expect(ctx.commands.some((c) => c.includes("down"))).toBe(false);
    expect(ctx.commands.at(-1)).toContain("may-remove");
  });

  it("TEST-000415-sJpO9KMY: a kept Sump is not removed by another, here or on its host", async () => {
    catalog.recordConnect({ kind: "local", sumpPort: 8765, user: "bob" });
    const ctx = context();
    const run = ctx.run;
    ctx.run = async (command, args, options) => {
      const answer = await run(command, args, options);
      if (args.at(-1) === "sump" && args.includes("ps")) return { ...answer, stdout: "abc123\n" };
      if (args.includes("may-remove"))
        return {
          ...answer,
          code: 5,
          stderr: "error: this Sump is kept on its host by alice: only they remove it\n",
        };
      return answer;
    };
    const result = await uninstallSump(ctx, "local", { confirmed: true });
    expect(result).toEqual({
      ok: false,
      step: "check its users",
      message:
        "This Sump is kept on its host by alice; only they remove it. " +
        "Remove Log Sump… takes it out of your project. Nothing was removed",
      containerRemains: true,
      kept: true,
    });
    expect(ctx.commands.some((c) => c.includes("down"))).toBe(false);
    expect(catalog.get("local")?.retiredAt).toBeUndefined();
    // On a host, the same check asks may-remove, then only-user on an older Sump.
    const check = mayRemoveCheck("docker compose -p correlate-sump", "bob");
    expect(check).toContain("may-remove --user 'bob'; r=$?; if [ $r -eq 2 ]; then");
    expect(check).toContain("only-user --user 'bob'");
  });

  it("TEST-000415-sJpO9KMY: an older local Sump without may-remove is asked only-user", async () => {
    catalog.recordConnect({ kind: "local", sumpPort: 8765, user: "olivier" });
    const ctx = context();
    const run = ctx.run;
    ctx.run = async (command, args, options) => {
      const answer = await run(command, args, options);
      if (args.at(-1) === "sump" && args.includes("ps")) return { ...answer, stdout: "abc123\n" };
      if (args.includes("may-remove")) return { ...answer, code: 2, stderr: "invalid choice\n" };
      if (args.includes("only-user"))
        return { ...answer, code: 3, stderr: "error: 1 other user(s) use this Sump\n" };
      return answer;
    };
    const result = await uninstallSump(ctx, "local", { confirmed: true });
    expect(!result.ok && result.message).toMatch(/^1 other user still uses this Sump;/);
  });

  it("BUG-000002-sJpO9KMY: removes only the install that serves the Sump's port, leaving the other", async () => {
    const h = host(false, true, { "~/.correlate-sump": 8765, "~/.correlate-sump-secondary": 8775 });
    const secondary = catalog.recordConnect({
      kind: "remote",
      sumpPort: 8775,
      sshTarget: "ops@box",
      hostKey: "SHA256:host",
      sshKeyId: "identity",
    });
    const ctx = context({ connect: h.connect });
    const { generateKeyPairSync } = await import("node:crypto");
    ctx.vault?.put(
      "identity",
      generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" }) as string,
    );
    const result = await uninstallSump(ctx, secondary.id, { confirmed: true });
    expect(result).toMatchObject({ ok: true, id: secondary.id });
    const acting = h.commands.filter(
      (c) => !c.startsWith("cat ") && c !== PRIVATE_INSTALLS_COMMAND,
    );
    const compose =
      "docker compose -f ~/.correlate-sump-secondary/docker-compose.yml -p correlate-sump-secondary";
    expect(acting).toEqual([
      mayRemoveCheck(compose, "olivier"),
      `${hostReadersRemoval(compose)}; ${compose} down -v --rmi all && rm -rf ~/.correlate-sump-secondary`,
    ]);
    expect(h.commands.join("\n")).not.toMatch(
      /-p correlate-sump (down|ps)|rm -rf ~\/\.correlate-sump$/m,
    );
  });

  it("TEST-000376-sJpO9KMY: removes a private Sump's own install only, the shared one left", async () => {
    const h = host(false, true, {
      "~/.correlate-sump": 8765,
      "~/.correlate-sump-0123456789ab": 8766,
    });
    const mine = catalog.recordConnect({
      kind: "remote",
      sumpPort: 8766,
      sshTarget: "ops@box",
      hostKey: "SHA256:host",
      sshKeyId: "identity",
    });
    const ctx = context({ connect: h.connect });
    const { generateKeyPairSync } = await import("node:crypto");
    ctx.vault?.put(
      "identity",
      generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" }) as string,
    );
    const result = await uninstallSump(ctx, mine.id, { confirmed: true });
    expect(result).toMatchObject({ ok: true, id: mine.id });
    const compose =
      "docker compose -f ~/.correlate-sump-0123456789ab/docker-compose.yml -p correlate-sump-0123456789ab";
    expect(h.commands.at(-1)).toBe(
      `${hostReadersRemoval(compose)}; ${compose} down -v --rmi all && rm -rf ~/.correlate-sump-0123456789ab`,
    );
    expect(h.commands.join("\n")).not.toMatch(
      /-p correlate-sump (down|ps)|rm -rf ~\/\.correlate-sump$/m,
    );
  });

  it("BUG-000002-sJpO9KMY: removes nothing when no install on the host serves the Sump's port", async () => {
    const h = host(false, true, { "~/.correlate-sump": 8765 });
    const other = catalog.recordConnect({
      kind: "remote",
      sumpPort: 9000,
      sshTarget: "ops@box",
      hostKey: "SHA256:host",
      sshKeyId: "identity",
    });
    const ctx = context({ connect: h.connect });
    const { generateKeyPairSync } = await import("node:crypto");
    ctx.vault?.put(
      "identity",
      generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" }) as string,
    );
    const result = await uninstallSump(ctx, other.id, { confirmed: true });
    expect(result).toMatchObject({
      ok: false,
      step: "find the Sump",
      message: "no Sump on ops@box serves port 9000; nothing was removed",
      containerRemains: true,
    });
    expect(h.commands.every((c) => c.startsWith("cat ") || c === PRIVATE_INSTALLS_COMMAND)).toBe(
      true,
    );
    expect(catalog.get(other.id)?.retiredAt).toBeUndefined();
  });
});

describe("FR-000369-sJpO9KMY: Remove Log Sump… on this machine", () => {
  it("asks the Sump to remove this user, then forgets the Sump here; nothing runs on its host", async () => {
    const h = host();
    const a = catalog.recordConnect({
      kind: "remote",
      sumpPort: 8765,
      sshTarget: "ops@box",
      hostKey: "SHA256:host",
      sshKeyId: "identity",
    });
    const calls: unknown[] = [];
    const ctx = context({
      connect: h.connect,
      sumpCall: async (message) => {
        calls.push(message);
        return { ok: true, value: { owner: "bob", new_owner: "bob" } };
      },
    });
    const { generateKeyPairSync } = await import("node:crypto");
    ctx.vault?.put(
      sshKeyIdFor(a.id),
      generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" }) as string,
    );
    catalog.amend(a.id, { sshKeyId: sshKeyIdFor(a.id) });
    ctx.lifecycle.reachable(a.id, "up");
    ctx.tokens.set(a.id, "t");
    ctx.active?.open(1);
    ctx.active?.set(1, a.id);
    const result = await leaveSump(ctx, a.id);
    expect(result).toEqual({ ok: true, id: a.id, movedTo: null });
    expect(calls).toEqual([{ sump: a.id, method: "DELETE", path: "/users/me", timeoutMs: 60_000 }]);
    expect(h.commands).toEqual([]);
    expect(ctx.lifecycle.get(a.id)?.state).toBe("retired");
    expect(ctx.tokens.get(a.id)).toBeUndefined();
    expect(ctx.vault?.has(sshKeyIdFor(a.id))).toBe(false);
    expect(ctx.active?.describe(1)).toBeNull();
  });

  it("answers the Sump's refusal and changes nothing here", async () => {
    const a = catalog.recordConnect({ kind: "remote", sumpPort: 8765, sshTarget: "ops@box" });
    const ctx = context({
      sumpCall: async () => ({
        ok: false,
        error: {
          kind: "http",
          status: 409,
          message: "409",
          detail: { detail: "you are this Sump's last user: delete it instead of leaving it" },
        },
      }),
    });
    ctx.lifecycle.reachable(a.id, "up");
    expect(await leaveSump(ctx, a.id)).toEqual({
      ok: false,
      step: "leave it",
      message: "you are this Sump's last user: delete it instead of leaving it",
    });
    expect(ctx.lifecycle.get(a.id)?.state).toBe("active");
    expect(catalog.get(a.id)?.retiredAt).toBeUndefined();
  });
});
