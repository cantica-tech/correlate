/**
 * Provisioning a Sump on a remote host over SSH (REQ-000014-sJpO9KMY
 * Requirements 4 and 5).
 *
 * The SSH key is chosen per Sump (FEAT-000015-sJpO9KMY): the identity key, or
 * a key imported for this Sump under `ssh:<id>`. The host key is accepted on
 * first use and kept with the pending Sump. On the host: Docker is checked,
 * the compose file goes to `~/.correlate-sump/` (a private Sump's to
 * `~/.correlate-sump-<id>/`, project `correlate-sump-<id>`, on ports checked
 * free first, FR-000375-sJpO9KMY), the Sump starts with its
 * ports on the host's loopback only (br-SUMP-000009-sJpO9KMY); if the host
 * cannot pull the image, it is streamed over SSH (`docker save` here, `docker
 * load` there). The owner is set with the identity key. The Sump then stays
 * `provisioning` until its first connect, which needs the SSH forward of
 * Item 17.
 *
 * Any failure stops what was started, deletes a key imported for this Sump
 * (br-SUMP-000007-sJpO9KMY), retires the Sump from `provisioning`, and moves
 * no window (cttc BUG-000006-uKKrzikI). Remote commands are built from
 * constants and checked values only, each quoted (br-SUMP-000006-sJpO9KMY).
 */

