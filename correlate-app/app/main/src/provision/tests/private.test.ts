/**
 * Private Log Sumps (REQ-000121-sJpO9KMY, br-SUMP-000014-sJpO9KMY) with the
 * host faked: installed beside the shared one in a folder and Compose project
 * of its own, on ports checked free first (TEST-000376-sJpO9KMY); its access
 * key made by the Sump and answered once (TEST-000377-sJpO9KMY); the next
 * free ports found for Add Log Sump…; the details checked.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Catalog } from "../../catalog/catalog.js";
import { Lifecycle } from "../../catalog/lifecycle.js";
import { ActiveSumps } from "../../catalog/windows.js";
import { SessionTokens } from "../../sump/tokens.js";
import { Vault } from "../../vault/vault.js";
import { checkRemoteDetails, DetailsError } from "../plan.js";
import {
  freePorts,
  hostFreePorts,
  type PendingSump,
  PORTS_COMMAND,
  PRIVATE_INSTALLS_COMMAND,
  parsePrivateInstalls,
  privateInstall,
  provisionRemote,
  type RemoteContext,
  SUMP_ON_HOST,
  usedPorts,
} from "../remote.js";
import type { RemoteResult, RemoteShell } from "../ssh.js";

const quiet = { info: () => {}, warn: () => {} };
const ok = (stdout = ""): RemoteResult => ({ code: 0, stdout, stderr: "", timedOut: false });

/** What `PORTS_COMMAND` answers on a host whose shared Sump runs: 8765, 5140, sshd. */
const LISTING = [
  "  sl  local_address rem_address   st",
  "   0: 00000000:0016 00000000:0000 0A 00000000:00000000",
  "---",
  "LISTEN 0 4096 127.0.0.1:8765 0.0.0.0:*",
  "---",
  "127.0.0.1:8765->8765/tcp, 127.0.0.1:5140->5140/tcp",
  "",
].join("\n");

let dir: string;
let catalog: Catalog;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "private-test-"));
  catalog = Catalog.open(path.join(dir, "catalog.db"));
});
afterEach(() => {
  catalog.close();
  rmSync(dir, { recursive: true, force: true });
});

/** A fake host: `answer` decides each command's result; commands and inputs are kept. */
function fakeHost(answer: (command: string) => RemoteResult) {
  const commands: { command: string; input?: string }[] = [];
  const connect = async (): Promise<RemoteShell> => ({
    hostKey: "SHA256:host",
    exec: async (command, options = {}) => {
      commands.push({
        command,
        input: typeof options.input === "string" ? options.input : undefined,
      });
      return answer(command);
    },
    probePort: async () => "open" as const,
    close: () => {},
  });
  return { connect, commands, run: () => commands.map((c) => c.command) };
}

/** A healthy host with the shared Sump on 8765 and 5140; the Sump prints `KEY` for a new key. */
const KEY = "Vx3k9_access-key-from-the-sump_0123";
const healthy = (command: string) => {
  if (command === PORTS_COMMAND) return ok(LISTING);
  if (command.includes("python -c")) return ok("True\n");
  if (command.includes("'%g'")) return ok("999\n");
  if (command.endsWith("python -m correlate_sump.access new")) return ok(`${KEY}\n`);
  return ok();
};

function context(connect: RemoteContext["connect"]): RemoteContext {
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
  };
}

const privateDetails = checkRemoteDetails({
  sshTarget: "ops@box",
  sumpPort: 8766,
  private: true,
  fluentPort: 5141,
});

describe("TEST-000376-sJpO9KMY: a private Sump installed beside the shared one", () => {
  it("goes to its own folder and project, on its own ports, the shared one untouched", async () => {
    const host = fakeHost(healthy);
    const result = await provisionRemote(context(host.connect), privateDetails);
    expect(result).toMatchObject({ ok: true, accessKey: KEY });
    const run = host.run();
    // The ports are checked first; the shared Sump is neither looked for nor joined.
    expect(run.slice(0, 3)).toEqual([
      "docker version --format '{{.Server.Version}}'",
      "docker compose version",
      PORTS_COMMAND,
    ]);
    expect(run).not.toContain(SUMP_ON_HOST);
    const folder = run[3]?.match(/mkdir -p (~\/\.correlate-sump-[0-9a-f]{12}) /)?.[1];
    expect(folder).toBeDefined();
    const project = folder?.slice(3) as string;
    const written = host.commands.find((c) => c.command === `cat > ${folder}/docker-compose.yml`);
    expect(written?.input).toContain('"127.0.0.1:8766:8765"');
    expect(written?.input).toContain('"127.0.0.1:5141:5140"');
    expect(run).toContain(`docker compose -f ${folder}/docker-compose.yml -p ${project} up -d`);
    // Nothing names the shared Sump's folder or project.
    expect(run.join("\n")).not.toMatch(/~\/\.correlate-sump[ /]|-p correlate-sump /);
  });

  it("refuses a port in use before anything changes", async () => {
    const host = fakeHost(healthy);
    const ctx = context(host.connect);
    const taken = checkRemoteDetails({
      sshTarget: "ops@box",
      sumpPort: 8765,
      private: true,
      fluentPort: 5140,
    });
    const result = await provisionRemote(ctx, taken);
    expect(result).toEqual({
      ok: false,
      step: "check the ports",
      message: "port 8765 and 5140 are in use on box; nothing was changed",
    });
    expect(host.run()).toEqual([
      "docker version --format '{{.Server.Version}}'",
      "docker compose version",
      PORTS_COMMAND,
    ]);
  });
});

