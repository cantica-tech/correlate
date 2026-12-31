import type { ServerResponse } from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import { download, request, stream, sumpUrl } from "../client.js";
import {
  DOWNLOAD_IDLE_MS,
  REQUEST_TIMEOUT_MS,
  STREAM_IDLE_MS,
  SumpCallError,
  SumpHttpError,
  SumpTimeoutError,
} from "../errors.js";
import type { SumpEvent } from "../sse.js";
import { neverAnswers, serve, stallsAfterFirstChunk, type TestServer } from "./servers.js";

// br-CONN-000005-sJpO9KMY, br-CONN-000009-sJpO9KMY (REQ-000007-sJpO9KMY
// Requirement 2): every Sump call is time-bounded.

const quiet = { warn: () => {} };
let server: TestServer | undefined;

afterEach(async () => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  await server?.close();
  server = undefined;
});

/** Collects what a logger was told. */
function recorder() {
  const lines: string[] = [];
  return { lines, logger: { warn: (line: string) => lines.push(line) } };
}

/**
 * A Sump whose answer the test sends piece by piece, with the clock the
 * client's limits run on moved by the test alone: a slow machine makes it wait
 * longer and changes nothing. `idleMs` is the idle limit of the call under
 * test, whose timer says when the client has taken a piece.
 */
async function answersByHand(idleMs: number) {
  let answer: ServerResponse | undefined;
  server = await serve((_req, res) => {
    res.writeHead(200);
    res.flushHeaders();
    answer = res;
  });
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const timers = vi.spyOn(globalThis, "setTimeout");
  /** How often the client has started its idle limit. */
  const starts = () => timers.mock.calls.filter(([, ms]) => ms === idleMs).length;
  /** Let the network and the client run until they have started it `times` times. */
  const started = async (times: number) => {
    while (starts() < times) await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
  };
  return {
    sump: server.sump,
    /** The client has the answer's start and waits for its first piece. */
    ready: () => started(2),
    /** Send a piece, and wait until the client has taken it. */
    send: async (piece: string) => {
      const before = starts();
      answer?.write(piece);
      await started(before + 1);
    },
    end: () => answer?.end(),
  };
}

describe("br-CONN-000005-sJpO9KMY: request", () => {
  it("sends JSON and returns the JSON answer", async () => {
    server = await serve((req, res) => {
      let body = "";
      req.on("data", (chunk) => {
        body += chunk;
      });
      req.on("end", () => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ method: req.method, url: req.url, body: JSON.parse(body) }));
      });
    });
    const answer = await request(server.sump, "POST", "/records", {
      body: { a: 1 },
      query: { limit: 5, skip: undefined },
    });
    expect(answer).toEqual({ method: "POST", url: "/records?limit=5", body: { a: 1 } });
  });

  it("fails with a total timeout naming the Sump, the call and the limit", async () => {
    server = await serve(neverAnswers);
    const { lines, logger } = recorder();
    // The test's own clock, so that a slow machine changes nothing: the call
    // fails at the limit it was given, not before it, nor at the default one.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const failed = request(server.sump, "GET", "/health", { timeoutMs: 100, logger }).catch(
      (e: unknown) => e,
    );
    vi.advanceTimersByTime(99);
    expect(lines).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(lines).toHaveLength(1);
    vi.useRealTimers();
    const error = await failed;
    expect(error).toBeInstanceOf(SumpTimeoutError);
    expect(error).toMatchObject({
      sump: "test",
      method: "GET",
      path: "/health",
      limit: "total",
      limitMs: 100,
    });
    expect(lines).toEqual([(error as Error).message]);
  });

  it("counts reading the answer against the total limit", async () => {
    server = await serve(stallsAfterFirstChunk("application/json", "{"));
    const error = await request(server.sump, "GET", "/health", {
      timeoutMs: 100,
      logger: quiet,
    }).catch((e: unknown) => e);
    expect(error).toMatchObject({ limit: "total" });
  });

  it("reports an error status with the Sump's detail", async () => {
    server = await serve((_req, res) => {
      res.writeHead(422, { "content-type": "application/json" });
      res.end(JSON.stringify({ detail: "bad cursor" }));
    });
    const error = await request(server.sump, "GET", "/records").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SumpHttpError);
    expect(error).toMatchObject({ status: 422, detail: "bad cursor" });
  });

  it("uses 30 s by default", () => {
    expect(REQUEST_TIMEOUT_MS).toBe(30_000);
  });

  it.each([0, -1, Number.POSITIVE_INFINITY, Number.NaN, 2 ** 31])(
    "refuses a limit of %s: no call can be unbounded",
    async (timeoutMs) => {
      const sump = { name: "test", baseUrl: "http://127.0.0.1:1" };
      await expect(request(sump, "GET", "/health", { timeoutMs })).rejects.toThrow(SumpCallError);
    },
  );

  it.each(["health", "//elsewhere.example/x", "/../../x"])("keeps path %s on the Sump", (path) => {
    const sump = { name: "test", baseUrl: "http://127.0.0.1:8765" };
    let url: URL | undefined;
    try {
      url = sumpUrl(sump, path);
    } catch (error) {
      expect(error).toBeInstanceOf(SumpCallError);
    }
    if (url) expect(url.origin).toBe("http://127.0.0.1:8765");
  });
});

