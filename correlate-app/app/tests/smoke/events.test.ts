/**
 * Events, their artifacts, the log panels and Ship Logs on a real Sump
 * (TEST-000351-sJpO9KMY, FR-000351-sJpO9KMY, TEST-000356-sJpO9KMY; br-EVENT-000004 to
 * br-EVENT-000007, br-LOGV-000001, br-DIAG-000002-sJpO9KMY), run with
 * `SUMP_SMOKE=1` (`task app:smoke`, needs Docker).
 *
 * Everything real is this test's own:
 *
 * - a Sump, provisioned with the app's own code (`provisionLocal`) in its own
 *   compose project, ports and image tag, owned by this test's throwaway
 *   identity, with a second user of its own;
 * - three containers (the Sump's image, `tail -f` of a file), followed by the
 *   Sump's own "self" stream: their lines, written into that file, are their
 *   real logs, and `docker stats` gives their real metrics.
 *
 * The app's own code then runs against it: the events' calls
 * (`renderer/src/events/api.ts`), the artifact download (`downloadArtifact`
 * with the client's `download`), the log panel's page cache, find and
 * nearest row (`renderer/src/logs`), Export .log (`exportLog`) and Ship Logs
 * (`shipLogs`, `fetchSumpLog`).
 *
 * Last, the Sump's own engine loop sweeps an expired artifact, at its
 * process's first tick and not before the hour (TEST-000356-sJpO9KMY,
 * br-EVENT-000005).
 *
 * Everything this test made is removed at the end, whatever failed, and only
 * that: things named by this test.
 */
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { Lifecycle } from "../../main/src/catalog/lifecycle.js";
import { downloadArtifact } from "../../main/src/events/ipc.js";
import { ensureIdentity, identityPublicKey } from "../../main/src/identity/identity.js";
import { exportLog } from "../../main/src/logs.js";
import { fetchSumpLog, shipLogs } from "../../main/src/ownlog/ship.js";
import { provisionLocal } from "../../main/src/provision/local.js";
import { runCommand } from "../../main/src/provision/runner.js";
import { download, request } from "../../main/src/sump/client.js";
import type { Sump } from "../../main/src/sump/errors.js";
import { handleSumpRequest } from "../../main/src/sump/ipc.js";
import { login } from "../../main/src/sump/login.js";
import { SessionTokens } from "../../main/src/sump/tokens.js";
import { Vault } from "../../main/src/vault/vault.js";
import {
  type Artifact,
  createEvent,
  keepArtifact,
  listArtifacts,
  listEvents,
  resetEvent,
  type SumpEvent,
  updateEvent,
} from "../../renderer/src/events/api.js";
import { findRow, nearestRow, pageFetcher } from "../../renderer/src/logs/api.js";
import { PageCache } from "../../renderer/src/logs/pages.js";
import type { SumpRequester } from "../../renderer/src/shell/bridge.js";

const PROJECT = "correlate-sump-smoke-events";
const PORT = 8796;
const FLUENT_PORT = 5184;
const IMAGE = "correlate-sump:events-smoke";
/** The image tagged for this test: CI's freshly built one, or the dev image. */
const SOURCE_IMAGE = process.env.SUMP_SMOKE_IMAGE || "correlate-sump:dev";
const USER = "smoke";
const OTHER = "other";
const NAME = "events";
const RUN = randomUUID().slice(0, 8);
/** The containers: events, a recording made to fail, and the log panel's rows. */
const WATCHED = `correlate-events-smoke-watched-${RUN}`;
const DROPPED = `correlate-events-smoke-dropped-${RUN}`;
const ROWS = `correlate-events-smoke-rows-${RUN}`;
const PROJECT_LABEL = "com.docker.compose.project";

const dir = mkdtempSync(path.join(tmpdir(), "events-smoke-"));
const localDir = path.join(dir, "sumps", "local");
const compose = path.join(localDir, "docker-compose.yml");

