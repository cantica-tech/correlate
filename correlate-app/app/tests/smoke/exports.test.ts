/**
 * Snapshots, captures and exports on a real Sump (TEST-000352-sJpO9KMY,
 * FR-000352-sJpO9KMY; br-EXPORT-000001, br-EXPORT-000003, br-EXPORT-000004,
 * br-ANLYS-000001-sJpO9KMY), run with `SUMP_SMOKE=1` (`task app:smoke`, needs
 * Docker).
 *
 * Everything real is this test's own:
 *
 * - a Sump, provisioned with the app's own code (`provisionLocal`) in its own
 *   compose project, ports and image tag, owned by this test's throwaway
 *   identity;
 * - three containers (the Sump's image, idle), followed by the Sump's own
 *   "self" stream: lines written to their output are their real logs, and
 *   `docker stats` gives their real metrics; one of them is
 *   never shown; the "self" stream reads the host too, in a helper container
 *   of the Sump's;
 * - a second stream's records under a shown container's name, fed through the
 *   Sump's own ingest port, which must never show.
 *
 * The app's own code then runs against it: the snapshot (`takeSnapshot`,
 * `snapshotToText`) and its save (`saveSnapshot`), the capture (`capture`,
 * fetching the segment as the main process does), the analysis view opening
 * the capture (`openFiles`, `fileRequest`), and the metrics export
 * (`exportMetrics`). Then BUG-000100-sJpO9KMY: the Sump's host reader
 * container goes when nothing is followed, and with the app's uninstall.
 *
 * Everything this test made is removed at the end, whatever failed, and only
 * that: things named by this test.
 */
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { type FileData, readCttcArchive } from "../../main/src/analysis/archive.js";
import { fileRequest, OpenFiles, openFiles } from "../../main/src/analysis/ipc.js";
import { readZip } from "../../main/src/analysis/zip.js";
import { Catalog } from "../../main/src/catalog/catalog.js";
import { Lifecycle } from "../../main/src/catalog/lifecycle.js";
import { type CaptureDeps, type CaptureRequest, capture } from "../../main/src/exports/capture.js";
import { type ExportDeps, saveSnapshot } from "../../main/src/exports/ipc.js";
import { exportMetrics, type MetricsExport } from "../../main/src/exports/metrics.js";
import { provisionLocal } from "../../main/src/provision/local.js";
import { uninstallSump } from "../../main/src/provision/manage.js";
import type { PendingSump, RemoteContext } from "../../main/src/provision/remote.js";
import { runCommand } from "../../main/src/provision/runner.js";
import type { Sump } from "../../main/src/sump/errors.js";
import { handleSumpRequest } from "../../main/src/sump/ipc.js";
import { SessionTokens } from "../../main/src/sump/tokens.js";
import { Vault } from "../../main/src/vault/vault.js";
import {
  type Snapshot,
  type SnapshotOptions,
  snapshotName,
  snapshotToText,
  takeSnapshot,
} from "../../renderer/src/exports/snapshot.js";
import { pageFetcher } from "../../renderer/src/logs/api.js";
import type { SumpRequester } from "../../renderer/src/shell/bridge.js";

const PROJECT = "correlate-sump-smoke-exports";
const PORT = 8795;
const FLUENT_PORT = 5185;
const IMAGE = "correlate-sump:exports-smoke";
/** The image tagged for this test: CI's freshly built one, or the dev image. */
const SOURCE_IMAGE = process.env.SUMP_SMOKE_IMAGE || "correlate-sump:dev";
const USER = "smoke";
const NAME = "exports";
const RUN = randomUUID().slice(0, 8);
/** Two shown containers, and one followed but never shown. */
const SHOWN = `correlate-exports-smoke-shown-${RUN}`;
const ALSO = `correlate-exports-smoke-also-${RUN}`;
const HIDDEN = `correlate-exports-smoke-hidden-${RUN}`;
/** The second stream, whose records must never show. */
const DECOY_STREAM = "decoy";
/** The host's label in the snapshot's table. */
const HOST_LABEL = "smoke-host";
/** The second stream's CPU: no real container's. */
const DECOY_CPU = 77.7;
const PROJECT_LABEL = "com.docker.compose.project";

const dir = mkdtempSync(path.join(tmpdir(), "exports-smoke-"));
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

/**
 * Write `lines` to a container's output, one per line: straight to its main
 * process's stdout, so Docker stamps each when it is written (`tail -f`
 * relays lines in bursts, stamped within the same millisecond).
 */
