/**
 * TEST-000440-sJpO9KMY (FR-000435-sJpO9KMY): a Sump's own-host stream is called "<the
 * Sump's name> Sources" in the answers the windows get, whatever the Sump calls it.
 */
import { afterEach, describe, expect, it } from "vitest";
import { type IpcEventLike, registerSumpIpc, type SumpReply } from "../ipc.js";
import { nameSelfStream } from "../selfname.js";
import { serve, type TestServer } from "./servers.js";

const STREAMS = {
  streams: [
    { id: "self", kind: "self", label: "This Sump's host" },
    { id: "ssh:ops@db", kind: "ssh", label: "ops@db" },
  ],
};

let server: TestServer | undefined;
afterEach(async () => {
  await server?.close();
  server = undefined;
});

describe("TEST-000440-sJpO9KMY: a Sump's own-host stream is named after the Sump", () => {
  it("in GET /streams only, and by the Sump's name at each call", async () => {
    server = await serve((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(STREAMS));
    });
    const { sump } = server;
    let name = "web-1";
    let call: ((e: IpcEventLike, m: unknown) => unknown) | undefined;
    registerSumpIpc(
      {
        handle: (_channel, listener) => {
          call ??= listener;
        },
      },
      () => sump,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      () => name,
    );
    const labels = async (path: string) => {
      const r = (await call?.({}, { sump: "s1", method: "GET", path })) as SumpReply;
      return r.ok && (r.value as typeof STREAMS).streams.map((s) => s.label);
    };
    expect(await labels("/streams")).toEqual(["web-1 Sources", "ops@db"]);
    name = "edge";
    expect(await labels("/streams")).toEqual(["edge Sources", "ops@db"]);
    expect(await labels("/other")).toEqual(["This Sump's host", "ops@db"]);
  });

  it("leaves a failure, an answer without streams and a Sump with no known name as they are", () => {
    const failed: SumpReply = { ok: false, error: { kind: "network", message: "down" } };
    expect(nameSelfStream(failed, "web-1")).toBe(failed);
    const odd: SumpReply = { ok: true, value: null };
    expect(nameSelfStream(odd, "web-1")).toBe(odd);
    const unnamed: SumpReply = { ok: true, value: STREAMS };
    expect(nameSelfStream(unnamed, undefined)).toBe(unnamed);
  });
});
