import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Catalog } from "../../catalog/catalog.js";
import { Lifecycle } from "../../catalog/lifecycle.js";
import { ActiveSumps } from "../../catalog/windows.js";
import { LOGIN_NAMESPACE } from "../../identity/sshkey.js";
import { Forwards } from "../../sump/forward.js";
import { serve, type TestServer } from "../../sump/tests/servers.js";
import { healthyHost, sshHost } from "../../sump/tests/sshhost.js";
import { SessionTokens } from "../../sump/tokens.js";
import { Vault } from "../../vault/vault.js";
import { unlockedIdentity } from "../local.js";
import { reconnectRemote } from "../reconnect.js";
import { type PendingSump, type RemoteContext, runningSumpsCommand } from "../remote.js";

// REQ-000087-sJpO9KMY (FEAT-000093): an imported Sump reconnected over SSH,
// end to end with an SSH host and a Sump in this process: its container found,
// this machine let in with `add-key`, then the forward, the login, the catalog.

const quiet = { info: () => {}, warn: () => {} };
let dir: string;
let catalog: Catalog;
const cleanups: (() => unknown)[] = [];
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "firstconnect-test-"));
  catalog = Catalog.open(path.join(dir, "catalog.db"));
});
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
  catalog.close();
  rmSync(dir, { recursive: true, force: true });
});

/** A fake Sump: /health, the challenge, and a login answering `loginStatus`. */
async function fakeSump(loginStatus = 200): Promise<TestServer> {
  const s = await serve((req, res) => {
    let body = "";
    req.on("data", (c) => {
      body += c;
    });
    req.on("end", () => {
      const json = (status: number, value: unknown) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(value));
      };
      if (req.url === "/health") return json(200, { status: "ok", redis: true });
      if (req.url === "/session/challenge") {
        return json(200, { challenge: "c", namespace: LOGIN_NAMESPACE, expires_in: 60 });
      }
      if (req.url === "/session/login") {
        return loginStatus === 200
          ? json(200, { token: "t", user: JSON.parse(body).user, owner: true })
          : json(401, { detail: "login refused" });
      }
      return json(200, { path: req.url, authorized: req.headers.authorization === "Bearer t" });
    });
  });
  cleanups.push(() => s.close());
  return s;
}

function context(): RemoteContext & { forwards: Forwards } {
  const vault = new Vault(path.join(dir, "vault"), undefined, {
    scrypt: { N: 2 ** 10, r: 8, p: 1 },
    logger: quiet,
  });
  vault.create("a passphrase", "a passphrase");
  const lifecycle = new Lifecycle(catalog, undefined, { info: () => {} });
  const forwards = new Forwards({ lifecycle, baseDelayMs: 50, maxDelayMs: 200, logger: quiet });
  cleanups.push(() => forwards.stopAll());
  return {
    run: async () => ({ code: 0, stdout: "", stderr: "", timedOut: false }),
    lifecycle,
    tokens: new SessionTokens(),
    vault,
    env: { CORRELATE_USER: "olivier", CORRELATE_SUMP_IMAGE: "correlate-sump:dev" },
    appVersion: "0.1.0",
    catalog,
    active: new ActiveSumps(catalog),
    pending: new Map<string, PendingSump>(),
    forwards,
    pollMs: 10,
    firstConnectTimeoutMs: 5_000,
    logger: quiet,
  };
}

/** The host with a Sump running: `ps -q sump` answers its container. */
const withSump = (command: string): [number, string] =>
  command.includes(" ps -q sump") ? [0, "c0ffee\n"] : healthyHost(command, "");