describe("TEST-000377-sJpO9KMY: the access key is made by the Sump and answered once", () => {
  it("runs the Sump's own command after the owner is set, and keeps the key nowhere", async () => {
    const host = fakeHost(healthy);
    const ctx = context(host.connect);
    const result = await provisionRemote(ctx, privateDetails);
    const run = host.run();
    const owner = run.findIndex((c) => c.includes("set-owner"));
    const made = run.findIndex((c) => c.endsWith("python -m correlate_sump.access new"));
    expect(owner).toBeGreaterThan(-1);
    // After the owner and its deployer (br-SUMP-000016-sJpO9KMY).
    expect(made).toBe(owner + 2);
    expect(result.ok && result.accessKey).toBe(KEY);
    // Not in the pending Sump, the catalog or the vault.
    expect(JSON.stringify([...ctx.pending.values()])).not.toContain(KEY);
    expect(JSON.stringify(catalog.list())).not.toContain(KEY);
  });

  it("a shared Sump has no access key", async () => {
    const host = fakeHost((c) => (c === SUMP_ON_HOST ? ok() : healthy(c)));
    const result = await provisionRemote(
      context(host.connect),
      checkRemoteDetails({ sshTarget: "ops@box" }),
    );
    expect(result.ok).toBe(true);
    expect(result.ok && "accessKey" in result).toBe(false);
    expect(host.run().some((c) => c.includes("correlate_sump.access"))).toBe(false);
  });
});

describe("FR-000375-sJpO9KMY: the next free ports, and the installs found", () => {
  it("reads the ports in use from the kernel, the socket list and Docker", () => {
    expect([...usedPorts(LISTING)].sort((a, b) => a - b)).toEqual([22, 5140, 8765]);
    expect(usedPorts("---\n---\n0.0.0.0:9000-9002->9000-9002/tcp")).toEqual(
      new Set([9000, 9001, 9002]),
    );
  });

  it("answers the first free ports from 8766 and 5141 up", () => {
    expect(freePorts(new Set())).toEqual({ sumpPort: 8766, fluentPort: 5141 });
    expect(freePorts(new Set([8766, 8767, 5141]))).toEqual({ sumpPort: 8768, fluentPort: 5142 });
  });

  it("looks them up on the host over SSH, changing nothing", async () => {
    const host = fakeHost((c) =>
      c === PORTS_COMMAND ? ok(`${LISTING}127.0.0.1:8766->8765/tcp\n`) : ok(),
    );
    const answer = await hostFreePorts(context(host.connect), {
      sshTarget: "ops@box",
      sshPort: 22,
    });
    expect(answer).toEqual({ ok: true, sumpPort: 8767, fluentPort: 5141 });
    expect(host.run()).toEqual([PORTS_COMMAND]);
  });

  it("finds only private installs' folders, by their exact name", () => {
    expect(PRIVATE_INSTALLS_COMMAND).toContain("~/.correlate-sump-*");
    expect(
      parsePrivateInstalls(
        ".correlate-sump-0123456789ab\n.correlate-sump-secondary\n.correlate-sump-child-x\n",
      ),
    ).toEqual([privateInstall("0123456789ab")]);
    expect(privateInstall("0123456789ab")).toEqual({
      dir: "~/.correlate-sump-0123456789ab",
      project: "correlate-sump-0123456789ab",
    });
    expect(() => privateInstall("../x")).toThrow();
  });

  it("checks a private Sump's details: its log input port, different from the Sump's", () => {
    expect(privateDetails).toMatchObject({ private: true, sumpPort: 8766, fluentPort: 5141 });
    expect(checkRemoteDetails({ sshTarget: "box", private: true })).toMatchObject({
      fluentPort: 5141,
    });
    expect(() =>
      checkRemoteDetails({ sshTarget: "box", private: true, sumpPort: 5141, fluentPort: 5141 }),
    ).toThrow(DetailsError);
    expect(checkRemoteDetails({ sshTarget: "box" })).not.toHaveProperty("private");
  });
});
