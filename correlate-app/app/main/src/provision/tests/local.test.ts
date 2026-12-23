import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Catalog } from "../../catalog/catalog.js";
import { Lifecycle } from "../../catalog/lifecycle.js";
import { ActiveSumps } from "../../catalog/windows.js";
import { LOGIN_NAMESPACE } from "../../identity/sshkey.js";
import { serve, type TestServer } from "../../sump/tests/servers.js";
import { SessionTokens } from "../../sump/tokens.js";
import { Vault } from "../../vault/vault.js";
import {
  checkComposeLoopback,
  composeFile,
  IMAGE_REPOSITORY,
  joinLocal,
  LOCAL_PROJECT,
  LOCAL_SUMP_RUNS,
  type ProvisionContext,
  parseSocketGroup,
  provisionLocal,
  runningLocalSump,
  socketGroupArgs,
  sumpImage,
} from "../local.js";
import { type CommandResult, ProvisionError, type Runner } from "../runner.js";

// REQ-000014-sJpO9KMY Requirements 3 and 5 (br-SUMP-000007-sJpO9KMY,
// br-SUMP-000001-sJpO9KMY, br-SUMP-000011-sJpO9KMY): provisioning a Sump on
// this machine, and failing cleanly.

const quiet = { info: () => {}, warn: () => {} };
const ok: CommandResult = { code: 0, stdout: "29\n", stderr: "", timedOut: false };
let dir: string;
let server: TestServer | undefined;
let catalog: Catalog;

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "provision-test-"));
  catalog = Catalog.open(path.join(dir, "catalog.db"));
});
afterEach(async () => {
  catalog.close();
  await server?.close();
  server = undefined;
  rmSync(dir, { recursive: true, force: true });
});

/** A fake Sump answering /health, the challenge and the login. */
async function fakeSump(loginStatus = 200) {
  server = await serve((req, res) => {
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
        const user = JSON.parse(body).user;
        return json(
          loginStatus,
          loginStatus === 200 ? { token: "t", user, owner: true } : { detail: "login refused" },
        );
      }
      return json(404, {});
    });
  });
  return Number(new URL(server.sump.baseUrl).port);
}

function context(run: Runner): ProvisionContext & { commands: string[][] } {
  const vault = new Vault(path.join(dir, "vault"), undefined, {
    scrypt: { N: 2 ** 10, r: 8, p: 1 },
    logger: quiet,
  });
  vault.create("a passphrase", "a passphrase");
  const commands: string[][] = [];
  const lifecycle = new Lifecycle(catalog, undefined, { info: () => {} });
  return {
    commands,
    run: async (command, args, options) => {
      commands.push([command, ...args]);
      return run(command, args, options);
    },
    lifecycle,
    tokens: new SessionTokens(),
    vault,
    env: { CORRELATE_USER: "olivier", CORRELATE_SUMP_IMAGE: "correlate-sump:dev" },
    appVersion: "0.1.0",
    catalog,
    active: new ActiveSumps(catalog),
    localDir: path.join(dir, "sumps", "local"),
    healthTimeoutMs: 3_000,
    logger: quiet,
  };
}

