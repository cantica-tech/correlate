/**
 * Regression corpus of cttc's bugs: event artifacts in the app (EVENT).
 *
 * One test per cttc bug whose behavior the app owns (br-BUILD-000006-sJpO9KMY).
 * Each is a to-do placeholder until its roadmap item builds the code; then a
 * strict expected failure (`it.fails`) until the code exists; then a passing
 * test. See README.md in this folder for the whole corpus.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { downloadArtifact } from "../../../main/src/events/ipc.js";
import { download } from "../../../main/src/sump/client.js";
import { serve, type TestServer } from "../../../main/src/sump/tests/servers.js";

const servers: TestServer[] = [];
const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.close()));
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("br-EVENT-000005-sJpO9KMY", () => {
  // BUG-000026-uKKrzikI, High: built with roadmap Item 48 (RM-000049-sJpO9KMY).
  it("cttc BUG-000026: Event recording download is saved without a status check", async () => {
    // cttc saved whatever the session download answered, an error body
    // included, as the event's recording. The app saves an artifact only from
    // a successful answer of the Sump's whole size: a recording still pending
    // (409), or bytes short of the size, write nothing.
    const artifact = "0123456789abcdef";
    const body = Buffer.from("PK a recording");
    let answer: "pending" | "short" | "complete" = "pending";
    const server = await serve((req, res) => {
      if (req.url !== `/artifacts/${artifact}`) {
        res.writeHead(404).end();
        return;
      }
      if (answer === "pending") {
        res.writeHead(409, { "content-type": "application/json" });
        res.end('{"detail":"the recording is not complete yet"}');
        return;
      }
      res.writeHead(200, { "content-type": "application/octet-stream" });
      res.end(answer === "short" ? body.subarray(0, 4) : body);
    });
    servers.push(server);
    const dir = mkdtempSync(path.join(tmpdir(), "bug26-"));
    dirs.push(dir);
    const file = path.join(dir, "event.recording");
    const written: string[] = [];
    const deps = {
      askSave: async () => file,
      bytes: async (_e: unknown, id: string) => {
        const chunks: Buffer[] = [];
        await download(server.sump, `/artifacts/${id}`, (c) => {
          chunks.push(Buffer.from(c));
        });
        return Buffer.concat(chunks);
      },
      write: (target: string, bytes: Buffer) => {
        written.push(target);
        writeFileSync(target, bytes);
      },
    };
    const message = { artifact, name: "busy", size: body.length };

    const pending = await downloadArtifact({}, message, deps);
    expect(pending.ok).toBe(false);
    expect(written).toEqual([]);

    answer = "short";
    const short = await downloadArtifact({}, message, deps);
    expect(short).toMatchObject({ ok: false });
    expect(!short.ok && short.message).toContain("not saved");
    expect(written).toEqual([]);

    answer = "complete";
    expect(await downloadArtifact({}, message, deps)).toEqual({ ok: true, file });
    expect(readFileSync(file)).toEqual(body);
  });
});
