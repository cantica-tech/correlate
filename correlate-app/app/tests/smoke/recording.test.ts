/**
 * A recording's pause, crash recovery and failed save in the running app,
 * against a real Sump (REQ-000108-sJpO9KMY, br-REC-000002-sJpO9KMY), run with
 * `SUMP_SMOKE=1` (`task app:smoke`, needs Docker).
 *
 * A Sump is provisioned with the app's own code on its own compose project,
 * port and image tag, following a container of this test's own that writes a
 * line every second; the project Ops holds it. The real app is then started,
 * killed and started again on the same home:
 *
 * 1. Record, Pause and Record again in Ops's tab: two segments begun;
 * 2. the app killed while recording: at the next start the recovery dialog
 *    offers the interruption point, from now and Decide later; Resume from the
 *    interruption point records again;
 * 3. Stop with Ops's Metrics folder unwritable: no file, the recording stays
 *    stopped, not yet saved;
 * 4. the app killed then: at the next start the recording is stopped, awaiting
 *    its save, with no recovery dialog; Stop saves it into Ops's Metrics, with
 *    no dialog: one `.recording` of two segments, which the app reads back.
 *
 * Nothing of the developer's own local Sump is touched, and everything made
 * here is removed at the end.
 */
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { _electron, type ElectronApplication, type Page } from "playwright-core";
import { afterAll, describe, expect, it } from "vitest";
import { readCttcArchive } from "../../main/src/analysis/archive.js";
import { readZip } from "../../main/src/analysis/zip.js";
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
import { appArgs, appEnv, buildBundles, ELECTRON, row } from "../e2e/harness.js";

const PROJECT = "correlate-sump-recording-smoke";
/** The Sump image: `task server:up`'s, unless `SUMP_SMOKE_IMAGE` names another. */
const SOURCE_IMAGE = process.env.SUMP_SMOKE_IMAGE || "correlate-sump:dev";
const IMAGE = "correlate-sump:recording-smoke";
const PORT = 8793;
const FLUENT_PORT = 5187;
/** A container of this test's own to record: it writes a line every second. */
const TARGET = "correlate-recording-smoke-target";
const home = mkdtempSync(path.join(tmpdir(), "recording-smoke-"));
const data = path.join(home, ".correlate");
const localDir = path.join(data, "sumps", "local");
const compose = path.join(localDir, "docker-compose.yml");
const marker = path.join(data, "recording-marker.json");
const opsMetrics = path.join(data, "metrics", "Ops");
const docker = (args: string[]) => runCommand("docker", args, { timeoutMs: 300_000 });
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

afterAll(async () => {
  if (existsSync(opsMetrics)) chmodSync(opsMetrics, 0o755);
  await docker(["rm", "-f", TARGET]);
  if (existsSync(compose)) await docker(["compose", "-f", compose, "-p", PROJECT, "down", "-v"]);
  await docker(["image", "rm", "-f", IMAGE]);
  rmSync(home, { recursive: true, force: true });
}, 300_000);

/** The `.recording` files in Ops's Metrics. */
const saved = () =>
  existsSync(opsMetrics) ? readdirSync(opsMetrics).filter((f) => f.endsWith(".recording")) : [];

/** The marker the app keeps for crash recovery: its status, or null when there is none. */
const markerStatus = (): string | null =>
  existsSync(marker)
    ? (JSON.parse(readFileSync(marker, "utf8")) as { status: string }).status
    : null;

