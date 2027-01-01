/**
 * An encrypted project file between two people, on a real Sump and a real SSH
 * host (REQ-000149, ADR-000013), run with `SUMP_SMOKE=1` (`task app:smoke`,
 * needs Docker).
 *
 * The Sump is provisioned with the app's own code in a compose project of
 * this test's own, and reached through an sshd container with the Docker
 * socket (`sshd-host/Dockerfile`) that stands in for its host: the Sump's
 * port on that container's loopback, its compose file in the home folder.
 * The container's SSH port is published, as Docker Desktop's host network is
 * not the computer's. Then:
 *
 * - its first user exports the project: a key made for the file is in the
 *   host's `authorized_keys`, and nothing of it in the file's plain bytes;
 * - someone with another vault and identity, whom the host does not know,
 *   imports it with the file's key and connects with the key it came with,
 *   the host key pinned; they are then a user of the Sump and have its event;
 * - the first user lists the key and revokes it, and it no longer logs in.
 *
 * Everything this test made is removed at the end, whatever failed.
 */
import { randomBytes } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { Catalog } from "../../main/src/catalog/catalog.js";
import { Lifecycle } from "../../main/src/catalog/lifecycle.js";
import { identityPublicKey } from "../../main/src/identity/identity.js";
import { privateKeyFrom } from "../../main/src/identity/sshkey.js";
import { provisionLocal } from "../../main/src/provision/local.js";
import { reconnectRemote } from "../../main/src/provision/reconnect.js";
import type { RemoteContext } from "../../main/src/provision/remote.js";
import { runCommand } from "../../main/src/provision/runner.js";
import { connectSsh } from "../../main/src/provision/ssh.js";
import { exportSealed, surveySumps } from "../../main/src/sealed/export.js";
import { listExportKeys, removeExportKey } from "../../main/src/sealed/hostkeys.js";
import { ImportedSumps, importSealed } from "../../main/src/sealed/imported.js";
import { applySetup } from "../../main/src/sealed/sources.js";
import { planExport } from "../../main/src/store/archive.js";
import { ProjectStore } from "../../main/src/store/store.js";
import { Forwards } from "../../main/src/sump/forward.js";
import { handleSumpRequest, type SumpReply } from "../../main/src/sump/ipc.js";
import { SessionTokens } from "../../main/src/sump/tokens.js";
import { Vault } from "../../main/src/vault/vault.js";

const TAG = randomBytes(6).toString("hex");
/** As a private Sump's install is named, in this test's own project. */
const PROJECT = `correlate-sump-${TAG}`;
const PORT = 8794;
const FLUENT_PORT = 5186;
const IMAGE = "correlate-sump:sealed-smoke";
const SOURCE_IMAGE = process.env.SUMP_SMOKE_IMAGE || "correlate-sump:dev";
const SSHD = `correlate-sealed-smoke-sshd-${TAG}`;
const SSHD_IMAGE = "correlate-sealed-smoke-sshd:local";
const SSHD_PORT = 22226;
const SSHD_CONTEXT = path.join(path.dirname(fileURLToPath(import.meta.url)), "sshd-host");

const dir = mkdtempSync(path.join(tmpdir(), "sealed-smoke-"));
const localDir = path.join(dir, "sumps", "local");
const compose = path.join(localDir, "docker-compose.yml");
const quiet = { info: () => {}, warn: () => {} };
const people: Person[] = [];

const docker = (args: string[], input?: string) =>
  runCommand("docker", args, { timeoutMs: 300_000, input });
