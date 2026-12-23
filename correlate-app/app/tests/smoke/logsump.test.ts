/**
 * A log-sump stream against a real log-sump and a real Sump (REQ-000109-sJpO9KMY,
 * br-STREAM-000011-sJpO9KMY, br-STREAM-000012-sJpO9KMY), run with `SUMP_SMOKE=1`
 * (`task app:smoke`, needs Docker and, unless `LOGSUMP_SMOKE_IMAGE` names an
 * image, network access to build log-sump).
 *
 * log-sump v0.4.2, the version the Sump's plugin reads, is built from its tag's
 * commit on GitHub. It follows, through the host's Docker socket, one container
 * of this test's own, which writes lines only when told to. A Sump is
 * provisioned with the app's own code, and log-sump's container joins its
 * network. Then:
 *
 * - the real app adds log-sump's Docker host as a stream through the Streams
 *   dialog ("New, from a log-sump…": URL, key, host, Fetch Sources) and follows
 *   the container (br-STREAM-000012); it is added Private, and the dialog
 *   then says who added it, as the Sump does (br-STREAM-000009,
 *   TEST-000361-sJpO9KMY);
 * - every line written after that reaches the Sump's records once, through the
 *   Sump's own 5 s relay, with nothing calling it (br-STREAM-000011);
 * - the Sump's process is stopped and started again by supervisord (its Redis
 *   kept): lines written meanwhile arrive once, and no earlier line comes
 *   again; where the relay's window ends is kept on log-sump's clock, from
 *   its answer's `Date`.
 *
 * Every container, network attachment, image tag and folder made here is this
 * test's own and is removed at the end.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { _electron, type ElectronApplication, type Page } from "playwright-core";
import { afterAll, describe, expect, it } from "vitest";
import { Catalog } from "../../main/src/catalog/catalog.js";
import { Lifecycle } from "../../main/src/catalog/lifecycle.js";
import { ActiveSumps } from "../../main/src/catalog/windows.js";
import { provisionLocal } from "../../main/src/provision/local.js";
import { runCommand } from "../../main/src/provision/runner.js";
import { ProjectStore } from "../../main/src/store/store.js";
import { Workspace } from "../../main/src/store/workspace.js";
import { handleSumpRequest } from "../../main/src/sump/ipc.js";
import { SessionTokens } from "../../main/src/sump/tokens.js";
import { Vault } from "../../main/src/vault/vault.js";
import type { Stream } from "../../renderer/src/streams/api.js";
import { appArgs, appEnv, buildBundles, ELECTRON, row } from "../e2e/harness.js";

const PROJECT = "correlate-sump-logsump-smoke";
/** The Sump image: `task server:up`'s, unless `SUMP_SMOKE_IMAGE` names another. */
const SOURCE_IMAGE = process.env.SUMP_SMOKE_IMAGE || "correlate-sump:dev";
const IMAGE = "correlate-sump:logsump-smoke";
const PORT = 8794;
const FLUENT_PORT = 5186;
/** log-sump v0.4.2, as the Sump's log-sump plugin reads it: its tag's commit. */
const LOGSUMP_SOURCE =
  "https://github.com/oliben67/log-sump.git#d11ce497a76f634e5a20884e630218a6eb0e4c6b";
/** A log-sump image to use as is (kept); otherwise one is built under this tag and removed. */
const LOGSUMP_IMAGE = process.env.LOGSUMP_SMOKE_IMAGE || "correlate-logsump:smoke-v0.4.2";
const LOGSUMP = "correlate-logsump-smoke";
/** log-sump's name on the Sump's network, and so the URL the stream is added with. */
const LOGSUMP_ALIAS = "logsump-smoke";
const LOGSUMP_URL = `http://${LOGSUMP_ALIAS}:8080`;
/** The Docker host log-sump's configuration names, and the key that may read it. */
const DOCKER_HOST = "smoke";
const API_KEY = "logsump-smoke-key";
/** The container log-sump follows: it writes a line only when told to. */
const TARGET = "correlate-logsump-smoke-target";
/** Each line this test writes holds this, so the Sump's query finds only them. */
const MARK = `lsmoke-${Date.now()}`;