import { spawn } from "node:child_process";
import { type KeyObject, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { userInfo } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import { userName } from "../identity/identity.js";
import { privateKeyFrom } from "../identity/sshkey.js";
import type { Forwards } from "../sump/forward.js";
import type { SumpReply, SumpRequestMessage, SumpResolver } from "../sump/ipc.js";
import { login } from "../sump/login.js";
import { DOCKER_REFUSED_MESSAGE, dockerRefused } from "./dockerpolicy.js";
import {
  checkComposeLoopback,
  composeFile,
  type ProvisionContext,
  type ProvisionResult,
  parseSocketGroup,
  socketGroupArgs,
  sumpImage,
  unlockedIdentity,
} from "./local.js";
import { COMPOSE_VERSION, composeMissing, type RemoteDetails } from "./plan.js";
import { ProvisionError } from "./runner.js";
import { connectSsh, type RemoteShell, type SshConnect, shellQuote } from "./ssh.js";

/** Where the compose file goes on the host, and the compose project. */
export const REMOTE_DIR = "~/.correlate-sump";
export const REMOTE_PROJECT = "correlate-sump";

/**
 * Lists a Sump already on the host, whoever installed it (BUG-000118-sJpO9KMY):
 * the containers, running or not, and the data volumes of Compose project
 * `REMOTE_PROJECT`. Docker's, so host-wide, not one OS user's folder. A
 * sub-Sump's install (`correlate-sump-secondary`) may share the host.
 */
export const SUMP_ON_HOST =
  `docker ps -aq --filter label=com.docker.compose.project=${REMOTE_PROJECT}; ` +
  `docker volume ls -q --filter label=com.docker.compose.project=${REMOTE_PROJECT}`;

/** Why Add Log Sump… stops on a host that already has a Sump, stopped or only its data. */
export function sumpAlreadyThere(host: string): string {
  return (
    `${host} already has a Log Sump (Docker Compose project "${REMOTE_PROJECT}", ` +
    "its containers or its data), installed by you or by another user there, " +
    "and it does not run. Nothing was changed on the host. To use that Sump, " +
    "ask its owner to start it, then join it."
  );
}

/** What Add Log Sump… says of a host whose shared Sump runs (FR-000368-sJpO9KMY). */
export function sharedSumpRuns(host: string): string {
  return (
    `${host} already has a shared Log Sump, run by you or by another user there. ` +
    "Nothing was changed on the host. Join it to use it: your data sources stay yours."
  );
}

/**
 * Lists each running `sump` container of Compose project `project` with the
 * port it publishes for 8765, one `<container> <address>:<port>` a line:
 * Docker's, so found whichever OS user installed it (FR-000368-sJpO9KMY).
 */
export function runningSumpsCommand(project: string): string {
  const filter =
    `--filter label=com.docker.compose.project=${project} ` +
    "--filter label=com.docker.compose.service=sump";
  return `for c in $(docker ps -q ${filter}); do echo "$c $(docker port "$c" 8765/tcp | head -n 1)"; done`;
}

/** A running Sump container, and the host port it publishes. */
export interface RunningSump {
  container: string;
  sumpPort: number;
}

/** `runningSumpsCommand`'s lines; a container that publishes no port is left out. */
export function parseRunningSumps(stdout: string): RunningSump[] {
  const found: RunningSump[] = [];
  for (const line of stdout.split("\n")) {
    const match = line.trim().match(/^([0-9a-f]+)\s+\S*:(\d{1,5})$/);
    if (match) found.push({ container: match[1] as string, sumpPort: Number(match[2]) });
  }
  return found;
}

/**
 * Where a join goes: the host's running shared Sump. Add Log Sump… answers
 * it instead of installing (br-SUMP-000013-sJpO9KMY, FR-000368-sJpO9KMY).
 */
export interface JoinOffer {
  sshTarget: string;
  sshPort: number;
  sumpPort: number;
}

/** Thrown by `provisionRemote` when the host's shared Sump runs: offer the join. */
class SharedSumpRuns extends ProvisionError {
  constructor(
    host: string,
    readonly sumpPort: number,
  ) {
    super("use this host", sharedSumpRuns(host));
  }
}

/** A Sump's install on a host: its folder and its compose project. */
export interface RemoteInstall {
  dir: string;
  project: string;
}

/**
 * The installs a host may hold: Add Log Sump's, and a secondary promoted by a
 * Sump's SSH plugin (`server/plugins/ssh/src/sump_plugin_ssh/promote.py`,
 * `SECONDARY_DIR` and `SECONDARY_PROJECT`). Both may run on one host, on
 * different ports (BUG-000002-sJpO9KMY).
 */
export const REMOTE_INSTALLS: readonly RemoteInstall[] = [
  { dir: REMOTE_DIR, project: REMOTE_PROJECT },
  { dir: "~/.correlate-sump-secondary", project: "correlate-sump-secondary" },
];

/** A private Sump's install name: `correlate-sump-` and 12 hex digits (FR-000375-sJpO9KMY). */
const PRIVATE_PROJECT = /^correlate-sump-[0-9a-f]{12}$/;

/** A private Sump's folder and Compose project, from its 12 hex digits. */
export function privateInstall(tag: string): RemoteInstall {
  const project = `correlate-sump-${tag}`;
  if (!PRIVATE_PROJECT.test(project)) throw new Error(`not a private Sump's tag: ${tag}`);
  return { dir: `~/.${project}`, project };
}

/** Lists the SSH user's private Sump folders that hold a compose file, by name. */
export const PRIVATE_INSTALLS_COMMAND =
  'for d in ~/.correlate-sump-*; do [ -f "$d/docker-compose.yml" ] && basename "$d"; done; true';

/** The private installs `PRIVATE_INSTALLS_COMMAND` listed; other names left out. */
export function parsePrivateInstalls(stdout: string): RemoteInstall[] {
  return stdout
    .split("\n")
    .map((l) => l.trim().replace(/^\./, ""))
    .filter((name) => PRIVATE_PROJECT.test(name))
    .map((project) => ({ dir: `~/.${project}`, project }));
}

/**
 * Lists the TCP ports in use on a host: the kernel's listening sockets, `ss`
 * or `netstat`, and what Docker publishes, as a sub-Sump's install reads
 * them (`promote.py`'s `_PORTS_SCRIPT`): nothing is started to look.
 */
export const PORTS_COMMAND =
  "cat /proc/net/tcp /proc/net/tcp6 2>/dev/null; echo ---; " +
  "(ss -Hltn 2>/dev/null || netstat -ltn 2>/dev/null || netstat -an 2>/dev/null); echo ---; " +
  "docker ps --format '{{.Ports}}'";

/** The ports `PORTS_COMMAND`'s output says are taken. */
export function usedPorts(listing: string): Set<number> {
  const used = new Set<number>();
  let part = 0;
  for (const line of listing.split("\n")) {
    if (line.trim() === "---") {
      part = Math.min(part + 1, 2);
      continue;
    }
    const fields = line.trim().split(/\s+/);
    if (part === 0) {
      // `sl local_address rem_address st ...`; st 0A is LISTEN.
      if (fields.length > 3 && fields[3] === "0A" && fields[1]?.includes(":")) {
        used.add(Number.parseInt(fields[1].split(":").at(-1) as string, 16));
      }
    } else if (part === 1) {
      const local = fields[3]?.match(/[:.](\d+)$/);
      if (line.includes("LISTEN") && local) used.add(Number(local[1]));
    } else {
      for (const m of line.matchAll(/:(\d+)(?:-(\d+))?->/g)) {
        const from = Number(m[1]);
        const to = m[2] ? Number(m[2]) : from;
        for (let p = from; p <= to && p - from < 1024; p++) used.add(p);
      }
    }
  }
  return used;
}

/** Where a private Sump's ports are first looked for (FR-000375-sJpO9KMY). */
export const PRIVATE_PORTS = { sumpPort: 8766, fluentPort: 5141 } as const;

/** The first free Sump and log input ports from `PRIVATE_PORTS` up, not `used`. */
export function freePorts(used: Set<number>): { sumpPort: number; fluentPort: number } {
  const first = (start: number, taken: Set<number>) => {
    for (let p = start; p < start + 200; p++) if (!taken.has(p)) return p;
    throw new ProvisionError("find free ports", `no free port from ${start} to ${start + 199}`);
  };
  const sumpPort = first(PRIVATE_PORTS.sumpPort, used);
  return { sumpPort, fluentPort: first(PRIVATE_PORTS.fluentPort, new Set([...used, sumpPort])) };
}

/** The `docker compose` command for one install. */
export function composeOf(install: RemoteInstall): string {
  return `docker compose -f ${install.dir}/docker-compose.yml -p ${install.project}`;
}

/** The Sump port a compose file publishes on the loopback (`127.0.0.1:<port>:8765`). */
export function publishedSumpPort(compose: string): number | undefined {
  const port = compose.match(/127\.0\.0\.1:(\d{1,5}):8765\b/)?.[1];
  return port === undefined ? undefined : Number(port);
}

/**
 * The install on the host that serves `sumpPort`, read from each install's
 * compose file, so it is found whether the Sump runs or not; undefined when
 * none does. Acting on a host's Sump goes through this, never through a fixed
 * folder: a host may hold Add Log Sump's Sump and a secondary side by side.
 */
export async function findInstall(
  shell: RemoteShell,
  sumpPort: number,
): Promise<RemoteInstall | undefined> {
  // A private Sump's, too, in a folder of its own (FR-000375-sJpO9KMY).
  const listed = await shell.exec(PRIVATE_INSTALLS_COMMAND, { timeoutMs: 30_000 });
  const privates = listed.code === 0 ? parsePrivateInstalls(listed.stdout) : [];
  for (const install of [...REMOTE_INSTALLS, ...privates]) {
    const compose = await shell.exec(`cat ${install.dir}/docker-compose.yml`, {
      timeoutMs: 30_000,
    });
    if (compose.code === 0 && publishedSumpPort(compose.stdout) === sumpPort) return install;
  }
  return undefined;
}

/** A Sump provisioned on a host, waiting for its first connect (Item 17). */
export interface PendingSump {
  id: string;
  details: RemoteDetails;
  /** The host key accepted on first use. */
  hostKey: string;
  /** The vault id of the SSH key: `identity`, or `ssh:<id>` when imported. */
  sshKeyId: string;
}

/** What remote provisioning needs beyond local provisioning's context. */
export interface RemoteContext extends ProvisionContext {
  connect?: SshConnect;
  /** Finds a Sump to call (the catalog's resolver); Switch checks the target with it. */
  resolve?: SumpResolver;
  /** Every remote Sump's SSH forward (Item 17); a new Sump's first connect opens its own. */
  forwards?: Forwards;
  /** How long a first connect waits for the forward; 30 s. */
  firstConnectTimeoutMs?: number;
  /** Runs after each new Sump's first successful connect (the audit). */
  afterConnect?: () => void;
  /** Runs the audit on demand. */
  audit?: () => Promise<unknown>;
  /** Pending Sumps, until Item 17 connects them. */
  pending: Map<string, PendingSump>;
  /**
   * The Sumps being uninstalled, while it runs: a Sump going away on purpose
   * is not announced as lost (BUG-000106-sJpO9KMY).
   */
  uninstalling?: Set<string>;
  /** Streams the image to the host when it cannot pull it; `pullError` is the host's reason. */
  streamImage?: (shell: RemoteShell, image: string, pullError: string) => Promise<void>;
  /** Loads a local image file on the host; its image's name (FEAT-000060). */
  loadImage?: (shell: RemoteShell, file: string) => Promise<string>;
  /** Pause between health checks on the host; 2 s. */
  pollMs?: number;
  /**
   * A call to a Sump through its session, logging in again as any call does
   * (`handleSumpRequest`): how a sub-Sump is managed, through its parent
   * (FR-000322-sJpO9KMY).
   */
  sumpCall?: (message: SumpRequestMessage) => Promise<SumpReply>;
}

/** A host, without its user, lowered: what "the same host" means for New. */
function hostOf(target: string): string {
  const at = target.lastIndexOf("@");
  return (at === -1 ? target : target.slice(at + 1)).toLowerCase();
}

/**
 * The name of a live Sump (in the catalog, or being provisioned) on the same
 * host and Sump port; a retired one does not count, so an uninstalled host
 * can be added again (br-SUMP-000002-sJpO9KMY, cttc BUG-000004-uKKrzikI). A
 * sub-Sump on that host counts on its own port only: Add Log Sump… there stays
 * allowed on another (br-SUMP-000002 as narrowed, FR-000323-sJpO9KMY).
 */
export function hostWithLiveSump(ctx: RemoteContext, details: RemoteDetails): string | undefined {
  const host = hostOf(details.sshTarget);
  const live = (ctx.catalog?.list() ?? []).find(
    (e) =>
      (e.kind === "remote"
        ? hostOf(e.sshTarget ?? "") === host
        : e.kind === "child" && (e.host ?? "").toLowerCase() === host) &&
      e.sumpPort === details.sumpPort,
  );
  if (live) return live.name;
  const pending = [...ctx.pending.values()].find(
    (p) =>
      hostOf(p.details.sshTarget) === host &&
      p.details.sumpPort === details.sumpPort &&
      ctx.lifecycle.get(p.id)?.state === "provisioning",
  );
  return pending ? (pending.details.name ?? pending.details.sshTarget) : undefined;
}

/** The vault id of a key imported for one Sump. */
export function sshKeyIdFor(sumpId: string): string {
  return `ssh:${sumpId}`;
}

/**
 * The server image a new Sump runs (FEAT-000060-sJpO9KMY, cttc's New Gateway
 * "Server image"): the default (this version's, `sumpImage`), a registry
 * reference, or a local image file (`.tar`, `.tar.gz`, `.tgz`: `docker save`
 * output, gzipped or not) copied to the host over SSH and loaded there.
 */
export type ImageChoice =
  | { kind: "default" }
  | { kind: "registry"; ref: string }
  | { kind: "file"; path: string };

/** An image reference: no character a shell would read. */
const IMAGE_REF = /^[A-Za-z0-9][A-Za-z0-9._/:@-]{0,254}$/;
/** A local image file's name. */
const IMAGE_FILE = /\.(tar|tar\.gz|tgz)$/i;

/** The image choice the window sent; `DetailsError`-like `ProvisionError("check")` if bad. */
export function checkImageChoice(raw: unknown, exists: (file: string) => boolean): ImageChoice {
  const m = (raw ?? { kind: "default" }) as Record<string, unknown>;
  if (m.kind === undefined || m.kind === "default") return { kind: "default" };
  if (m.kind === "registry") {
    const ref = typeof m.ref === "string" ? m.ref.trim() : "";
    if (!IMAGE_REF.test(ref)) {
      throw new ProvisionError(
        "check",
        "The image reference has letters, digits, and . _ / : @ - only.",
      );
    }
    return { kind: "registry", ref };
  }
  if (m.kind === "file") {
    const file = typeof m.path === "string" ? m.path : "";
    if (!IMAGE_FILE.test(file)) {
      throw new ProvisionError("check", "The image file is a .tar or .tar.gz file (docker save).");
    }
    if (!exists(file)) throw new ProvisionError("check", `There is no file ${file}.`);
    return { kind: "file", path: file };
  }
  throw new ProvisionError("check", "Choose the default image, a registry reference or a file.");
}

/**
 * Load a local image file into Docker on the host, streamed over SSH (`docker
 * load` reads it plain or gzipped); the image it holds, by its name.
 */
export async function loadImageFile(shell: RemoteShell, file: string): Promise<string> {
  const loaded = await shell.exec("docker load", {
    input: createReadStream(file),
    timeoutMs: 30 * 60_000,
  });
  if (loaded.code !== 0) {
    throw new ProvisionError(
      "load the image file on the host",
      loaded.stderr.trim() || "docker load failed",
    );
  }
  const names = [...loaded.stdout.matchAll(/^Loaded image: (\S+)$/gm)].map((m) => m[1] as string);
  if (names.length !== 1 || !IMAGE_REF.test(names[0] as string)) {
    throw new ProvisionError(
      "load the image file on the host",
      names.length === 0
        ? "the file holds no named image (save it with its name: docker save <name>:<tag>)"
        : `the file holds ${names.length} images; it must hold the Sump's only`,
    );
  }
  return names[0] as string;
}

/** The last non-empty line of a command's error output: Docker's own reason. */
function lastLine(text: string): string {
  return (
    text
      .trim()
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean)
      .at(-1) ?? ""
  );
}

