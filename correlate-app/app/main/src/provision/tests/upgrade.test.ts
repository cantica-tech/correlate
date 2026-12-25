/**
 * Upgrade… on a Sump of a project (FR-000391-sJpO9KMY, TEST-000392): the
 * version each Sump answers against the app's, and the upgrade over SSH on
 * a scripted host: the image first, only the compose file's image changed,
 * and a Sump that does not come up put back as it was.
 */
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Catalog } from "../../catalog/catalog.js";
import { Lifecycle } from "../../catalog/lifecycle.js";
import { SessionTokens } from "../../sump/tokens.js";
import { Vault } from "../../vault/vault.js";
import { composeFile } from "../local.js";
import type { PendingSump, RemoteContext } from "../remote.js";
import type { RemoteShell } from "../ssh.js";
import { composeImage, SumpVersions, upgradeRemote, upgradeState, withImage } from "../upgrade.js";

const quiet = { info: () => {}, warn: () => {} };
const OLD = "ghcr.io/cantica-tech/correlate-sump:0.0.9";
const NEW = "ghcr.io/cantica-tech/correlate-sump:0.1.0";
const FILE = "~/.correlate-sump/docker-compose.yml";

let dir: string;
let catalog: Catalog;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "upgrade-test-"));
  catalog = Catalog.open(path.join(dir, "catalog.db"));
});
afterEach(() => {
  catalog.close();
  rmSync(dir, { recursive: true, force: true });
});

/** What the scripted host does: whether it gets the image, and whether the new Sump is healthy. */
interface HostScript {
  pulls?: boolean;
  healthy?: boolean;
  /** Streaming the image from this computer fails with this reason. */
  streamFails?: string;
}

/** A host with one shared Sump on 8765, its files in memory, every command kept. */
function scriptedHost(script: HostScript = {}) {
  const files = new Map<string, string>([[FILE, composeFile(OLD, 8765, 999, 5140)]]);
  const commands: string[] = [];
  let running = OLD;
  const shell: RemoteShell = {
    hostKey: "SHA256:host",
    exec: async (command, options) => {
      commands.push(command);
      const ok = (stdout = "") => ({ code: 0, stdout, stderr: "", timedOut: false });
      const fail = (stderr: string) => ({ code: 1, stdout: "", stderr, timedOut: false });
      if (command.startsWith("for d in")) return ok();
      // The Sump's container: one ID per image it ran.
      if (command.endsWith(" ps -aq"))
        return ok(running === NEW ? "bbbbbbbbbbbb2222\n" : "aaaaaaaaaaaa1111\n");
      if (command.startsWith("cat > ")) {
        files.set(command.slice(6), String(options?.input ?? ""));
        return ok();
      }
      if (command.startsWith("cat ")) {
        const text = files.get(command.slice(4));
        return text === undefined ? fail("No such file") : ok(text);
      }
      if (command.startsWith("docker image inspect"))
        return script.pulls === false ? fail("pull access denied") : ok();
      if (command.startsWith("cp ")) {
        const [, from, to] = command.split(" ");
        files.set(to as string, files.get(from as string) ?? "");
        return ok();
      }
      if (command.startsWith("mv -f ")) {
        const [, , from, to] = command.split(" ");
        files.set(to as string, files.get(from as string) ?? "");
        files.delete(from as string);
        running = composeImage(files.get(to as string) ?? "") ?? "";
        return ok();
      }
      if (command.includes("up -d --force-recreate")) {
        running = composeImage(files.get(FILE) ?? "") ?? "";
        return ok();
      }
      if (command.includes("python -c"))
        return script.healthy === false && running === NEW
          ? fail("no such service")
          : ok(`True ${running === NEW ? "0.1.0" : "0.0.9"}\n`);
      if (command.startsWith("rm -f ")) {
        files.delete(command.slice(6));
        return ok();
      }
      return ok();
    },
    probePort: async () => "open" as const,
    close: () => {},
  };
  return { shell, files, commands, running: () => running };
}

