/**
 * The sidebar against a real Sump (correlate-sidebar Phase 6, REQ-000081-sJpO9KMY;
 * design section 13), run with `SUMP_SMOKE=1` (`task app:smoke`, needs Docker).
 *
 * A Sump is provisioned with the app's own code on its own compose project,
 * port and image tag, with a throwaway catalog, vault and home; then the real
 * app is started on them and driven:
 *
 * The project Ops holding the Sump is put in the store before the launch.
 *
 * - scenarios 10 and 13: a recording started in one project's tab goes on
 *   while another project's tab is shown, where Stop is disabled, and is
 *   saved into its own project when stopped from its own tab;
 * - scenario 8: deleting that project uninstalls its Sump (its containers
 *   gone) and keeps its metrics in Retained metrics.
 *
 * Nothing of the developer's own local Sump is touched: `CORRELATE_LOCAL_PROJECT`
 * points the app's uninstall at this test's project, whose image is a tag of
 * its own, and everything left is removed at the end.
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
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
import { appArgs, appEnv, buildBundles, create, ELECTRON, row } from "../e2e/harness.js";

const PROJECT = "correlate-sump-sidebar-smoke";
const IMAGE = "correlate-sump:sidebar-smoke";
const PORT = 8798;
const home = mkdtempSync(path.join(tmpdir(), "sidebar-smoke-"));
const data = path.join(home, ".correlate");
const localDir = path.join(data, "sumps", "local");
const compose = path.join(localDir, "docker-compose.yml");
const docker = (args: string[]) => runCommand("docker", args, { timeoutMs: 300_000 });
/** A container of this test's own for the Sump to follow: a Sump lists no Sump's container. */
const TARGET = "correlate-sidebar-smoke-target";

afterAll(async () => {
  await docker(["rm", "-f", TARGET]);
  if (existsSync(compose)) await docker(["compose", "-f", compose, "-p", PROJECT, "down", "-v"]);
  await docker(["image", "rm", "-f", IMAGE]);
  rmSync(home, { recursive: true, force: true });
}, 300_000);

