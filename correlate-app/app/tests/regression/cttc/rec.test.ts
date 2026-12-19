/**
 * Regression corpus of cttc's bugs: recording (REC).
 *
 * One test per cttc bug whose behavior the app owns (br-BUILD-000006-sJpO9KMY).
 * Each is a to-do placeholder until its roadmap item builds the code; then a
 * strict expected failure (`it.fails`) until the code exists; then a passing
 * test. See README.md in this folder for the whole corpus.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { Catalog } from "../../../main/src/catalog/catalog.js";
import { Lifecycle } from "../../../main/src/catalog/lifecycle.js";
import { ActiveSumps } from "../../../main/src/catalog/windows.js";
import { switchSump } from "../../../main/src/provision/manage.js";
import { RecordingSession } from "../../../main/src/recording/session.js";
import { serve } from "../../../main/src/sump/tests/servers.js";
import { SessionTokens } from "../../../main/src/sump/tokens.js";

describe("br-REC-000001-sJpO9KMY", () => {
  // BUG-000029-uKKrzikI, High (roadmap Item 16, RM-000017-sJpO9KMY; the
  // recordings themselves with Item 40): cttc's New Gateway and pill switch
  // moved the window to another gateway with no recording check, so the
  // recording followed the window and lost what it recorded. A recording is
  // now bound to the Sump and stream it started on (br-REC-000001 as
  // narrowed 2026-12-15, REQ-000079-sJpO9KMY; the old question on a switch
  // removed with REQ-000107-sJpO9KMY): a switch moves the window and leaves
  // the recording running where it started.
  it("cttc BUG-000029: New Gateway and pill switch change the active gateway with no recording check", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "cttc-recording-"));
    const up = await serve((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end('{"status":"ok","redis":true}');
    });
    try {
      const catalog = Catalog.open(path.join(dir, "catalog.db"));
      catalog.recordConnect({ kind: "local", sumpPort: 8765 });
      const other = catalog.recordConnect({ kind: "remote", sumpPort: 1, sshTarget: "other" });
      const active = new ActiveSumps(catalog);
      active.open(1);
      active.set(1, "local");
      const recording = new RecordingSession({
        scratch: path.join(dir, "scratch.recording"),
        fetchSegment: async () => ({ ok: false, error: { message: "not asked here" } }),
        read: async () => null,
        write: async () => {},
        askSave: async () => null,
        copy: async () => {},
        addToProject: () => {},
        notify: () => {},
        changed: () => {},
        now: () => Date.parse("2026-12-19T10:00:00Z"),
      });
      const target = { sump: "local", stream: "self", containers: ["web"], host: true };
      await recording.start(target);
      const ctx = {
        run: async () => ({ code: 0, stdout: "", stderr: "", timedOut: false }),
        lifecycle: new Lifecycle(catalog, undefined, { info: () => {} }),
        tokens: new SessionTokens(),
        vault: undefined,
        env: {},
        appVersion: "0.1.0",
        catalog,
        active,
        pending: new Map(),
        resolve: () => up.sump,
        logger: { info: () => {}, warn: () => {} },
      };
      expect(await switchSump(ctx, 1, other.id)).toMatchObject({ ok: true });
      expect(active.get(1)).toBe(other.id);
      expect(recording.state()).toMatchObject({ status: "recording", target });
      catalog.close();
    } finally {
      await up.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