describe("br-SUMP-000001-sJpO9KMY: provisioning a local Sump", () => {
  it("starts it, makes the user owner, logs in, records it and moves the window", async () => {
    const port = await fakeSump();
    const ctx = context(async () => ok);
    ctx.active?.open(1);
    ctx.active?.open(2);
    const result = await provisionLocal(ctx, { sumpPort: port, windowId: 1, switchTo: true });
    expect(result).toEqual({ ok: true, id: "local", switched: true });
    const file = path.join(dir, "sumps", "local", "docker-compose.yml");
    expect(ctx.commands[1]).toEqual(["docker", "compose", "version"]);
    // Not running already (FR-000368-sJpO9KMY): installed.
    expect(ctx.commands[2]?.slice(0, 2)).toEqual(["docker", "ps"]);
    expect(ctx.commands.slice(3, 5)).toEqual([
      // The Docker socket's group, read with the Sump image (REQ-000024-sJpO9KMY).
      ["docker", ...socketGroupArgs("correlate-sump:dev")],
      ["docker", "compose", "-f", file, "-p", LOCAL_PROJECT, "up", "-d"],
    ]);
    expect(ctx.commands[5]?.slice(6)).toEqual([
      "exec",
      "-T",
      "sump",
      "python",
      "-m",
      "correlate_sump.users",
      "set-owner",
      "--user",
      "olivier",
    ]);
    expect(readFileSync(file, "utf8")).toBe(composeFile("correlate-sump:dev", port, 29));
    expect(catalog.get("local")).toMatchObject({ kind: "local", sumpPort: port, user: "olivier" });
    expect(ctx.lifecycle.get("local")?.state).toBe("active");
    expect(ctx.tokens.get("local")).toBe("t");
    expect([ctx.active?.get(1), ctx.active?.get(2)]).toEqual(["local", "local"]);
    if (process.platform !== "win32") {
      expect(statSync(path.join(dir, "sumps")).mode & 0o777).toBe(0o700);
    }
  });

  it("publishes every port on loopback only", () => {
    const text = composeFile("img", 8765, 29);
    const ports = text.split("\n").filter((l) => /^\s*- "[\d.]*:?\d+:\d+"$/.test(l));
    expect(ports.length).toBe(2);
    expect(ports.every((l) => l.includes('"127.0.0.1:'))).toBe(true);
  });

  it("mounts the host's Docker socket with its group (REQ-000024-sJpO9KMY)", () => {
    const text = composeFile("img", 8765, 29);
    expect(text).toContain('    group_add:\n      - "29"\n');
    expect(text).toContain("      - /var/run/docker.sock:/var/run/docker.sock\n");
    expect(() => checkComposeLoopback(text)).not.toThrow();
    expect(() => composeFile("img", 8765, -1)).toThrow(/whole number/);
  });

  it("reads the socket's group, or names the step when it cannot", async () => {
    expect(parseSocketGroup("999\n")).toBe(999);
    expect(() => parseSocketGroup("stat: cannot stat")).toThrow(ProvisionError);
    const ctx = context(async (_command, args) =>
      args.includes("%g") ? { code: 0, stdout: "nope", stderr: "", timedOut: false } : ok,
    );
    expect(await provisionLocal(ctx)).toMatchObject({
      ok: false,
      step: "find the Docker socket's group",
    });
  });

  it("fails clearly without Docker, running nothing else", async () => {
    const ctx = context(async () => ({ code: 1, stdout: "", stderr: "", timedOut: false }));
    const result = await provisionLocal(ctx);
    expect(result).toEqual({
      ok: false,
      step: "check Docker",
      message: "Docker is not available on this machine",
    });
    expect(ctx.commands).toHaveLength(1);
    expect(ctx.lifecycle.get("local")).toBeUndefined();
  });

  it("BUG-000115-sJpO9KMY: without Docker Compose, says so and makes nothing", async () => {
    const ctx = context(async (_command, args) =>
      args[0] === "compose"
        ? { code: 1, stdout: "", stderr: "unknown command", timedOut: false }
        : ok,
    );
    const result = await provisionLocal(ctx);
    expect(result).toEqual({
      ok: false,
      step: "check Docker Compose",
      message:
        "Docker Compose v2 is not installed on this machine: `docker compose version` fails. " +
        "Install the Compose plugin (the docker-compose-v2 or docker-compose-plugin package, " +
        "or Docker Desktop), then try again.",
    });
    // br-SUMP-000012-sJpO9KMY: nothing ran but the two checks, no folder made.
    expect(ctx.commands).toEqual([
      ["docker", "version", "--format", "{{.Server.Version}}"],
      ["docker", "compose", "version"],
    ]);
    expect(existsSync(path.join(dir, "sumps", "local"))).toBe(false);
    expect(ctx.lifecycle.get("local")).toBeUndefined();
  });
});