async function say(name: string, lines: string[]): Promise<void> {
  await must(
    `write to ${name}`,
    ["exec", "-i", name, "sh", "-c", "cat > /proc/1/fd/1"],
    `${lines.join("\n")}\n`,
  );
}

/** Python, in the Sump's container: send stdin's JSON lines to its ingest port. */
const INGEST = [
  "import socket, sys",
  "s = socket.create_connection(('127.0.0.1', 5170))",
  "s.sendall(sys.stdin.buffer.read())",
  "s.close()",
].join("\n");

afterAll(async () => {
  // The Sump's own containers, found before they go: its "self" stream reads
  // the host in a helper container named after the Sump's, which outlives it.
  const sumps = await docker(["ps", "-aq", "--filter", `label=${PROJECT_LABEL}=${PROJECT}`]).then(
    (r) => r.stdout.split("\n").filter((l) => l.trim()),
    () => [] as string[],
  );
  // Each step on its own: one failing never keeps the others from running.
  const steps: (() => Promise<unknown>)[] = [
    () => docker(["rm", "-f", SHOWN, ALSO, HIDDEN]),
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
      console.warn(`exports smoke cleanup: ${(error as Error).message}`);
    }
  }
  rmSync(dir, { recursive: true, force: true });
}, 600_000);

/** Every log line and series name a snapshot holds, for "never shown" checks. */
const textOf = (snap: Snapshot) => JSON.stringify(snap);