describe("br-CONN-000005-sJpO9KMY: download", () => {
  it("completes a long but steady download", async () => {
    const sump = await answersByHand(DOWNLOAD_IDLE_MS);
    const chunks: string[] = [];
    const done = download(
      sump.sump,
      "/export",
      (c) => void chunks.push(new TextDecoder().decode(c)),
    );
    await sump.ready();
    // Six waits, each just inside the limit: far past it all together.
    for (let n = 0; n < 6; n += 1) {
      vi.advanceTimersByTime(DOWNLOAD_IDLE_MS - 1);
      await sump.send(`${n}`);
    }
    sump.end();
    await done;
    expect(chunks.join("")).toBe("012345");
  });

  it("fails with an idle timeout when the bytes stop", async () => {
    const sump = await answersByHand(DOWNLOAD_IDLE_MS);
    const { lines, logger } = recorder();
    const chunks: Uint8Array[] = [];
    const failed = download(sump.sump, "/export", (c) => void chunks.push(c), { logger }).catch(
      (e: unknown) => e,
    );
    await sump.ready();
    await sump.send("abc");
    vi.advanceTimersByTime(DOWNLOAD_IDLE_MS - 1);
    expect(lines).toEqual([]);
    vi.advanceTimersByTime(1);
    const error = await failed;
    expect(error).toBeInstanceOf(SumpTimeoutError);
    expect(error).toMatchObject({ limit: "idle", limitMs: DOWNLOAD_IDLE_MS });
    expect(chunks).toHaveLength(1);
  });
});

describe("br-CONN-000009-sJpO9KMY: stream", () => {
  it("waits 45 s of silence by default: three missed heartbeats", () => {
    expect(STREAM_IDLE_MS).toBe(45_000);
  });

  it("delivers events and stays open on heartbeats alone", async () => {
    const sump = await answersByHand(STREAM_IDLE_MS);
    const events: SumpEvent[] = [];
    const open = stream(sump.sump, "/live", (e) => events.push(e));
    await sump.ready();
    await sump.send('event: log\nid: 1\ndata: {"a":1}\n\n');
    // Only the heartbeats keep it open: each comes just inside the limit.
    for (let beat = 0; beat < 8; beat += 1) {
      vi.advanceTimersByTime(STREAM_IDLE_MS - 1);
      await sump.send(": keep-alive\n\n");
    }
    await sump.send("data: last\n\n");
    sump.end();
    await open.done;
    expect(events).toEqual([
      { event: "log", id: "1", data: '{"a":1}' },
      { event: "message", id: "1", data: "last" },
    ]);
  });

  it("fails a silent stream with an idle timeout", async () => {
    const sump = await answersByHand(STREAM_IDLE_MS);
    const { lines, logger } = recorder();
    const events: SumpEvent[] = [];
    const open = stream(sump.sump, "/live", (e) => events.push(e), { logger });
    const failed = open.done.catch((e: unknown) => e);
    await sump.ready();
    await sump.send("data: one\n\n");
    vi.advanceTimersByTime(STREAM_IDLE_MS - 1);
    expect(lines).toEqual([]);
    vi.advanceTimersByTime(1);
    const error = await failed;
    expect(error).toBeInstanceOf(SumpTimeoutError);
    expect(error).toMatchObject({ limit: "idle", path: "/live" });
    expect(events.map((e) => e.data)).toEqual(["one"]);
  });

  it("ends quietly when closed", async () => {
    server = await serve(stallsAfterFirstChunk("text/event-stream", ": hi\n\n"));
    const open = stream(server.sump, "/live", () => {}, { idleMs: 5_000 });
    open.close();
    await expect(open.done).resolves.toBeUndefined();
  });
});