describe("br-SUMP-000007-sJpO9KMY: a failed provisioning cleans up", () => {
  it("stops the Sump, retires it, records nothing and moves no window", async () => {
    const port = await fakeSump(401);
    const ctx = context(async () => ok);
    ctx.active?.open(1);
    const result = await provisionLocal(ctx, { sumpPort: port, windowId: 1, switchTo: true });
    expect(result).toMatchObject({ ok: false, step: "log in" });
    expect(ctx.commands.at(-1)?.slice(-1)).toEqual(["down"]);
    expect(catalog.list({ retired: true })).toEqual([]);
    expect(ctx.lifecycle.get("local")?.state).toBe("retired");
    expect(ctx.tokens.get("local")).toBeUndefined();
    expect(ctx.active?.get(1)).toBe("local");
    // Never connected: it may be provisioned again.
    const again = await fakeSump();
    const retry = await provisionLocal(ctx, { sumpPort: again });
    expect(retry).toMatchObject({ ok: true, switched: false });
  });

  it("names the step that failed", async () => {
    const ctx = context(async (_command, args) =>
      args.includes("up")
        ? { code: 1, stdout: "", stderr: "pull access denied for correlate-sump", timedOut: false }
        : ok,
    );
    const result = await provisionLocal(ctx);
    expect(result).toEqual({
      ok: false,
      step: "start the Sump",
      message: "pull access denied for correlate-sump",
    });
  });

  it("refuses a second local Sump", async () => {
    catalog.recordConnect({ kind: "local", sumpPort: 8765 });
    const ctx = context(async () => ok);
    expect(await provisionLocal(ctx)).toMatchObject({ ok: false, step: "check" });
    expect(ctx.commands).toEqual([]);
  });
});

describe("br-SUMP-000002-sJpO9KMY: this machine's Sump can be added again", () => {
  it("provisions a new local Sump once the old one is uninstalled, keeping its history", async () => {
    const port = await fakeSump();
    const ctx = context(async () => ok);
    expect((await provisionLocal(ctx, { sumpPort: port })).ok).toBe(true);
    ctx.lifecycle.move("local", "retired", "uninstalled");
    const again = await provisionLocal(ctx, { sumpPort: port });
    expect(again).toMatchObject({ ok: true, id: "local" });
    expect(catalog.list({ retired: true }).map((e) => e.id.startsWith("local"))).toEqual([
      true,
      true,
    ]);
    expect(ctx.lifecycle.get("local")?.state).toBe("active");
    // Two provisionings: slower than vitest's 5 s on Windows runners.
  }, 20_000);
});

describe("TEST-000221-sJpO9KMY: the app asks for the Sump image of its own version", () => {
  it("TEST-000221-sJpO9KMY: runs the registry's image tagged with the app's version, unless told another", async () => {
    expect(sumpImage({}, "1.4.2")).toBe(`${IMAGE_REPOSITORY}:1.4.2`);
    expect(IMAGE_REPOSITORY).toBe("ghcr.io/cantica-tech/correlate-sump");
    // An empty override is no override.
    expect(sumpImage({ CORRELATE_SUMP_IMAGE: "" }, "1.4.2")).toBe(`${IMAGE_REPOSITORY}:1.4.2`);
    expect(sumpImage({ CORRELATE_SUMP_IMAGE: "correlate-sump:dev" }, "1.4.2")).toBe(
      "correlate-sump:dev",
    );
    // Provisioning this machine's Sump uses it: Docker is asked for that image.
    const base = context(async (_command, args) =>
      args.includes("up") ? { code: 1, stdout: "", stderr: "stop here", timedOut: false } : ok,
    );
    const ctx = { ...base, env: { CORRELATE_USER: "olivier" }, appVersion: "1.4.2" };
    expect(await provisionLocal(ctx)).toMatchObject({ ok: false, step: "start the Sump" });
    const asked = base.commands.filter((c) => c.includes(`${IMAGE_REPOSITORY}:1.4.2`));
    expect(asked.length).toBeGreaterThan(0);
    expect(base.commands.flat().some((a) => a.includes("correlate-sump:dev"))).toBe(false);
  });
});