async function must(args: string[], input?: string): Promise<string> {
  const r = await docker(args, input);
  if (r.code !== 0) throw new Error(`docker ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
}

/** One person's app: a vault and identity, catalog, forwards and store of their own. */
class Person {
  readonly dir: string;
  readonly vault: Vault;
  readonly catalog: Catalog;
  readonly store: ProjectStore;
  readonly ctx: RemoteContext;
  readonly tokens = new SessionTokens();
  readonly lifecycle = new Lifecycle(undefined, undefined, { info: () => {} });
  readonly forwards = new Forwards({ lifecycle: this.lifecycle, logger: quiet });

  constructor(readonly user: string) {
    this.dir = path.join(dir, user);
    mkdirSync(path.join(this.dir, "store"), { recursive: true });
    this.vault = new Vault(path.join(this.dir, "vault"), undefined, {
      scrypt: { N: 2 ** 10, r: 8, p: 1 },
      logger: quiet,
    });
    this.vault.create("a passphrase", "a passphrase");
    this.catalog = Catalog.open(path.join(this.dir, "catalog.json"));
    this.store = new ProjectStore({ dir: path.join(this.dir, "store") });
    this.store.open();
    this.ctx = {
      run: runCommand,
      lifecycle: this.lifecycle,
      tokens: this.tokens,
      vault: this.vault,
      catalog: this.catalog,
      forwards: this.forwards,
      env: { CORRELATE_USER: user, CORRELATE_SUMP_IMAGE: IMAGE },
      appVersion: "0.1.0",
      localDir,
      localProject: PROJECT,
      pending: new Map(),
      logger: quiet,
      sumpCall: (message) =>
        handleSumpRequest(
          message,
          (name) => ({
            name,
            baseUrl: this.forwards.urlOf(name) as string,
            token: this.tokens.get(name),
          }),
          this.tokens,
        ),
    };
    people.push(this);
  }

  /** What Sump `sump` answers, or fail with what it said. */
  async call<T>(sump: string, method: "GET" | "POST", at: string, body?: unknown): Promise<T> {
    const reply = (await this.ctx.sumpCall?.({ sump, method, path: at, body })) as SumpReply;
    expect(reply.ok, JSON.stringify(reply)).toBe(true);
    return (reply as { value: T }).value;
  }
}

afterAll(async () => {
  for (const p of people) p.forwards.stopAll();
  const readers = (
    await docker([
      "ps",
      "-a",
      "--filter",
      "name=^correlate-sump-host-",
      "--filter",
      `ancestor=${IMAGE}`,
      "--format",
      "{{.Names}}\t{{.Image}}",
    ])
  ).stdout
    .split("\n")
    .map((line) => line.trim().split("\t"))
    .flatMap(([name, image]) => (name && image === IMAGE ? [name] : []));
  for (const args of [
    ["rm", "-f", SSHD],
    ["image", "rm", "-f", SSHD_IMAGE],
    ["compose", "-f", compose, "-p", PROJECT, "down", "-v"],
    ...(readers.length > 0 ? [["rm", "-f", ...readers]] : []),
    // Only this test's tag: the image it names stays.
    ["image", "rm", IMAGE],
  ]) {
    const r = await docker(args);
    if (r.code !== 0) console.warn(`encrypted project smoke cleanup: ${r.stderr}`);
  }
  rmSync(dir, { recursive: true, force: true });
}, 300_000);

describe.skipIf(process.env.SUMP_SMOKE !== "1")("an encrypted project file on a real host", () => {
  it("TEST-000459, TEST-000461, TEST-000462-sJpO9KMY: gives someone else its Sump, until the key is revoked", {
    timeout: 600_000,
  }, async () => {
    const ann = new Person("ann");
    const bob = new Person("bob");
    await must(["tag", SOURCE_IMAGE, IMAGE]);
    const provisioned = await provisionLocal(ann.ctx, { sumpPort: PORT, fluentPort: FLUENT_PORT });
    expect(provisioned, JSON.stringify(provisioned)).toMatchObject({ ok: true });
    await must(["build", "-q", "-t", SSHD_IMAGE, SSHD_CONTEXT]);
    await must([
      "run",
      "-d",
      "--name",
      SSHD,
      "--network",
      `${PROJECT}_default`,
      "-p",
      `127.0.0.1:${SSHD_PORT}:2222`,
      "-v",
      "/var/run/docker.sock:/var/run/docker.sock",
      SSHD_IMAGE,
    ]);
    // The Sump's port on that host's own loopback, as on a host it runs on.
    await must([
      "exec",
      "-d",
      SSHD,
      "nc",
      ...["-lk", "-s", "127.0.0.1", "-p", String(PORT), "-e", "nc", "sump", "8765"],
    ]);
    // The install as it stands on a host; Ann's identity opens it, without a
    // last newline, as an edited file may be.
    const staged = path.join(dir, "host", `.${PROJECT}`);
    mkdirSync(staged, { recursive: true });
    copyFileSync(compose, path.join(staged, "docker-compose.yml"));
    await must(["cp", staged, `${SSHD}:/root/`]);
    await must(
      ["exec", "-i", SSHD, "sh", "-c", "cat > /root/.ssh/authorized_keys"],
      identityPublicKey(ann.vault).trim(),
    );
    const at = { sshTarget: "root@127.0.0.1", sshPort: SSHD_PORT, sumpPort: PORT };
    const hers = await reconnectRemote(ann.ctx, at);
    expect(hers, JSON.stringify(hers)).toMatchObject({ ok: true });
    const annSump = (hers as { id: string }).id;
    const { streams } = await ann.call<{ streams: { id: string; kind: string }[] }>(
      annSump,
      "GET",
      "/streams",
    );
    const self = streams.find((s) => s.kind === "self")?.id as string;
    await ann.call(annSump, "POST", "/events", {
      name: "alerts",
      stream: self,
      containers: [SSHD],
      host: false,
      conditions: [{ type: "log", pattern: "ALERT" }],
      match: "any",
      action: { kind: "none", minutes: 0, keep_days: 0 },
    });

    // Ann exports.
    const project = ann.store.create("Payments");
    ann.store.addSump(project.id, {
      id: annSump,
      label: "box",
      state: "active",
      streams: [],
      events: [],
    });
    const entry = ann.catalog.get(annSump);
    if (!entry) throw new Error("the Sump is not in Ann's catalog");
    const deps = {
      hosts: ann.ctx,
      entry: (id: string) => ann.catalog.get(id),
      call: ann.ctx.sumpCall as NonNullable<RemoteContext["sumpCall"]>,
      describe: () => ({ target: at.sshTarget, sshPort: at.sshPort, sumpPort: at.sumpPort }),
      appVersion: "0.1.0",
    };
    const plan = { ...planExport(ann.store, project.id), files: [], metrics: [], missing: [] };
    const surveyed = await surveySumps(deps, plan.project.sumps);
    expect(surveyed[0]?.unreached, JSON.stringify(surveyed)).toBeUndefined();
    expect(surveyed[0]?.unread).toBeUndefined();
    const file = path.join(dir, "Payments.correlate-project");
    const { key } = await exportSealed(deps, plan, surveyed, file);
    expect(readFileSync(file).includes("PRIVATE KEY")).toBe(false);
    const accepted = await must(["exec", SSHD, "cat", "/root/.ssh/authorized_keys"]);
    expect(accepted.trim().split("\n")).toHaveLength(2);

    // Bob, whom the host does not know, imports and connects.
    const refused = await reconnectRemote(bob.ctx, at);
    expect(refused).toMatchObject({ ok: false, step: "connect over SSH" });
    const waiting = new ImportedSumps(path.join(bob.dir, "store"), bob.vault);
    const imported = await importSealed(bob.store, waiting, file, key);
    expect(imported, JSON.stringify(imported)).toMatchObject({ ok: true });
    const theirs = imported.ok ? bob.store.get(imported.project.id)?.sumps[0] : undefined;
    const came = waiting.get(theirs?.id as string);
    const keyPem = waiting.key(theirs?.id as string) as string;
    expect(came.hostKey).toBe(entry.hostKey);
    const his = await reconnectRemote(
      bob.ctx,
      { ...at, hostKey: came.hostKey as string },
      { keyPem },
    );
    expect(his, JSON.stringify(his)).toMatchObject({ ok: true });
    const bobSump = (his as { id: string }).id;
    const call = bob.ctx.sumpCall as NonNullable<RemoteContext["sumpCall"]>;
    if (!came.setup) throw new Error("the file holds no setup");
    const done = await applySetup(call, bobSump, came.setup);
    expect(done.failed).toEqual([]);
    const { events } = await bob.call<{ events: { name: string }[] }>(bobSump, "GET", "/events");
    expect(events.map((e) => e.name)).toContain("alerts");

    // Ann revokes: the key no longer logs in, hers still does.
    const [made, ...others] = await listExportKeys(ann.ctx, entry);
    expect(made).toMatchObject({ project: "Payments", own: false });
    expect(others).toEqual([]);
    await removeExportKey(ann.ctx, entry, made?.id as string);
    expect(await listExportKeys(ann.ctx, entry)).toEqual([]);
    await expect(
      connectSsh({
        host: "127.0.0.1",
        port: SSHD_PORT,
        username: "root",
        key: privateKeyFrom(keyPem),
      }).then((shell) => shell.close()),
    ).rejects.toThrow();
  });
});
