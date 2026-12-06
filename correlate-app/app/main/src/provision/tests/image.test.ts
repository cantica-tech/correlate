import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Readable } from "node:stream";
import { gzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Catalog } from "../../catalog/catalog.js";
import { Lifecycle } from "../../catalog/lifecycle.js";
import { ActiveSumps } from "../../catalog/windows.js";
import { SessionTokens } from "../../sump/tokens.js";
import { Vault } from "../../vault/vault.js";
import { readKeyFile } from "../ipc.js";
import { checkRemoteDetails } from "../plan.js";
import {
  checkImageChoice,
  loadImageFile,
  type PendingSump,
  provisionRemote,
  type RemoteContext,
} from "../remote.js";
import type { RemoteResult, RemoteShell, SshTarget } from "../ssh.js";

// REQ-000058-sJpO9KMY (FEAT-000060-sJpO9KMY): a new Sump's server image, the
// default, a registry reference, or a local image file loaded on the host
// over SSH; nothing left behind when it fails (br-SUMP-000007-sJpO9KMY).

const quiet = { info: () => {}, warn: () => {} };
const ok = (stdout = ""): RemoteResult => ({ code: 0, stdout, stderr: "", timedOut: false });
const fail = (stderr: string): RemoteResult => ({ code: 1, stdout: "", stderr, timedOut: false });

let dir: string;
let catalog: Catalog;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "image-test-"));
  catalog = Catalog.open(path.join(dir, "catalog.db"));
});
afterEach(() => {
  catalog.close();
  rmSync(dir, { recursive: true, force: true });
});

/** All a readable gives, as bytes. */
async function bytesOf(input: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of input) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}

/** A fake host: `answer` decides each command's result; what `docker load` got is kept. */
function fakeHost(answer: (command: string) => RemoteResult) {
  const commands: string[] = [];
  const loaded: Buffer[] = [];
  const connect = async (_target: SshTarget): Promise<RemoteShell> => ({
    hostKey: "SHA256:host",
    exec: async (command, options = {}) => {
      commands.push(command);
      if (command === "docker load" && options.input && typeof options.input === "object") {
        loaded.push(await bytesOf(options.input as Readable));
      }
      return answer(command);
    },
    probePort: async () => "open" as const,
    close: () => {},
  });
  return { connect, commands, loaded };
}

const healthy = (command: string): RemoteResult => {
  if (command === "docker load")
    return ok("Loaded image: ghcr.io/cantica-tech/correlate-sump:0.1.1\n");
  if (command.includes("python -c")) return ok("True\n");
  if (command.includes("'%g'")) return ok("999\n");
  return ok();
};

function context(connect: RemoteContext["connect"]): RemoteContext {
  const vault = new Vault(path.join(dir, "vault"), undefined, {
    scrypt: { N: 2 ** 10, r: 8, p: 1 },
    logger: quiet,
  });
  vault.create("a passphrase", "a passphrase");
  return {
    run: async () => ok(),
    lifecycle: new Lifecycle(catalog, undefined, { info: () => {} }),
    tokens: new SessionTokens(),
    vault,
    env: { CORRELATE_USER: "olivier" },
    appVersion: "0.1.1",
    catalog,
    active: new ActiveSumps(catalog),
    connect,
    pending: new Map<string, PendingSump>(),
    healthTimeoutMs: 1_000,
    pollMs: 10,
    logger: quiet,
  };
}

const details = checkRemoteDetails({ sshTarget: "ops@box.example.org", sumpPort: 8765 });