describe.runIf(process.env.SUMP_SMOKE === "1")(
  "snapshots, captures and exports on a real Sump",
  () => {
    it("TEST-000352-sJpO9KMY: snapshots and captures of a real Sump, and of the file a capture makes, hold only the active view's shown data, the destination asked first", {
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
        /** The window's Sump bridge, as the main process answers it; every request counted. */
        const sumpAsked: string[] = [];
        const live: SumpRequester = (message) => {
          sumpAsked.push(message.path);
          return handleSumpRequest({ ...message, sump: NAME }, () => sump());
        };

        // 2. The containers, followed by the Sump's own stream, collected.
        for (const name of [SHOWN, ALSO, HIDDEN]) await startContainer(name);
        const followed = await live({
          method: "PUT",
          path: "/streams/self/followed",
          body: { containers: [SHOWN, ALSO, HIDDEN], services: [] },
        });
        expect(followed.ok, JSON.stringify(followed)).toBe(true);
        const allTime = () => ({ t0: Date.now() - 3_600_000, t1: Date.now() + 60_000 });
        const rowsOf = async (source: string) => {
          const page = await pageFetcher(live, source, allTime(), "oldest")(0);
          return page.rows.map((r) => r.text.trim());
        };
        const started = Date.now() - 1_000;
        // One line at a time: rows apart in time, so the nearest to one is that one.
        for (const n of [1, 2, 3, 4, 5]) {
          for (const name of [SHOWN, ALSO, HIDDEN]) await say(name, [`${name} line ${n}`]);
        }
        for (const name of [SHOWN, ALSO, HIDDEN]) {
          await until(`the Sump holds ${name}'s lines`, 60_000, async () =>
            (await rowsOf(`self/${name}`)).includes(`${name} line 5`) ? true : undefined,
          );
        }

        // Real metrics for each shown container: a memory value in the last 15 s.
        const at = () => Date.now() - 1_000;
        const options: SnapshotOptions = {
          includeLogs: true,
          panoramaOn: false,
          panoramaUnit: "entries",
          panoramaValue: 3,
        };
        const liveScope = {
          request: live,
          stream: "self",
          containers: [SHOWN, ALSO],
          host: { label: HOST_LABEL },
          view: { t0: started - 600_000, t1: Date.now() + 900_000 },
        };
        await until("the host and both shown containers have real metrics", 90_000, async () => {
          const s = await takeSnapshot(liveScope, at(), { ...options, includeLogs: false });
          return s.slices[0]?.services.every((x) => x.mem !== null && x.cpu !== null)
            ? true
            : undefined;
        });

        // The other stream's records, through the ingest port, up to now: the
        // snapshot's time.
        const now = Date.now();
        const records: object[] = [];
        for (let i = 0; i <= 90; i++) {
          const ts = new Date(now - 180_000 + i * 2_000).toISOString();
          records.push({
            kind: "metric",
            source: `${DECOY_STREAM}/${SHOWN}`,
            ts,
            cpu_percent: DECOY_CPU,
            mem_used_bytes: 1,
            mem_limit_bytes: 2,
          });
          records.push({
            kind: "log",
            source: `${DECOY_STREAM}/${SHOWN}`,
            ts,
            text: `DECOY ${RUN} ${i}`,
          });
        }
        await must(
          "feed the other stream",
          ["exec", "-i", sumpContainer, "python", "-c", INGEST],
          `${records.map((r) => JSON.stringify(r)).join("\n")}\n`,
        );
        const count = `import redis; print(redis.Redis().xlen("sump:records:${DECOY_STREAM}/${SHOWN}:log"))`;
        await until("the other stream's 91 records are held", 30_000, async () => {
          const held = await must("count the other stream's records", [
            "exec",
            sumpContainer,
            "python",
            "-c",
            count,
          ]);
          return Number(held.trim()) === 91 ? true : undefined;
        });

        // 3. br-EXPORT-000004, br-EXPORT-000001: a live snapshot at the host's
        // last sample: the host first, then the shown containers by name, with
        // their real values and log lines; nothing hidden, nothing of the other stream.
        const hostLast = now;
        const snap = await takeSnapshot(liveScope, hostLast, options);
        expect(snap.slices).toHaveLength(1);
        const services = snap.slices[0]?.services ?? [];
        expect(services.map((s) => [s.name, s.host])).toEqual([
          [HOST_LABEL, true],
          ...[ALSO, SHOWN].sort((a, b) => a.localeCompare(b)).map((n) => [n, false]),
        ]);
        for (const s of services) {
          expect(s.mem, `${s.name}'s memory`).not.toBeNull();
          expect(s.cpu, `${s.name}'s CPU`).not.toBeNull();
          expect(s.cpu, `${s.name}'s CPU is not the other stream's`).not.toBe(DECOY_CPU);
        }
        expect(snap.slices[0]?.logs.map((l) => l.source).sort()).toEqual([ALSO, SHOWN].sort());
        for (const l of snap.slices[0]?.logs ?? []) {
          expect(l.rows.map((r) => r.text.trim())).toContain(`${l.source} line 5`);
        }
        expect(textOf(snap)).not.toContain(HIDDEN);
        expect(textOf(snap)).not.toContain("DECOY");

        // A panorama in seconds: three slices; in entries: the lines around the nearest.
        const wide = await takeSnapshot(liveScope, hostLast, {
          ...options,
          panoramaOn: true,
          panoramaUnit: "seconds",
          panoramaValue: 10,
        });
        expect(wide.slices.map((s) => [s.label, s.t])).toEqual([
          ["10s before", hostLast - 10_000],
          ["at", hostLast],
          ["10s after", hostLast + 10_000],
        ]);
        expect(textOf(wide)).not.toContain(HIDDEN);
        const lines = (await rowsOf(`self/${SHOWN}`)).filter((t) => t.startsWith(SHOWN));
        expect(lines).toHaveLength(5);
        const third = await pageFetcher(live, `self/${SHOWN}`, allTime(), "oldest")(0);
        const thirdTs = Date.parse(third.rows[2]?.ts ?? "");
        const around = await takeSnapshot(liveScope, thirdTs, {
          ...options,
          panoramaOn: true,
          panoramaUnit: "entries",
          panoramaValue: 1,
        });
        const shownLines = around.slices[0]?.logs.find((l) => l.source === SHOWN)?.rows ?? [];
        expect(shownLines.map((r) => r.text.trim())).toEqual([
          `${SHOWN} line 2`,
          `${SHOWN} line 3`,
          `${SHOWN} line 4`,
        ]);

        // Saving it: the destination asked first; cancelled, nothing written.
        const written: string[] = [];
        const snapDeps = (chosen: string | null): ExportDeps =>
          ({
            askSaveSnapshot: async () => chosen,
            write: async (file: string, content: string) => {
              written.push(file);
              writeFileSync(file, content);
            },
          }) as unknown as ExportDeps;
        const text = snapshotToText(snap);
        const cancelled = await saveSnapshot(
          {},
          { name: snapshotName(snap.t, "txt"), content: text, kind: "txt" },
          snapDeps(null),
        );
        expect(cancelled).toEqual({ ok: false, cancelled: true });
        expect(written).toEqual([]);
        const txtFile = path.join(dir, snapshotName(snap.t, "txt"));
        const jsonFile = path.join(dir, snapshotName(snap.t, "json"));
        expect(
          await saveSnapshot(
            {},
            { name: snapshotName(snap.t, "txt"), content: text, kind: "txt" },
            snapDeps(txtFile),
          ),
        ).toEqual({ ok: true, file: txtFile });
        expect(readFileSync(txtFile, "utf8")).toBe(text);
        expect(text.split("\n").some((l) => l.startsWith(`* ${HOST_LABEL}`))).toBe(true);
        const json = JSON.stringify(snap, null, 2);
        await saveSnapshot(
          {},
          { name: snapshotName(snap.t, "json"), content: json, kind: "json" },
          snapDeps(jsonFile),
        );
        expect(JSON.parse(readFileSync(jsonFile, "utf8"))).toEqual(snap);

        // 4. br-EXPORT-000003, br-EXPORT-000001: a live capture of the last
        // three minutes, the destination asked before anything is read.
        const fetched: Record<string, string>[] = [];
        const captureDeps = (chosen: string | null, shown?: () => FileData | undefined) =>
          ({
            askSave: async () => chosen,
            fetchSegment: (query: Record<string, string>) => {
              fetched.push(query);
              return live({ method: "GET", path: "/records/segment", query });
            },
            shownFile: shown ?? (() => undefined),
            write: async (file: string, bytes: Buffer) => writeFileSync(file, bytes),
          }) as CaptureDeps;
        const range: CaptureRequest = {
          view: "live",
          stream: "self",
          containers: [SHOWN, ALSO],
          host: true,
          from: Math.min(started, now - 180_000),
          to: Date.now(),
        };
        expect(await capture(range, captureDeps(null))).toEqual({ ok: false, cancelled: true });
        expect(fetched).toEqual([]);
        const captureFile = path.join(dir, "live.recording");
        const captured = await capture(range, captureDeps(captureFile));
        expect(captured).toEqual({ ok: true, file: captureFile, empty: false });
        expect(fetched).toHaveLength(1);
        // One segment of the range.
        const bytes = readFileSync(captureFile);
        const manifest = JSON.parse(
          (readZip(bytes).get("manifest.json") as Buffer).toString("utf8"),
        ) as { segments: { from: number; to: number }[] };
        expect(manifest.segments).toHaveLength(1);
        expect(manifest.segments[0]?.from).toBe(range.from);
        const data = readCttcArchive(bytes, captureFile);
        expect(data.containers).toEqual([ALSO, SHOWN].sort());
        for (const name of [SHOWN, ALSO]) {
          expect(data.stats.get(name)?.length, `${name}'s stats`).toBeGreaterThan(0);
          expect(data.logs.get(name)?.map((r) => r.text.trim())).toEqual(
            [1, 2, 3, 4, 5].map((n) => `${name} line ${n}`),
          );
        }
        expect(data.host.length).toBeGreaterThan(0);
        expect(data.host.some((r) => r[1] !== null)).toBe(true);
        const everyCpu = [...data.stats.values()].flat().map((r) => r[1]);
        expect(everyCpu).not.toContain(DECOY_CPU);
        expect(bytes.toString("latin1")).not.toContain("DECOY");
        // Without the host shown, none of it.
        const noHostFile = path.join(dir, "no-host.recording");
        await capture({ ...range, host: false }, captureDeps(noHostFile));
        expect(readCttcArchive(readFileSync(noHostFile), noHostFile).host).toEqual([]);

        // 5. br-ANLYS-000001: the capture opened in the analysis view; its
        // snapshot, capture and metrics export answer from the file alone, the
        // Sump never asked. ALSO is hidden there.
        const files = new OpenFiles();
        const window = { sender: { id: 1 } };
        const opened = await openFiles(window, files, { ask: async () => [captureFile] });
        expect(opened, JSON.stringify(opened)).toMatchObject({ ok: true });
        const fileAsked: string[] = [];
        const ofFile: SumpRequester = async (message) => {
          fileAsked.push(message.path);
          return fileRequest(files, 1, message) as Awaited<ReturnType<SumpRequester>>;
        };
        sumpAsked.length = 0;
        fetched.length = 0;
        const fileSnap = await takeSnapshot(
          {
            request: ofFile,
            stream: "file",
            containers: [SHOWN],
            host: { label: HOST_LABEL },
            view: { t0: data.from, t1: data.to },
          },
          hostLast,
          options,
        );
        const fileServices = fileSnap.slices[0]?.services ?? [];
        expect(fileServices.map((s) => [s.name, s.host])).toEqual([
          [HOST_LABEL, true],
          [SHOWN, false],
        ]);
        expect(fileServices[0]?.cpu).not.toBeNull();
        expect(fileServices[1]?.mem).not.toBeNull();
        expect(fileSnap.slices[0]?.logs.map((l) => l.source)).toEqual([SHOWN]);
        expect(textOf(fileSnap)).not.toContain(ALSO);
        expect(fileAsked).toContain("/records/buckets");

        const sliceFile = path.join(dir, "slice.recording");
        const sliced = await capture(
          {
            view: "file",
            stream: "",
            containers: [SHOWN],
            host: false,
            from: data.from,
            to: data.to,
          },
          captureDeps(sliceFile, () => files.get(1)),
        );
        expect(sliced).toEqual({ ok: true, file: sliceFile, empty: false });
        const slice = readCttcArchive(readFileSync(sliceFile), sliceFile);
        expect(slice.containers).toEqual([SHOWN]);
        expect(slice.host).toEqual([]);

        const exportFile = path.join(dir, "metrics.json");
        const exported = await exportMetrics(
          { stats: true, logs: true, format: "json", detail: "summary" },
          {
            scope: () => {
              const file = files.get(1);
              return file ? { file, containers: [SHOWN], host: true, delays: {} } : undefined;
            },
            askSave: async () => exportFile,
            write: async (file, content) => writeFileSync(file, content),
          },
        );
        expect(exported).toEqual({ ok: true, file: exportFile });
        const metrics = JSON.parse(readFileSync(exportFile, "utf8")) as MetricsExport;
        expect(metrics.stats?.services.map((s) => [s.name, s.host])).toEqual([
          [data.hostName, true],
          [SHOWN, false],
        ]);
        expect(metrics.stats?.services[0]?.summary?.cpu).toBeDefined();
        expect(metrics.logs?.map((l) => l.source)).toEqual([SHOWN]);

        // Nothing of the analysis view went to the Sump.
        expect(sumpAsked).toEqual([]);
        expect(fetched).toEqual([]);

        // 6. BUG-000100-sJpO9KMY: the "self" stream reads the host in a
        // container named after the Sump's; the Sump removes it once nothing
        // is followed, and the app's uninstall leaves none behind.
        const reader = `correlate-sump-host-${sumpContainer.slice(0, 12)}`;
        const readerUp = async () =>
          (await must("look for the host reader", ["ps", "-aq", "--filter", `name=^${reader}$`]))
            .trim()
            .split("\n")
            .some((l) => l.trim() !== "");
        expect(await readerUp(), "the Sump reads its host in its reader container").toBe(true);
        const follow = (containers: string[]) =>
          live({
            method: "PUT",
            path: "/streams/self/followed",
            body: { containers, services: [] },
          });
        expect((await follow([])).ok).toBe(true);
        await until("the host reader is removed once nothing is followed", 30_000, async () =>
          (await readerUp()) ? undefined : true,
        );
        expect((await follow([SHOWN])).ok).toBe(true);
        await until("a host reader again once a container is followed", 60_000, async () =>
          (await readerUp()) ? true : undefined,
        );
        const catalog = Catalog.open(path.join(dir, "catalog.db"));
        try {
          catalog.recordConnect({ kind: "local", sumpPort: PORT });
          const ctx: RemoteContext = {
            run: runCommand,
            lifecycle: new Lifecycle(catalog, undefined, { info: () => {} }),
            tokens,
            vault,
            env: { CORRELATE_USER: USER, CORRELATE_SUMP_IMAGE: IMAGE },
            appVersion: "0.1.0",
            catalog,
            localDir,
            localProject: PROJECT,
            pending: new Map<string, PendingSump>(),
            logger: { info: () => {}, warn: () => {} },
          };
          const removed = await uninstallSump(ctx, "local", { confirmed: true });
          expect(removed, JSON.stringify(removed)).toMatchObject({ ok: true });
        } finally {
          catalog.close();
        }
        expect(await readerUp(), "no host reader outlives the Sump").toBe(false);
        const left = await must("look for the Sump's containers", [
          "ps",
          "-aq",
          "--filter",
          `label=${PROJECT_LABEL}=${PROJECT}`,
        ]);
        expect(left.trim()).toBe("");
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
