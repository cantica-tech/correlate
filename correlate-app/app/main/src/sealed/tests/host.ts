/**
 * Hosts for the tests: each has a home folder on this computer, runs the
 * commands with its own `sh` there, and lets in exactly the keys its
 * `authorized_keys` holds, so what the app writes is what decides.
 */
import { execFile } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { publicKeyLine } from "../../identity/sshkey.js";
import type { SshConnect } from "../../provision/ssh.js";

/** The fingerprint every test host shows. */
export const HOST_KEY = "SHA256:abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG";

/** The test hosts of one test, by name. */
export class Hosts {
  /** Hosts that do not answer. */
  readonly down = new Set<string>();
  /** Hosts that take a key in but never let it log in. */
  readonly deaf = new Set<string>();
  logins: string[] = [];

  constructor(private readonly root: string) {}

  private file(host: string): string {
    return path.join(this.root, host, ".ssh", "authorized_keys");
  }

  /** What the host's `authorized_keys` holds. */
  keys(host: string): string {
    return readFileSync(this.file(host), "utf8");
  }

  /** A host whose `authorized_keys` is `text`. */
  add(host: string, text: string): void {
    mkdirSync(path.dirname(this.file(host)), { recursive: true });
    writeFileSync(this.file(host), text);
  }

  readonly connect: SshConnect = async (target) => {
    if (this.down.has(target.host)) throw new Error("connect ECONNREFUSED");
    if (target.knownHostKey && target.knownHostKey !== HOST_KEY)
      throw new Error("the host key changed");
    const blob = publicKeyLine(target.key).split(" ")[1] as string;
    const line = this.keys(target.host)
      .split("\n")
      .find((l) => l.split(" ")[1] === blob);
    if (!line || (this.deaf.has(target.host) && line.includes("correlate-export-")))
      throw new Error("All configured authentication methods failed");
    this.logins.push(target.host);
    return {
      hostKey: HOST_KEY,
      probePort: async () => "refused" as const,
      close: () => {},
      exec: (command, options = {}) =>
        new Promise((resolve) => {
          const child = execFile(
            "sh",
            ["-c", command],
            { env: { PATH: process.env.PATH, HOME: path.join(this.root, target.host) } },
            (error, stdout, stderr) =>
              resolve({
                code: error ? Number(error.code ?? 1) : 0,
                stdout,
                stderr,
                timedOut: false,
              }),
          );
          child.stdin?.end(options.input ?? "");
        }),
    };
  };
}
