/**
 * "Never use Docker on this computer" (REQ-000122-sJpO9KMY,
 * br-CONN-000010-sJpO9KMY): a preference, also asked on the first start,
 * that keeps the app from running `docker` here even when Docker answers
 * (a licence or a company's policy may forbid it). While it is on, every
 * place that would run `docker` on this computer asks `dockerRefused()`
 * first: the provisioning runner, the image copy over SSH and the local
 * Sump's log follow. Sumps are then installed on a host over SSH only.
 *
 * The switch is process-wide: the main process has one computer and one
 * preference, and the places that run `docker` are far apart.
 *
 * - `docker:get`: `{ refused, ask }`, `ask` when the first start should ask.
 * - `docker:set` (true or false): keep the choice; its state after.
 */
import type { IpcMainLike } from "../sump/ipc.js";

export const DOCKER_GET_CHANNEL = "docker:get";
export const DOCKER_SET_CHANNEL = "docker:set";

/** The settings part the choice is kept under: `{ refused: boolean }`. */
export const DOCKER_PART = "docker";

/** What the user is told when the app would have run `docker`. */
export const DOCKER_REFUSED_MESSAGE =
  "Docker is not used on this computer (Preferences > Settings: Never use Docker on this computer)";

let refused = false;
const whenRefused = new Set<() => void>();

/** Whether Docker is refused on this computer. */
export function dockerRefused(): boolean {
  return refused;
}

/** Refuse Docker here (true) or allow it (false), for the whole process. */
export function refuseDocker(on: boolean): void {
  const was = refused;
  refused = on;
  if (on && !was) for (const stop of [...whenRefused]) stop();
}

/**
 * Call `stop` when Docker becomes refused: a `docker` process already
 * running here ends then. Returns the function that forgets `stop`.
 */
export function onDockerRefused(stop: () => void): () => void {
  whenRefused.add(stop);
  return () => whenRefused.delete(stop);
}

/** The choice as kept: true or false, or undefined when never made. */
export function parseDockerPart(value: unknown): boolean | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const r = (value as { refused?: unknown }).refused;
  return typeof r === "boolean" ? r : undefined;
}

/** The Settings pane's and the first start's view of the choice. */
export interface DockerChoice {
  /** Docker is never run on this computer. */
  refused: boolean;
  /** The first start should ask: no Sump known yet, and never chosen. */
  ask: boolean;
  /**
   * No Sump is known yet: after the first start's answer "Never Use Docker
   * Here", the app then opens New Log Sump… (FR-000384-sJpO9KMY).
   */
  noSump: boolean;
}

/** What the channels need. */
export interface DockerPolicyDeps {
  settings: { part(key: string): unknown; setPart(key: string, value: unknown): void };
  /** Whether the Sump catalog is empty (a first start). */
  firstStart: () => boolean;
  /** Told once when the choice changes, for the own log. */
  log?: (text: string) => void;
}

/**
 * Load the kept choice into the process-wide switch, at start, before
 * anything here could run `docker`. A choice never made holds Docker refused
 * until `releaseUnlessAsking` knows whether the first start asks: nothing
 * runs `docker` before the user answered. Whether Docker was chosen refused.
 */
export function loadDockerPolicy(settings: DockerPolicyDeps["settings"]): boolean {
  const kept = parseDockerPart(settings.part(DOCKER_PART));
  refuseDocker(kept !== false);
  return kept === true;
}

/**
 * Once the catalog is open: a choice never made, on a start that does not ask
 * (Sumps known, as before this preference existed), allows Docker; on a first
 * start Docker stays refused until the question is answered.
 */
export function releaseUnlessAsking(deps: DockerPolicyDeps): void {
  const kept = parseDockerPart(deps.settings.part(DOCKER_PART));
  if (kept === undefined && !deps.firstStart()) refuseDocker(false);
}

/** The choice as kept (on only when chosen) and whether to ask it now. */
export function dockerChoice(deps: DockerPolicyDeps): DockerChoice {
  const kept = parseDockerPart(deps.settings.part(DOCKER_PART));
  const noSump = deps.firstStart();
  return { refused: kept === true, ask: kept === undefined && noSump, noSump };
}

/** Keep the choice `on` (true: refuse Docker); anything else is refused. */
export function setDockerChoice(on: unknown, deps: DockerPolicyDeps): DockerChoice {
  if (typeof on !== "boolean") throw new Error("the choice is true or false");
  const was = parseDockerPart(deps.settings.part(DOCKER_PART)) === true;
  deps.settings.setPart(DOCKER_PART, { refused: on });
  if (on !== was) {
    deps.log?.(
      on ? "Docker is now refused on this computer" : "Docker may now be used on this computer",
    );
  }
  refuseDocker(on);
  return dockerChoice(deps);
}

/** Answer `docker:get` and `docker:set`. */
export function registerDockerPolicyIpc(ipcMain: IpcMainLike, deps: DockerPolicyDeps): void {
  ipcMain.handle(DOCKER_GET_CHANNEL, () => dockerChoice(deps));
  ipcMain.handle(DOCKER_SET_CHANNEL, (_event, on) => {
    try {
      return { ok: true, ...setDockerChoice(on, deps) };
    } catch (error) {
      return { ok: false, message: (error as Error).message };
    }
  });
}