describe("REQ-000087-sJpO9KMY: reconnecting an imported Sump", () => {
  it("lets this machine in with add-key, connects through the forward, logs in and records it", async () => {
    const sump = await fakeSump();
    const ctx = context();
    const host = await sshHost(unlockedIdentity(ctx).key, withSump);
    cleanups.push(() => host.close());
    const sumpPort = Number(new URL(sump.sump.baseUrl).port);
    // The imported Sump's install, publishing its port (BUG-000002-sJpO9KMY).
    host.files.set(
      "~/.correlate-sump/docker-compose.yml",
      `      - "127.0.0.1:${sumpPort}:8765"\n`,
    );
    const result = await reconnectRemote(ctx, {
      sshTarget: "ops@127.0.0.1",
      sshPort: host.port,
      sumpPort,
      name: "ops@box",
    });
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
    if (!result.ok) return;
    const added = host.commands.find((c) => c.includes("add-key"));
    expect(added).toBe(
      "docker compose -f ~/.correlate-sump/docker-compose.yml -p correlate-sump exec -T sump python -m correlate_sump.users add-key --user 'olivier'",
    );
    // Nothing installed or started there.
    expect(host.commands.some((c) => / up |pull|set-owner/.test(c))).toBe(false);
    expect(catalog.get(result.id)).toMatchObject({
      kind: "remote",
      name: "ops@box",
      sshTarget: "ops@127.0.0.1",
      sumpPort,
      user: "olivier",
      sshKeyId: "identity",
    });
    expect(ctx.lifecycle.get(result.id)?.state).toBe("active");
  });

  it("BUG-000002-sJpO9KMY: lets this machine into the install that serves the port, not the other one", async () => {
    const sump = await fakeSump();
    const ctx = context();
    const host = await sshHost(unlockedIdentity(ctx).key, withSump);
    cleanups.push(() => host.close());
    const sumpPort = Number(new URL(sump.sump.baseUrl).port);
    host.files.set("~/.correlate-sump/docker-compose.yml", `      - "127.0.0.1:8765:8765"\n`);
    host.files.set(
      "~/.correlate-sump-secondary/docker-compose.yml",
      `      - "127.0.0.1:${sumpPort}:8765"\n`,
    );
    const result = await reconnectRemote(ctx, {
      sshTarget: "ops@127.0.0.1",
      sshPort: host.port,
      sumpPort,
    });
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
    const compose = host.commands.filter((c) => c.startsWith("docker compose"));
    expect(compose.length).toBeGreaterThan(0);
    expect(
      compose.every((c) =>
        c.startsWith(
          "docker compose -f ~/.correlate-sump-secondary/docker-compose.yml -p correlate-sump-secondary ",
        ),
      ),
    ).toBe(true);
  });

  it("changes nothing when no Sump runs on the host, pointing to New Log Sump", async () => {
    const ctx = context();
    const host = await sshHost(unlockedIdentity(ctx).key, healthyHost);
    cleanups.push(() => host.close());
    const result = await reconnectRemote(ctx, {
      sshTarget: "ops@127.0.0.1",
      sshPort: host.port,
      sumpPort: 8765,
    });
    expect(result).toEqual({
      ok: false,
      step: "find the Sump",
      message: "no Sump runs on ops@127.0.0.1 on port 8765; New Log Sump… installs one",
    });
    expect(host.commands.some((c) => c.includes("add-key"))).toBe(false);
    expect(catalog.list()).toEqual([]);
  });

  it("deletes a key file it imported when a step fails", async () => {
    const ctx = context();
    const other = generateKeyPairSync("ed25519");
    const pem = other.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    const host = await sshHost(other.privateKey, () => [1, "permission denied"]);
    cleanups.push(() => host.close());
    const result = await reconnectRemote(
      ctx,
      { sshTarget: "ops@127.0.0.1", sshPort: host.port, sumpPort: 8765 },
      { keyPem: pem },
    );
    expect(result).toMatchObject({ ok: false, step: "check Docker on the host" });
    // No Sump's key is left in the vault: none is held for any Sump.
    expect(ctx.vault?.findOrphans(["identity"])).toEqual([]);
    expect(catalog.list()).toEqual([]);
  });
});

describe("FR-000368-sJpO9KMY: joining a host's running shared Sump", () => {
  it("finds another OS user's Sump through Docker and adds this machine's key in its container", async () => {
    const sump = await fakeSump();
    const ctx = context();
    const sumpPort = Number(new URL(sump.sump.baseUrl).port);
    // No compose file in this SSH user's home folder: another user installed it.
    const host = await sshHost(unlockedIdentity(ctx).key, (command) =>
      command === runningSumpsCommand("correlate-sump")
        ? [0, `c0ffee 127.0.0.1:${sumpPort}\n`]
        : command.includes("add-key")
          ? [0, "olivier may log in (ssh-ed25519 SHA256:x)\n"]
          : healthyHost(command, ""),
    );
    cleanups.push(() => host.close());
    const result = await reconnectRemote(
      ctx,
      { sshTarget: "ops@127.0.0.1", sshPort: host.port, sumpPort },
      { joining: true },
    );
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, already: false });
    if (!result.ok) return;
    expect(host.commands.find((c) => c.includes("add-key"))).toBe(
      "docker exec -i c0ffee python -m correlate_sump.users add-key --user 'olivier'",
    );
    // Only the key is added: nothing installed, started, stopped or owned.
    expect(host.commands.some((c) => / up | down |pull|set-owner|rm /.test(c))).toBe(false);
    expect(ctx.lifecycle.get(result.id)?.state).toBe("active");
    expect(catalog.get(result.id)).toMatchObject({ kind: "remote", sumpPort, user: "olivier" });
  });

  it("says when this machine's key was on the Sump already", async () => {
    const sump = await fakeSump();
    const ctx = context();
    const sumpPort = Number(new URL(sump.sump.baseUrl).port);
    const host = await sshHost(unlockedIdentity(ctx).key, (command) =>
      command.includes("add-key")
        ? [0, "olivier already had this key (ssh-ed25519 SHA256:x)\n"]
        : withSump(command),
    );
    cleanups.push(() => host.close());
    host.files.set(
      "~/.correlate-sump/docker-compose.yml",
      `      - "127.0.0.1:${sumpPort}:8765"\n`,
    );
    const result = await reconnectRemote(
      ctx,
      { sshTarget: "ops@127.0.0.1", sshPort: host.port, sumpPort },
      { joining: true },
    );
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, already: true });
  });
});

