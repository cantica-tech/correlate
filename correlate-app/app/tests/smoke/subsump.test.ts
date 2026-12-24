/**
 * A real sub-Sump on a real Docker host (hierarchical-sumps design, phases 1 to 3;
 * section 10 "Real hosts"; acceptance scenarios 1, 3, 8 and 12), run with
 * `SUMP_SMOKE=1` (`task app:smoke`, needs Docker).
 *
 * Three real things, all of this test's own:
 *
 * - a parent Sump, provisioned with the app's own code (`provisionLocal`) in
 *   its own compose project, port and image tag, owned by this test's
 *   throwaway identity;
 * - a "tracked host": an sshd container (`sshd-host/Dockerfile`) on the
 *   host's network with the host's Docker socket, so its 127.0.0.1 is the
 *   Docker host's loopback, where a child publishes its ports;
 * - the child the parent creates there over SSH, through its API.
 *
 * Then, on the host and through the APIs: a creation that fails once the
 * child has started (an owner key that is no key) leaves nothing on the host
 * and the stream with the parent (scenario 2, br-FED-000001); the child runs
 * in its parent's own compose project with every port on 127.0.0.1 only (scenarios 1 and 12); it
 * knows its parent and refuses to make a child of its own (scenario 8); the
 * parent copies the records sent to the child's log input into its own store,
 * once each even when its Sump process is killed and starts again, and none
 * from before the child existed (phase 2; br-FED-000002, br-FED-000007,
 * br-FED-000010); the child's stream trimmed while the parent is paused, a
 * trim of what it copied is no gap and one past it is a gap, the trimmed
 * records never copied (br-FED-000007), the child meanwhile collecting on its
 * own and answering its owner directly (br-FED-000003); logged in with the
 * parent's key, the parent may read and pause "self" but nothing else, sets
 * what the child follows through the parent, updates it with its data kept,
 * and detaches it, the child running on without its parent's user (phase 3;
 * br-FED-000009 to br-FED-000011); and, made again, the app's own Delete Log
 * Sump… on the parent (br-FED-000009): with the host's SSH stopped, the
 * child's uninstall fails and the parent stays; with it back, the child is
 * uninstalled through the parent, its containers, volume and folder removed
 * while the parent, an ordinary Sump on the same Docker host, still runs
 * with its data (scenario 3), and only then the parent. Before that delete,
 * the app's catalog audit finds the second child existing through its
 * parent, then, its container stopped, absent: the parent reports its port
 * refused through the host's SSH (br-SUMP-000005, TEST-000355).
 *
 * Everything this test made is removed at the end, whatever failed, and only
 * that: things named by this test, and the child's project, named after this
 * parent's own key.
 */