describe.runIf(process.env.SUMP_SMOKE === "1")("the sidebar against a real Sump", () => {
  it("records in one project's tab across tab switches, then deletes the project with its Sump uninstalled", {
    timeout: 600_000,
  }, async () => {
    buildBundles();
    // The Sump image under a tag of this test's own, so the uninstall's
    // `--rmi all` removes only that tag.
    expect((await docker(["tag", "correlate-sump:dev", IMAGE])).code).toBe(0);
    // Something to follow, from the same image (nothing to pull): CI's runner
    // has no other container, and a Sump leaves Sumps out of its list.
    await docker(["rm", "-f", TARGET]);
    const target = await docker([
      "run",
      "-d",
      "--name",
      TARGET,
      // The image is Compose's: its labels would make this look like a Sump.
      "--label",
      "com.docker.compose.service=smoke-target",
      "--entrypoint",
      "sleep",
      IMAGE,
      "900",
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
      // Its own Fluent Bit port: the stack of `task server:up` holds 5140.
      { sumpPort: PORT, fluentPort: 5182, windowId: 1, switchTo: true },
    );
    expect(provisioned, JSON.stringify(provisioned)).toMatchObject({ ok: true, id: "local" });
    catalog.close();
    // The Sump's own stream follows its own container, so there is something to record.
    const reach = () => ({
      name: "local",
      baseUrl: `http://127.0.0.1:${PORT}`,
      token: tokens.get("local"),
    });
    // Right after it starts, the Sump may not have listed its host's
    // containers yet: asked again until it has, for up to a minute.
    let containers: string[] = [];
    for (let i = 0; i < 30 && containers.length === 0; i += 1) {
      if (i > 0) await new Promise((r) => setTimeout(r, 2_000));
      const targets = await handleSumpRequest(
        { sump: "local", method: "GET", path: "/streams/self/targets" },
        reach,
      );
      expect(targets.ok, JSON.stringify(targets)).toBe(true);
      containers = (
        (targets as { value: { containers: { name: string }[] } }).value.containers ?? []
      ).map((c) => c.name);
      if (!containers.some((n) => n.includes(TARGET))) containers = [];
    }
    if (containers.length === 0) {
      // Why the Sump lists none: its own log says.
      const logs = await docker(["compose", "-f", compose, "-p", PROJECT, "logs", "--tail", "60"]);
      throw new Error(`the Sump lists no container on its host:\n${logs.stdout}\n${logs.stderr}`);
    }
    const own = containers.find((n) => n.includes(TARGET));
    expect(own, JSON.stringify(containers)).toBeTruthy();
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
    // The project Ops, holding that Sump, its tab open: as if made in the app.
    const store = new ProjectStore({ dir: data });
    store.open();
    const workspace = new Workspace(store);
    const ops = workspace.create("Ops");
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
        // The app's home is a throwaway one; Docker still needs its own
        // configuration, where its Compose plugin is found.
        DOCKER_CONFIG: process.env.DOCKER_CONFIG ?? path.join(homedir(), ".docker"),
      },
    });
    try {
      const main: Page = await app.firstWindow();
      await main.waitForSelector("#action-bar .pn-toolbar");
      // Ops and its Sump are in the store already (set up below, before the launch).
      await row(main, "Ops").waitFor();
      await main
        .locator('section[aria-label="Project Ops"] [role="treeitem"][aria-label^="local"]')
        .first()
        .waitFor({ timeout: 60_000 });
      await create(main, "Other");
      await main.getByRole("tab", { name: /^Ops/ }).click();
      // Scenario 13: start recording in Ops's tab.
      const start = main.locator("#btn-start-recording");
      await expect.poll(() => start.isEnabled(), { timeout: 120_000 }).toBe(true);
      await start.click();
      await main
        .locator("#status-bar-recording-text", { hasText: "recording" })
        .waitFor()
        .catch(async (error: Error) => {
          // What the status bar said, to tell why.
          const said = await main.evaluate(() => window.correlate?.status.history());
          throw new Error(`${error.message}\n${JSON.stringify(said)}`);
        });
      // Scenario 10/13: Other's tab leaves it recording; Stop is disabled there.
      await main.getByRole("tab", { name: /^Other/ }).click();
      await main.locator("#status-bar-recording-text", { hasText: "recording" }).waitFor();
      // Once the window shows Other's tab, Stop is disabled there.
      await expect
        .poll(
          () =>
            main
              .locator('[data-action="stop-recording"]')
              .evaluate((b) => (b as HTMLButtonElement).disabled),
          { timeout: 30_000 },
        )
        .toBe(true);
      // Back in Ops's tab, Stop saves into Ops's Metrics, with no dialog.
      await main.getByRole("tab", { name: /^Ops/ }).click();
      const stop = main.locator("#btn-stop-recording");
      await expect.poll(() => stop.isEnabled(), { timeout: 30_000 }).toBe(true);
      await stop.click();
      const opsMetrics = path.join(data, "metrics", "Ops");
      await expect
        .poll(
          () =>
            (existsSync(opsMetrics) ? readdirSync(opsMetrics) : []).some((f) =>
              f.endsWith(".recording"),
            ),
          {
            timeout: 120_000,
          },
        )
        .toBe(true);
      expect(
        existsSync(path.join(data, "metrics", "Other"))
          ? readdirSync(path.join(data, "metrics", "Other")).filter((f) => f.endsWith(".recording"))
          : [],
      ).toEqual([]);
      // Scenario 8: deleting Ops uninstalls its Sump and keeps its metrics.
      await row(main, "Ops").focus();
      await main.keyboard.press("Delete");
      await main.getByRole("button", { name: "Delete Ops" }).click();
      await row(main, "Ops")
        .waitFor({ state: "detached", timeout: 180_000 })
        .catch(async (error: Error) => {
          const said = await main.evaluate(() => window.correlate?.status.history());
          const steps = await main.locator("#dlg-delete-steps").textContent();
          throw new Error(`${error.message}\n${JSON.stringify(said)}\n${steps}`);
        });
      const left = await docker(["compose", "-f", compose, "-p", PROJECT, "ps", "-q"]);
      expect(left.stdout.trim()).toBe("");
      const orphans = readdirSync(path.join(data, "metrics", ".orphaned"));
      expect(orphans.some((name) => name.startsWith("Ops (deleted "))).toBe(true);
    } finally {
      await app.close();
    }
  });
});