const home = mkdtempSync(path.join(tmpdir(), "logsump-smoke-"));
const data = path.join(home, ".correlate");
const localDir = path.join(data, "sumps", "local");
const compose = path.join(localDir, "docker-compose.yml");
const docker = (args: string[], timeoutMs = 300_000) => runCommand("docker", args, { timeoutMs });

/** Run docker; its stdout, or a failure naming what was being done. */
async function must(what: string, args: string[], timeoutMs?: number): Promise<string> {
  const r = await docker(args, timeoutMs);
  if (r.code !== 0) throw new Error(`${what}: ${r.stderr || r.stdout}`);
  return r.stdout;
}

/** Poll `probe` until it answers something other than undefined, or fail naming `what`. */
async function until<T>(
  what: string,
  timeoutMs: number,
  probe: () => Promise<T | undefined>,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await probe();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 1_000));
  }
}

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

/** Each log-sump stream's `since` as the relay keeps it in the Sump: its times only, never a key. */
const RELAY_PLACES = [
  "import json, os",
  "from correlate_sump.users import data_dir_from_env",
  "kept = json.loads((data_dir_from_env(os.environ) / 'logsump' / 'streams.json').read_text())",
  "for entry in kept.values():",
  "    print(entry['since'])",
].join("\n");

afterAll(async () => {
  await docker(["rm", "-f", TARGET, LOGSUMP]);
  if (existsSync(compose)) await docker(["compose", "-f", compose, "-p", PROJECT, "down", "-v"]);
  await docker(["image", "rm", "-f", IMAGE]);
  if (!process.env.LOGSUMP_SMOKE_IMAGE) await docker(["image", "rm", "-f", LOGSUMP_IMAGE]);
  rmSync(home, { recursive: true, force: true });
}, 300_000);