/**
 * Whether this computer's Docker has `image` (`docker image inspect` exits
 * 0); "no-docker" when `docker` cannot run here, or is refused
 * (br-CONN-000010-sJpO9KMY), in which case it is not started.
 */
export function hasLocalImage(image: string): Promise<boolean | "no-docker"> {
  return new Promise((resolve) => {
    if (dockerRefused()) {
      resolve("no-docker");
      return;
    }
    const inspect = spawn("docker", ["image", "inspect", image], {
      shell: false,
      windowsHide: true,
      stdio: "ignore",
    });
    inspect.on("error", () => resolve("no-docker"));
    inspect.on("close", (code) => resolve(code === 0));
  });
}

/**
 * What the user can do when the host cannot get the image: the advice that
 * ends each failure of the copy, naming the Add Log Sump dialog's field.
 */
function imageAdvice(image: string): string {
  return `Pull or build ${image} on this computer, or choose another Server image in the dialog: a registry reference the host can pull, or a .tar image file.`;
}

/**
 * The advice when this computer cannot copy the image at all (no Docker, or
 * Docker refused here: br-CONN-000010-sJpO9KMY): only what the host can do.
 */
const IMAGE_FILE_ADVICE =
  "Choose another Server image in the dialog: a registry reference the host can pull, or a .tar or .tar.gz image file (docker save).";

