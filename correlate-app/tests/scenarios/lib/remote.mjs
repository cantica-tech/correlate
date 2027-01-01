/**
 * The test host, reached over SSH: its fixtures (`host/fixtures.sh`, copied
 * to ~/correlate-scenarios there), the Docker logs a scenario compares with,
 * and the tunnel that lets the app reach the VM behind it.
 */
import { execFileSync, spawn } from "node:child_process";
import { homedir, userInfo } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** The test host, `SCN_HOST`; empty when not given, and no scenario can run. */
export const HOST = process.env.SCN_HOST ?? "";
/** Who logs in there, `SCN_USER`; by default, this computer's user's name. */
export const USER = process.env.SCN_USER || userInfo().username;
/** The private key the app and these calls use, `SCN_KEY`. */
export const KEY = process.env.SCN_KEY || path.join(homedir(), ".ssh", "id_rsa");
/** The local port of the tunnel to the VM's SSH. */
export const TUNNEL_PORT = 2222;

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SSH = ["-o", "BatchMode=yes", "-o", "ConnectTimeout=15", "-o", "ServerAliveInterval=15", "-i", KEY];

/** Run `command` on the test host; its stdout, trimmed. Throws on failure. */
export function onHost(command, { timeoutMs = 30 * 60_000 } = {}) {
  if (!HOST) throw new Error("SCN_HOST is not set: the test host's name or address (README.md, Running)");
  return execFileSync("ssh", [...SSH, `${USER}@${HOST}`, command], {
    encoding: "utf8",
    timeout: timeoutMs,
    maxBuffer: 64 * 1024 * 1024,
  }).trim();
}

/** Quote `s` for the remote shell. */
const q = (s) => `'${String(s).replaceAll("'", `'\\''`)}'`;

/** Run `fixtures.sh` with `args` on the test host. */
export function fx(...args) {
  return onHost(`~/correlate-scenarios/fixtures.sh ${args.map(q).join(" ")}`);
}

/** Copy `host/` to ~/correlate-scenarios on the test host. */
export function syncFixtures() {
  onHost("mkdir -p ~/correlate-scenarios");
  execFileSync("scp", [...SSH, "-q", "-r", `${path.join(HERE, "..", "host")}/.`, `${USER}@${HOST}:correlate-scenarios/`]);
}

/**
 * Lines a container wrote between `since` and `until` (Dates), as
 * `{ ts, text }`; `where` is "host" or "vm".
 */
export function dockerLines(where, name, since, until) {
  const out = fx(where === "vm" ? "vm-logs" : "logs", name, since.toISOString(), until.toISOString());
  return out
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const at = line.indexOf(" ");
      return { ts: line.slice(0, at), text: line.slice(at + 1) };
    })
    .filter((l) => !Number.isNaN(Date.parse(l.ts)));
}

/**
 * Keep both machines awake for as long as this process runs: `caffeinate`
 * here (tied to this process), and an idle inhibitor on the test host, a
 * laptop that suspends when idle (an SSH session may block idling, not
 * sleep). `release()` ends both.
 */
export function stayAwake() {
  const here = spawn("caffeinate", ["-i", "-s", "-d", "-w", String(process.pid)], { stdio: "ignore" });
  // The inhibitor lasts as long as its SSH session's stdin stays open: when
  // this process ends, stdin closes, `cat` ends, and the inhibitor with it
  // (killing ssh alone leaves a remote command without a terminal running).
  const there = spawn(
    "ssh",
    [...SSH, `${USER}@${HOST}`, 'systemd-inhibit --what=idle --who=correlate-scenarios --why="live scenarios running" --mode=block cat'],
    { stdio: ["pipe", "ignore", "ignore"] },
  );
  return {
    release: () => {
      here.kill();
      there.stdin.end();
    },
  };
}

/**
 * Follow a host container's log from now on (`docker logs -f`), for a
 * container whose plain `docker logs` read is stale (the host's own
 * loggingalot, since the host's suspend and reboot: its follow shows new
 * lines, its plain read stops). `stop()` gives the lines as `{ ts, text }`.
 */
export function captureLines(name) {
  const child = spawn(
    "ssh",
    [...SSH, `${USER}@${HOST}`, `docker logs -f --timestamps --since 0s ${name} 2>&1`],
    { stdio: ["ignore", "pipe", "ignore"] },
  );
  let out = "";
  child.stdout.on("data", (d) => {
    out += d;
  });
  return {
    stop: () => {
      child.kill();
      return out
        .split("\n")
        .filter(Boolean)
        .map((line) => {
          const at = line.indexOf(" ");
          return { ts: line.slice(0, at), text: line.slice(at + 1) };
        })
        .filter((l) => !Number.isNaN(Date.parse(l.ts)));
    },
  };
}

/**
 * A tunnel from 127.0.0.1:TUNNEL_PORT to `target`:22 through the test host
 * (the VM is behind it, on Multipass's NAT); `close()` ends it.
 */
export async function openTunnel(target) {
  const child = spawn(
    "ssh",
    [...SSH, "-N", "-o", "ExitOnForwardFailure=yes", "-L", `127.0.0.1:${TUNNEL_PORT}:${target}:22`, `${USER}@${HOST}`],
    { stdio: "ignore" },
  );
  await new Promise((r) => setTimeout(r, 3_000));
  if (child.exitCode !== null) throw new Error(`the tunnel to ${target} closed at once (${child.exitCode})`);
  return { close: () => child.kill() };
}

/** Whether no Sump (container, image or folder) is left on the test host. */
export function hostHasNoSump() {
  const left = onHost(
    'docker ps -a --format "{{.Names}}" | grep -i correlate-sump; docker images --format "{{.Repository}}" | grep -i correlate-sump; ls -d ~/.correlate-sump* 2>/dev/null; true',
  );
  return left === "" ? true : left;
}

/** Whether no Sump is left in the VM. */
export function vmHasNoSump() {
  const left = onHost(
    'multipass exec scn-vm -- bash -c \'docker ps -a --format "{{.Names}}" | grep -i correlate-sump; ls -d ~/.correlate-sump* 2>/dev/null; true\'',
  );
  return left === "" ? true : left;
}
