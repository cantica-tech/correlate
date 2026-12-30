/**
 * What to offer at startup (br-CONN-000006-sJpO9KMY) and a new Sump's details
 * (br-CONN-000003-sJpO9KMY), REQ-000014-sJpO9KMY Requirements 1 and 2.
 */
import type { Catalog } from "../catalog/catalog.js";
import { dockerRefused } from "./dockerpolicy.js";
import type { Runner } from "./runner.js";

/** What the Add Sump flow can offer. */
export type Offer = "local" | "remote" | "skip";

/** The startup plan. */
/**
 * What every provisioning gives the Sump beyond its own container, said
 * plainly before the user confirms (decided in FEAT-000025-sJpO9KMY).
 */
export const PROVISIONING_NOTICES = [
  "The Sump gets its host's Docker socket, so it can watch the host's containers: it can run any Docker command on that host.",
] as const;

export interface StartupPlan {
  /** No live Sump in the catalog. */
  firstRun: boolean;
  /** What provisioning a Sump gives it, for the screen to say before the user confirms. */
  notices: readonly string[];
  /** Docker answers on this machine. */
  docker: boolean;
  offers: Offer[];
}

/** The command that says whether Docker Compose v2 is there (br-SUMP-000012-sJpO9KMY). */
export const COMPOSE_VERSION = ["compose", "version"];

/**
 * What an install says when Docker Compose v2 is missing `where` ("on this
 * machine", "on box.example.org"): what is missing and what to install, in
 * place of Docker's own "unknown shorthand flag" (BUG-000115-sJpO9KMY).
 */
export function composeMissing(where: string): string {
  return (
    `Docker Compose v2 is not installed ${where}: \`docker compose version\` fails. ` +
    "Install the Compose plugin (the docker-compose-v2 or docker-compose-plugin package, " +
    "or Docker Desktop), then try again."
  );
}

/** Whether Docker Compose v2 answers here (`docker compose version`, within 10 s). */
export async function composeAvailable(run: Runner): Promise<boolean> {
  const result = await run("docker", COMPOSE_VERSION, { timeoutMs: 10_000 });
  return result.code === 0;
}

/** Whether Docker answers here (`docker version`, within 10 s). */
export async function dockerAvailable(run: Runner): Promise<boolean> {
  const result = await run("docker", ["version", "--format", "{{.Server.Version}}"], {
    timeoutMs: 10_000,
  });
  return result.code === 0 && result.stdout.trim() !== "";
}

/**
 * What to offer: a local Sump only with Docker; a remote Sump always; Skip
 * only on a first run with Docker (br-CONN-000006). While Docker is refused
 * on this computer (`refused`, br-CONN-000010-sJpO9KMY) it is not even asked.
 */
export async function startupPlan(
  catalog: Catalog | undefined,
  run: Runner,
  refused: () => boolean = dockerRefused,
): Promise<StartupPlan> {
  const firstRun = (catalog?.list() ?? []).length === 0;
  const docker = refused() ? false : await dockerAvailable(run);
  const offers: Offer[] = [];
  if (docker) offers.push("local");
  offers.push("remote");
  if (firstRun && docker) offers.push("skip");
  return { firstRun, docker, offers, notices: PROVISIONING_NOTICES };
}

/** A new remote Sump's details, checked. */
export interface RemoteDetails {
  name?: string;
  /** `host` or `user@host`. */
  sshTarget: string;
  sshPort: number;
  sumpPort: number;
  /**
   * A private Sump (FR-000375-sJpO9KMY): its own folder and Compose project,
   * behind an access key; the host's shared Sump when left out.
   */
  private?: boolean;
  /** A private Sump's log input port; the shared Sump's is 5140. */
  fluentPort?: number;
  /**
   * Kept on its host until its deployer removes it (br-SUMP-000016-sJpO9KMY):
   * deleting it, or its project, only takes it out of the project.
   */
  kept?: boolean;
}

/** Details the Add Sump flow refuses, with the reason. */
export class DetailsError extends Error {
  override readonly name = "DetailsError";
}

const HOST =
  /^(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,62}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,62}[A-Za-z0-9])?)*|\[[0-9A-Fa-f:.]+\])$/;
const USER = /^[A-Za-z0-9._][A-Za-z0-9._-]{0,63}$/;

function portOf(value: unknown, fallback: number, what: string): number {
  if (value === undefined || value === null || value === "") return fallback;
  const n = typeof value === "string" ? Number(value) : value;
  if (typeof n !== "number" || !Number.isInteger(n) || n < 1 || n > 65535) {
    throw new DetailsError(`${what} must be a whole number from 1 to 65535.`);
  }
  return n;
}

/**
 * Check a new remote Sump's details before anything runs
 * (br-CONN-000003): the SSH target is `host` or `user@host` of plain
 * characters (an IPv6 address in brackets), ports are 1-65535 (SSH 22 and
 * Sump 8765 by default).
 */
export function checkRemoteDetails(input: unknown): RemoteDetails {
  const raw = (input ?? {}) as Record<string, unknown>;
  const target = typeof raw.sshTarget === "string" ? raw.sshTarget.trim() : "";
  const at = target.lastIndexOf("@");
  const user = at === -1 ? undefined : target.slice(0, at);
  const host = at === -1 ? target : target.slice(at + 1);
  if (!target || !HOST.test(host) || (user !== undefined && !USER.test(user))) {
    throw new DetailsError(
      'The SSH target must be "host" or "user@host", with letters, digits, dots and dashes only.',
    );
  }
  const details: RemoteDetails = {
    sshTarget: target,
    sshPort: portOf(raw.sshPort, 22, "The SSH port"),
    sumpPort: portOf(raw.sumpPort, 8765, "The Sump port"),
  };
  if (typeof raw.name === "string" && raw.name.trim()) details.name = raw.name.trim().slice(0, 100);
  if (raw.kept === true) details.kept = true;
  if (raw.private === true) {
    details.private = true;
    details.fluentPort = portOf(raw.fluentPort, 5141, "The log input port");
    if (details.fluentPort === details.sumpPort) {
      throw new DetailsError("The Sump port and the log input port must differ.");
    }
  }
  return details;
}