describe("REQ-000058-sJpO9KMY: the server image's choice", () => {
  it("takes the default, a clean registry reference, or an existing .tar or .tar.gz file", () => {
    const tar = path.join(dir, "correlate-sump-0.1.1-linux-amd64.tar.gz");
    writeFileSync(tar, "x");
    const exists = (f: string) => f === tar;
    expect(checkImageChoice(undefined, exists)).toEqual({ kind: "default" });
    expect(checkImageChoice({ kind: "registry", ref: " ghcr.io/x/sump:1 " }, exists)).toEqual({
      kind: "registry",
      ref: "ghcr.io/x/sump:1",
    });
    expect(checkImageChoice({ kind: "file", path: tar }, exists)).toEqual({
      kind: "file",
      path: tar,
    });
    for (const bad of [
      { kind: "registry", ref: "img; rm -rf /" },
      { kind: "file", path: path.join(dir, "notes.txt") },
      { kind: "file", path: path.join(dir, "gone.tar") },
      { kind: "url", path: "https://x" },
    ]) {
      expect(() => checkImageChoice(bad, exists)).toThrow();
    }
  });
});

describe("REQ-000058-sJpO9KMY: a local image file", () => {
  it("is loaded on the host as it is, gzipped or not, and its image is the one run", async () => {
    const file = path.join(dir, "correlate-sump-0.1.1-linux-amd64.tar.gz");
    const bytes = gzipSync(Buffer.from("an image's layers"));
    writeFileSync(file, bytes);
    const host = fakeHost(healthy);
    const result = await provisionRemote(context(host.connect), details, {
      image: { kind: "file", path: file },
    });
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
    expect(host.loaded).toEqual([bytes]);
    const load = host.commands.indexOf("docker load");
    const compose = host.commands.findIndex((c) => c.includes("docker-compose.yml"));
    expect(load).toBeGreaterThan(-1);
    expect(load).toBeLessThan(compose);
    // The loaded image is the one asked for (the host has it: no pull, no copy).
    expect(
      host.commands.some((c) =>
        c.startsWith("docker image inspect 'ghcr.io/cantica-tech/correlate-sump:0.1.1'"),
      ),
    ).toBe(true);
    expect(host.commands.filter((c) => c === "docker load")).toHaveLength(1);
  });

  it("refuses a file without one named image, and leaves nothing behind", async () => {
    const file = path.join(dir, "anonymous.tar");
    writeFileSync(file, "layers");
    for (const said of [
      "Loaded image ID: sha256:abc\n",
      "Loaded image: a:1\nLoaded image: b:1\n",
    ]) {
      const host = fakeHost((c) => (c === "docker load" ? ok(said) : healthy(c)));
      const shell = await host.connect({} as SshTarget);
      await expect(loadImageFile(shell, file)).rejects.toThrow(/named image|images/);
    }
    const host = fakeHost((c) => (c === "docker load" ? fail("unexpected EOF") : healthy(c)));
    const result = await provisionRemote(context(host.connect), details, {
      image: { kind: "file", path: file },
    });
    expect(result).toMatchObject({ ok: false, step: "load the image file on the host" });
    expect(host.commands.some((c) => c.includes("up -d"))).toBe(false);
    expect(catalog.list()).toEqual([]);
  });

  it("refuses a registry reference the host cannot pull, without copying another image", async () => {
    const host = fakeHost((c) => (c.includes("docker pull") ? fail("denied") : healthy(c)));
    const result = await provisionRemote(context(host.connect), details, {
      image: { kind: "registry", ref: "registry.example/sump:9" },
    });
    expect(result).toMatchObject({ ok: false, step: "get the Sump's image" });
    expect(String(result.ok === false && result.message)).toContain("registry.example/sump:9");
  });

  it("reads an SSH key file in the main process, refusing what cannot be a key", () => {
    const key = path.join(dir, "id_ed25519");
    writeFileSync(key, "-----BEGIN OPENSSH PRIVATE KEY-----\n...\n");
    expect(readKeyFile(key)).toContain("BEGIN OPENSSH");
    const big = path.join(dir, "big");
    writeFileSync(big, Buffer.alloc(70 * 1024));
    expect(() => readKeyFile(big)).toThrow(/too large/);
    expect(() => readKeyFile(path.join(dir, "gone"))).toThrow(/no file/);
  });
});