/**
 * A fake private Sump: /health, the login, and `POST /join`, which takes
 * `RIGHT_KEY` for a new user, refuses another key (403) and a taken name (409).
 */
const RIGHT_KEY = "the-right-access-key";
async function privateSump(joins: unknown[]): Promise<TestServer> {
  const s = await serve((req, res) => {
    let body = "";
    req.on("data", (c) => {
      body += c;
    });
    req.on("end", () => {
      const json = (status: number, value: unknown) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(value));
      };
      if (req.url === "/health") return json(200, { status: "ok", redis: true });
      if (req.url === "/join") {
        const asked = JSON.parse(body) as { user: string; access_key: string };
        joins.push(asked);
        if (asked.access_key !== RIGHT_KEY) return json(403, { detail: "wrong access key" });
        if (asked.user === "alice")
          return json(409, { detail: "the user name alice is taken on this Sump; choose another" });
        return json(201, { user: asked.user, owner: "alice" });
      }
      if (req.url === "/session/challenge") {
        return json(200, { challenge: "c", namespace: LOGIN_NAMESPACE, expires_in: 60 });
      }
      if (req.url === "/session/login") {
        return json(200, { token: "t", user: JSON.parse(body).user, owner: false });
      }
      return json(404, { detail: "no such route" });
    });
  });
  cleanups.push(() => s.close());
  return s;
}

describe("TEST-000378-sJpO9KMY: joining a private Sump with its access key", () => {
  it("sends the key through the forward, with no Docker on the host, and records the Sump", async () => {
    const joins: unknown[] = [];
    const sump = await privateSump(joins);
    const ctx = context();
    const host = await sshHost(unlockedIdentity(ctx).key, (c) => healthyHost(c, ""));
    cleanups.push(() => host.close());
    const sumpPort = Number(new URL(sump.sump.baseUrl).port);
    const result = await reconnectRemote(
      ctx,
      { sshTarget: "ops@127.0.0.1", sshPort: host.port, sumpPort, name: "box" },
      { joining: true, accessKey: RIGHT_KEY },
    );
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, already: false });
    if (!result.ok) return;
    expect(joins).toEqual([
      {
        user: "olivier",
        public_key: unlockedIdentity(ctx).publicKey,
        access_key: RIGHT_KEY,
      },
    ]);
    // Nothing run on the host: no Docker, no add-key.
    expect(host.commands).toEqual([]);
    expect(catalog.get(result.id)).toMatchObject({ kind: "remote", sumpPort, user: "olivier" });
    expect(ctx.lifecycle.get(result.id)?.state).toBe("active");
  });

  it("a wrong key is refused, said plainly, and nothing is recorded", async () => {
    const sump = await privateSump([]);
    const ctx = context();
    const host = await sshHost(unlockedIdentity(ctx).key, (c) => healthyHost(c, ""));
    cleanups.push(() => host.close());
    const sumpPort = Number(new URL(sump.sump.baseUrl).port);
    const result = await reconnectRemote(
      ctx,
      { sshTarget: "ops@127.0.0.1", sshPort: host.port, sumpPort },
      { joining: true, accessKey: "a guess" },
    );
    expect(result).toEqual({
      ok: false,
      step: "join with the access key",
      message: "the access key is wrong; nothing was changed",
    });
    expect(catalog.list()).toEqual([]);
    expect(ctx.lifecycle.states()[0]?.state).toBe("retired");
  });

  it("a name already used there is refused with the Sump's reason", async () => {
    const sump = await privateSump([]);
    const ctx = context();
    ctx.env = { ...ctx.env, CORRELATE_USER: "alice" };
    const host = await sshHost(unlockedIdentity(ctx).key, (c) => healthyHost(c, ""));
    cleanups.push(() => host.close());
    const sumpPort = Number(new URL(sump.sump.baseUrl).port);
    const result = await reconnectRemote(
      ctx,
      { sshTarget: "ops@127.0.0.1", sshPort: host.port, sumpPort },
      { joining: true, accessKey: RIGHT_KEY },
    );
    expect(result).toMatchObject({
      ok: false,
      step: "join with the access key",
      message: "the user name alice is taken on this Sump; choose another",
    });
  });
});