/**
 * Stream `docker save <image>` from here into `docker load` on the host, the
 * fallback when the host could not pull it (`pullError`, the host's reason).
 * Each failure says what was tried and why it failed: this computer lacking
 * the image too, `docker save` failing, or `docker load` failing on the host.
 * Without the first two checks the host's `docker load` read an empty stream
 * and answered only "unrecognized image format".
 */
export async function streamImageOverSsh(
  shell: RemoteShell,
  image: string,
  pullError = "",
  local: {
    /** Whether this computer has the image, or has no Docker; `hasLocalImage`. */
    hasImage?: (image: string) => Promise<boolean | "no-docker">;
    /** Whether Docker is refused on this computer; `dockerRefused`. */
    refused?: () => boolean;
    /** The command that writes the image to its output; `docker save <image>`. */
    save?: (image: string) => [string, string[]];
  } = {},
): Promise<void> {
  const hasImage = local.hasImage ?? hasLocalImage;
  const [command, args] = local.save?.(image) ?? ["docker", ["save", image]];
  const why = lastLine(pullError) || "docker pull failed";
  // Nothing can be copied from a computer where Docker is refused or missing
  // (br-CONN-000010-sJpO9KMY): the advice names only what the host can do.
  if ((local.refused ?? dockerRefused)()) {
    throw new ProvisionError(
      "get the Sump's image",
      `the host could not pull ${image} (${why}), and it cannot be copied from this computer: ${DOCKER_REFUSED_MESSAGE}. ${IMAGE_FILE_ADVICE}`,
    );
  }
  const have = await hasImage(image);
  if (have === "no-docker") {
    throw new ProvisionError(
      "get the Sump's image",
      `the host could not pull ${image} (${why}), and this computer has no Docker to copy it over SSH. ${IMAGE_FILE_ADVICE}`,
    );
  }
  if (!have) {
    throw new ProvisionError(
      "get the Sump's image",
      `the host could not pull ${image} (${why}), and this computer does not have it to copy over SSH. ${imageAdvice(image)}`,
    );
  }
  const save = spawn(command, args, { shell: false, windowsHide: true });
  let saveError = "";
  save.stderr.on("data", (chunk: Buffer) => {
    saveError += chunk.toString();
  });
  const saved = new Promise<number | null>((resolve) => {
    save.on("error", (error) => {
      saveError ||= error.message;
      resolve(-1);
    });
    save.on("close", resolve);
  });
  const loaded = await shell.exec("docker load", { input: save.stdout, timeoutMs: 30 * 60_000 });
  const saveCode = await saved;
  if (saveCode !== 0) {
    throw new ProvisionError(
      "copy the image to the host",
      `the host could not pull ${image} (${why}), so it was copied from this computer, but docker save failed here: ${lastLine(saveError) || `exit ${saveCode}`}. ${imageAdvice(image)}`,
    );
  }
  if (loaded.code !== 0) {
    throw new ProvisionError(
      "copy the image to the host",
      `the host could not pull ${image} (${why}), so it was copied from this computer, but docker load failed on the host: ${lastLine(loaded.stderr) || `exit ${loaded.code}`}`,
    );
  }
}

