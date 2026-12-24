/**
 * Each installed Sump's own log, followed live (REQ-000123-sJpO9KMY,
 * br-DIAG-000004-sJpO9KMY): the local Sump's by Docker here
 * (`follow.ts`), a remote one's over SSH with its install's key. Every line
 * goes into the own log, classified (br-DIAG-000003-sJpO9KMY), and into the
 * Sump's `SumpLogBook` ring, which "Show Sump Log"'s tab reads and follows.
 *
 * A remote Sump is followed only when its install is in its SSH user's home
 * (`findInstall`): one the user installed. A Sump they only joined, as
 * another OS user, is found not installed and left alone.
 */
import type { SumpEntry } from "../catalog/catalog.js";
import { composeOf, findInstall, type RemoteInstall } from "../provision/remote.js";
import { type RemoteShell, shellQuote } from "../provision/ssh.js";
import { isRoutineSumpLine } from "./classify.js";
import type { OwnLog } from "./ownlog.js";

/** How many lines each Sump's ring keeps for its tab. */
export const SUMP_LOG_KEEP = 5_000;

/** One line of a Sump's log, as its tab shows it. */
export interface SumpLogLine {
  /** When the Sump wrote it (Docker's timestamp), or when it was read. */
  at: string;
  level: "INFO" | "ERROR";
  text: string;
}

/**
 * Where a Sump's follow stands: `starting` (not yet read), `following`,
 * `unreachable` (tried again quietly), `not-installed` (not this user's
 * install: not followed), `stopped` (uninstalled or the app quitting).
 */
export type SumpLogState = "starting" | "following" | "unreachable" | "not-installed" | "stopped";

/** A Sump's log as its tab reads it. */
export interface SumpLogView {
  state: SumpLogState;
  /** Why it is unreachable or not followed, in words. */
  detail: string | null;
  lines: SumpLogLine[];
}

/** What a change to the book says: a new line, or a new state. */
export type SumpLogChange =
  | { id: string; line: SumpLogLine }
  | { id: string; state: SumpLogState; detail: string | null };

/** The latest lines and the follow's state of every followed Sump. */
export class SumpLogBook {
  private readonly rings = new Map<string, SumpLogLine[]>();
  private readonly states = new Map<string, { state: SumpLogState; detail: string | null }>();
  private readonly listeners = new Set<(change: SumpLogChange) => void>();

  constructor(private readonly keep = SUMP_LOG_KEEP) {}

  /** Keep a line of Sump `id`, classified; told to listeners. */
  add(id: string, text: string, at = new Date().toISOString()): SumpLogLine {
    const line: SumpLogLine = { at, level: isRoutineSumpLine(text) ? "INFO" : "ERROR", text };
    const ring = this.rings.get(id) ?? [];
    if (!this.rings.has(id)) this.rings.set(id, ring);
    ring.push(line);
    if (ring.length > this.keep) ring.splice(0, ring.length - this.keep);
    for (const listener of [...this.listeners]) listener({ id, line });
    return line;
  }

  /** Set Sump `id`'s state; told to listeners when it changes. */
  setState(id: string, state: SumpLogState, detail: string | null = null): void {
    const was = this.states.get(id);
    if (was?.state === state && was.detail === detail) return;
    this.states.set(id, { state, detail });
    for (const listener of [...this.listeners]) listener({ id, state, detail });
  }

  /** Sump `id`'s state, or undefined when it was never followed. */
  state(id: string): SumpLogState | undefined {
    return this.states.get(id)?.state;
  }

  /** Sump `id`'s state and kept lines (a copy). */
  get(id: string): SumpLogView {
    const s = this.states.get(id);
    return {
      state: s?.state ?? "stopped",
      detail: s?.detail ?? null,
      lines: [...(this.rings.get(id) ?? [])],
    };
  }

  /** Hear every change; returns the function that stops listening. */
  onChange(listener: (change: SumpLogChange) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}

/**
 * Docker's `--timestamps` stamp made comparable as a string: its fraction
 * padded to 9 digits (`2026-12-24T01:02:03.5Z` and `…03.500000000Z` alike).
 */
export function stampKey(stamp: string): string {
  return stamp.replace(
    /(?:\.(\d+))?Z$/,
    (_m, f: string | undefined) => `.${(f ?? "").padEnd(9, "0")}Z`,
  );
}

/** `<stamp> <text>` as `docker logs --timestamps` writes it; null when not so. */
export function splitStamp(line: string): { stamp: string; text: string } | null {
  const m = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z) ?(.*)$/.exec(line);
  return m ? { stamp: m[1] as string, text: m[2] as string } : null;
}

