/**
 * Each installed Sump's own log followed live (REQ-000123-sJpO9KMY,
 * br-DIAG-000004-sJpO9KMY): a remote Sump's container log over SSH into the
 * own log, classified, each line once, tried again quietly, joined Sumps left
 * alone (TEST-000381-sJpO9KMY); the book "Show Sump Log"'s tab reads, its
 * channel and the local Sump's lines (TEST-000382-sJpO9KMY).
 */
import { describe, expect, it, vi } from "vitest";
import type { SumpEntry } from "../../catalog/catalog.js";
import type { RemoteInstall } from "../../provision/remote.js";
import type { RemoteShell } from "../../provision/ssh.js";
import { followLocalSump } from "../follow.js";
import {
  followCommand,
  RemoteSumpLogs,
  registerSumpLogIpc,
  SUMP_LOG_CHANGED_EVENT,
  SUMP_LOG_GET_CHANNEL,
  SumpLogBook,
  splitStamp,
  stampKey,
} from "../sumplogs.js";

/** A remote Sump in the catalog. */
function entry(id = "s1", more: Partial<SumpEntry> = {}): SumpEntry {
  return {
    id,
    name: `Sump ${id}`,
    kind: "remote",
    sumpPort: 8765,
    sshTarget: "ops@box",
    sshPort: 22,
    addedAt: "2026-12-24T00:00:00Z",
    lastConnectedAt: "2026-12-24T00:00:00Z",
    ...more,
  };
}

const INSTALL: RemoteInstall = { dir: "~/.correlate-sump", project: "correlate-sump" };

/** A fake host: answers the container id; its follows are driven by the test. */
function host() {
  const follows: {
    command: string;
    data: (chunk: string) => void;
    end: (code: number | null) => void;
    ended: boolean;
  }[] = [];
  const shell: RemoteShell = {
    hostKey: "SHA256:host",
    exec: async (command) => ({
      code: 0,
      stdout: command.includes("ps -q sump") ? "c0ffee\n" : "",
      stderr: "",
      timedOut: false,
    }),
    probePort: async () => "open" as const,
    stream: (command, data, end) => {
      const f = { command, data, end, ended: false };
      follows.push(f);
      return () => {
        f.ended = true;
      };
    },
    close: vi.fn(),
  };
  return { shell, follows };
}

