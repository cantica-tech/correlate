import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Catalog } from "../../catalog/catalog.js";
import { Lifecycle } from "../../catalog/lifecycle.js";
import { ActiveSumps } from "../../catalog/windows.js";
import { SessionTokens } from "../../sump/tokens.js";
import { Vault } from "../../vault/vault.js";
import { checkRemoteDetails } from "../plan.js";
import {
  type PendingSump,
  parseRunningSumps,
  provisionRemote,
  type RemoteContext,
  runningSumpsCommand,
  SUMP_ON_HOST,
  sharedSumpRuns,
  sshKeyIdFor,
  streamImageOverSsh,
  sumpAlreadyThere,
} from "../remote.js";
import type { RemoteResult, RemoteShell, SshTarget } from "../ssh.js";

// REQ-000014-sJpO9KMY Requirements 4 and 5 (br-SUMP-000007-sJpO9KMY):
// provisioning a Sump on a host over SSH, with the host faked.

const quiet = { info: () => {}, warn: () => {} };
const ok = (stdout = ""): RemoteResult => ({ code: 0, stdout, stderr: "", timedOut: false });
const fail = (stderr: string): RemoteResult => ({ code: 1, stdout: "", stderr, timedOut: false });

let dir: string;
let catalog: Catalog;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "remote-test-"));
  catalog = Catalog.open(path.join(dir, "catalog.db"));
});
afterEach(() => {
  catalog.close();
  rmSync(dir, { recursive: true, force: true });
});

/** A fake host: `answer` decides each command's result; everything is recorded. */
function fakeHost(answer: (command: string, call: number) => RemoteResult) {
  const commands: { command: string; input?: string }[] = [];
  const targets: SshTarget[] = [];
  let closed = 0;
  const connect = async (target: SshTarget): Promise<RemoteShell> => {
    targets.push(target);
    return {
      hostKey: "SHA256:host",
      exec: async (command, options = {}) => {
        commands.push({
          command,
          input: typeof options.input === "string" ? options.input : undefined,
        });
        return answer(command, commands.length);
      },
      probePort: async () => "open" as const,
      close: () => {
        closed += 1;
      },
    };
  };
  return { connect, commands, targets, closed: () => closed };
}

const healthyHost = (command: string) => {
  if (command.includes("python -c")) return ok("True\n");
  // The Docker socket's group, read with the Sump image (REQ-000024-sJpO9KMY).
  if (command.includes("'%g'")) return ok("999\n");
  return ok();
};

function context(
  connect: RemoteContext["connect"],
  extra: Partial<RemoteContext> = {},
): RemoteContext {
  const vault = new Vault(path.join(dir, "vault"), undefined, {
    scrypt: { N: 2 ** 10, r: 8, p: 1 },
    logger: quiet,
  });
  vault.create("a passphrase", "a passphrase");
  return {
    run: async () => ({ code: 0, stdout: "", stderr: "", timedOut: false }),
    lifecycle: new Lifecycle(catalog, undefined, { info: () => {} }),
    tokens: new SessionTokens(),
    vault,
    env: { CORRELATE_USER: "olivier", CORRELATE_SUMP_IMAGE: "correlate-sump:dev" },
    appVersion: "0.1.0",
    catalog,
    active: new ActiveSumps(catalog),
    connect,
    pending: new Map<string, PendingSump>(),
    healthTimeoutMs: 1_000,
    pollMs: 10,
    logger: quiet,
    ...extra,
  };
}

const details = checkRemoteDetails({ sshTarget: "ops@box.example.org", sumpPort: 8765 });