describe.runIf(process.env.SUMP_SMOKE === "1")("a log-sump stream against a real log-sump", () => {
  it("TEST-000359-sJpO9KMY, TEST-000366-sJpO9KMY: the app adds a real log-sump's host as a stream, and its lines reach the Sump once each, across a restart of the Sump", {
    timeout: 900_000,
  }, async () => {
    buildBundles();
    await must("tag the Sump image", ["tag", SOURCE_IMAGE, IMAGE]);
    if (!process.env.LOGSUMP_SMOKE_IMAGE) {
      await must(
        "build log-sump v0.4.2",
        ["build", "-q", "-t", LOGSUMP_IMAGE, "-f", "docker/Dockerfile", LOGSUMP_SOURCE],
        600_000,
      );
    }
    // The container to follow, from the Sump's image (nothing to pull); the
    // label keeps it from looking like a Sump of Compose's.
    await docker(["rm", "-f", TARGET, LOGSUMP]);
    await must("start the followed container", [
      "run",
      "-d",
      "--name",
      TARGET,
      "--label",
      "com.docker.compose.service=logsump-smoke-target",
      "--entrypoint",
      "sleep",
      IMAGE,
      "900",
    ]);
    /** Write lines to the followed container's own output, as its process would. */
    const write = (lines: string[]) =>
      must("write lines", [
        "exec",
        TARGET,
        "sh",
        "-c",
        lines.map((l) => `echo '${l}' > /proc/1/fd/1`).join("; "),
      ]);

    // log-sump, following that container on the host's own Docker.
    const config = path.join(home, "logsump.yaml");
    writeFileSync(
      config,
      [
        "daemons:",
        `  - id: ${DOCKER_HOST}`,
        "    host: localhost",
        "    transport: local",
        `    watched_containers: [${TARGET}]`,
        "",
      ].join("\n"),
    );
    await must("start log-sump", [
      "run",
      "-d",
      "--name",
      LOGSUMP,
      "-v",
      "/var/run/docker.sock:/var/run/docker.sock",
      "-v",
      `${config}:/config/config.yaml:ro`,
      "-e",
      "LOG_SUMP_CONFIG_FILE=/config/config.yaml",
      LOGSUMP_IMAGE,
    ]);
    await until("log-sump to answer", 120_000, async () =>
      (await docker(["exec", LOGSUMP, "curl", "-fsS", "http://127.0.0.1:8080/health/live"]))
        .code === 0
        ? true
        : undefined,
    );
    // Keys are granted in log-sump's Redis, as its docs say: a set of the
    // Docker hosts the key's hash may read.
    const hash = createHash("sha256").update(API_KEY).digest("hex");
    await must("grant the key", [
      "exec",
      LOGSUMP,
      "redis-cli",
      "-p",
      "16379",
      "SADD",
      `logsump:auth:${hash}`,
      DOCKER_HOST,
    ]);
    const logsumpLog = async () =>
      (await docker(["logs", "--tail", "60", LOGSUMP])).stdout.slice(-6_000);

    // The Sump, with the app's own code; log-sump joins its network.
    mkdirSync(data, { recursive: true });
    const catalogFile = path.join(data, "catalog.db");
    const catalog = Catalog.open(catalogFile);
    const vault = new Vault(path.join(home, "vault"), undefined, {
      scrypt: { N: 2 ** 10, r: 8, p: 1 },
      logger: { info: () => {}, warn: () => {} },
    });
    vault.create("a passphrase", "a passphrase");
    const tokens = new SessionTokens();
    const active = new ActiveSumps(catalog);
    active.open(1);
    const env = { CORRELATE_USER: "smoke", CORRELATE_SUMP_IMAGE: IMAGE };
    const provisioned = await provisionLocal(
      {
        run: runCommand,
        lifecycle: new Lifecycle(catalog, undefined, { info: () => {} }),
        tokens,
        vault,
        env,
        appVersion: "0.1.0",
        catalog,
        active,
        localDir,
        localProject: PROJECT,
      },
      { sumpPort: PORT, fluentPort: FLUENT_PORT, windowId: 1, switchTo: true },
    );
    expect(provisioned, JSON.stringify(provisioned)).toMatchObject({ ok: true, id: "local" });
    catalog.close();
    const sumpContainer = (
      await must("find the Sump's container", ["compose", "-f", compose, "-p", PROJECT, "ps", "-q"])
    )
      .trim()
      .split("\n")[0];
    const network = (
      await must("find the Sump's network", [
        "inspect",
        "-f",
        "{{range $k, $v := .NetworkSettings.Networks}}{{$k}} {{end}}",
        sumpContainer,
      ])
    )
      .trim()
      .split(" ")[0];
    await must("join log-sump to the Sump's network", [
      "network",
      "connect",
      "--alias",
      LOGSUMP_ALIAS,
      network,
      LOGSUMP,
    ]);
    const sumpLog = async () =>
      (
        await docker(["compose", "-f", compose, "-p", PROJECT, "logs", "--tail", "60"])
      ).stdout.slice(-6_000);
    const reach = () => ({
      name: "local",
      baseUrl: `http://127.0.0.1:${PORT}`,
      token: tokens.get("local"),
    });
    const stream = `logsump:${DOCKER_HOST}@${LOGSUMP_ALIAS}:8080`;
    /** The lines of the Sump's log records of the followed container this test wrote, oldest first. */
    const stored = async (): Promise<string[]> => {
      const r = await handleSumpRequest(
        {
          sump: "local",
          method: "GET",
          path: "/records",
          query: {
            source: `${stream}/${TARGET}`,
            kind: "log",
            // The Sump's own text filter, on a log-sump log's `text` (BUG-000102-sJpO9KMY).
            q: MARK,
            from: new Date(Date.now() - 3_600_000).toISOString(),
            limit: "1000",
          },
        },
        reach,
      );
      if (!r.ok) throw new Error(`the Sump's records: ${JSON.stringify(r)}`);
      // A relayed log keeps log-sump's words as `text`, as the SSH plugin's do.
      // Lines written less than 1 ms apart are one record (br-RECORD-000005-sJpO9KMY,
      // as `write`'s echoes are): its lines are counted, in order.
      return (r.value as { records: { message?: string; text?: string }[] }).records.flatMap((x) =>
        (x.text ?? x.message ?? "").split("\n"),
      );
    };

    // The project Ops, holding that Sump: as if made in the app.
    const store = new ProjectStore({ dir: data });
    store.open();
    const ops = new Workspace(store).create("Ops");
    store.addSump(ops.id, {
      id: "local",
      label: "local",
      state: "active",
      streams: [],
      events: [],
    });
    store.update(ops.id, (p) => ({ ...p, selectedSump: "local" }));
    store.save();

    const app: ElectronApplication = await _electron.launch({
      executablePath: ELECTRON,
      args: appArgs(),
      env: {
        ...appEnv(home),
        ...env,
        CORRELATE_CATALOG: catalogFile,
        CORRELATE_SUMP_TOKEN: tokens.get("local") ?? "",
        CORRELATE_LOCAL_PROJECT: PROJECT,
        DOCKER_CONFIG: process.env.DOCKER_CONFIG ?? path.join(homedir(), ".docker"),
      },
    });
    try {
      const main: Page = await app.firstWindow();
      await main.waitForSelector("#action-bar .pn-toolbar");
      await row(main, "Ops").waitFor();
      const panel = main.locator('section[aria-label="Project Ops"]');
      const sumpRow = panel.locator('[role="treeitem"][aria-label^="local"]').first();
      await sumpRow.waitFor({ timeout: 60_000 });
      // The Sump's Data Streams node, its menu's New Data Stream….
      if ((await sumpRow.getAttribute("aria-expanded")) === "false") {
        await sumpRow.focus();
        await main.keyboard.press("ArrowRight");
      }
      // The row itself, not the streams nested in its item.
      const streamsRow = panel
        .locator('[role="treeitem"][aria-label^="Data Streams"] > .pn-row')
        .first();
      await streamsRow.click({ button: "right" });
      await main
        .locator('#ctxmenu [role="menuitem"]', { hasText: "New Data Stream…" })
        .click()
        .catch(async (error: Error) => {
          // What the tree and the menu showed, to tell why.
          const rows = await panel
            .locator('[role="treeitem"]')
            .evaluateAll((els) => els.map((e) => e.getAttribute("aria-label")));
          const menu = await main.locator("#ctxmenu").textContent();
          throw new Error(`${error.message}\n${JSON.stringify(rows)}\n${menu}`);
        });
      const dialog = main.locator("#dlg-set");
      await dialog.waitFor();
      // br-STREAM-000012: URL and key, the hosts the key may read, one chosen.
      await main.locator("#stream-select").selectOption("new:logsump");
      await main.locator("#logsump-url").fill(LOGSUMP_URL);
      await main.locator("#logsump-key").fill(API_KEY);
      await main.locator("#btn-logsump-hosts").click();
      const hostChoice = main.locator(`#logsump-host option[value="${DOCKER_HOST}"]`);
      await hostChoice.waitFor({ state: "attached", timeout: 60_000 }).catch(async (error) => {
        const said = await main.locator("#docker-error").textContent();
        throw new Error(`${(error as Error).message}\n${said}\n${await sumpLog()}`);
      });
      await main.locator("#logsump-host").selectOption(DOCKER_HOST);
      // br-STREAM-000009: the real Sump tells who added its streams, so the
      // dialog offers Private, off; this stream is added private.
      const privateSwitch = main.locator("#stream-private");
      expect(await privateSwitch.isChecked()).toBe(false);
      // Its label, as a user clicks it: the box itself lies under the drawn track.
      await main.locator("label:has(#stream-private)").click();
      expect(await privateSwitch.isChecked()).toBe(true);
      await main.locator("#btn-ps-refresh").click();
      // Added: the stream is chosen and its container listed, to follow.
      const box = main.locator(`#docker-targets input[type="checkbox"][value="${TARGET}"]`);
      await box.waitFor({ timeout: 60_000 }).catch(async (error) => {
        const said = await main.locator("#docker-error").textContent();
        throw new Error(`${(error as Error).message}\n${said}\n${await sumpLog()}`);
      });
      expect(await main.locator("#stream-select").inputValue()).toBe(stream);
      // The key is kept by the Sump; the dialog forgets it.
      expect(await main.locator("#logsump-key").count()).toBe(0);
      // The added stream as the Sump tells it: private, added by this user,
      // who may change it (br-STREAM-000009).
      expect(await main.locator("#stream-added-by").textContent()).toBe("Added by smoke");
      expect(await privateSwitch.isChecked()).toBe(true);
      expect(await privateSwitch.isEnabled()).toBe(true);
      const listed = await handleSumpRequest(
        { sump: "local", method: "GET", path: "/streams" },
        reach,
      );
      expect(listed.ok, JSON.stringify(listed)).toBe(true);
      expect(
        (listed as { value: { streams: Stream[] } }).value.streams.find((x) => x.id === stream),
      ).toMatchObject({ private: true, created_by: "smoke" });
      await box.check();
      await main.locator("#dlg-ok").click();
      await dialog.waitFor({ state: "hidden", timeout: 30_000 });
    } finally {
      await app.close();
    }

    // br-STREAM-000011: what the container writes reaches the Sump once each,
    // through the relay's own loop; nothing here calls it.
    const first = Array.from({ length: 20 }, (_, i) => `${MARK} first ${i + 1}`);
    await write(first);
    try {
      await until("the first lines in the Sump", 120_000, async () =>
        (await stored()).length >= first.length ? true : undefined,
      );
      // A few more relay rounds, over the same overlapping window: nothing twice.
      await new Promise((r) => setTimeout(r, 12_000));
      expect(await stored()).toEqual(first);

      // The Sump's process restarted, its Redis and its place kept; lines are
      // written while it is down.
      const stopped = await must("restart the Sump's process", [
        "exec",
        sumpContainer,
        "python",
        "-c",
        RESTART_SUMP,
      ]);
      expect(stopped.trim(), "the Sump's process found").toMatch(/^\d+$/);
      const second = Array.from({ length: 20 }, (_, i) => `${MARK} second ${i + 1}`);
      await write(second);
      // While its process starts again, the Sump does not answer: not yet.
      await until("the second lines in the Sump", 180_000, async () =>
        (await stored().catch(() => [])).length >= first.length + second.length ? true : undefined,
      );
      await new Promise((r) => setTimeout(r, 12_000));
      expect(await stored()).toEqual([...first, ...second]);
      // Where the relay's window ends is log-sump's clock, from its answer's
      // `Date` (whole seconds), not the Sump's own now: only the times are read.
      const places = await must("read the relay's place", [
        "exec",
        sumpContainer,
        "python",
        "-c",
        RELAY_PLACES,
      ]);
      const since = places.trim().split("\n").filter(Boolean);
      expect(since.length, places).toBe(1);
      expect(new Date(since[0] ?? "").getUTCMilliseconds(), places).toBe(0);
      expect(since[0], places).not.toMatch(/\.\d+/);
    } catch (error) {
      throw new Error(
        `${(error as Error).message}\n--- the Sump's log ---\n${await sumpLog()}\n--- log-sump's log ---\n${await logsumpLog()}`,
        { cause: error },
      );
    }
  });
});