/** Each context's own vault folder. */
let vaults = 0;
function context(shell: RemoteShell, script: HostScript = {}): RemoteContext {
  const vault = new Vault(path.join(dir, `vault-${++vaults}`), undefined, {
    scrypt: { N: 2 ** 10, r: 8, p: 1 },
    logger: quiet,
  });
  vault.create("a passphrase", "a passphrase");
  vault.put(
    "identity",
    generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" }) as string,
  );
  return {
    run: async () => ({ code: 0, stdout: "", stderr: "", timedOut: false }),
    lifecycle: new Lifecycle(catalog, undefined, { info: () => {} }),
    tokens: new SessionTokens(),
    vault,
    env: {},
    appVersion: "0.1.0",
    catalog,
    connect: async () => shell,
    pending: new Map<string, PendingSump>(),
    healthTimeoutMs: 50,
    pollMs: 5,
    logger: quiet,
    streamImage: async () => {
      if (script.streamFails) throw new Error(script.streamFails);
    },
  };
}

const remoteSump = () =>
  catalog.recordConnect({
    kind: "remote",
    sumpPort: 8765,
    sshTarget: "ops@box",
    sshKeyId: "identity",
    hostKey: "SHA256:host",
  });

describe("TEST-000392-sJpO9KMY: a Sump's version against the app's", () => {
  it("keeps the version /health answers, and marks another than the app's", () => {
    const versions = new SumpVersions();
    versions.seen("s1", { status: "ok", version: "0.0.9" });
    versions.seen("s2", { status: "ok" });
    expect(versions.get("s1")).toBe("0.0.9");
    expect(versions.get("s2")).toBeUndefined();
    expect(upgradeState({ kind: "remote" }, "0.0.9", "0.1.0")).toEqual({
      version: "0.0.9",
      needsUpgrade: true,
    });
    expect(upgradeState({ kind: "remote" }, "0.1.0", "0.1.0")?.needsUpgrade).toBe(false);
    expect(upgradeState({ kind: "remote" }, undefined, "0.1.0")).toEqual({
      version: null,
      needsUpgrade: false,
    });
    expect(upgradeState({ kind: "local" }, "0.0.9", "0.1.0")?.cannotUpgrade).toMatch(/over SSH/);
    expect(upgradeState({ kind: "child" }, "0.0.9", "0.1.0")).toBeUndefined();
    versions.forget("s1");
    expect(versions.get("s1")).toBeUndefined();
  });

  it("changes only the compose file's image line", () => {
    const before = composeFile(OLD, 8765, 999, 5140);
    expect(composeImage(before)).toBe(OLD);
    const after = withImage(before, NEW);
    expect(composeImage(after)).toBe(NEW);
    expect(after.replace(NEW, OLD)).toBe(before);
    expect(() => withImage("services: {}\n", NEW)).toThrow(/no image line/);
  });
});

describe("TEST-000392-sJpO9KMY: Upgrade… over SSH", () => {
  it("gets the image first, recreates the Sump with it, its ports, group and volume kept", async () => {
    const h = scriptedHost();
    const s = remoteSump();
    const r = await upgradeRemote(context(h.shell), s.id);
    expect(r).toEqual({ ok: true, id: s.id, version: "0.1.0" });
    const compose = h.files.get(FILE) ?? "";
    expect(composeImage(compose)).toBe(NEW);
    expect(compose).toContain('"127.0.0.1:8765:8765"');
    expect(compose).toContain('- "999"');
    expect(compose).toContain("sump-data:/var/lib/correlate-sump");
    expect(h.files.has(`${FILE}.previous`)).toBe(false);
    const order = (needle: string) => h.commands.findIndex((c) => c.includes(needle));
    expect(order("docker image inspect")).toBeLessThan(order("cat > "));
    expect(order("cat > ")).toBeLessThan(order("up -d --force-recreate"));
    // The replaced container's host reader removed, not the new one's.
    const rm = h.commands.find((c) => c.startsWith("docker rm -f"));
    expect(rm).toContain("correlate-sump-host-aaaaaaaaaaaa");
    expect(rm).not.toContain("bbbbbbbbbbbb");
    // Never its data: no down, no -v, no volume removed.
    expect(h.commands.some((c) => / down\b|volume rm| -v\b/.test(c))).toBe(false);
  });

  it("streams the image from here when the host cannot pull it; a failed copy changes nothing", async () => {
    const h = scriptedHost({ pulls: false });
    const s = remoteSump();
    expect((await upgradeRemote(context(h.shell), s.id)).ok).toBe(true);
    const failing = scriptedHost({ pulls: false });
    const r = await upgradeRemote(
      context(failing.shell, { streamFails: "this computer has no such image" }),
      s.id,
    );
    expect(r).toMatchObject({
      ok: false,
      step: "get the app's image on the host",
      message: "this computer has no such image",
    });
    expect(composeImage(failing.files.get(FILE) ?? "")).toBe(OLD);
    expect(failing.commands.some((c) => c.includes("up -d"))).toBe(false);
  });

  it("puts the Sump back as it was when the new one does not answer healthy", async () => {
    const h = scriptedHost({ healthy: false });
    const s = remoteSump();
    const r = await upgradeRemote(context(h.shell), s.id);
    expect(r).toMatchObject({ ok: false, step: "wait for the Sump" });
    expect(!r.ok && r.message).toMatch(/no healthy answer on the host; it was put back as it was/);
    expect(composeImage(h.files.get(FILE) ?? "")).toBe(OLD);
    expect(h.running()).toBe(OLD);
    // The failed container's reader removed; the Sump's own, running again, kept.
    const rm = h.commands.find((c) => c.startsWith("docker rm -f"));
    expect(rm).toContain("correlate-sump-host-bbbbbbbbbbbb");
    expect(rm).not.toContain("aaaaaaaaaaaa");
  });

  it("refuses a Sump that is not a remote one installed here", async () => {
    const h = scriptedHost();
    const local = catalog.recordConnect({ kind: "local", sumpPort: 8765 });
    expect(await upgradeRemote(context(h.shell), local.id)).toMatchObject({
      ok: false,
      step: "check",
    });
    expect(h.commands).toEqual([]);
  });
});