describe.runIf(process.env.SUMP_SMOKE === "1")(
  "a recording's crash recovery against a real Sump",
  () => {
    it("TEST-000358-sJpO9KMY: a recording pauses, comes back paused after a crash, resumes from the interruption, stays stopped when its save fails and is saved after another crash", {
      timeout: 900_000,
    }, async () => {
      buildBundles();
      expect((await docker(["tag", SOURCE_IMAGE, IMAGE])).code).toBe(0);
      await docker(["rm", "-f", TARGET]);
      const target = await docker([
        "run",
        "-d",
        "--name",
        TARGET,
        // The image is Compose's: its labels would make this look like a Sump.
        "--label",
        "com.docker.compose.service=recording-smoke-target",
        "--entrypoint",
        "sh",
        IMAGE,
        "-c",
        'i=0; while [ $i -lt 900 ]; do i=$((i+1)); echo "recording-smoke line $i"; sleep 1; done',
      ]);
      expect(target.code, target.stderr).toBe(0);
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
      const reach = () => ({
        name: "local",
        baseUrl: `http://127.0.0.1:${PORT}`,
        token: tokens.get("local"),
      });
      // The Sump's own stream follows the container, once it has listed it.
      let own: string | undefined;
      for (let i = 0; i < 30 && !own; i += 1) {
        if (i > 0) await pause(2_000);
        const targets = await handleSumpRequest(
          { sump: "local", method: "GET", path: "/streams/self/targets" },
          reach,
        );
        expect(targets.ok, JSON.stringify(targets)).toBe(true);
        own = ((targets as { value: { containers: { name: string }[] } }).value.containers ?? [])
          .map((c) => c.name)
          .find((n) => n.includes(TARGET));
      }
      expect(own, "the Sump lists the container").toBeTruthy();
      const followed = await handleSumpRequest(
        {
          sump: "local",
          method: "PUT",
          path: "/streams/self/followed",
          body: { containers: [own], services: [] },
        },
        reach,
      );
      expect(followed.ok, JSON.stringify(followed)).toBe(true);
      // The project Ops, holding that Sump, selected: as if made in the app.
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

      /** Start the app on this test's home; it keeps the previous start's store and marker. */
      const launch = async (): Promise<{ app: ElectronApplication; main: Page }> => {
        const app = await _electron.launch({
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
        const main = await app.firstWindow({ timeout: 90_000 });
        await main.waitForSelector("#action-bar .pn-toolbar");
        await row(main, "Ops").waitFor();
        return { app, main };
      };
      /** Kill the app as a crash would: no quit, no stop, nothing saved on the way out. */
      const crash = async (app: ElectronApplication) => {
        const gone = new Promise((r) => app.process().once("exit", r));
        app.process().kill("SIGKILL");
        await gone;
      };
      /** Wait for the status bar's recording text, or fail with what the app said. */
      const says = async (main: Page, text: string) => {
        try {
          await expect
            .poll(() => main.locator("#status-bar-recording-text").textContent(), {
              timeout: 60_000,
            })
            .toBe(text);
        } catch (error) {
          const said = await main.evaluate(() => window.correlate?.status.history());
          throw new Error(`${(error as Error).message}\n${JSON.stringify(said)}`);
        }
      };
      /** Show Ops's tab, where its Sump's recording is driven. */
      const opsTab = async (main: Page) => {
        const tab = main.getByRole("tab", { name: /^Ops/ });
        if (await tab.count()) await tab.click();
      };
      /** A transport button, once it can be pressed. */
      const press = async (main: Page, id: string) => {
        const button = main.locator(id);
        await expect.poll(() => button.isEnabled(), { timeout: 120_000 }).toBe(true);
        await button.click();
      };

      // 1. Record, Pause, Record: two segments begun.
      let { app, main } = await launch();
      try {
        await opsTab(main);
        // Start is enabled before the live chart has read the stream's followed
        // containers; until it has, Start says "Nothing to record": pressed again.
        const text = main.locator("#status-bar-recording-text");
        started: for (let i = 0; i < 30; i += 1) {
          await press(main, "#btn-start-recording");
          for (let j = 0; j < 8; j += 1) {
            if ((await text.textContent()) === "recording") break started;
            await pause(500);
          }
        }
        await says(main, "recording");
        await pause(4_000);
        await press(main, "#btn-pause-recording");
        await says(main, "recording paused");
        await pause(2_000);
        await press(main, "#btn-start-recording");
        await says(main, "recording");
        await pause(4_000);
        expect(markerStatus()).toBe("recording");
      } catch (error) {
        await app.close();
        throw error;
      }

      // 2. A crash while recording; at the next start, paused, with the choice.
      await crash(app);
      expect(markerStatus(), "the marker the crash left").toBe("recording");
      ({ app, main } = await launch());
      try {
        const choice = main.locator("#dlg-recording-resume-choice");
        await choice.waitFor({ timeout: 60_000 });
        for (const id of ["later", "now", "interruption"])
          expect(await main.locator(`#dlg-recording-resume-choice-${id}`).isEnabled()).toBe(true);
        await says(main, "recording paused");
        await main.locator("#dlg-recording-resume-choice-interruption").click();
        await says(main, "recording");
        await pause(4_000);

        // 3. A save that fails: Ops's Metrics folder unwritable.
        mkdirSync(opsMetrics, { recursive: true });
        chmodSync(opsMetrics, 0o555);
        await opsTab(main);
        await press(main, "#btn-stop-recording");
        await says(main, "recording stopped, not yet saved");
        expect(saved()).toEqual([]);
        await expect.poll(() => markerStatus(), { timeout: 30_000 }).toBe("stopped");
      } catch (error) {
        await app.close();
        throw error;
      }

      // 4. Another crash; at the next start, stopped, awaiting its save.
      await crash(app);
      chmodSync(opsMetrics, 0o755);
      ({ app, main } = await launch());
      try {
        await says(main, "recording stopped, not yet saved");
        expect(await main.locator("#dlg-recording-resume-choice").isVisible()).toBe(false);
        await opsTab(main);
        await press(main, "#btn-stop-recording");
        await expect.poll(() => saved().length, { timeout: 120_000 }).toBe(1);
        await says(main, "");
        expect(markerStatus(), "no marker once saved").toBeNull();
      } finally {
        await app.close();
      }
      // One recording of two segments: Record to Pause, then Record to Stop, the
      // crash and the recovery inside the second; the app reads it back.
      const file = path.join(opsMetrics, saved()[0]);
      const bytes = readFileSync(file);
      const manifest = JSON.parse(
        readZip(bytes).get("manifest.json")?.toString("utf8") ?? "{}",
      ) as {
        segments: { from: number; to: number }[];
      };
      expect(manifest.segments, JSON.stringify(manifest.segments)).toHaveLength(2);
      const [first, second] = manifest.segments;
      expect(first.to).toBeLessThanOrEqual(second.from);
      const read = readCttcArchive(bytes, file);
      expect(
        read.containers.some((c) => c.includes(TARGET)),
        JSON.stringify(read.containers),
      ).toBe(true);
    });
  },
);