/** Run `docker`; its exit code and output. */
const docker = (args: string[], input?: string) =>
  runCommand("docker", args, { timeoutMs: 300_000, ...(input !== undefined ? { input } : {}) });

/** Run `docker`, or fail saying `step` and what Docker said. */
async function must(step: string, args: string[], input?: string): Promise<string> {
  const result = await docker(args, input);
  if (result.code !== 0) {
    throw new Error(`${step}: docker ${args.join(" ")} failed (${result.code}): ${result.stderr}`);
  }
  return result.stdout;
}

/** Ask `probe` every second until it answers something, for up to `limitMs`; fail saying `what`. */
async function until<T>(
  what: string,
  limitMs: number,
  probe: () => Promise<T | undefined>,
): Promise<T> {
  const deadline = Date.now() + limitMs;
  let last = "";
  for (;;) {
    try {
      const found = await probe();
      if (found !== undefined) return found;
    } catch (error) {
      last = (error as Error).message;
    }
    if (Date.now() > deadline) throw new Error(`${what}: not within ${limitMs / 1000} s ${last}`);
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A container of this test's: the Sump's image, printing what is appended to /tmp/out. */
async function startContainer(name: string): Promise<void> {
  await must(`start ${name}`, [
    "run",
    "-d",
    "--name",
    name,
    "--entrypoint",
    "sh",
    IMAGE,
    "-c",
    "touch /tmp/out && exec tail -n 0 -f /tmp/out",
  ]);
}

/** Append `lines` to a container's output, one per line. */
async function say(name: string, lines: string[]): Promise<void> {
  await must(
    `write to ${name}`,
    ["exec", "-i", name, "sh", "-c", "cat >> /tmp/out"],
    `${lines.join("\n")}\n`,
  );
}

afterAll(async () => {
  // The Sump's own containers, found before they go: its "self" stream reads
  // the host in a helper container named after the Sump's, which outlives it.
  const sumps = await docker(["ps", "-aq", "--filter", `label=${PROJECT_LABEL}=${PROJECT}`]).then(
    (r) => r.stdout.split("\n").filter((l) => l.trim()),
    () => [] as string[],
  );
  // Each step on its own: one failing never keeps the others from running.
  const steps: (() => Promise<unknown>)[] = [
    () => docker(["rm", "-f", WATCHED, DROPPED, ROWS]),
    async () =>
      existsSync(compose) && docker(["compose", "-f", compose, "-p", PROJECT, "down", "-v"]),
    async () => {
      const left = await docker(["ps", "-aq", "--filter", `label=${PROJECT_LABEL}=${PROJECT}`]);
      const ids = left.stdout.split("\n").filter((l) => l.trim());
      if (ids.length > 0) await docker(["rm", "-f", "-v", ...ids]);
    },
    async () =>
      sumps.length > 0 && docker(["rm", "-f", ...sumps.map((id) => `correlate-sump-host-${id}`)]),
    // Only this test's tag: the image it names stays.
    () => docker(["image", "rm", IMAGE]),
  ];
  for (const step of steps) {
    try {
      await step();
    } catch (error) {
      console.warn(`events smoke cleanup: ${(error as Error).message}`);
    }
  }
  rmSync(dir, { recursive: true, force: true });
}, 600_000);

/** The Sump's Redis, from Python in its own container: `script` with `args`. */
const REDIS_DELETE = [
  "import sys, redis",
  "r = redis.Redis()",
  "keys = [k for k in r.scan_iter(match=sys.argv[1])]",
  "print(r.delete(*keys) if keys else 0)",
].join("\n");

/**
 * Stop the Sump's own process in its container (`python -m correlate_sump`),
 * which supervisord starts again; its Redis, another process, keeps running.
 */
const RESTART_SUMP = [
  "import os, signal",
  "for pid in filter(str.isdigit, os.listdir('/proc')):",
  "    try:",
  "        argv = open(f'/proc/{pid}/cmdline', 'rb').read().split(b'\\0')",
  "    except OSError:",
  "        continue",
  "    if argv[1:3] == [b'-m', b'correlate_sump']:",
  "        os.kill(int(pid), signal.SIGTERM)",
  "        print(pid)",
].join("\n");

describe.runIf(process.env.SUMP_SMOKE === "1")(
  "events, log panels and Ship Logs on a real Sump",
  () => {
    it("TEST-000351-sJpO9KMY: events fire on an edge from real logs and metrics, their artifacts complete or fail, belong to their creator, and the log panels, Export .log and Ship Logs read the real Sump", {
      timeout: 900_000,
    }, async () => {
      const vault = new Vault(path.join(dir, "vault"), undefined, {
        scrypt: { N: 2 ** 10, r: 8, p: 1 },
        logger: { info: () => {}, warn: () => {} },
      });
      vault.create("a passphrase", "a passphrase");
      const tokens = new SessionTokens();
      const sumpLogs = async () => {
        const logs = await docker([
          "compose",
          "-f",
          compose,
          "-p",
          PROJECT,
          "logs",
          "--tail",
          "80",
        ]);
        return `${logs.stdout}\n${logs.stderr}`;
      };
      try {
        // 1. The Sump, owned by this test's identity, in an image tag of its own.
        await must("tag the Sump image", ["tag", SOURCE_IMAGE, IMAGE]);
        const provisioned = await provisionLocal(
          {
            run: runCommand,
            lifecycle: new Lifecycle(undefined, undefined, { info: () => {} }),
            tokens,
            vault,
            env: { CORRELATE_USER: USER, CORRELATE_SUMP_IMAGE: IMAGE },
            appVersion: "0.1.0",
            localDir,
            localProject: PROJECT,
            logger: { info: () => {}, warn: () => {} },
          },
          { sumpPort: PORT, fluentPort: FLUENT_PORT },
        );
        expect(provisioned, JSON.stringify(provisioned)).toMatchObject({ ok: true });
        const baseUrl = `http://127.0.0.1:${PORT}`;
        const sump = (): Sump => ({ name: NAME, baseUrl, token: tokens.get("local") });
        const sumpContainer = (
          await must("find the Sump's container", [
            "ps",
            "-q",
            "--filter",
            `label=${PROJECT_LABEL}=${PROJECT}`,
          ])
        ).trim();
        /** The app's calls, as the owner: the Sump bridge's requester, through `handleSumpRequest`. */
        const requester =
          (who: () => Sump): SumpRequester =>
          (message) =>
            handleSumpRequest({ ...message, sump: NAME }, () => who());
        const asOwner = requester(sump);

        // A second user of its own, with a key of its own (br-EVENT-000007).
        const otherVault = new Vault(path.join(dir, "vault-other"), undefined, {
          scrypt: { N: 2 ** 10, r: 8, p: 1 },
          logger: { info: () => {}, warn: () => {} },
        });
        otherVault.create("a passphrase", "a passphrase");
        await must(
          "add the second user",
          [
            "exec",
            "-i",
            sumpContainer,
            "python",
            "-m",
            "correlate_sump.users",
            "add-key",
            "--user",
            OTHER,
          ],
          `${identityPublicKey(otherVault).trim()}\n`,
        );
        const otherTokens = new SessionTokens();
        await login({ name: NAME, baseUrl }, OTHER, ensureIdentity(otherVault), otherTokens, {
          warn: () => {},
        });
        const asOther = requester(() => ({ name: NAME, baseUrl, token: otherTokens.get(NAME) }));

        // 2. The containers, followed by the Sump's own stream, collected.
        for (const name of [WATCHED, DROPPED, ROWS]) await startContainer(name);
        const followed = await request<{ containers: string[] }>(
          sump(),
          "PUT",
          "/streams/self/followed",
          { body: { containers: [WATCHED, DROPPED, ROWS], services: [] } },
        );
        expect([...followed.containers].sort()).toEqual([WATCHED, DROPPED, ROWS].sort());
        const allTime = () => ({ t0: Date.now() - 3_600_000, t1: Date.now() + 60_000 });
        /** The rows of `name`'s log the Sump holds, oldest first. */
        const rowsOf = async (name: string) => {
          const view = allTime();
          const page = await pageFetcher(asOwner, `self/${name}`, view, "oldest")(0);
          return page.rows.map((r) => r.text.trim());
        };
        const held = (name: string, text: string) =>
          until(`the Sump holds "${text}" from ${name}`, 60_000, async () =>
            (await rowsOf(name)).includes(text) ? true : undefined,
          );

        // 3. br-EVENT-000004: refused when the engine could not evaluate it.
        const spec = {
          stream: "self",
          host: false,
          match: "any" as const,
          action: { kind: "none" as const, minutes: 0, keep_days: 0 },
        };
        const bad = await createEvent(asOwner, {
          ...spec,
          name: "bad",
          containers: [WATCHED],
          conditions: [{ type: "log", pattern: "(" }],
        });
        expect(bad.ok, JSON.stringify(bad)).toBe(false);

        // A log event starts at the stream's tail: a matching line from before
        // it is never read; then one firing per matching line, none for others.
        await say(WATCHED, [`ALERT before ${RUN}`]);
        await held(WATCHED, `ALERT before ${RUN}`);
        const logEvent = await createEvent(asOwner, {
          ...spec,
          name: "log alert",
          containers: [WATCHED],
          conditions: [{ type: "log", pattern: "ALERT" }],
        });
        expect(logEvent.ok, JSON.stringify(logEvent)).toBe(true);
        if (!logEvent.ok) return;
        const eventNow = async (requesterOf: SumpRequester, id: string) => {
          const all = await listEvents(requesterOf);
          if (!all.ok) throw new Error(all.message);
          return all.value.find((e) => e.id === id);
        };
        const count = async (id: string) => (await eventNow(asOwner, id))?.trigger_count ?? -1;
        const fired = (id: string, n: number) =>
          until(`event ${id} fired ${n} time(s)`, 60_000, async () =>
            (await count(id)) >= n ? true : undefined,
          );
        await sleep(4_000);
        expect(await count(logEvent.value.id), "a line from before the event").toBe(0);
        await say(WATCHED, [`ALERT one ${RUN}`]);
        await fired(logEvent.value.id, 1);
        await say(WATCHED, [`quiet ${RUN}`]);
        await held(WATCHED, `quiet ${RUN}`);
        await sleep(3_000);
        expect(await count(logEvent.value.id), "a line that does not match").toBe(1);
        await say(WATCHED, [`ALERT two ${RUN}`]);
        await fired(logEvent.value.id, 2);
        expect(await count(logEvent.value.id)).toBe(2);

        // A metric event: met as long as the container has a live memory
        // series; it fires once while it stays met, and again after a reset.
        const metricEvent = await createEvent(asOwner, {
          ...spec,
          name: "memory",
          containers: [WATCHED],
          conditions: [{ type: "metric", metric: "mem", op: ">=", threshold: 0 }],
        });
        expect(metricEvent.ok, JSON.stringify(metricEvent)).toBe(true);
        if (!metricEvent.ok) return;
        await fired(metricEvent.value.id, 1);
        await sleep(12_000); // at least two more stats samples, still met
        expect(await count(metricEvent.value.id), "still met: no new edge").toBe(1);
        const current = await eventNow(asOwner, metricEvent.value.id);
        expect(current?.status).toBe("triggered");
        const reset = await resetEvent(asOwner, current as SumpEvent);
        expect(reset.ok, JSON.stringify(reset)).toBe(true);
        await fired(metricEvent.value.id, 2);

        // 4. br-EVENT-000005: a snapshot, complete at once, kept 24 h, then 2
        // days when asked; the app downloads it after asking where.
        const snapEvent = await createEvent(asOwner, {
          ...spec,
          name: "snap",
          containers: [WATCHED],
          conditions: [{ type: "log", pattern: "SNAP" }],
          action: { kind: "snapshot", minutes: 1, keep_days: 0 },
        });
        expect(snapEvent.ok, JSON.stringify(snapEvent)).toBe(true);
        if (!snapEvent.ok) return;
        await say(WATCHED, [`SNAP ${RUN}`]);
        const artifactsOf = (event: SumpEvent) =>
          until(`${event.name}'s artifact`, 60_000, async () => {
            const r = await listArtifacts(asOwner, event);
            if (!r.ok) throw new Error(r.message);
            return r.value[0];
          });
        const snapshot = await artifactsOf(snapEvent.value);
        expect(snapshot).toMatchObject({ kind: "snapshot", status: "complete", safe: false });
        const DAY = 24 * 3600 * 1000;
        expect(Math.abs((snapshot.expires_at ?? 0) - snapshot.created_at - DAY)).toBeLessThan(
          10_000,
        );
        const save = async (artifact: Artifact, name: string) => {
          const order: string[] = [];
          const file = path.join(dir, name);
          const result = await downloadArtifact(
            {},
            { artifact: artifact.id, size: artifact.size, name },
            {
              askSave: async () => {
                order.push("ask");
                return file;
              },
              bytes: async (_e, id) => {
                order.push("fetch");
                const chunks: Buffer[] = [];
                await download(sump(), `/artifacts/${id}`, (c) => {
                  chunks.push(Buffer.from(c));
                });
                return Buffer.concat(chunks);
              },
              write: (target, bytes) => {
                order.push("write");
                writeFileSync(target, bytes);
              },
            },
          );
          return { result, order, file };
        };
        const savedSnap = await save(snapshot, "snap");
        expect(savedSnap.result, JSON.stringify(savedSnap.result)).toMatchObject({ ok: true });
        expect(savedSnap.order).toEqual(["ask", "fetch", "write"]);
        expect(readFileSync(savedSnap.file).length).toBe(snapshot.size);
        const before = Date.now();
        const kept = await keepArtifact(asOwner, snapshot, 2);
        expect(kept.ok, JSON.stringify(kept)).toBe(true);
        if (!kept.ok) return;
        expect(kept.value.safe).toBe(true);
        expect(Math.abs((kept.value.expires_at ?? 0) - before - 2 * DAY)).toBeLessThan(10_000);

        // 5. br-EVENT-000006 (and br-EVENT-000005's "only once complete"): a
        // recording of the 15 s after its firing is pending, the app's download
        // writes nothing then, and it completes on the Sump on its own.
        const recEvent = await createEvent(asOwner, {
          ...spec,
          name: "rec",
          containers: [WATCHED],
          conditions: [{ type: "log", pattern: "RECORD" }],
          action: { kind: "recording", minutes: 0.25, keep_days: 0 },
        });
        expect(recEvent.ok, JSON.stringify(recEvent)).toBe(true);
        if (!recEvent.ok) return;
        await say(WATCHED, [`RECORD ${RUN}`]);
        const pending = await artifactsOf(recEvent.value);
        expect(pending).toMatchObject({ kind: "recording", status: "pending" });
        const early = await save(pending, "rec-early");
        expect(early.result.ok, JSON.stringify(early.result)).toBe(false);
        expect(early.order).toEqual(["ask", "fetch"]);
        expect(existsSync(early.file)).toBe(false);
        const completed = await until("the recording completes", 90_000, async () => {
          const r = await listArtifacts(asOwner, recEvent.value);
          const a = r.ok ? r.value.find((x) => x.id === pending.id) : undefined;
          return a?.status === "complete" ? a : undefined;
        });
        const savedRec = await save(completed, "rec");
        expect(savedRec.result, JSON.stringify(savedRec.result)).toMatchObject({ ok: true });
        expect(readFileSync(savedRec.file).length).toBe(completed.size);

        // One whose stream no longer has any data when it is due is failed,
        // with why: its container dropped and its records gone meanwhile.
        const dropEvent = await createEvent(asOwner, {
          ...spec,
          name: "dropped",
          containers: [DROPPED],
          conditions: [{ type: "log", pattern: "RECORD" }],
          action: { kind: "recording", minutes: 0.25, keep_days: 0 },
        });
        expect(dropEvent.ok, JSON.stringify(dropEvent)).toBe(true);
        if (!dropEvent.ok) return;
        await say(DROPPED, [`RECORD ${RUN}`]);
        const doomed = await artifactsOf(dropEvent.value);
        expect(doomed.status).toBe("pending");
        await request(sump(), "PUT", "/streams/self/followed", {
          body: { containers: [WATCHED, ROWS], services: [] },
        });
        await must("stop the dropped container", ["rm", "-f", DROPPED]);
        await sleep(6_000); // the last stats poll for it written
        await must("remove the dropped container's records", [
          "exec",
          sumpContainer,
          "python",
          "-c",
          REDIS_DELETE,
          `sump:records:self/${DROPPED}:*`,
        ]);
        const failed = await until("the dropped recording fails", 90_000, async () => {
          const r = await listArtifacts(asOwner, dropEvent.value);
          const a = r.ok ? r.value.find((x) => x.id === doomed.id) : undefined;
          return a?.status === "failed" ? a : undefined;
        });
        expect(failed.reason).toBe("the stream has no data");

        // 6. br-EVENT-000007: events are their creator's; the owner sees all;
        // nobody edits another's; a stale edit is refused, never overwriting.
        const theirs = await createEvent(asOther, {
          ...spec,
          name: "theirs",
          containers: [WATCHED],
          conditions: [{ type: "log", pattern: "THEIRS" }],
        });
        expect(theirs.ok, JSON.stringify(theirs)).toBe(true);
        if (!theirs.ok) return;
        expect(theirs.value.owner).toBe(OTHER);
        const seenByOther = await listEvents(asOther);
        expect(seenByOther.ok && seenByOther.value.map((e) => e.name)).toEqual(["theirs"]);
        const seenByOwner = await listEvents(asOwner);
        expect(seenByOwner.ok && seenByOwner.value.map((e) => e.name)).toContain("theirs");
        const byOwner = await updateEvent(asOwner, theirs.value, { name: "taken" });
        expect(byOwner.ok, "the Sump's owner editing another's event").toBe(false);
        const byOther = await updateEvent(asOther, logEvent.value, { name: "taken" });
        expect(byOther.ok, "a user editing the owner's event").toBe(false);
        const edited = await updateEvent(asOther, theirs.value, { name: "theirs, edited" });
        expect(edited.ok, JSON.stringify(edited)).toBe(true);
        const stale = await updateEvent(asOther, theirs.value, { name: "from a stale copy" });
        expect(stale).toMatchObject({ ok: false, stale: true });
        const after = await eventNow(asOther, theirs.value.id);
        expect(after?.name).toBe("theirs, edited");

        // 7. br-LOGV-000001: the log panel's pages of a real source. 450 rows,
        // a needle among them; page 1's first fetch fails (a refused
        // connection) and is kept out, then got on its retry.
        const lines = Array.from({ length: 450 }, (_, i) =>
          i === 300 ? `needle ${RUN}` : `row ${i} ${RUN}`,
        );
        await say(ROWS, lines);
        const view = await until("the Sump holds every row", 60_000, async () => {
          const v = allTime();
          const page = await pageFetcher(asOwner, `self/${ROWS}`, v, "oldest")(0);
          return page.total >= 450 ? v : undefined;
        });
        const real = pageFetcher(asOwner, `self/${ROWS}`, view, "oldest");
        const refused = pageFetcher(
          (message) =>
            handleSumpRequest({ ...message, sump: NAME }, () => ({
              name: NAME,
              baseUrl: "http://127.0.0.1:9",
            })),
          `self/${ROWS}`,
          view,
          "oldest",
        );
        let failedOnce = false;
        const failures: string[] = [];
        const cache = new PageCache(
          async (page) => {
            if (page === 1 && !failedOnce) {
              failedOnce = true;
              return refused(page);
            }
            return real(page);
          },
          { log: (m) => failures.push(m) },
        );
        cache.want(0, 449);
        await until("page 1's first fetch fails", 30_000, async () =>
          failures.length > 0 ? true : undefined,
        );
        expect(cache.has(1), "a failed page is not kept").toBe(false);
        await until("every page is read, page 1 on its retry", 30_000, async () =>
          [0, 1, 2].every((p) => cache.has(p)) ? true : undefined,
        );
        expect(cache.total).toBe(450);
        expect(Array.from({ length: 450 }, (_, i) => cache.row(i)?.text.trim())).toEqual(lines);
        const forward = await findRow(asOwner, `self/${ROWS}`, view, "oldest", "needle", 0, "next");
        // One line a record: by record (REQ-000124-sJpO9KMY), the same index, its line 0.
        expect(forward).toEqual({ ok: true, index: 300, line: 0 });
        const back = await findRow(
          asOwner,
          `self/${ROWS}`,
          view,
          "oldest",
          "needle",
          449,
          "previous",
        );
        expect(back).toEqual({ ok: true, index: 300, line: 0 });
        const none = await findRow(asOwner, `self/${ROWS}`, view, "oldest", "absent", 0, "next");
        expect(none).toEqual({ ok: true, index: null, line: 0 });
        // The cursor's time is in milliseconds, and Docker stamps these rows
        // microseconds apart: the row found is one of the needle's millisecond.
        const needleTs = Date.parse(cache.row(300)?.ts ?? "");
        const nearest = await nearestRow(asOwner, `self/${ROWS}`, view, "oldest", needleTs);
        expect(nearest.ok, JSON.stringify(nearest)).toBe(true);
        const at = nearest.ok ? nearest.index : null;
        expect(at).not.toBeNull();
        expect(Math.abs(Date.parse(cache.row(at ?? 0)?.ts ?? "") - needleTs)).toBeLessThanOrEqual(
          1,
        );

        // Export .log: asked where first, then every row read and written.
        const exportOrder: string[] = [];
        const exportFile = path.join(dir, "rows.log");
        const exported = await exportLog(
          {},
          {
            source: `self/${ROWS}`,
            name: ROWS,
            from: new Date(view.t0).toISOString(),
            to: new Date(view.t1).toISOString(),
            order: "oldest",
          },
          {
            ask: async () => {
              exportOrder.push("ask");
              return exportFile;
            },
            request: async (_e, message) => {
              exportOrder.push("read");
              return handleSumpRequest({ ...message, sump: NAME }, () => sump());
            },
          },
        );
        expect(exported, JSON.stringify(exported)).toMatchObject({ ok: true, rows: 450 });
        expect(exportOrder[0]).toBe("ask");
        const written = readFileSync(exportFile, "utf8").trimEnd().split("\n");
        expect(written.map((l) => l.slice(l.indexOf(" ") + 1).trim())).toEqual(lines);

        // 8. br-DIAG-000002: Ship Logs zips the local files and the Sump's
        // container log, read through Docker; the older files are erased on a
        // yes, this run's kept; without a local folder, the Sump's log alone.
        const logDir = path.join(dir, "ownlog");
        mkdirSync(logDir);
        const older = path.join(logDir, "correlate-2026-12-17.log");
        const currentLog = path.join(logDir, "correlate-2026-12-18.log");
        writeFileSync(older, "yesterday\n");
        writeFileSync(currentLog, "today\n");
        const shipOrder: string[] = [];
        const zipFile = path.join(dir, "shipped.zip");
        const shipped = await shipLogs({
          dir: () => logDir,
          current: () => currentLog,
          sumpLog: () => fetchSumpLog(sump(), download),
          askSave: async () => {
            shipOrder.push("ask");
            return zipFile;
          },
          confirmErase: async (n) => {
            shipOrder.push(`erase ${n}?`);
            return true;
          },
          write: (file, bytes) => writeFileSync(file, bytes),
        });
        expect(shipped, JSON.stringify(shipped)).toEqual({
          ok: true,
          file: zipFile,
          local: 2,
          erased: 1,
        });
        expect(shipOrder).toEqual(["ask", "erase 1?"]);
        expect(existsSync(older)).toBe(false);
        expect(existsSync(currentLog)).toBe(true);
        const unzip = (file: string, entry?: string) =>
          execFileSync("unzip", entry ? ["-p", file, entry] : ["-Z1", file], { encoding: "utf8" });
        expect(unzip(zipFile).trim().split("\n").sort()).toEqual(
          ["correlate-2026-12-17.log", "correlate-2026-12-18.log", `${NAME}.log`].sort(),
        );
        // The container's log, as Docker has it: the Sump's process output
        // and its Redis's, which its own in-memory lines never hold.
        const containerLog = await docker(["logs", "--tail", "2000", sumpContainer]);
        const fromDocker = `${containerLog.stdout}\n${containerLog.stderr}`;
        const shippedSump = unzip(zipFile, `${NAME}.log`);
        const redisReady = /Ready to accept connections/;
        expect(redisReady.test(fromDocker), "Redis says it is ready in the container's log").toBe(
          true,
        );
        expect(shippedSump, "the shipped Sump log is the container's").toMatch(redisReady);
        const alone = await shipLogs({
          dir: () => path.join(dir, "never-made"),
          current: () => null,
          sumpLog: () => fetchSumpLog(sump(), download),
          askSave: async () => path.join(dir, "alone.zip"),
          confirmErase: async () => true,
          write: (file, bytes) => writeFileSync(file, bytes),
        });
        expect(alone).toMatchObject({ ok: true, local: 0, erased: 0 });
        expect(unzip(path.join(dir, "alone.zip")).trim()).toBe(`${NAME}.log`);

        // 9. br-EVENT-000005's sweep, run by the Sump's own engine loop, with
        // no call from outside (TEST-000356-sJpO9KMY): at its process's first
        // tick, then hourly. The snapshot kept for 50 ms has expired, but stays
        // across ticks, file and record, until the next sweep; the Sump's
        // process started again (its Redis kept), its first tick sweeps it.
        // Last, since the restart ends what the steps above used.
        const expiring = await keepArtifact(asOwner, snapshot, 50 / DAY);
        expect(expiring.ok, JSON.stringify(expiring)).toBe(true);
        const artifactFile = `/var/lib/correlate-sump/artifacts/${snapshot.id}.recording`;
        const listedNow = async (event: SumpEvent) => {
          const r = await listArtifacts(asOwner, event);
          if (!r.ok) throw new Error(r.message);
          return r.value.map((a) => a.id);
        };
        await sleep(5_000); // about five ticks
        expect(await listedNow(snapEvent.value), "expired, not swept before the hour").toContain(
          snapshot.id,
        );
        expect((await docker(["exec", sumpContainer, "test", "-f", artifactFile])).code).toBe(0);
        const stopped = await must("restart the Sump's process", [
          "exec",
          sumpContainer,
          "python",
          "-c",
          RESTART_SUMP,
        ]);
        expect(stopped.trim(), "the Sump's process found").toMatch(/^\d+$/);
        await until("the restarted Sump's first sweep", 90_000, async () =>
          (await listedNow(snapEvent.value)).includes(snapshot.id) ? undefined : true,
        );
        expect(
          (await docker(["exec", sumpContainer, "test", "-e", artifactFile])).code,
          "the swept artifact's file",
        ).not.toBe(0);
        expect(await listedNow(recEvent.value), "an artifact not expired stays").toContain(
          completed.id,
        );
      } catch (error) {
        throw new Error(
          `${(error as Error).message}\n--- the Sump's log ---\n${await sumpLogs()}`,
          {
            cause: error,
          },
        );
      }
    });
  },
);