/**
 * The next free Sump and log input ports on `details.sshTarget`, for New Log
 * Sump… to fill in for a private Sump (FR-000375-sJpO9KMY): one listing over
 * SSH, nothing changed there. `keyPem` opens the host when given, otherwise
 * the identity key.
 */
export async function hostFreePorts(
  ctx: RemoteContext,
  details: Pick<RemoteDetails, "sshTarget" | "sshPort">,
  keyPem?: string,
): Promise<
  { ok: true; sumpPort: number; fluentPort: number } | { ok: false; step: string; message: string }
> {
  const at = details.sshTarget.lastIndexOf("@");
  const host = (at === -1 ? details.sshTarget : details.sshTarget.slice(at + 1)).replace(
    /^\[|\]$/g,
    "",
  );
  const username = at === -1 ? userInfo().username : details.sshTarget.slice(0, at);
  let shell: RemoteShell | undefined;
  try {
    const key = keyPem ? privateKeyFrom(keyPem) : unlockedIdentity(ctx).key;
    try {
      shell = await (ctx.connect ?? connectSsh)({ host, port: details.sshPort, username, key });
    } catch (error) {
      throw new ProvisionError("connect over SSH", (error as Error).message);
    }
    const listing = await must(shell, "find free ports", PORTS_COMMAND, { timeoutMs: 20_000 });
    return { ok: true, ...freePorts(usedPorts(listing.stdout)) };
  } catch (error) {
    if (error instanceof ProvisionError)
      return { ok: false, step: error.step, message: error.reason };
    return { ok: false, step: "find free ports", message: (error as Error).message };
  } finally {
    shell?.close();
  }
}