describe("REQ-000014-sJpO9KMY: provisioning on a host over SSH", () => {
  it("prepares the host, starts the Sump, sets the owner and waits for the first connect", async () => {
    const host = fakeHost(healthyHost);
    const ctx = context(host.connect);
    ctx.active?.open(1);
    const result = await provisionRemote(ctx, details);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(host.targets[0]).toMatchObject({ host: "box.example.org", port: 22, username: "ops" });
    const run = host.commands.map((c) => c.command);
    expect(run[0]).toBe("docker version --format '{{.Server.Version}}'");
    expect(run[1]).toBe("docker compose version");
    // No Sump of any user there yet (BUG-000118-sJpO9KMY).
    expect(run[2]).toBe(SUMP_ON_HOST);
    expect(run[3]).toBe(
      "if [ -e ~/.correlate-sump ]; then echo there; fi; mkdir -p ~/.correlate-sump && chmod 700 ~/.correlate-sump",
    );
    expect(run[4]).toBe(
      "docker image inspect 'correlate-sump:dev' >/dev/null 2>&1 || docker pull 'correlate-sump:dev'",
    );
    expect(run[5]).toBe(
      "docker 'run' '--rm' '--entrypoint' 'stat' '-v' '/var/run/docker.sock:/var/run/docker.sock' 'correlate-sump:dev' '-c' '%g' '/var/run/docker.sock'",
    );
    expect(run[6]).toBe("cat > ~/.correlate-sump/docker-compose.yml");
    expect(host.commands[6]?.input).toContain('"127.0.0.1:8765:8765"');
    // The host's Docker socket, with the group read on the host (REQ-000024-sJpO9KMY).
    expect(host.commands[6]?.input).toContain("      - /var/run/docker.sock:/var/run/docker.sock");
    expect(host.commands[6]?.input).toContain('    group_add:\n      - "999"');
    expect(run[7]).toBe(
      "docker compose -f ~/.correlate-sump/docker-compose.yml -p correlate-sump up -d",
    );
    expect(run.at(-2)).toContain("set-owner --user 'olivier'");
    expect(host.commands.at(-2)?.input).toMatch(/^ssh-ed25519 AAAA\S+ correlate-app\n$/);
    // Its deployer, not kept unless asked (br-SUMP-000016-sJpO9KMY).
    expect(run.at(-1)).toMatch(/python -m correlate_sump\.users set-deployer --user 'olivier'$/);
    expect(ctx.lifecycle.get(result.id)?.state).toBe("provisioning");
    expect(ctx.pending.get(result.id)).toEqual({
      id: result.id,
      details,
      hostKey: "SHA256:host",
      sshKeyId: "identity",
    });
    expect(catalog.list()).toEqual([]); // recorded only after its first connect
    expect(ctx.active?.get(1)).toBe("local");
    expect(host.closed()).toBe(1);
  });

  it("streams the image over SSH when the host cannot pull it", async () => {
    let ups = 0;
    const host = fakeHost((command) => {
      if (command.includes("docker pull")) return fail("pull access denied for correlate-sump");
      if (command.endsWith(" up -d")) ups += 1;
      return healthyHost(command);
    });
    const streamed: string[] = [];
    const ctx = context(host.connect, {
      streamImage: async (_shell, image, pullError) => {
        streamed.push(`${image} (${pullError})`);
      },
    });
    const result = await provisionRemote(ctx, details);
    expect(result.ok).toBe(true);
    // The host's reason goes along, for the copy's own errors to quote.
    expect(streamed).toEqual(["correlate-sump:dev (pull access denied for correlate-sump)"]);
    // Streamed before the socket's group is read and the Sump started, once.
    expect(ups).toBe(1);
  });

  it("uses a key imported for this Sump, kept under its own vault id", async () => {
    const host = fakeHost(healthyHost);
    const ctx = context(host.connect);
    const keyPem = generateKeyPairSync("ed25519").privateKey.export({
      type: "pkcs8",
      format: "pem",
    }) as string;
    const result = await provisionRemote(ctx, details, { keyPem });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(ctx.pending.get(result.id)?.sshKeyId).toBe(sshKeyIdFor(result.id));
    expect(ctx.vault?.get(sshKeyIdFor(result.id))).toBe(keyPem);
  });
});