import { createHash, createPrivateKey, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { auditSumps, type ChildReply } from "../../main/src/catalog/audit.js";
import { Catalog } from "../../main/src/catalog/catalog.js";
import { Lifecycle } from "../../main/src/catalog/lifecycle.js";
import { ensureIdentity, identityPublicKey } from "../../main/src/identity/identity.js";
import { provisionLocal } from "../../main/src/provision/local.js";
import { uninstallFailure, uninstallSump } from "../../main/src/provision/manage.js";
import type { PendingSump, RemoteContext } from "../../main/src/provision/remote.js";
import { runCommand } from "../../main/src/provision/runner.js";
import { ProjectStore } from "../../main/src/store/store.js";
import { deleteSump, type UninstallDeps } from "../../main/src/store/uninstall.js";
import { Workspace } from "../../main/src/store/workspace.js";
import { request } from "../../main/src/sump/client.js";
import { type Sump, SumpHttpError } from "../../main/src/sump/errors.js";
import { handleSumpRequest } from "../../main/src/sump/ipc.js";
import { login } from "../../main/src/sump/login.js";
import { SessionTokens } from "../../main/src/sump/tokens.js";
import { Vault } from "../../main/src/vault/vault.js";

/** The parent's compose project, port, log-input port and image tag: this test's own. */
const PARENT_PROJECT = "correlate-sump-smoke-parent";
const PARENT_PORT = 8797;
const PARENT_FLUENT_PORT = 5183;
const IMAGE = "correlate-sump:subsump-smoke";
/** The image tagged as `IMAGE`: `task server:up`'s, unless `SUMP_SMOKE_IMAGE` names another. */
const SOURCE_IMAGE = process.env.SUMP_SMOKE_IMAGE || "correlate-sump:dev";
/** The tracked host's container and image, and its SSH port on the host. */
const SSHD = "correlate-subsump-smoke-sshd";
const SSHD_IMAGE = "correlate-subsump-smoke-sshd:local";
const SSHD_PORT = Number(process.env.SUBSUMP_SMOKE_SSH_PORT || 22225);
const SSHD_CONTEXT = path.join(path.dirname(fileURLToPath(import.meta.url)), "sshd-host");
/** The test identity's user name on the parent and on the child. */
const USER = "smoke";
/** The compose label naming a container's, volume's or network's project. */
const PROJECT_LABEL = "com.docker.compose.project";

const dir = mkdtempSync(path.join(tmpdir(), "subsump-smoke-"));
const localDir = path.join(dir, "sumps", "local");
const compose = path.join(localDir, "docker-compose.yml");
/** The child's compose project, once the parent's key names it. */
let childProject: string | undefined;

/** Run `docker` with a generous limit. */
const docker = (args: string[], input?: string) =>
  runCommand("docker", args, { timeoutMs: 300_000, input });

/** Run `docker`, or fail saying `step` and what Docker said. */
async function must(step: string, args: string[], input?: string): Promise<string> {
  const result = await docker(args, input);
  if (result.code !== 0) {
    throw new Error(`${step}: docker ${args.join(" ")} failed (${result.code}): ${result.stderr}`);
  }
  return result.stdout;
}

/** Run a shell command in the tracked host's container. */
const onHost = (script: string) => docker(["exec", SSHD, "sh", "-c", script]);

/**
 * The 12-character id a parent gets from its key (`promote.parent_id`): the
 * first 12 hex characters of the SHA-256 of its OpenSSH key's blob.
 */
function parentId(publicKey: string): string {
  const blob = Buffer.from(publicKey.trim().split(/\s+/)[1] ?? "", "base64");
  return createHash("sha256").update(blob).digest("hex").slice(0, 12);
}

/** The IDs Docker lists for `kind` (`ps -a`, `volume ls`, `network ls`) in compose project `project`. */
async function inProject(kind: "container" | "volume" | "network", project: string) {
  const list = kind === "container" ? ["ps", "-a", "-q"] : [kind, "ls", "-q"];
  const result = await docker([...list, "--filter", `label=${PROJECT_LABEL}=${project}`]);
  return result.stdout.split("\n").filter((line) => line.trim() !== "");
}

/** Remove what Docker holds of compose project `project`: containers, then volumes and networks. */
async function removeProject(project: string): Promise<void> {
  const containers = await inProject("container", project);
  if (containers.length > 0) await docker(["rm", "-f", "-v", ...containers]);
  const volumes = await inProject("volume", project);
  if (volumes.length > 0) await docker(["volume", "rm", "-f", ...volumes]);
  const networks = await inProject("network", project);
  if (networks.length > 0) await docker(["network", "rm", ...networks]);
}

/**
 * The host readers this test's Sumps started (BUG-000100-sJpO9KMY): each
 * Sump's "self" reads host telemetry in a `correlate-sump-host-…` container,
 * which `compose down` does not remove. The parent and every child it made,
 * recreated ones included, run this test's own image tag, and so do their
 * readers: those are this test's, and only those.
 */
async function hostReaders(): Promise<string[]> {
  const named = await docker([
    "ps",
    "-a",
    "--filter",
    "name=^correlate-sump-host-",
    "--format",
    "{{.Names}}\t{{.Image}}",
  ]);
  return named.stdout
    .split("\n")
    .map((line) => line.trim().split("\t"))
    .filter(([name, image]) => name && image === IMAGE)
    .map(([name]) => name as string);
}

afterAll(async () => {
  // Each step on its own: one failing never keeps the others from running.
  const steps: (() => Promise<unknown>)[] = [
    async () => childProject && removeProject(childProject),
    () => docker(["rm", "-f", SSHD]),
    () => docker(["image", "rm", "-f", SSHD_IMAGE]),
    async () =>
      existsSync(compose) && docker(["compose", "-f", compose, "-p", PARENT_PROJECT, "down", "-v"]),
    () => removeProject(PARENT_PROJECT),
    async () => {
      const readers = await hostReaders();
      if (readers.length > 0) await docker(["rm", "-f", ...readers]);
    },
    // Only this test's tag: the image it names stays.
    () => docker(["image", "rm", IMAGE]),
  ];
  for (const step of steps) {
    try {
      await step();
    } catch (error) {
      console.warn(`sub-Sump smoke cleanup: ${(error as Error).message}`);
    }
  }
  rmSync(dir, { recursive: true, force: true });
}, 600_000);

/** A call to a Sump whose failure says the Sump's own detail, objects too. */
async function call<T>(
  sump: Sump,
  method: "GET" | "POST" | "PUT" | "DELETE",
  apiPath: string,
  options: { body?: unknown; query?: Record<string, string>; timeoutMs?: number } = {},
): Promise<T> {
  try {
    return await request<T>(sump, method, apiPath, options);
  } catch (error) {
    if (error instanceof SumpHttpError) {
      throw new Error(
        `${method} ${apiPath} on ${sump.name} answered ${error.status}: ${JSON.stringify(error.detail)}`,
      );
    }
    throw error;
  }
}

/** Ask `probe` every 2 s until it answers something, for up to `limitMs`; fail saying `what`. */
async function until<T>(
  what: string,
  limitMs: number,
  probe: () => Promise<T | undefined>,
): Promise<T> {
  const deadline = Date.now() + limitMs;
  let last = "";
  for (;;) {
    try {
      const found = await probe();
      if (found !== undefined) return found;
    } catch (error) {
      last = (error as Error).message;
    }
    if (Date.now() > deadline) throw new Error(`${what}: not within ${limitMs / 1000} s ${last}`);
    await new Promise((resolve) => setTimeout(resolve, 2_000));
  }
}

/**
 * Run in the child's container (its image's Python): stdin, one JSON record
 * per line, to its log input (Fluent Bit's TCP 5140 inside the container).
 */
const SEND = [
  "import socket, sys",
  "s = socket.create_connection(('127.0.0.1', 5140), timeout=10)",
  "s.sendall(sys.stdin.buffer.read())",
  "s.close()",
].join("\n");

/**
 * Run in the parent's container: SIGKILL its Sump process (`python -m
 * correlate_sump`), as a crash would; supervisord starts it again and Redis,
 * a process of its own, keeps its records.
 */
const KILL_SUMP = [
  "import os, signal",
  "for pid in filter(str.isdigit, os.listdir('/proc')):",
  "    try:",
  "        argv = open(f'/proc/{pid}/cmdline', 'rb').read().split(b'\\0')",
  "    except OSError:",
  "        continue",
  "    if argv[1:3] == [b'-m', b'correlate_sump']:",
  "        os.kill(int(pid), signal.SIGKILL)",
  "        print(pid)",
].join("\n");

/**
 * Run in the parent's container: the entries of Redis stream `argv[1]` whose
 * record contains `argv[2]`, as JSON `[{id, child_entry, json}]`.
 */
const READ_STORE = [
  "import json, sys, redis",
  "r = redis.Redis()",
  "out = [",
  "    {'id': i.decode(), 'child_entry': (f.get(b'child_entry') or b'').decode(), 'json': f[b'json'].decode()}",
  "    for i, f in r.xrange(sys.argv[1])",
  "    if sys.argv[2].encode() in f[b'json']",
  "]",
  "print(json.dumps(out))",
].join("\n");

/**
 * Run in the child's container: trim its Redis stream `argv[1]` to its
 * newest `argv[2]` entries, exactly, as a child holding few records does.
 */
const TRIM = [
  "import sys, redis",
  "print(redis.Redis().xtrim(sys.argv[1], maxlen=int(sys.argv[2]), approximate=False))",
].join("\n");

/**
 * Run in the parent's container: its SSH key (`SUMP_DATA_DIR/ssh/id_ed25519`,
 * OpenSSH format) as PKCS#8 PEM, which Node reads. This test's own throwaway
 * parent only: to log in to its child as the parent's user.
 */
const PARENT_KEY_PEM = [
  "from cryptography.hazmat.primitives import serialization as s",
  "key = s.load_ssh_private_key(open('/var/lib/correlate-sump/ssh/id_ed25519', 'rb').read(), None)",
  "print(key.private_bytes(s.Encoding.PEM, s.PrivateFormat.PKCS8, s.NoEncryption()).decode())",
].join("\n");

/** The HTTP status `sump` answers a request with: 2xx as 200. */
async function statusOf(
  sump: Sump,
  method: "GET" | "POST" | "PUT" | "DELETE",
  apiPath: string,
  body?: unknown,
): Promise<number> {
  try {
    await request(sump, method, apiPath, body === undefined ? {} : { body });
    return 200;
  } catch (error) {
    if (error instanceof SumpHttpError) return error.status;
    throw error;
  }
}

/** One log record of the child's host, as its log input takes it: a JSON line. */
function markerRecord(message: string, at: Date): string {
  return `${JSON.stringify({ kind: "log", source: "self/__host__", ts: at.toISOString(), message })}\n`;
}

/** The records of stream `key` containing `marker`, read in `container`'s own Redis (the parent's, or the child's). */
async function parentStore(container: string, key: string, marker: string) {
  const out = await must("read the parent's store", [
    "exec",
    container,
    "python",
    "-c",
    READ_STORE,
    key,
    marker,
  ]);
  const entries = JSON.parse(out) as { id: string; child_entry: string; json: string }[];
  return entries.map((e) => {
    const record = JSON.parse(e.json) as { message: string; ts: string; source: string };
    return { ...record, id: e.id, child_entry: e.child_entry };
  });
}

/** The `Child` fields this test reads (design section 9.1). */
interface Child {
  id: string;
  stream: string;
  host: string;
  sump_port: number;
  fluent_port: number;
  folder: string;
  project: string;
  owner: string;
  parent_user: string;
  state: string;
  error: string | null;
  version_ok: boolean | null;
  clock_offset_ms: number | null;
  last_contact_at: number | null;
  replicated_until: Record<string, number>;
  gaps: { source: string; kind: string; from: number; to: number }[];
}

describe.runIf(process.env.SUMP_SMOKE === "1")("sub-Sumps on a real Docker host", () => {
  it("TEST-000325-sJpO9KMY, TEST-000332-sJpO9KMY, TEST-000343-sJpO9KMY, TEST-000347-sJpO9KMY, TEST-000348-sJpO9KMY, TEST-000349-sJpO9KMY, TEST-000355-sJpO9KMY: a real parent leaves nothing of a failed creation, creates a real child over SSH, loopback only, one level deep, replicates its records once each, says a gap only for what a trim took before it copied it, collects on its own while its parent is down, is audited through its parent, is reached narrowly, updated and detached, and is deleted by the app before its parent, the parent kept when that fails", {
    timeout: 900_000,
  }, async () => {
    const vault = new Vault(path.join(dir, "vault"), undefined, {
      scrypt: { N: 2 ** 10, r: 8, p: 1 },
      logger: { info: () => {}, warn: () => {} },
    });
    vault.create("a passphrase", "a passphrase");
    const tokens = new SessionTokens();
    const parentLogs = async () => {
      const logs = await docker([
        "compose",
        "-f",
        compose,
        "-p",
        PARENT_PROJECT,
        "logs",
        "--tail",
        "80",
      ]);
      return `${logs.stdout}\n${logs.stderr}`;
    };
    try {
      // 1. The parent: a real Sump, owned by this test's identity, in an image
      // tag of this test's own (the child runs the parent's image).
      await must("tag the Sump image", ["tag", SOURCE_IMAGE, IMAGE]);
      const provisioned = await provisionLocal(
        {
          run: runCommand,
          lifecycle: new Lifecycle(undefined, undefined, { info: () => {} }),
          tokens,
          vault,
          env: { CORRELATE_USER: USER, CORRELATE_SUMP_IMAGE: IMAGE },
          appVersion: "0.1.0",
          localDir,
          localProject: PARENT_PROJECT,
          logger: { info: () => {}, warn: () => {} },
        },
        { sumpPort: PARENT_PORT, fluentPort: PARENT_FLUENT_PORT },
      );
      expect(provisioned, JSON.stringify(provisioned)).toMatchObject({ ok: true });
      const parent: Sump = {
        name: "parent",
        baseUrl: `http://127.0.0.1:${PARENT_PORT}`,
        token: tokens.get("local"),
      };
      const { public_key: parentKey } = await call<{ public_key: string }>(
        parent,
        "GET",
        "/plugins/ssh/public-key",
      );
      const pid = parentId(parentKey);
      childProject = `correlate-sump-child-${pid}`;

      // 2. The tracked host: sshd on the host's network with its Docker
      // socket, the parent's key its root's only authorized key. The parent,
      // on its own bridge network, reaches the host at that network's gateway.
      await must("build the tracked host", ["build", "-q", "-t", SSHD_IMAGE, SSHD_CONTEXT]);
      await docker(["rm", "-f", SSHD]);
      await must("start the tracked host", [
        "run",
        "-d",
        "--name",
        SSHD,
        "--network",
        "host",
        "-v",
        "/var/run/docker.sock:/var/run/docker.sock",
        SSHD_IMAGE,
        "-p",
        String(SSHD_PORT),
      ]);
      await must(
        "authorize the parent's key",
        ["exec", "-i", SSHD, "sh", "-c", "cat > /root/.ssh/authorized_keys"],
        `${parentKey.trim()}\n`,
      );
      const parentContainer = (
        await must("find the parent's container", [
          "ps",
          "-q",
          "--filter",
          `label=${PROJECT_LABEL}=${PARENT_PROJECT}`,
        ])
      ).trim();
      const gateway = (
        await must("find the parent's gateway", [
          "inspect",
          "--format",
          "{{range .NetworkSettings.Networks}}{{.Gateway}} {{end}}",
          parentContainer,
        ])
      )
        .trim()
        .split(/\s+/)[0];
      expect(gateway, "the parent's network has a gateway").toMatch(/^\d+\.\d+\.\d+\.\d+$/);

      // 3. Through the parent's API, as its owner: the SSH stream (the host
      // key is pinned at its first connection), then the child.
      const stream = await until("the parent adds the SSH stream", 60_000, () =>
        call<{ id: string }>(parent, "POST", "/streams", {
          body: { kind: "ssh", target: `root@${gateway}`, port: SSHD_PORT },
        }),
      );
      expect(stream.id).toBe(`ssh:root@${gateway}:${SSHD_PORT}`);
      // A creation that fails once the child has started (scenario 2;
      // br-FED-000001, TEST-000349): an owner key that is no key passes the
      // parent and is refused by the child at "make you its owner". Nothing
      // of it is left on the host, the parent keeps the stream without a
      // child, and the creation below succeeds in the same place.
      const failedCreate = await request(parent, "POST", "/children", {
        body: { stream: stream.id, owner_key: "not a key" },
        timeoutMs: 600_000,
      }).then(
        () => undefined,
        (error: unknown) => error,
      );
      expect(failedCreate, String(failedCreate)).toBeInstanceOf(SumpHttpError);
      expect((failedCreate as SumpHttpError).status).toBe(502);
      expect(JSON.stringify((failedCreate as SumpHttpError).detail)).toContain(
        "make you its owner",
      );
      for (const kind of ["container", "volume", "network"] as const) {
        expect(await inProject(kind, childProject), `${kind}s left of ${childProject}`).toEqual([]);
      }
      expect(
        (await onHost(`test -e /root/.correlate-sump-child-${pid}`)).code,
        "the child's folder is still there",
      ).not.toBe(0);
      expect(await call(parent, "GET", "/children")).toEqual({ children: [] });
      const afterFailure = await call<{ streams: { id: string; secondary?: unknown }[] }>(
        parent,
        "GET",
        "/streams",
      );
      const stillHere = afterFailure.streams.find((s) => s.id === stream.id);
      expect(stillHere, JSON.stringify(afterFailure.streams)).toBeDefined();
      expect(stillHere?.secondary).toBeUndefined();
      const created = await call<{ child: Child }>(parent, "POST", "/children", {
        body: { stream: stream.id, owner_key: identityPublicKey(vault) },
        timeoutMs: 600_000,
      });
      const child = created.child;
      expect(child).toMatchObject({
        stream: stream.id,
        owner: USER,
        parent_user: `parent-${pid}`,
        folder: `~/.correlate-sump-child-${pid}`,
        project: childProject,
      });
      expect(child.sump_port).toBeGreaterThanOrEqual(8775);
      const listed = await until("GET /children shows the child active", 120_000, async () => {
        const { children } = await call<{ children: Child[] }>(parent, "GET", "/children");
        const found = children.find((c) => c.id === child.id);
        if (found?.state !== "active") throw new Error(`last seen: ${JSON.stringify(children)}`);
        return found;
      });
      expect(listed.sump_port).toBe(child.sump_port);

      // 4. On the host: the child runs in its parent's own project and folder
      // (scenario 1), every port it publishes on 127.0.0.1 only (scenario 12).
      const running = await inProject("container", childProject);
      expect(running, `containers of ${childProject}`).toHaveLength(1);
      const state = await must("inspect the child", [
        "inspect",
        "--format",
        "{{.State.Status}}",
        running[0] ?? "",
      ]);
      expect(state.trim()).toBe("running");
      const ports = JSON.parse(
        await must("read the child's ports", [
          "inspect",
          "--format",
          "{{json .NetworkSettings.Ports}}",
          running[0] ?? "",
        ]),
      ) as Record<string, { HostIp: string; HostPort: string }[] | null>;
      const bindings = Object.values(ports).flatMap((b) => b ?? []);
      expect(bindings.map((b) => Number(b.HostPort)).sort()).toEqual(
        [child.sump_port, child.fluent_port].sort(),
      );
      for (const binding of bindings) {
        expect(binding.HostIp, JSON.stringify(ports)).toBe("127.0.0.1");
      }
      // The host's own listening sockets on those ports, as `ss -ltn` lists
      // them: none on any address but 127.0.0.1 (0100007F in /proc/net/tcp).
      const published = new Set(bindings.map((b) => Number(b.HostPort)));
      const tcp = await onHost("cat /proc/net/tcp /proc/net/tcp6 2>/dev/null");
      const exposed = tcp.stdout
        .split("\n")
        .map((line) => line.trim().split(/\s+/))
        .filter((f) => f[3] === "0A" && f[1]?.includes(":"))
        .map((f) => (f[1] ?? "").split(":"))
        .filter(([, port]) => published.has(Number.parseInt(port ?? "", 16)))
        .filter(([address]) => address !== "0100007F");
      expect(exposed, "child ports listened on beyond 127.0.0.1").toEqual([]);
      const folder = `/root/.correlate-sump-child-${pid}`;
      expect((await onHost(`test -f ${folder}/docker-compose.yml`)).code).toBe(0);

      // 5. Depth (scenario 8): the child, reached directly on the host's
      // loopback as its owner, knows its parent and makes no child itself.
      const childSump: Sump = { name: "child", baseUrl: `http://127.0.0.1:${child.sump_port}` };
      const childTokens = new SessionTokens();
      await until("logging in to the child as its owner", 60_000, () =>
        login(childSump, USER, ensureIdentity(vault), childTokens, { warn: () => {} }),
      );
      const asOwner: Sump = { ...childSump, token: childTokens.get("child") };
      const info = await call<{ parent: { parent_user: string; parent_id: string } | null }>(
        asOwner,
        "GET",
        "/federation/info",
      );
      expect(info.parent).toMatchObject({ parent_user: `parent-${pid}`, parent_id: pid });
      const refused = await request(asOwner, "POST", "/children", {
        body: { stream: stream.id, owner_key: identityPublicKey(vault) },
      }).then(
        () => undefined,
        (error: unknown) => error,
      );
      expect(refused, String(refused)).toBeInstanceOf(SumpHttpError);
      expect((refused as SumpHttpError).status).toBe(409);

      // 6. Replication (TEST-000332; br-FED-000002, br-FED-000007,
      // br-FED-000010): records sent to the child's log input on the host's
      // loopback reach the parent's own store, once each, and one from
      // before the child existed does not.
      const childContainer = running[0] ?? "";
      const source = `${stream.id}/__host__`;
      const marker = `subsump-smoke-${randomUUID()}`;
      const sent: string[] = [];
      const send = async (count: number) => {
        const lines = Array.from({ length: count }, () => {
          const message = `${marker} ${sent.length + 1}`;
          sent.push(message);
          return markerRecord(message, new Date());
        });
        await must(
          "send records to the child's log input",
          ["exec", "-i", childContainer, "python", "-c", SEND],
          lines.join(""),
        );
      };
      // Before the cut (the child's creation): the parent's own history, never copied.
      const before = `${marker} before the cut`;
      await must(
        "send a record from before the cut",
        ["exec", "-i", childContainer, "python", "-c", SEND],
        markerRecord(before, new Date(Date.now() - 3_600_000)),
      );
      await send(3);
      const stored = (expected: number) =>
        until(`the parent stores ${expected} records`, 120_000, async () => {
          const found = await parentStore(parentContainer, `sump:records:${source}:log`, marker);
          if (found.length < expected) throw new Error(`found ${found.length}`);
          return found;
        });
      const first = await stored(3);
      expect(first.map((r) => r.message)).toEqual(sent);
      const { children: replicating } = await call<{ children: Child[] }>(
        parent,
        "GET",
        "/children",
      );
      const facts = replicating.find((c) => c.id === child.id);
      expect(facts, JSON.stringify(replicating)).toMatchObject({
        state: "active",
        version_ok: true,
        gaps: [],
      });
      expect(
        Math.abs(facts?.clock_offset_ms ?? Number.NaN),
        "clock offset, same host",
      ).toBeLessThan(5_000);
      expect(facts?.last_contact_at ?? 0).toBeGreaterThan(Date.now() - 120_000);
      const lastSent = Date.parse(first.at(-1)?.ts ?? "");
      expect(facts?.replicated_until["self/__host__:log"] ?? 0).toBeGreaterThanOrEqual(lastSent);

      // The parent's Sump process killed (a crash, its Redis kept: supervisord
      // starts it again), two more records sent: five stored, none twice.
      const killed = await must("kill the parent's Sump process", [
        "exec",
        parentContainer,
        "python",
        "-c",
        KILL_SUMP,
      ]);
      expect(killed.trim(), "the Sump process killed").toMatch(/^\d+$/);
      await until("the parent answers again", 120_000, () => call(parent, "GET", "/health"));
      await send(2);
      const all = await stored(5);
      await new Promise((resolve) => setTimeout(resolve, 6_000)); // a few more steps: nothing more comes
      const settled = await parentStore(parentContainer, `sump:records:${source}:log`, marker);
      expect(settled.map((r) => r.message)).toEqual(sent);
      expect(new Set(settled.map((r) => r.child_entry)).size, "child entry ids").toBe(5);
      expect(all.every((r) => /^\d+-\d+$/.test(r.child_entry))).toBe(true);
      // And through the parent's query API, now reading its own store.
      const queried = await call<{ records: { message?: string }[] }>(parent, "GET", "/records", {
        query: {
          source,
          kind: "log",
          q: marker,
          from: new Date(Date.now() - 7_200_000).toISOString(),
        },
      });
      expect(queried.records.map((r) => r.message)).toEqual(sent);

      // 6b. Trims (TEST-000347; br-FED-000007): the child's own Redis trims
      // its stream while the parent cannot pull (its container paused). Only
      // this test writes the child's `self/__host__` log stream.
      const childKey = "sump:records:self/__host__:log";
      const storeKey = `sump:records:${source}:log`;
      const whilePaused = async (work: () => Promise<void>) => {
        await must("pause the parent", ["pause", parentContainer]);
        try {
          await work();
        } finally {
          await must("unpause the parent", ["unpause", parentContainer]);
        }
      };
      // The records just sent are in the child's Redis (its log input is
      // asynchronous) before the trim.
      const inChild = () =>
        until("the child stores the records sent", 60_000, async () => {
          const found = await parentStore(childContainer, childKey, sent.at(-1) ?? "");
          return found.length > 0 ? found : undefined;
        });
      const trim = (keep: number) =>
        must("trim the child's stream", [
          "exec",
          childContainer,
          "python",
          "-c",
          TRIM,
          childKey,
          String(keep),
        ]);
      const gapsNow = async () => {
        const { children: now } = await call<{ children: Child[] }>(parent, "GET", "/children");
        return now.find((c) => c.id === child.id)?.gaps;
      };
      // Every entry the parent copied trimmed, the watermark's included, and
      // nothing after it: no gap; the two sent meanwhile copied once each.
      await whilePaused(async () => {
        await send(2);
        await inChild();
        // br-FED-000003 (TEST-000348): its parent down, the child collects on
        // its own and answers its owner directly with every record sent to
        // it, the one from before the cut (never copied) included.
        const direct = await call<{ records: { message?: string }[] }>(asOwner, "GET", "/records", {
          query: {
            source: "self/__host__",
            kind: "log",
            q: marker,
            from: new Date(Date.now() - 7_200_000).toISOString(),
          },
        });
        expect(
          direct.records.map((r) => r.message ?? "").sort(),
          "the child's records, asked directly while its parent is down",
        ).toEqual([...sent, before].sort());
        expect(Number((await trim(2)).trim()), "entries trimmed").toBeGreaterThanOrEqual(6);
      });
      await until("the parent answers after its pause", 120_000, () =>
        call(parent, "GET", "/health"),
      );
      await stored(7);
      await new Promise((resolve) => setTimeout(resolve, 6_000)); // a few more steps
      const copied = await parentStore(parentContainer, storeKey, marker);
      expect(copied.map((r) => r.message)).toEqual(sent);
      expect(await gapsNow(), "no gap for a trim of what was copied").toEqual([]);
      // Past what it copied: three sent, the child keeps only the last; the
      // two before it are lost, said as one gap from the last record stored
      // to the one left, and never copied.
      const lastStored = Date.parse(copied.at(-1)?.ts ?? "");
      await whilePaused(async () => {
        await send(3);
        await inChild();
        await trim(1);
      });
      const lost = sent.slice(-3, -1);
      const left = sent.at(-1) ?? "";
      const afterTrim = await until("the parent copies the record left", 120_000, async () => {
        const found = await parentStore(parentContainer, storeKey, marker);
        return found.some((r) => r.message === left) ? found : undefined;
      });
      expect(afterTrim.map((r) => r.message)).toEqual([...sent.slice(0, -3), left]);
      expect(afterTrim.some((r) => lost.includes(r.message))).toBe(false);
      const leftTs = Date.parse(afterTrim.at(-1)?.ts ?? "");
      expect(await gapsNow(), "one gap for a trim past what was copied").toEqual([
        { source: "self/__host__", kind: "log", from: lastStored, to: leftTs },
      ]);

      // 7. Lifecycle (TEST-000343; br-FED-000009, br-FED-000010,
      // br-FED-000011). The parent's narrow rights on its child, logged in
      // with the parent's own key (this test's throwaway parent's, read in its
      // container): reads, and "self"'s pause, but nothing else.
      const parentUser = `parent-${pid}`;
      const parentPem = await must("read the parent's key", [
        "exec",
        parentContainer,
        "python",
        "-c",
        PARENT_KEY_PEM,
      ]);
      const asParentTokens = new SessionTokens();
      await login(childSump, parentUser, createPrivateKey(parentPem), asParentTokens, {
        warn: () => {},
      });
      const asParent: Sump = { ...childSump, token: asParentTokens.get("child") };
      const seen = await call<{ streams: { id: string }[] }>(asParent, "GET", "/streams");
      expect(seen.streams.map((s) => s.id)).toContain("self");
      expect(
        await call(asParent, "PUT", "/streams/self/paused", { body: { paused: false } }),
      ).toEqual({
        paused: false,
      });
      for (const [method, apiPath, body] of [
        ["POST", "/streams", { kind: "ssh", target: "nobody@example.invalid" }],
        ["DELETE", "/streams/self", undefined],
        ["GET", "/users", undefined],
      ] as const) {
        expect(
          await statusOf(asParent, method, apiPath, body),
          `${method} ${apiPath} as the parent`,
        ).toBe(403);
      }

      // What the child follows, set through the parent (FR-000336).
      const following = await call<{ containers: string[] }>(
        parent,
        "PUT",
        `/children/${child.id}/followed`,
        {
          body: { containers: [SSHD], services: [] },
        },
      );
      expect(following.containers).toEqual([SSHD]);
      // "self" is followed per user (FR-000372-sJpO9KMY): what the parent
      // sets is its own set, collected with the others'.
      const selfOf = async (as: Sump) =>
        (
          await call<{ streams: { id: string; followed: { containers: string[] } }[] }>(
            as,
            "GET",
            "/streams",
          )
        ).streams.find((s) => s.id === "self");
      expect((await selfOf(asParent))?.followed.containers).toEqual([SSHD]);
      await call(parent, "PUT", `/children/${child.id}/followed`, {
        body: { containers: [], services: [] },
      });

      // Update (FR-000333, scenario 10): the parent recreates it with its own
      // image, its data kept; it answers of the parent's version.
      const upgraded = await call<{ child: Child }>(
        parent,
        "POST",
        `/children/${child.id}/upgrade`,
        {
          timeoutMs: 600_000,
        },
      );
      expect(upgraded.child).toMatchObject({ id: child.id, state: "active", version_ok: true });
      expect(await inProject("volume", childProject)).toHaveLength(1);
      const childTokensAfter = new SessionTokens();
      await until("logging in to the updated child", 60_000, () =>
        login(childSump, USER, ensureIdentity(vault), childTokensAfter, { warn: () => {} }),
      );
      const asOwnerAfter: Sump = { ...childSump, token: childTokensAfter.get("child") };
      const childRecords = await call<{ records: { message?: string }[] }>(
        asOwnerAfter,
        "GET",
        "/records",
        {
          query: {
            source: "self/__host__",
            kind: "log",
            q: marker,
            from: new Date(Date.now() - 7_200_000).toISOString(),
          },
        },
      );
      // Its trims (6b) left it the last record only: that one is kept.
      expect(
        childRecords.records.map((r) => r.message),
        "the child's own records, kept",
      ).toEqual([left]);

      // Detach (FR-000334, scenario 9 "keep it"): the child keeps running,
      // owned by the user, without its parent's user or marker; the parent
      // forgets it and collects the stream again.
      await call(parent, "DELETE", `/children/${child.id}`, {
        query: { mode: "detach" },
        timeoutMs: 300_000,
      });
      const detachedState = await must("inspect the detached child", [
        "inspect",
        "--format",
        "{{.State.Status}}",
        ...(await inProject("container", childProject)),
      ]);
      expect(detachedState.trim()).toBe("running");
      expect(await call(asOwnerAfter, "GET", "/federation/info")).toMatchObject({ parent: null });
      const childUsers = await call<{ owner: string; users: { user: string }[] }>(
        asOwnerAfter,
        "GET",
        "/users",
      );
      expect(childUsers.owner).toBe(USER);
      expect(childUsers.users.map((u) => u.user)).not.toContain(parentUser);
      const parentLogin = await login(
        childSump,
        parentUser,
        createPrivateKey(parentPem),
        new SessionTokens(),
        {
          warn: () => {},
        },
      ).then(
        () => "logged in",
        () => "refused",
      );
      expect(parentLogin, "the parent's user on the detached child").toBe("refused");
      expect(await call(parent, "GET", "/children")).toEqual({ children: [] });
      const afterDetach = await call<{ streams: { id: string; secondary?: unknown }[] }>(
        parent,
        "GET",
        "/streams",
      );
      expect(afterDetach.streams.find((s) => s.id === stream.id)?.secondary).toBeUndefined();

      // The detached Sump is this test's own: taken down by hand, so the
      // parent can make a child there again for the delete below.
      await removeProject(childProject);
      expect((await onHost(`D='${folder}' && rm -rf "\${D:?}"`)).code).toBe(0);
      const again = await call<{ child: Child }>(parent, "POST", "/children", {
        body: { stream: stream.id, owner_key: identityPublicKey(vault) },
        timeoutMs: 600_000,
      });
      await until("GET /children shows the new child active", 120_000, async () => {
        const { children } = await call<{ children: Child[] }>(parent, "GET", "/children");
        if (children.find((c) => c.id === again.child.id)?.state !== "active")
          throw new Error(`last seen: ${JSON.stringify(children)}`);
        return true;
      });

      // 7b. The audit (TEST-000355-sJpO9KMY; br-SUMP-000005, design section
      // 7), on this second child, made only to be deleted: stopping it loses
      // its records (a Sump's Redis keeps none on disk). The app's audit asks
      // the parent, never the child. Existing while it answers; its container
      // stopped, the host's SSH answers but the child's port refuses the
      // parent's forward: absent, once confirmed.
      {
        const againContainer = (await inProject("container", childProject))[0] ?? "";
        expect(againContainer, "the second child's container").not.toBe("");
        const auditDir = mkdtempSync(path.join(tmpdir(), "subsump-audit-"));
        const auditCatalog = Catalog.open(path.join(auditDir, "catalog.db"));
        try {
          const parentEntry = auditCatalog.recordConnect({ kind: "local", sumpPort: PARENT_PORT });
          const childEntry = auditCatalog.recordChild({
            parentId: parentEntry.id,
            childId: again.child.id,
            host: gateway,
            sumpPort: again.child.sump_port,
          });
          const asked: string[] = [];
          const askChild = async (parentId: string, childId: string): Promise<ChildReply> => {
            asked.push(parentId);
            try {
              return {
                ok: true,
                value: await request(parent, "GET", `/children/${encodeURIComponent(childId)}`),
              };
            } catch (error) {
              return error instanceof SumpHttpError
                ? { ok: false, error: { kind: "http", status: error.status } }
                : { ok: false, error: { kind: "network" } };
            }
          };
          const audited = async () =>
            (await auditSumps({ catalog: auditCatalog, askChild }, { timeoutMs: 20_000 })).find(
              (r) => r.id === childEntry.id,
            )?.existence;
          expect(await audited(), "the child, answering").toBe("existing");
          await must("stop the child", ["stop", againContainer]);
          try {
            const refused = await until(
              "the parent reports the child's port refused",
              120_000,
              async () => {
                const said = await call<Child & { port_refused?: boolean }>(
                  parent,
                  "GET",
                  `/children/${again.child.id}`,
                );
                return said.port_refused ? said : undefined;
              },
            );
            expect(refused.state).toBe("unreachable");
            expect(await audited(), "the child, its port refused").toBe("absent");
            expect(auditCatalog.get(childEntry.id)?.existence).toBe("absent");
            expect(new Set(asked), "only the parent is asked").toEqual(new Set([parentEntry.id]));
          } finally {
            await must("start the child again", ["start", againContainer]);
          }
          await until("the child answers its parent again", 120_000, async () => {
            const said = await call<Child>(parent, "GET", `/children/${again.child.id}`);
            return said.state === "active" ? said : undefined;
          });
        } finally {
          auditCatalog.close();
          rmSync(auditDir, { recursive: true, force: true });
        }
      }

      // 8. Delete (TEST-000348; br-FED-000009, scenarios 9 "uninstall" and 3):
      // the app's own Delete Log Sump… on the parent (`deleteSump`), each
      // uninstall its real one (`uninstallSump`): the sub-Sump's through the
      // parent's session, the parent's by its compose project here.
      const catalog = Catalog.open(path.join(dir, "catalog.db"));
      try {
        const lifecycle = new Lifecycle(catalog, undefined, { info: () => {} });
        const parentEntry = catalog.recordConnect({ kind: "local", sumpPort: PARENT_PORT });
        const childEntry = catalog.recordChild({
          parentId: parentEntry.id,
          childId: again.child.id,
          host: gateway,
          sumpPort: again.child.sump_port,
        });
        lifecycle.reachable(parentEntry.id, "it answers");
        lifecycle.reachable(childEntry.id, "its parent reports it active");
        const ctx: RemoteContext = {
          run: runCommand,
          lifecycle,
          tokens,
          vault,
          env: { CORRELATE_USER: USER, CORRELATE_SUMP_IMAGE: IMAGE },
          appVersion: "0.1.0",
          catalog,
          localDir,
          localProject: PARENT_PROJECT,
          pending: new Map<string, PendingSump>(),
          logger: { info: () => {}, warn: () => {} },
          sumpCall: (message) =>
            handleSumpRequest(
              message,
              (name) =>
                name === parentEntry.id ? { ...parent, token: tokens.get("local") } : undefined,
              tokens,
            ),
        };
        const storeDir = path.join(dir, "store");
        mkdirSync(storeDir, { recursive: true });
        const store = new ProjectStore({ dir: storeDir });
        store.open();
        const workspace = new Workspace(store);
        const project = workspace.create("Smoke");
        store.addSump(project.id, {
          id: parentEntry.id,
          label: "parent",
          state: "active",
          streams: [],
          events: [],
        });
        store.addSump(project.id, {
          id: childEntry.id,
          label: "child",
          state: "active",
          streams: [],
          events: [],
          parent: parentEntry.id,
          child: again.child.id,
        });
        store.save(project.id);
        const inStore = () =>
          (store.get(project.id)?.sumps ?? []).map((s) => `${s.label} ${s.state}`);

        // Just before the parent's own uninstall: its sub-Sump's containers,
        // volume and folder gone, the parent no longer listing it, and the
        // parent, an ordinary Sump on the same Docker host, still running
        // with its data (scenario 3). A failed check fails the uninstall,
        // and is thrown below.
        const order: string[] = [];
        let checkFailed: unknown;
        const childOf = childProject ?? "";
        const beforeParent = async () => {
          expect(await inProject("container", childOf)).toEqual([]);
          expect(await inProject("volume", childOf)).toEqual([]);
          expect((await onHost(`test -e ${folder}`)).code, `${folder} is still there`).not.toBe(0);
          expect(await call(parent, "GET", "/children")).toEqual({ children: [] });
          const parentState = await must("inspect the parent", [
            "inspect",
            "--format",
            "{{.State.Status}}",
            parentContainer,
          ]);
          expect(parentState.trim()).toBe("running");
          expect(await call<{ redis: boolean }>(parent, "GET", "/health")).toMatchObject({
            redis: true,
          });
          expect(await call(parent, "GET", "/users")).toMatchObject({ owner: USER });
          const { streams } = await call<{ streams: { id: string; secondary?: unknown }[] }>(
            parent,
            "GET",
            "/streams",
          );
          const kept = streams.find((s) => s.id === stream.id);
          expect(kept, JSON.stringify(streams)).toBeDefined();
          expect(kept?.secondary).toBeUndefined();
        };
        const deps: UninstallDeps = {
          abandonRecording: async () => ({ ok: true }),
          changed: () => {},
          uninstall: async (sump) => {
            const isParent = sump === parentEntry.id;
            order.push(isParent ? "parent" : "child");
            if (isParent) {
              try {
                await beforeParent();
              } catch (error) {
                checkFailed = error;
                return { ok: false, message: `a check failed: ${(error as Error).message}` };
              }
            }
            const r = await uninstallSump(ctx, sump, { confirmed: true });
            return r.ok ? { ok: true } : { ok: false, message: uninstallFailure(r) || "it failed" };
          },
        };

        // Its sub-Sump's uninstall made to fail for real: the host's SSH
        // stopped, the parent cannot reach it. The parent stays, both stay in
        // the project, and the child keeps running.
        await must("stop the tracked host's SSH", ["stop", SSHD]);
        let refused: Awaited<ReturnType<typeof deleteSump>>;
        try {
          refused = await deleteSump(workspace, parentEntry.id, deps);
        } finally {
          await must("start the tracked host's SSH again", ["start", SSHD]);
        }
        expect(refused, JSON.stringify(refused)).toMatchObject({
          ok: false,
          steps: [{ what: "Uninstall child through parent", ok: false }],
        });
        expect(order).toEqual(["child"]);
        expect(inStore()).toEqual(["parent active", "child active"]);
        expect(catalog.get(childEntry.id)?.retiredAt).toBeUndefined();
        expect(await inProject("container", childProject)).toHaveLength(1);
        expect(await call<{ redis: boolean }>(parent, "GET", "/health")).toMatchObject({
          redis: true,
        });
        const sshPortHex = SSHD_PORT.toString(16).toUpperCase().padStart(4, "0");
        await until("the tracked host's SSH listens again", 60_000, async () => {
          const tcp = await onHost("cat /proc/net/tcp /proc/net/tcp6 2>/dev/null");
          return tcp.stdout
            .split("\n")
            .map((line) => line.trim().split(/\s+/))
            .some((f) => f[3] === "0A" && f[1]?.endsWith(`:${sshPortHex}`))
            ? true
            : undefined;
        });

        // Again, the host back: the sub-Sump uninstalled through its parent
        // first, then the parent itself, both out of the project.
        order.length = 0;
        const done = await deleteSump(workspace, parentEntry.id, deps);
        if (checkFailed) throw checkFailed;
        expect(done, JSON.stringify(done)).toMatchObject({
          ok: true,
          steps: [
            { what: "Uninstall child through parent", ok: true },
            { what: "Uninstall parent", ok: true },
          ],
        });
        expect(order).toEqual(["child", "parent"]);
        expect(inStore()).toEqual([]);
        expect(catalog.get(childEntry.id)?.retiredAt).toBeDefined();
        expect(catalog.get(parentEntry.id)?.retiredAt).toBeDefined();
        expect(await inProject("container", PARENT_PROJECT)).toEqual([]);
        expect(await inProject("volume", PARENT_PROJECT)).toEqual([]);
      } finally {
        catalog.close();
      }
    } catch (error) {
      throw new Error(
        `${(error as Error).message}\n--- the parent's log ---\n${await parentLogs()}`,
        {
          cause: error,
        },
      );
    }
  });
});