describe("FR-000368-sJpO9KMY: joining this machine's running Sump", () => {
  /** Docker here: the local project's Sump runs, publishing `port`; `add-key` answers `added`. */
  const runningHere =
    (port: number, added = "olivier may log in (ssh-ed25519 SHA256:x)\n"): Runner =>
    async (_command, args) => {
      if (args[0] === "ps" && args.includes("{{.ID}} {{.Ports}}"))
        return {
          ...ok,
          stdout: `c0ffee1 127.0.0.1:5140->5140/tcp, 127.0.0.1:${port}->8765/tcp\n`,
        };
      if (args.includes("add-key")) return { ...ok, stdout: added };
      return ok;
    };

  it("finds it through Docker, whoever started it", async () => {
    expect(await runningLocalSump(runningHere(8765), LOCAL_PROJECT)).toEqual({
      container: "c0ffee1",
      sumpPort: 8765,
    });
    expect(await runningLocalSump(async () => ok, LOCAL_PROJECT)).toBeUndefined();
  });

  it("offers the join instead of installing, and changes nothing", async () => {
    const ctx = context(runningHere(8770));
    expect(await provisionLocal(ctx)).toEqual({
      ok: false,
      step: "use this machine",
      message: LOCAL_SUMP_RUNS,
      joinLocal: { sumpPort: 8770 },
    });
    // No compose file, no up, no owner set; nothing recorded.
    expect(ctx.commands.some((c) => c.includes("up") || c.includes("set-owner"))).toBe(false);
    expect(existsSync(path.join(dir, "sumps", "local", "docker-compose.yml"))).toBe(false);
    expect(ctx.lifecycle.get("local")).toBeUndefined();
    expect(catalog.get("local")).toBeUndefined();
  });

  it("adds this machine's key in its container, logs in, records it and moves the window", async () => {
    const port = await fakeSump();
    const ctx = context(runningHere(port));
    ctx.active?.open(1);
    const result = await joinLocal(ctx, { sumpPort: port, windowId: 1, switchTo: true });
    expect(result).toEqual({ ok: true, id: "local", switched: true, already: false });
    expect(ctx.commands.find((c) => c.includes("add-key"))).toEqual([
      "docker",
      "exec",
      "-i",
      "c0ffee1",
      "python",
      "-m",
      "correlate_sump.users",
      "add-key",
      "--user",
      "olivier",
    ]);
    expect(ctx.commands.some((c) => c.includes("up") || c.includes("set-owner"))).toBe(false);
    expect(catalog.get("local")).toMatchObject({ kind: "local", sumpPort: port, user: "olivier" });
    expect(ctx.lifecycle.get("local")?.state).toBe("active");
    expect(ctx.active?.get(1)).toBe("local");
  });

  it("says when this machine's key was there already", async () => {
    const port = await fakeSump();
    const ctx = context(runningHere(port, "olivier already had this key (ssh-ed25519 SHA256:x)\n"));
    expect(await joinLocal(ctx, { sumpPort: port })).toMatchObject({ ok: true, already: true });
  });

  it("joins nothing when no Sump runs on that port", async () => {
    const ctx = context(runningHere(8770));
    expect(await joinLocal(ctx, { sumpPort: 8771 })).toEqual({
      ok: false,
      step: "find the Sump",
      message: "no Sump runs on this machine on port 8771; New Log Sump… installs one",
    });
    expect(ctx.lifecycle.get("local")).toBeUndefined();
  });

  it("retires a join the Sump refuses, recording nothing", async () => {
    const refused = context(async (_command, args) =>
      args.includes("add-key")
        ? { code: 1, stdout: "", stderr: "error: bad key", timedOut: false }
        : runningHere(8770)(_command, args),
    );
    expect(await joinLocal(refused, { sumpPort: 8770 })).toEqual({
      ok: false,
      step: "let this machine in",
      message: "error: bad key",
    });
    expect(refused.lifecycle.get("local")?.state).toBe("retired");
    expect(refused.tokens.get("local")).toBeUndefined();
  });
});