describe("TEST-000413-sJpO9KMY: an install records its deployer, and keeps the Sump when asked", () => {
  it("passes --keep when the Sump is kept on its host", async () => {
    const host = fakeHost(healthyHost);
    const kept = checkRemoteDetails({ sshTarget: "ops@box.example.org", kept: true });
    expect(kept.kept).toBe(true);
    const result = await provisionRemote(context(host.connect), kept);
    expect(result.ok).toBe(true);
    const run = host.commands.map((c) => c.command);
    expect(run.at(-1)).toMatch(/set-deployer --user 'olivier' --keep$/);
  });

  it("an image without the command still installs a Sump not kept", async () => {
    const host = fakeHost((c) =>
      c.includes("set-deployer") ? fail("invalid choice: 'set-deployer'") : healthyHost(c),
    );
    const result = await provisionRemote(context(host.connect), details);
    expect(result.ok).toBe(true);
  });

  it("a kept Sump whose deployer cannot be recorded is not installed", async () => {
    const host = fakeHost((c) =>
      c.includes("set-deployer") ? fail("invalid choice: 'set-deployer'") : healthyHost(c),
    );
    const kept = checkRemoteDetails({ sshTarget: "ops@box.example.org", kept: true });
    const result = await provisionRemote(context(host.connect), kept);
    expect(result).toMatchObject({ ok: false, step: "keep it on its host" });
    expect(host.commands.map((c) => c.command).at(-1)).toBe("rm -rf ~/.correlate-sump");
  });
});