/** The command that prints the Sump service's container id in `install`. */
export function sumpContainerCommand(install: RemoteInstall): string {
  return `${composeOf(install)} ps -q sump`;
}

/**
 * The command that follows `container`'s log with Docker's timestamps, from
 * now (`since` "0s") or from the last line read, to go on after a drop.
 */
export function followCommand(container: string, since: string): string {
  return `docker logs --follow --timestamps --since ${shellQuote(since)} ${shellQuote(container)}`;
}

/** What following the remote Sumps needs. */
export interface RemoteFollowDeps {
  /** The live remote Sumps the app knows (sub-Sumps left out: no SSH of their own). */
  entries: () => SumpEntry[];
  /** An SSH shell to `entry`'s host with its install's key, pinned host key, keepalive. */
  open: (entry: SumpEntry) => Promise<RemoteShell>;
  /** The install serving `sumpPort` in the SSH user's home; `findInstall`. */
  find?: (shell: RemoteShell, sumpPort: number) => Promise<RemoteInstall | undefined>;
  book: SumpLogBook;
  ownLog: Pick<OwnLog, "write">;
  /** After a drop or an unreachable host; 30 s. */
  retryMs?: number;
  /** After finding a Sump not this user's install; an hour. */
  notInstalledRetryMs?: number;
  setTimer?: (run: () => void, ms: number) => unknown;
  clearTimer?: (timer: unknown) => void;
}

/** One remote Sump's follow. */
class RemoteFollower {
  private stopped = false;
  private shell: RemoteShell | null = null;
  private endStream: (() => void) | null = null;
  private timer: unknown = null;
  /** The last line's stamp key, to go on after a drop without a line twice. */
  private last: string | null = null;
  private lastStamp: string | null = null;
  private rest = "";

  constructor(
    private entry: SumpEntry,
    private readonly deps: RemoteFollowDeps,
  ) {}

  /** The entry changed (renamed, a new key): the next attempt uses it. */
  update(entry: SumpEntry): void {
    this.entry = entry;
  }

  start(): void {
    this.deps.book.setState(this.entry.id, "starting");
    void this.attempt();
  }

  stop(): void {
    this.stopped = true;
    this.endStream?.();
    this.endStream = null;
    this.closeShell();
    if (this.timer !== null) (this.deps.clearTimer ?? clearTimeout)(this.timer as never);
    this.timer = null;
    this.deps.book.setState(this.entry.id, "stopped");
  }

  private get name(): string {
    return this.entry.name;
  }

  private closeShell(): void {
    try {
      this.shell?.close();
    } catch {
      // already gone
    }
    this.shell = null;
  }

  private later(ms: number): void {
    if (this.stopped) return;
    const set = this.deps.setTimer ?? ((run, wait) => setTimeout(run, wait).unref());
    this.timer = set(() => {
      this.timer = null;
      void this.attempt();
    }, ms);
  }

  /** Not reachable now: said once per outage in the own log, tried again quietly. */
  private unreachable(why: string): void {
    this.closeShell();
    if (this.stopped) return;
    if (this.deps.book.state(this.entry.id) !== "unreachable") {
      this.deps.ownLog.write(
        "INFO",
        `sump ${this.name}: its log is not followed now (${why}); trying again`,
      );
    }
    this.deps.book.setState(this.entry.id, "unreachable", why);
    this.later(this.deps.retryMs ?? 30_000);
  }

