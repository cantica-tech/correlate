/**
 * A real sub-Sump on a real Docker host (hierarchical-sumps design, phase 1;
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
 * Then, on the host and through the APIs: the child runs in its parent's own
 * compose project with every port on 127.0.0.1 only (scenarios 1 and 12); it
 * knows its parent and refuses to make a child of its own (scenario 8); and
 * deleting it removes its containers, volume and folder while the parent, an
 * ordinary Sump on the same Docker host, keeps running (scenario 3).
 *
 * Everything this test made is removed at the end, whatever failed, and only
 * that: things named by this test, and the child's project, named after this
 * parent's own key.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { Lifecycle } from "../../main/src/catalog/lifecycle.js";
import { ensureIdentity, identityPublicKey } from "../../main/src/identity/identity.js";
import { provisionLocal } from "../../main/src/provision/local.js";
import { runCommand } from "../../main/src/provision/runner.js";
import { request } from "../../main/src/sump/client.js";
import { type Sump, SumpHttpError } from "../../main/src/sump/errors.js";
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

afterAll(async () => {
  // Each step on its own: one failing never keeps the others from running.
  const steps: (() => Promise<unknown>)[] = [
    async () => childProject && removeProject(childProject),
    () => docker(["rm", "-f", SSHD]),
    () => docker(["image", "rm", "-f", SSHD_IMAGE]),
    async () =>
      existsSync(compose) && docker(["compose", "-f", compose, "-p", PARENT_PROJECT, "down", "-v"]),
    () => removeProject(PARENT_PROJECT),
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
  method: "GET" | "POST" | "DELETE",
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
}

describe.runIf(process.env.SUMP_SMOKE === "1")("sub-Sumps on a real Docker host", () => {
  it("TEST-000325-sJpO9KMY: a real parent creates a real child over SSH, loopback only, one level deep, and deletes it", {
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

      // 6. Delete (scenario 3): the child's containers, volume and folder
      // gone, the parent no longer lists it, and the parent, an ordinary Sump
      // on the same Docker host, still running with its data.
      await call(parent, "DELETE", `/children/${child.id}`, {
        query: { mode: "uninstall" },
        timeoutMs: 300_000,
      });
      expect(await inProject("container", childProject)).toEqual([]);
      expect(await inProject("volume", childProject)).toEqual([]);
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
