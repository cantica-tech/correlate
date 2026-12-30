/**
 * The app's main process, run by the extension (REQ-000133-sJpO9KMY,
 * FR-000416-sJpO9KMY): `main.cjs` in a process of its own on VS Code's Node.
 * It cannot share the extension host: it takes the whole console into its own
 * log, and Restart and Hard Reset end it to start again.
 */
import { type ChildProcess, fork } from "node:child_process";
import type { FromBackend, ToBackend } from "./protocol.js";

/** How long the app may take to put everything away before it is ended, in ms: VS Code gives an extension 5 s. */
const STOP_MS = 4_000;

/** What the extension gives a backend. */
export interface BackendOptions {
  /** The bundled `main.cjs`. */
  file: string;
  env: Record<string, string | undefined>;
  /** The vault's key (base64), or null for a passphrase vault. */
  key: string | null;
  onMessage(message: FromBackend): void;
  /** What it prints, for the output channel. */
  onOutput(text: string): void;
  /** It ended: with `relaunch`, it asked to be started again; without `asked`, it failed. */
  onExit(how: { relaunch: boolean; asked: boolean }): void;
}

/** One run of the app's main process. */
export class Backend {
  private readonly child: ChildProcess;
  private readonly exited: Promise<void>;
  /** What it said when it ended by itself. */
  private last: { relaunch: boolean } | undefined;
  private stopping = false;

  constructor(options: BackendOptions) {
    this.child = fork(options.file, [], {
      env: options.env as NodeJS.ProcessEnv,
      // Never the extension host's own flags, such as its debugger's port.
      execArgv: [],
      serialization: "advanced",
      stdio: ["ignore", "pipe", "pipe", "ipc"],
    });
    this.child.stdout?.setEncoding("utf8").on("data", options.onOutput);
    this.child.stderr?.setEncoding("utf8").on("data", options.onOutput);
    this.child.on("message", (message: FromBackend) => {
      if (message.t === "exit") this.last = { relaunch: message.relaunch };
      else options.onMessage(message);
    });
    this.exited = new Promise((resolve) => {
      let over = false;
      const end = () => {
        if (over) return;
        over = true;
        resolve();
        const asked = this.stopping || this.last !== undefined;
        options.onExit({ relaunch: this.last?.relaunch ?? false, asked });
      };
      this.child.on("error", (error) => {
        options.onOutput(`${error.message}\n`);
        // Never started: there is no exit to wait for.
        if (this.child.pid === undefined) end();
      });
      this.child.on("exit", end);
    });
    this.send({ t: "start", key: options.key });
  }

  /** Send to it, if it still runs. */
  send(message: ToBackend): void {
    if (this.child.connected) this.child.send(message, () => {});
  }

  /** Ask it to stop, and wait until it has; ended if it takes too long. */
  async stop(): Promise<void> {
    this.stopping = true;
    this.send({ t: "quit" });
    const timer = setTimeout(() => this.child.kill("SIGKILL"), STOP_MS);
    await this.exited;
    clearTimeout(timer);
  }
}