async function must(shell: RemoteShell, step: string, command: string, options = {}) {
  const result = await shell.exec(command, options);
  if (result.code !== 0) {
    const why = result.timedOut
      ? "timed out"
      : (result.stderr || result.stdout).trim() || `exit ${result.code}`;
    throw new ProvisionError(step, why);
  }
  return result;
}

/**
 * Provision a Sump on `details.sshTarget`. `keyPem`, when given, is the key
 * that opens the host, imported for this Sump; otherwise the identity key.
 */
export async function provisionRemote(
  ctx: RemoteContext,
  details: RemoteDetails,
  options: {
    keyPem?: string;
    windowId?: number;
    switchTo?: boolean;
    /** The server image (FEAT-000060-sJpO9KMY); the default when left out. */
    image?: ImageChoice;
  } = {},
): Promise<ProvisionResult> {
  const log = ctx.logger ?? console;
  const taken = hostWithLiveSump(ctx, details);
  if (taken) {
    return {
      ok: false,
      step: "check",
      message: `${details.sshTarget} already has a Sump ("${taken}"); use Edit`,
    };
  }
  const id = randomUUID();
  const sshKeyId = options.keyPem ? sshKeyIdFor(id) : "identity";
  const at = details.sshTarget.lastIndexOf("@");
  const host = (at === -1 ? details.sshTarget : details.sshTarget.slice(at + 1)).replace(
    /^\[|\]$/g,
    "",
  );
  const username = at === -1 ? userInfo().username : details.sshTarget.slice(0, at);
  const choice = options.image ?? { kind: "default" };
  let image = choice.kind === "registry" ? choice.ref : sumpImage(ctx.env, ctx.appVersion);
  // A private Sump's own folder and project (FR-000375-sJpO9KMY).
  const install: RemoteInstall = details.private
    ? privateInstall(id.replaceAll("-", "").slice(0, 12))
    : { dir: REMOTE_DIR, project: REMOTE_PROJECT };
  const composeCommand = composeOf(install);
  let accessKey: string | undefined;
  ctx.lifecycle.provision(id, `provisioning on ${details.sshTarget}`);
  let imported = false;
  let started = false;
  /** Whether this install made the host's folder: only then is it removed on failure. */
  let madeDir = false;
  let shell: RemoteShell | undefined;
  let sshKey: KeyObject | undefined;
  try {
    const identity = unlockedIdentity(ctx);
    let key = identity.key;
    if (options.keyPem) {
      key = privateKeyFrom(options.keyPem);
      ctx.vault?.put(sshKeyId, options.keyPem);
      imported = true;
    }
    sshKey = key;
    try {
      shell = await (ctx.connect ?? connectSsh)({ host, port: details.sshPort, username, key });
    } catch (error) {
      throw new ProvisionError("connect over SSH", (error as Error).message);
    }
    log.info(`provisioning ${details.sshTarget} (host key ${shell.hostKey}) with ${image}`);
    await must(shell, "check Docker on the host", "docker version --format '{{.Server.Version}}'", {
      timeoutMs: 20_000,
    });
    // Before the folder, the image or the compose file (br-SUMP-000012-sJpO9KMY).
    const composeCheck = await shell.exec(`docker ${COMPOSE_VERSION.join(" ")}`, {
      timeoutMs: 20_000,
    });
    if (composeCheck.code !== 0) {
      throw new ProvisionError(
        "check Docker Compose on the host",
        composeCheck.timedOut ? "timed out" : composeMissing(`on ${host}`),
      );
    }
    // A Sump already on the host, whoever installed it (BUG-000118-sJpO9KMY,
    // br-SUMP-000002-sJpO9KMY): every remote install is Compose project
    // `correlate-sump`, so another would restart it and, failing, take it
    // down with its data. Its containers or its data volume refuse the
    // install before anything changes there.
    // A private Sump sits beside the shared one, on ports free on the host,
    // refused before anything changes (FR-000375-sJpO9KMY).
    if (details.private) {
      const listing = await must(shell, "check the ports", PORTS_COMMAND, { timeoutMs: 20_000 });
      const used = usedPorts(listing.stdout);
      const taken = [details.sumpPort, details.fluentPort ?? 5141].filter((p) => used.has(p));
      if (taken.length) {
        throw new ProvisionError(
          "check the ports",
          `port ${taken.join(" and ")} ${taken.length > 1 ? "are" : "is"} in use on ${host}; nothing was changed`,
        );
      }
    }
    const existing = details.private
      ? { stdout: "" }
      : await must(shell, "use this host", SUMP_ON_HOST, { timeoutMs: 20_000 });
    if (existing.stdout.trim()) {
      // Running, it is joined, not replaced (FR-000368-sJpO9KMY); stopped, or
      // only its data, it is refused as before.
      const listed = await shell.exec(runningSumpsCommand(REMOTE_PROJECT), { timeoutMs: 20_000 });
      const running = listed.code === 0 ? parseRunningSumps(listed.stdout)[0] : undefined;
      if (running) throw new SharedSumpRuns(host, running.sumpPort);
      throw new ProvisionError("use this host", sumpAlreadyThere(host));
    }
    const prepared = await must(
      shell,
      "prepare the host",
      `if [ -e ${install.dir} ]; then echo there; fi; mkdir -p ${install.dir} && chmod 700 ${install.dir}`,
    );
    madeDir = prepared.stdout.trim() !== "there";
    // The image first: the socket's group is read with it (REQ-000024-sJpO9KMY).
    // A local image file is loaded on the host, and its image is the one run
    // (FEAT-000060-sJpO9KMY); otherwise the host has it or pulls it.
    if (choice.kind === "file") {
      log.info(`loading ${choice.path} on ${details.sshTarget}`);
      image = await (ctx.loadImage ?? loadImageFile)(shell, choice.path);
    }
    const quoted = shellQuote(image);
    const have = await shell.exec(
      `docker image inspect ${quoted} >/dev/null 2>&1 || docker pull ${quoted}`,
      {
        timeoutMs: 10 * 60_000,
      },
    );
    if (have.code !== 0 && choice.kind === "registry") {
      throw new ProvisionError(
        "get the Sump's image",
        `the host could not pull ${image}: ${have.stderr.trim() || "docker pull failed"}`,
      );
    }
    if (have.code !== 0) {
      log.warn(`the host could not pull the image (${have.stderr.trim()}); copying it over SSH`);
      await (ctx.streamImage ?? streamImageOverSsh)(shell, image, have.stderr);
    }
    const group = await must(
      shell,
      "find the Docker socket's group",
      `docker ${socketGroupArgs(image).map(shellQuote).join(" ")}`,
      { timeoutMs: 60_000 },
    );
    const compose = composeFile(
      image,
      details.sumpPort,
      parseSocketGroup(group.stdout),
      details.fluentPort,
    );
    checkComposeLoopback(compose);
    await must(shell, "write the compose file", `cat > ${install.dir}/docker-compose.yml`, {
      input: compose,
    });
    started = true;
    await must(shell, "start the Sump", `${composeCommand} up -d`, { timeoutMs: 5 * 60_000 });
    const healthy = `${composeCommand} exec -T sump python -c ${shellQuote(
      "import json,urllib.request;print(json.load(urllib.request.urlopen('http://127.0.0.1:8765/health'))['redis'])",
    )}`;
    const deadline = Date.now() + (ctx.healthTimeoutMs ?? 60_000);
    for (;;) {
      const result = await shell.exec(healthy, { timeoutMs: 10_000 });
      if (result.code === 0 && result.stdout.trim() === "True") break;
      if (Date.now() > deadline)
        throw new ProvisionError("wait for the Sump", "no healthy answer on the host");
      await sleep(ctx.pollMs ?? 2_000);
    }
    const user = userName(ctx.env);
    await must(
      shell,
      "make you its owner",
      `${composeCommand} exec -T sump python -m correlate_sump.users set-owner --user ${shellQuote(user)}`,
      { input: `${identity.publicKey}\n`, timeoutMs: 30_000 },
    );
    // Its deployer, never passed on, and whether it is kept on its host
    // (br-SUMP-000016-sJpO9KMY). Kept asked: a refusal fails the install;
    // otherwise an image without the command only goes unrecorded.
    const deployer = `${composeCommand} exec -T sump python -m correlate_sump.users set-deployer --user ${shellQuote(user)}${details.kept ? " --keep" : ""}`;
    if (details.kept) await must(shell, "keep it on its host", deployer, { timeoutMs: 30_000 });
    else {
      const recorded = await shell.exec(deployer, { timeoutMs: 30_000 });
      if (recorded.code !== 0) log.warn(`its deployer is not recorded: ${recorded.stderr.trim()}`);
    }
    if (details.private) {
      // Its access key, made by the Sump, which keeps only its hash; shown
      // once to its owner (FR-000376-sJpO9KMY) and never logged here.
      const made = await must(
        shell,
        "make its access key",
        `${composeCommand} exec -T sump python -m correlate_sump.access new`,
        { timeoutMs: 30_000 },
      );
      accessKey = made.stdout.trim();
      if (!accessKey) throw new ProvisionError("make its access key", "the Sump printed no key");
    }
    const pending: PendingSump = { id, details, hostKey: shell.hostKey, sshKeyId };
    ctx.pending.set(id, pending);
    log.info(`Sump ${id} provisioned on ${details.sshTarget}`);
    shell.close();
    shell = undefined;
    const key1 = accessKey ? { accessKey } : {};
    if (!ctx.forwards) return { ok: true, id, switched: false, ...key1 };
    // The first connect: through its own SSH forward, then the login
    // (br-SUMP-000007-sJpO9KMY, br-SUMP-000008-sJpO9KMY).
    const forward = ctx.forwards.ensure({
      id,
      sumpPort: details.sumpPort,
      ssh: { host, port: details.sshPort, username, key, knownHostKey: pending.hostKey },
    });
    if (!(await forward.waitUp(ctx.firstConnectTimeoutMs ?? 30_000))) {
      throw new ProvisionError(
        "connect for the first time",
        forward.lastError ?? "the SSH forward did not come up",
      );
    }
    try {
      await login({ name: id, baseUrl: forward.url as string }, user, identity.key, ctx.tokens);
    } catch (error) {
      throw new ProvisionError("log in", (error as Error).message);
    }
    ctx.catalog?.recordConnect({
      id,
      kind: "remote",
      name: details.name ?? details.sshTarget,
      sshTarget: details.sshTarget,
      sshPort: details.sshPort,
      sumpPort: details.sumpPort,
      user,
      hostKey: pending.hostKey,
      sshKeyId,
    });
    ctx.lifecycle.move(id, "active", `connected through SSH and logged in as ${user}`);
    ctx.pending.delete(id);
    let switched = false;
    if (options.switchTo && options.windowId !== undefined && ctx.active) {
      ctx.active.set(options.windowId, id);
      switched = true;
    }
    return { ok: true, id, switched, ...key1 };
  } catch (error) {
    const step = error instanceof ProvisionError ? error.step : "provision";
    const message =
      error instanceof ProvisionError ? error.reason : String((error as Error).message ?? error);
    log.warn(`remote provisioning of ${details.sshTarget} failed at "${step}": ${message}`);
    ctx.forwards?.stop(id);
    ctx.pending.delete(id);
    ctx.tokens.forget(id);
    // Nothing this install made stays on the host (br-SUMP-000007-sJpO9KMY):
    // its containers, and, when it made the folder, its data volume and folder.
    // A folder that was there before, and what is in it, is left alone.
    if (started || madeDir) {
      const cleanup =
        shell ??
        (sshKey
          ? await (ctx.connect ?? connectSsh)({
              host,
              port: details.sshPort,
              username,
              key: sshKey,
            }).catch(() => undefined)
          : undefined);
      if (started)
        await cleanup?.exec(`${composeCommand} down${madeDir ? " -v" : ""}`, {
          timeoutMs: 120_000,
        });
      if (madeDir) await cleanup?.exec(`rm -rf ${install.dir}`, { timeoutMs: 60_000 });
      if (cleanup !== shell) cleanup?.close();
    }
    if (imported) ctx.vault?.remove(sshKeyId);
    ctx.lifecycle.move(id, "retired", `provisioning failed at "${step}"`);
    if (error instanceof SharedSumpRuns) {
      const join = {
        sshTarget: details.sshTarget,
        sshPort: details.sshPort,
        sumpPort: error.sumpPort,
      };
      return { ok: false, step, message, join };
    }
    return { ok: false, step, message };
  } finally {
    shell?.close();
  }
}
