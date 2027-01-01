/**
 * Who answers at a Sump's address, against a real Sump (br-PROJ-000008-sJpO9KMY,
 * FR-000367-sJpO9KMY, TEST-000368-sJpO9KMY), run with `SUMP_SMOKE=1`
 * (`task app:smoke`, needs Docker).
 *
 * A Sump is provisioned with the app's own code on its own compose project,
 * port and image tag. Its `/health` reports an identity that lasts across a
 * restart of its container (it is kept in its data volume). The app is
 * started with another identity kept for it in `sump-ids.yaml`, as if the
 * Sump had been reinstalled: its node shows it answers as another Sump,
 * Check Again asks again and still finds it so, and Review the Change…, confirmed,
 * keeps the real identity and enables the node; nothing of the project is
 * deleted.
 *
 * Nothing of the developer's own local Sump is touched, and everything made
 * here is removed at the end.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { _electron, type Page } from "playwright-core";
import { afterAll, describe, expect, it } from "vitest";
import { parse, stringify } from "yaml";
import { Catalog } from "../../main/src/catalog/catalog.js";
import { SUMP_IDS_FILE } from "../../main/src/catalog/identity.js";
import { Lifecycle } from "../../main/src/catalog/lifecycle.js";
import { ActiveSumps } from "../../main/src/catalog/windows.js";
import { provisionLocal } from "../../main/src/provision/local.js";
import { runCommand } from "../../main/src/provision/runner.js";
import { ProjectStore } from "../../main/src/store/store.js";
import { Workspace } from "../../main/src/store/workspace.js";
import { SessionTokens } from "../../main/src/sump/tokens.js";
import { Vault } from "../../main/src/vault/vault.js";
import { appArgs, appEnv, buildBundles, ELECTRON, row } from "../e2e/harness.js";

/** The Sump image: `task server:up`'s, unless `SUMP_SMOKE_IMAGE` names another. */
const SOURCE_IMAGE = process.env.SUMP_SMOKE_IMAGE || "correlate-sump:dev";
const IMAGE = "correlate-sump:identity-smoke";
const PROJECT = "correlate-sump-identity-smoke";
const PORT = 8788;
const FLUENT_PORT = 5188;
const home = mkdtempSync(path.join(tmpdir(), "identity-smoke-"));
const data = path.join(home, ".correlate");
const localDir = path.join(data, "sumps", "local");
const compose = path.join(localDir, "docker-compose.yml");
const docker = (args: string[]) => runCommand("docker", args, { timeoutMs: 300_000 });
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Another Sump's identity, kept for this one as if it had been reinstalled. */
const OTHER = `sump-${"0".repeat(32)}`;

afterAll(async () => {
  if (existsSync(compose)) await docker(["compose", "-f", compose, "-p", PROJECT, "down", "-v"]);
  await docker(["image", "rm", "-f", IMAGE]);
  rmSync(home, { recursive: true, force: true });
}, 300_000);

/** The identity the Sump reports on `/health`, once it answers. */
async function healthId(): Promise<string | undefined> {
  for (let i = 0; i < 60; i += 1) {
    if (i > 0) await pause(1_000);
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/health`);
      if (r.ok) return ((await r.json()) as { id?: string }).id;
    } catch {
      // Not up yet.
    }
  }
  throw new Error("the Sump never answered /health");
}

/** What `sump-ids.yaml` keeps. */
const kept = () =>
  (parse(readFileSync(path.join(data, SUMP_IDS_FILE), "utf8")) as { sumps: Record<string, string> })
    .sumps;

describe.runIf(process.env.SUMP_SMOKE === "1")("Sump identity against a real Sump", () => {
  it("TEST-000368-sJpO9KMY: a real Sump's identity lasts across a restart, and the app shows it answering as another one until Review the Change…", {
    timeout: 900_000,
  }, async () => {
    buildBundles();
    expect((await docker(["tag", SOURCE_IMAGE, IMAGE])).code).toBe(0);
    mkdirSync(data, { recursive: true });
    const catalogFile = path.join(data, "catalog.db");
    const catalog = Catalog.open(catalogFile);
    const vault = new Vault(path.join(data, "vault"), undefined, {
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

    // 1. Its identity, the same after its container restarts.
    const id = await healthId();
    expect(id).toMatch(/^sump-[0-9a-f]{32}$/);
    const restarted = await docker(["compose", "-f", compose, "-p", PROJECT, "restart", "sump"]);
    expect(restarted.code, restarted.stderr).toBe(0);
    expect(await healthId()).toBe(id);

    // 2. A project holding it, and another identity kept for it.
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
    writeFileSync(
      path.join(data, SUMP_IDS_FILE),
      stringify({ version: 1, sumps: { local: OTHER } }),
    );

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
    try {
      const main: Page = await app.firstWindow({ timeout: 90_000 });
      await main.waitForSelector("#action-bar .pn-toolbar");
      await row(main, "Ops").waitFor();
      const panel = main.locator('section[aria-label="Project Ops"]');
      const node = panel.locator('[role="treeitem"][aria-label^="local"]').first();
      const label = () => node.getAttribute("aria-label");
      // 3. Shown answering as another Sump, nothing kept changed.
      await expect.poll(label, { timeout: 90_000 }).toMatch(/Answers as another Sump/);
      expect(kept()).toEqual({ local: OTHER });
      const menu = async (entry: string) => {
        await node.locator("> .pn-row").first().click({ button: "right" });
        await main.locator('#ctxmenu [role="menuitem"]', { hasText: entry }).click();
      };
      // 4. Check Again asks again: still another Sump.
      await menu("Check Again");
      await pause(2_000);
      expect(await label()).toMatch(/Answers as another Sump/);
      // 5. Review the Change…, confirmed: the real identity kept, the node enabled.
      await menu("Review the Change…");
      await main.locator("#dlg-use-sump button", { hasText: "Use This Sump" }).click();
      await expect.poll(label, { timeout: 30_000 }).not.toMatch(/Answers as another Sump/);
      expect(kept()).toEqual({ local: id });
      const said = await main.evaluate(() => window.correlate?.status.history());
      expect(JSON.stringify(said)).toContain("local is now the Sump answering at its address.");
    } finally {
      await app.close();
    }
    // Nothing of the project was deleted.
    const reopened = new ProjectStore({ dir: data });
    reopened.open();
    expect(reopened.ownerOfSump("local")?.name).toBe("Ops");
  });
});