describe("FEAT-000102-sJpO9KMY: an upgrade announced, never a downgrade", () => {
  it("announces the upgrade to the Sump once the image is there, before it stops", async () => {
    const h = scriptedHost();
    const s = remoteSump();
    const calls: { method: string; path: string; body?: unknown; at: number }[] = [];
    const paused: unknown[] = [];
    const ctx = {
      ...context(h.shell),
      env: { CORRELATE_USER: "alice" },
      sumpCall: async (m: { method: string; path: string; body?: unknown }) => {
        calls.push({ ...m, at: h.commands.length });
        return { ok: true as const, value: { ok: true } };
      },
    };
    const r = await upgradeRemote(ctx, s.id, { paused: (n) => paused.push(n), noticeWaitMs: 0 });
    expect(r.ok).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ method: "POST", path: "/upgrade/notice" });
    expect(calls[0]?.body).toEqual({ to: "0.1.0", by: "alice" });
    // After the image is on the host, before the compose file changes.
    const image = h.commands.findIndex((c) => c.startsWith("docker image inspect"));
    const write = h.commands.findIndex((c) => c.startsWith("cat > "));
    expect(calls[0]?.at).toBeGreaterThan(image);
    expect(calls[0]?.at).toBeLessThanOrEqual(write);
    // This app's views paused, then going on.
    expect(paused).toHaveLength(2);
    expect(paused[0]).toMatchObject({ to: "0.1.0" });
    expect(paused[1]).toBeNull();
  });

  it("withdraws the notice when the upgrade fails, and upgrades a Sump without the route all the same", async () => {
    const failing = scriptedHost({ healthy: false });
    const s = remoteSump();
    const methods: string[] = [];
    const ctx = {
      ...context(failing.shell),
      sumpCall: async (m: { method: string }) => {
        methods.push(m.method);
        return { ok: false as const, error: { kind: "http" as const, message: "404 Not Found" } };
      },
    };
    expect((await upgradeRemote(ctx as never, s.id)).ok).toBe(false);
    expect(methods).toEqual(["POST", "DELETE"]);
    const old = scriptedHost();
    expect(
      (await upgradeRemote({ ...ctx, connect: async () => old.shell } as never, s.id)).ok,
    ).toBe(true);
  });

  it("does not offer Upgrade… to a Sump newer than the app", () => {
    const state = upgradeState({ kind: "remote" }, "0.2.0", "0.1.0");
    expect(state?.needsUpgrade).toBe(false);
    expect(state?.cannotUpgrade).toMatch(/newer than this app \(0\.1\.0\): update the app/);
    expect(upgradeState({ kind: "remote" }, "0.0.9", "0.1.0")?.cannotUpgrade).toBeUndefined();
  });
});

