/**
 * The local Sump's container log, followed into the own log while the app
 * runs (REQ-000048-sJpO9KMY, decided in FEAT-000050-sJpO9KMY): `docker logs
 * --follow --since 0s` on the container of compose project
 * `correlate-sump-local`, service `sump`; each line classified
 * (`classify.ts`). No local Sump, or Docker gone: tried again later, quietly.
 * A remote Sump's log is fetched only by Ship Logs (Item 51).
 */
import { type ChildProcess, spawn } from "node:child_process";
import { dockerRefused, onDockerRefused } from "../provision/dockerpolicy.js";
import { LOCAL_PROJECT } from "../provision/local.js";
import { isRoutineSumpLine } from "./classify.js";
import type { OwnLog } from "./ownlog.js";

/** What following needs: running a command, and its lines. */
export interface FollowDeps {
  /** The local Sump's container id, or null when it is not running. */
  container: () => Promise<string | null>;
  /** Follow `container`'s log from now: each line, then the end. */
  follow: (container: string, onLine: (line: string) => void, onEnd: () => void) => () => void;
  retryMs?: number;
  setTimer?: (run: () => void, ms: number) => unknown;
}

/** One line of the Sump into the own log, at its level. */
export function sumpLine(log: OwnLog, line: string): void {
  if (!line.trim()) return;
  log.write(isRoutineSumpLine(line) ? "INFO" : "ERROR", `sump: ${line}`);
}

/**
 * What else hears the local Sump's log: "Show Sump Log"'s book
 * (REQ-000123-sJpO9KMY), each line and whether it is followed now.
 */
export interface LocalFollowHooks {
  onLine?: (line: string) => void;
  onState?: (following: boolean) => void;
}

/** Follow the local Sump into `log` until the returned stop is called. */
export function followLocalSump(
  log: OwnLog,
  deps: FollowDeps,
  hooks: LocalFollowHooks = {},
): () => void {
  let stopped = false;
  let stopFollow: (() => void) | null = null;
  const retry = () => {
    if (stopped) return;
    (deps.setTimer ?? ((run, ms) => setTimeout(run, ms).unref()))(attempt, deps.retryMs ?? 30_000);
  };
  const attempt = () => {
    if (stopped) return;
    void deps.container().then(
      (id) => {
        if (stopped) return;
        if (!id) {
          hooks.onState?.(false);
          return retry();
        }
        hooks.onState?.(true);
        stopFollow = deps.follow(
          id,
          (line) => {
            sumpLine(log, line);
            if (line.trim()) hooks.onLine?.(line);
          },
          () => {
            stopFollow = null;
            hooks.onState?.(false);
            retry();
          },
        );
      },
      () => retry(),
    );
  };
  attempt();
  return () => {
    stopped = true;
    stopFollow?.();
  };
}

/**
 * The real Docker: the container by its compose labels, its log by `docker
 * logs`. While Docker is refused on this computer there is no local Sump to
 * follow, and `docker` is not run (br-CONN-000010-sJpO9KMY).
 */
export const dockerFollow: Pick<FollowDeps, "container" | "follow"> = {
  container: () =>
    new Promise((resolve) => {
      if (dockerRefused()) {
        resolve(null);
        return;
      }
      const child = spawn("docker", [
        "ps",
        "-q",
        "--filter",
        `label=com.docker.compose.project=${LOCAL_PROJECT}`,
        "--filter",
        "label=com.docker.compose.service=sump",
      ]);
      let out = "";
      child.stdout.on("data", (chunk) => {
        out += String(chunk);
      });
      child.on("error", () => resolve(null));
      child.on("close", () => resolve(out.trim().split("\n")[0] || null));
    }),
  follow: (container, onLine, onEnd) => {
    const child: ChildProcess = spawn("docker", ["logs", "--follow", "--since", "0s", container]);
    let rest = "";
    const read = (chunk: Buffer) => {
      const lines = (rest + String(chunk)).split("\n");
      rest = lines.pop() ?? "";
      for (const line of lines) onLine(line.replace(/\r$/, ""));
    };
    // The Sump writes to both; its level, not the stream, says what a line is.
    child.stdout?.on("data", read);
    child.stderr?.on("data", read);
    // Docker refused while following: the follow ends, and is not tried again.
    const forget = onDockerRefused(() => child.kill());
    const end = () => {
      forget();
      onEnd();
    };
    child.on("error", end);
    child.on("close", end);
    return () => {
      forget();
      child.kill();
    };
  },
};