describe("br-SUMP-000007-sJpO9KMY: a failed remote provisioning leaves nothing behind", () => {
  it.each([
    [
      "check Docker on the host",
      (c: string) => (c.startsWith("docker version") ? fail("docker: not found") : healthyHost(c)),
    ],
    [
      "check Docker Compose on the host",
      (c: string) =>
        c === "docker compose version" ? fail("unknown shorthand flag: 'f' in -f") : healthyHost(c),
    ],
    [
      "make you its owner",
      (c: string) =>
        c.includes("set-owner") ? fail("alice already owns this Sump") : healthyHost(c),
    ],
    [
      "find the Docker socket's group",
      (c: string) => (c.includes("'%g'") ? ok("stat: cannot stat\n") : healthyHost(c)),
    ],
    [
      "wait for the Sump",
      (c: string) => (c.includes("python -c") ? ok("False\n") : healthyHost(c)),
    ],
  ])("at %s: imported key deleted, Sump retired, no window moved", async (step, answer) => {
    const host = fakeHost(answer);
    const ctx = context(host.connect);
    ctx.active?.open(1);
    const keyPem = generateKeyPairSync("ed25519").privateKey.export({
      type: "pkcs8",
      format: "pem",
    }) as string;
    const result = await provisionRemote(ctx, details, { keyPem });
    expect(result).toMatchObject({ ok: false, step });
    const states = ctx.lifecycle.states();
    expect(states).toHaveLength(1);
    expect(states[0]?.state).toBe("retired");
    const id = states[0]?.id as string;
    expect(ctx.vault?.has(sshKeyIdFor(id))).toBe(false);
    expect(ctx.pending.size).toBe(0);
    expect(ctx.active?.get(1)).toBe("local");
    expect(host.closed()).toBe(1);
    // Nothing it made stays on the host (BUG-000116-sJpO9KMY): before the
    // folder, nothing to remove; before the Sump started, the folder; after,
    // its containers and data volume (`down -v`), then the folder.
    const run = host.commands.map((c) => c.command);
    const checks = ["check Docker on the host", "check Docker Compose on the host"];
    if (checks.includes(step)) {
      expect(run.some((c) => c.includes("mkdir") || c.startsWith("rm "))).toBe(false);
    } else if (step === "find the Docker socket's group") {
      expect(run.some((c) => c.endsWith(" up -d") || c.includes(" down"))).toBe(false);
      expect(run.at(-1)).toBe("rm -rf ~/.correlate-sump");
    } else {
      expect(run.slice(-2)).toEqual([
        "docker compose -f ~/.correlate-sump/docker-compose.yml -p correlate-sump down -v",
        "rm -rf ~/.correlate-sump",
      ]);
    }
  });

  it("BUG-000116-sJpO9KMY: an image the host cannot get leaves no folder", async () => {
    const host = fakeHost((c) =>
      c.includes("docker pull") ? fail("pull access denied") : healthyHost(c),
    );
    const result = await provisionRemote(context(host.connect), details, {
      image: { kind: "registry", ref: "ghcr.io/example/none:1" },
    });
    expect(result).toMatchObject({ ok: false, step: "get the Sump's image" });
    expect(host.commands.at(-1)?.command).toBe("rm -rf ~/.correlate-sump");
  });

  it("BUG-000116-sJpO9KMY: a folder that was there before is left as it was", async () => {
    const host = fakeHost((c) => {
      if (c.startsWith("if [ -e ~/.correlate-sump ]")) return ok("there\n");
      return c.includes("set-owner") ? fail("alice already owns this Sump") : healthyHost(c);
    });
    const result = await provisionRemote(context(host.connect), details);
    expect(result).toMatchObject({ ok: false, step: "make you its owner" });
    const run = host.commands.map((c) => c.command);
    // Its containers taken down as before; no data volume, no folder removed.
    expect(run.at(-1)).toBe(
      "docker compose -f ~/.correlate-sump/docker-compose.yml -p correlate-sump down",
    );
    expect(run.some((c) => c.startsWith("rm "))).toBe(false);
  });

  it("BUG-000115-sJpO9KMY: without Docker Compose, says so plainly and changes nothing", async () => {
    const host = fakeHost((c) =>
      c === "docker compose version"
        ? fail("docker: 'compose' is not a docker command.")
        : healthyHost(c),
    );
    const ctx = context(host.connect);
    const result = await provisionRemote(ctx, details, {
      image: { kind: "registry", ref: "correlate-sump:dev" },
    });
    expect(result).toEqual({
      ok: false,
      step: "check Docker Compose on the host",
      message:
        "Docker Compose v2 is not installed on box.example.org: `docker compose version` fails. " +
        "Install the Compose plugin (the docker-compose-v2 or docker-compose-plugin package, " +
        "or Docker Desktop), then try again.",
    });
    // br-SUMP-000012-sJpO9KMY: no folder, no image, no compose file.
    expect(host.commands.map((c) => c.command)).toEqual([
      "docker version --format '{{.Server.Version}}'",
      "docker compose version",
    ]);
  });

  it.each([
    ["its stopped containers", "3f2a9c1b7e4d\n"],
    ["only its data volume", "correlate-sump_sump-data\n"],
  ])(
    "BUG-000118-sJpO9KMY: a host with a Sump's %s, another user's, is refused and left as it was",
    async (_what, listed) => {
      const host = fakeHost((c) => (c === SUMP_ON_HOST ? ok(listed) : healthyHost(c)));
      const ctx = context(host.connect);
      const result = await provisionRemote(ctx, details);
      expect(result).toEqual({
        ok: false,
        step: "use this host",
        message: sumpAlreadyThere("box.example.org"),
      });
      expect(sumpAlreadyThere("box.example.org")).toMatch(
        /^box\.example\.org already has a Log Sump .* Nothing was changed on the host\./,
      );
      // br-SUMP-000002-sJpO9KMY: no folder, no image, no up, no down.
      expect(host.commands.map((c) => c.command)).toEqual([
        "docker version --format '{{.Server.Version}}'",
        "docker compose version",
        SUMP_ON_HOST,
        runningSumpsCommand("correlate-sump"),
      ]);
      expect(ctx.lifecycle.states()[0]?.state).toBe("retired");
    },
  );

  it("FR-000368-sJpO9KMY: a host whose shared Sump runs is offered to join, and left as it was", async () => {
    const host = fakeHost((c) =>
      c === SUMP_ON_HOST
        ? ok("3f2a9c1b7e4d\n")
        : c === runningSumpsCommand("correlate-sump")
          ? ok("3f2a9c1b7e4d 127.0.0.1:8770\n")
          : healthyHost(c),
    );
    const ctx = context(host.connect);
    const result = await provisionRemote(ctx, details);
    expect(result).toEqual({
      ok: false,
      step: "use this host",
      message: sharedSumpRuns("box.example.org"),
      join: { sshTarget: details.sshTarget, sshPort: details.sshPort, sumpPort: 8770 },
    });
    // Nothing made: no folder, no image, no compose file, no up, no down.
    expect(host.commands.map((c) => c.command)).toEqual([
      "docker version --format '{{.Server.Version}}'",
      "docker compose version",
      SUMP_ON_HOST,
      runningSumpsCommand("correlate-sump"),
    ]);
    expect(ctx.lifecycle.states()[0]?.state).toBe("retired");
  });

  it("FR-000368-sJpO9KMY: reads each running Sump's published port", () => {
    expect(parseRunningSumps("abc123 127.0.0.1:8770\ndef456 \n\n0a1 0.0.0.0:9000\n")).toEqual([
      { container: "abc123", sumpPort: 8770 },
      { container: "0a1", sumpPort: 9000 },
    ]);
  });

  it("fails at the SSH connection without touching the host", async () => {
    const ctx = context(async () => {
      throw new Error("All configured authentication methods failed");
    });
    const result = await provisionRemote(ctx, details);
    expect(result).toEqual({
      ok: false,
      step: "connect over SSH",
      message: "All configured authentication methods failed",
    });
  });
});