  private async attempt(): Promise<void> {
    if (this.stopped) return;
    let shell: RemoteShell;
    try {
      shell = await this.deps.open(this.entry);
    } catch (error) {
      return this.unreachable((error as Error).message);
    }
    if (this.stopped) return void shell.close();
    this.shell = shell;
    let install: RemoteInstall | undefined;
    try {
      install = await (this.deps.find ?? findInstall)(shell, this.entry.sumpPort);
    } catch (error) {
      return this.unreachable((error as Error).message);
    }
    if (this.stopped) return this.closeShell();
    if (!install) {
      this.closeShell();
      this.deps.book.setState(
        this.entry.id,
        "not-installed",
        "not installed by this user on its host",
      );
      return this.later(this.deps.notInstalledRetryMs ?? 60 * 60_000);
    }
    const ps = await shell.exec(sumpContainerCommand(install), { timeoutMs: 30_000 });
    const container = ps.code === 0 ? ps.stdout.trim().split("\n")[0] : "";
    if (!container) return this.unreachable("its container is not running");
    if (!shell.stream) return this.unreachable("this connection cannot follow a log");
    if (this.stopped) return this.closeShell();
    this.rest = "";
    this.endStream = shell.stream(
      followCommand(container, this.lastStamp ?? "0s"),
      (chunk) => this.read(chunk),
      (code) => {
        this.endStream = null;
        this.unreachable(
          code === null ? "the connection dropped" : `the follow ended (exit ${code})`,
        );
      },
    );
    if (this.deps.book.state(this.entry.id) !== "following") {
      this.deps.ownLog.write(
        "INFO",
        `sump ${this.name}: following its log on ${this.entry.sshTarget}`,
      );
    }
    this.deps.book.setState(this.entry.id, "following");
  }

  /** Lines of the follow: each once, into the own log and the ring. */
  private read(chunk: string): void {
    const lines = (this.rest + chunk).split("\n");
    this.rest = lines.pop() ?? "";
    for (const raw of lines) {
      const line = raw.replace(/\r$/, "");
      if (!line.trim()) continue;
      const stamped = splitStamp(line);
      if (stamped) {
        const key = stampKey(stamped.stamp);
        // Going on after a drop from the last stamp repeats that second's lines.
        if (this.last !== null && key <= this.last) continue;
        this.last = key;
        this.lastStamp = stamped.stamp;
      }
      const text = stamped ? stamped.text : line;
      if (!text.trim()) continue;
      const kept = this.deps.book.add(this.entry.id, text, stamped?.stamp);
      this.deps.ownLog.write(kept.level, `sump ${this.name}: ${text}`);
    }
  }
}

/**
 * Every live remote Sump followed while the app runs (FR-000380-sJpO9KMY):
 * `sync` starts the new ones and stops the gone ones; `stop` ends them all.
 */
export class RemoteSumpLogs {
  private readonly followers = new Map<string, RemoteFollower>();

  constructor(private readonly deps: RemoteFollowDeps) {}

  /** Follow every live remote Sump, and only those. */
  sync(): void {
    const live = new Map(
      this.deps
        .entries()
        .filter((e) => e.kind === "remote" && !e.retiredAt && e.sshTarget)
        .map((e) => [e.id, e] as const),
    );
    for (const [id, follower] of this.followers) {
      if (!live.has(id)) {
        follower.stop();
        this.followers.delete(id);
      }
    }
    for (const [id, entry] of live) {
      const known = this.followers.get(id);
      if (known) known.update(entry);
      else {
        const follower = new RemoteFollower(entry, this.deps);
        this.followers.set(id, follower);
        follower.start();
      }
    }
  }

  /** The Sumps followed now. */
  ids(): string[] {
    return [...this.followers.keys()];
  }

  /** Stop every follow (the app quitting). */
  stop(): void {
    for (const follower of this.followers.values()) follower.stop();
    this.followers.clear();
  }
}

export const SUMP_LOG_GET_CHANNEL = "sumplog:get";
export const SUMP_LOG_CHANGED_EVENT = "sumplog:changed";

/**
 * Answer `sumplog:get` (a Sump id) with its `SumpLogView`, and tell every
 * window each change (`send(SUMP_LOG_CHANGED_EVENT, change)`).
 */
export function registerSumpLogIpc(
  ipcMain: import("../sump/ipc.js").IpcMainLike,
  book: SumpLogBook,
  send: (channel: string, change: SumpLogChange) => void,
): () => void {
  ipcMain.handle(SUMP_LOG_GET_CHANNEL, (_event, id) => {
    if (typeof id !== "string" || id.length === 0 || id.length > 200) {
      return { state: "stopped", detail: null, lines: [] } satisfies SumpLogView;
    }
    return book.get(id);
  });
  return book.onChange((change) => send(SUMP_LOG_CHANGED_EVENT, change));
}