describe("TEST-000407-sJpO9KMY: Upgrade… from a local image file", () => {
  /** A context whose host loads `holds` from any image file, each file loaded kept. */
  const loading = (shell: RemoteShell, holds: string) => {
    const loaded: string[] = [];
    const ctx: RemoteContext = {
      ...context(shell),
      loadImage: async (_shell, file) => {
        loaded.push(file);
        return holds;
      },
    };
    return { ctx, loaded };
  };
  const imageFile = () => {
    const file = path.join(dir, "correlate-sump-0.1.0-linux-amd64.tar.gz");
    writeFileSync(file, "not really an image");
    return file;
  };

  it("loads the file on the host first, then upgrades with the app's image it held, no pull", async () => {
    const h = scriptedHost({ pulls: false });
    const s = remoteSump();
    const file = imageFile();
    const { ctx, loaded } = loading(h.shell, NEW);
    // The host can't pull, and nothing is streamed from here.
    ctx.streamImage = async () => {
      throw new Error("streamed although the file held the image");
    };
    // Once loaded, the host has it.
    const exec = h.shell.exec;
    h.shell.exec = async (command, options) =>
      command.startsWith("docker image inspect") && loaded.length > 0
        ? { code: 0, stdout: "", stderr: "", timedOut: false }
        : exec(command, options);
    const r = await upgradeRemote(ctx, s.id, { imageFile: file, noticeWaitMs: 0 });
    expect(r).toEqual({ ok: true, id: s.id, version: "0.1.0" });
    expect(loaded).toEqual([file]);
    expect(composeImage(h.files.get(FILE) ?? "")).toBe(NEW);
    expect(h.commands.some((c) => c.includes("docker pull"))).toBe(false);
  });

  it("changes nothing when the file holds another image than the app's", async () => {
    const h = scriptedHost();
    const s = remoteSump();
    const paused: unknown[] = [];
    const { ctx } = loading(h.shell, "ghcr.io/cantica-tech/correlate-sump:0.0.8");
    const r = await upgradeRemote(ctx, s.id, {
      imageFile: imageFile(),
      paused: (n) => paused.push(n),
    });
    expect(r).toMatchObject({ ok: false, step: "load the image file on the host" });
    expect(!r.ok && r.message).toMatch(
      /holds ghcr\.io\/cantica-tech\/correlate-sump:0\.0\.8, not this app's image ghcr\.io\/cantica-tech\/correlate-sump:0\.1\.0; choose the file of version 0\.1\.0/,
    );
    expect(composeImage(h.files.get(FILE) ?? "")).toBe(OLD);
    expect(h.commands.some((c) => c.startsWith("cat > ") || c.includes("up -d"))).toBe(false);
    // Never announced: nobody's views paused.
    expect(paused.filter(Boolean)).toEqual([]);
    expect(h.commands.some((c) => c.includes("/upgrade/notice"))).toBe(false);
  });

  it("says why a file cannot be loaded, and refuses a missing or wrongly named file before connecting", async () => {
    const h = scriptedHost();
    const s = remoteSump();
    const failing: RemoteContext = {
      ...context(h.shell),
      loadImage: async () => {
        throw new Error("the file holds no named image");
      },
    };
    expect(await upgradeRemote(failing, s.id, { imageFile: imageFile() })).toMatchObject({
      ok: false,
      step: "load the image file on the host",
      message: "the file holds no named image",
    });
    expect(composeImage(h.files.get(FILE) ?? "")).toBe(OLD);

    const untouched = scriptedHost();
    let connected = false;
    const ctx: RemoteContext = {
      ...context(untouched.shell),
      connect: async () => {
        connected = true;
        return untouched.shell;
      },
    };
    expect(
      await upgradeRemote(ctx, s.id, { imageFile: path.join(dir, "missing.tar") }),
    ).toMatchObject({ ok: false, step: "check", message: expect.stringMatching(/no file/) });
    const zip = path.join(dir, "image.zip");
    writeFileSync(zip, "");
    expect(await upgradeRemote(ctx, s.id, { imageFile: zip })).toMatchObject({
      ok: false,
      step: "check",
      message: expect.stringMatching(/\.tar or \.tar\.gz/),
    });
    expect(connected).toBe(false);
  });
});