describe("copying the image when the host cannot pull it says why it failed", () => {
  /** A shell whose `docker load` reads its input to the end, then answers `answer`. */
  function loadingShell(answer: RemoteResult): RemoteShell {
    return {
      hostKey: "SHA256:host",
      exec: async (_command, options = {}) => {
        const input = options.input;
        if (input && typeof input !== "string" && !Buffer.isBuffer(input)) {
          await new Promise<void>((resolve) => {
            input.on("end", resolve).on("close", resolve).on("error", resolve).resume();
          });
        }
        return answer;
      },
      probePort: async () => "open" as const,
      close: () => {},
    };
  }
  const image = "ghcr.io/cantica-tech/correlate-sump:0.0.0-missing";
  const pullError = "Error response from daemon\nmanifest unknown\n";

  it("names the host's pull error, this computer lacking the image, and what to do", async () => {
    const shell = loadingShell(ok());
    const failed = streamImageOverSsh(shell, image, pullError, { hasImage: async () => false });
    await expect(failed).rejects.toMatchObject({
      step: "get the Sump's image",
      reason: expect.stringMatching(
        /^the host could not pull ghcr\.io\S+0\.0\.0-missing \(manifest unknown\), and this computer does not have it to copy over SSH\. Pull or build .* choose another Server image/,
      ),
    });
  });

  it("reports docker save's own failure, not the host's empty-stream error", async () => {
    // A stand-in for docker save that fails as Docker does for a missing image.
    const save = (name: string): [string, string[]] => [
      process.execPath,
      [
        "-e",
        `process.stderr.write("Error response from daemon: No such image: ${name}\\n"); process.exit(1)`,
      ],
    ];
    const shell = loadingShell({
      code: 1,
      stdout: "",
      stderr: "unrecognized image format",
      timedOut: false,
    });
    const failed = streamImageOverSsh(shell, image, pullError, {
      hasImage: async () => true,
      save,
    });
    await expect(failed).rejects.toMatchObject({
      step: "copy the image to the host",
      reason: expect.stringMatching(
        /\(manifest unknown\), so it was copied from this computer, but docker save failed here: Error response from daemon: No such image: ghcr\S+0\.0\.0-missing\. Pull or build/,
      ),
    });
    await expect(failed).rejects.not.toMatchObject({
      reason: expect.stringContaining("unrecognized image format"),
    });
  });
});