/** Timers run by hand. */
function timers() {
  const pending: { run: () => void; ms: number }[] = [];
  return {
    pending,
    setTimer: (run: () => void, ms: number) => {
      const t = { run, ms };
      pending.push(t);
      return t;
    },
    clearTimer: (t: unknown) => {
      const at = pending.indexOf(t as never);
      if (at >= 0) pending.splice(at, 1);
    },
    /** Run the timers due, as many as were set. */
    fire: () => {
      for (const t of pending.splice(0)) t.run();
    },
  };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

/** The follows of `entries`, over the fake host. */
function following(
  entries: SumpEntry[],
  options: { find?: RemoteInstall | undefined; open?: () => Promise<RemoteShell> } = {},
) {
  const h = host();
  const t = timers();
  const book = new SumpLogBook();
  const written: string[] = [];
  const ownLog = { write: (level: string, text: string) => written.push(`${level} ${text}`) };
  const list = { entries };
  const logs = new RemoteSumpLogs({
    entries: () => list.entries,
    open: options.open ?? (async () => h.shell),
    find: async () => ("find" in options ? options.find : INSTALL),
    book,
    ownLog,
    setTimer: t.setTimer,
    clearTimer: t.clearTimer,
  });
  return { h, t, book, written, logs, list };
}

describe("TEST-000381-sJpO9KMY: a remote Sump's log followed over SSH into the own log", () => {
  it("follows the Sump's container from now, each line classified, into the own log and the book", async () => {
    const f = following([entry()]);
    f.logs.sync();
    await flush();
    expect(f.h.follows).toHaveLength(1);
    expect(f.h.follows[0]?.command).toBe(followCommand("c0ffee", "0s"));
    expect(f.book.state("s1")).toBe("following");
    f.h.follows[0]?.data(
      "2026-12-24T01:00:00.100000000Z INFO:     uvicorn running\n2026-12-24T01:00:01.2Z Traceback (most",
    );
    f.h.follows[0]?.data(" recent call last):\n");
    expect(f.written.slice(1)).toEqual([
      "INFO sump Sump s1: INFO:     uvicorn running",
      "ERROR sump Sump s1: Traceback (most recent call last):",
    ]);
    expect(f.book.get("s1").lines.map((l) => [l.at, l.level])).toEqual([
      ["2026-12-24T01:00:00.100000000Z", "INFO"],
      ["2026-12-24T01:00:01.2Z", "ERROR"],
    ]);
  });

  it("after a drop, says so once, tries again quietly, and goes on without a line twice", async () => {
    const f = following([entry()]);
    f.logs.sync();
    await flush();
    f.h.follows[0]?.data("2026-12-24T01:00:00.000000001Z INFO one\n");
    f.h.follows[0]?.end(null);
    expect(f.book.get("s1")).toMatchObject({
      state: "unreachable",
      detail: "the connection dropped",
    });
    expect(f.t.pending.map((p) => p.ms)).toEqual([30_000]);
    const notes = () => f.written.filter((w) => w.includes("not followed now")).length;
    expect(notes()).toBe(1);
    f.t.fire();
    await flush();
    const again = f.h.follows[1];
    expect(again?.command).toBe(followCommand("c0ffee", "2026-12-24T01:00:00.000000001Z"));
    again?.data("2026-12-24T01:00:00.000000001Z INFO one\n2026-12-24T01:00:02Z INFO two\n");
    expect(f.book.get("s1").lines.map((l) => l.text)).toEqual(["INFO one", "INFO two"]);
    again?.end(255);
    f.t.fire();
    await flush();
    expect(notes()).toBe(2); // one per outage: the second came after a follow
  });

  it("a host that cannot be reached is tried again every 30 s, said once", async () => {
    const f = following([entry()], { open: async () => Promise.reject(new Error("ECONNREFUSED")) });
    f.logs.sync();
    await flush();
    f.t.fire();
    await flush();
    expect(f.book.get("s1")).toMatchObject({ state: "unreachable", detail: "ECONNREFUSED" });
    expect(f.written.filter((w) => w.includes("ECONNREFUSED"))).toHaveLength(1);
    expect(f.t.pending.map((p) => p.ms)).toEqual([30_000]);
  });

  it("a Sump not installed by this user (joined) is not followed", async () => {
    const f = following([entry()], { find: undefined });
    f.logs.sync();
    await flush();
    expect(f.h.follows).toEqual([]);
    expect(f.book.state("s1")).toBe("not-installed");
    expect(f.t.pending.map((p) => p.ms)).toEqual([60 * 60_000]);
    expect(f.h.shell.close).toHaveBeenCalled();
  });

  it("starts with the catalog's live remote Sumps, and stops a Sump gone from it", async () => {
    const f = following([
      entry("s1"),
      entry("local", { kind: "local", sshTarget: undefined }),
      entry("c1", { kind: "child", sshTarget: undefined }),
      entry("old", { retiredAt: "2026-12-01T00:00:00Z" }),
    ]);
    f.logs.sync();
    await flush();
    expect(f.logs.ids()).toEqual(["s1"]);
    f.list.entries = [];
    f.logs.sync();
    expect(f.logs.ids()).toEqual([]);
    expect(f.h.follows[0]?.ended).toBe(true);
    expect(f.book.state("s1")).toBe("stopped");
  });

  it("stops every follow when the app quits, and tries nothing again", async () => {
    const f = following([entry()]);
    f.logs.sync();
    await flush();
    f.logs.stop();
    expect(f.h.follows[0]?.ended).toBe(true);
    expect(f.t.pending).toEqual([]);
  });

  it("reads Docker's stamps, and orders them whatever their fraction's length", () => {
    expect(splitStamp("2026-12-24T01:00:00.5Z hello world")).toEqual({
      stamp: "2026-12-24T01:00:00.5Z",
      text: "hello world",
    });
    expect(splitStamp("no stamp")).toBeNull();
    expect(stampKey("2026-12-24T01:00:00.5Z")).toBe("2026-12-24T01:00:00.500000000Z");
    expect(stampKey("2026-12-24T01:00:00Z")).toBe("2026-12-24T01:00:00.000000000Z");
    expect(stampKey("2026-12-24T01:00:00.5Z") > stampKey("2026-12-24T01:00:00.49Z")).toBe(true);
  });
});

describe("TEST-000382-sJpO9KMY: the book Show Sump Log's tab reads", () => {
  it("keeps the latest lines, says each change once, and answers sumplog:get", async () => {
    const book = new SumpLogBook(2);
    const sent: unknown[] = [];
    const handlers = new Map<string, (event: never, message: unknown) => unknown>();
    registerSumpLogIpc(
      { handle: (channel, listener) => handlers.set(channel, listener) },
      book,
      (channel, change) => sent.push([channel, change]),
    );
    book.setState("s1", "following");
    book.setState("s1", "following");
    for (const text of ["INFO:a", "INFO:b", "boom"]) book.add("s1", text, "2026-12-24T01:00:00Z");
    expect(sent).toHaveLength(4);
    expect(sent[0]).toEqual([
      SUMP_LOG_CHANGED_EVENT,
      { id: "s1", state: "following", detail: null },
    ]);
    const view = await handlers.get(SUMP_LOG_GET_CHANNEL)?.({} as never, "s1");
    expect(view).toEqual({
      state: "following",
      detail: null,
      lines: [
        { at: "2026-12-24T01:00:00Z", level: "INFO", text: "INFO:b" },
        { at: "2026-12-24T01:00:00Z", level: "ERROR", text: "boom" },
      ],
    });
    expect(await handlers.get(SUMP_LOG_GET_CHANNEL)?.({} as never, 7)).toMatchObject({
      state: "stopped",
      lines: [],
    });
  });

  it("the local Sump's lines and whether it is followed reach the hooks", async () => {
    const lines: string[] = [];
    const states: boolean[] = [];
    let feed: (line: string) => void = () => {};
    const stop = followLocalSump(
      { write: () => {} } as never,
      {
        container: async () => "c1",
        follow: (_id, onLine) => {
          feed = onLine;
          return () => {};
        },
        setTimer: () => 0,
      },
      { onLine: (l) => lines.push(l), onState: (s) => states.push(s) },
    );
    await flush();
    feed("INFO ready");
    feed("  ");
    expect(lines).toEqual(["INFO ready"]);
    expect(states).toEqual([true]);
    stop();
  });
});
