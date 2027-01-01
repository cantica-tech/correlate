/**
 * Sump templates against real Sumps (REQ-000113-sJpO9KMY,
 * REQ-000114-sJpO9KMY; FEAT-000096-sJpO9KMY), run with `SUMP_SMOKE=1`
 * (`task app:smoke`, needs Docker).
 *
 * A first Sump is provisioned with the app's own code on its own compose
 * project, port and image tag; its own stream follows a container of this
 * test's own, and it holds an event. In the running app, Save as Template… on
 * its node keeps, in `templates.yaml`, what it follows and its event, and
 * nothing of its host, users, keys or secrets. A second Sump, fresh, is
 * provisioned the same way; the saved template, read back from that file, is
 * set up on it with the app's own code, through its session: it then follows
 * the same container and holds the same event.
 *
 * Nothing of the developer's own local Sump is touched, and everything made
 * here is removed at the end.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { _electron, type Page } from "playwright-core";
import { afterAll, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { Catalog } from "../../main/src/catalog/catalog.js";
import { Lifecycle } from "../../main/src/catalog/lifecycle.js";
import { ActiveSumps } from "../../main/src/catalog/windows.js";
import { provisionLocal } from "../../main/src/provision/local.js";
import { runCommand } from "../../main/src/provision/runner.js";
import { ProjectStore } from "../../main/src/store/store.js";
import { Workspace } from "../../main/src/store/workspace.js";
import { handleSumpRequest, type SumpReply } from "../../main/src/sump/ipc.js";
import { SessionTokens } from "../../main/src/sump/tokens.js";
import { TEMPLATES_FILE, TemplateStore } from "../../main/src/templates/store.js";
import { appliedNotices, applyTemplate } from "../../main/src/templates/sump.js";
import { Vault } from "../../main/src/vault/vault.js";
import { appArgs, appEnv, buildBundles, ELECTRON, row } from "../e2e/harness.js";

/** The Sump image: `task server:up`'s, unless `SUMP_SMOKE_IMAGE` names another. */
const SOURCE_IMAGE = process.env.SUMP_SMOKE_IMAGE || "correlate-sump:dev";
const IMAGE = "correlate-sump:templates-smoke";
/** A container of this test's own, for the Sumps to follow. */
const TARGET = "correlate-templates-smoke-target";
const home = mkdtempSync(path.join(tmpdir(), "templates-smoke-"));
const data = path.join(home, ".correlate");
const docker = (args: string[]) => runCommand("docker", args, { timeoutMs: 300_000 });
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The two Sumps: each its own compose project, ports, folder and catalog. */
const SUMPS = [
  { project: "correlate-sump-templates-smoke-a", port: 8790, fluent: 5190, dir: "a" },
  { project: "correlate-sump-templates-smoke-b", port: 8791, fluent: 5191, dir: "b" },
].map((s) => {
  const root = s.dir === "a" ? data : path.join(home, "second");
  const localDir = path.join(root, "sumps", "local");
  return { ...s, root, localDir, compose: path.join(localDir, "docker-compose.yml") };
});

afterAll(async () => {
  await docker(["rm", "-f", TARGET]);
  for (const s of SUMPS) {
    if (existsSync(s.compose)) {
      await docker(["compose", "-f", s.compose, "-p", s.project, "down", "-v"]);
    }
  }
  await docker(["image", "rm", "-f", IMAGE]);
  rmSync(home, { recursive: true, force: true });
}, 300_000);

const env = { CORRELATE_USER: "smoke", CORRELATE_SUMP_IMAGE: IMAGE };

/** Provision Sump `s` with the app's own code; its catalog, tokens and a call to it. */
async function provision(s: (typeof SUMPS)[number]) {
  mkdirSync(s.root, { recursive: true });
  const catalogFile = path.join(s.root, "catalog.db");
  const catalog = Catalog.open(catalogFile);
  const vault = new Vault(path.join(s.root, "vault"), undefined, {
    scrypt: { N: 2 ** 10, r: 8, p: 1 },
    logger: { info: () => {}, warn: () => {} },
  });
  vault.create("a passphrase", "a passphrase");
  const tokens = new SessionTokens();
  const active = new ActiveSumps(catalog);
  active.open(1);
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
      localDir: s.localDir,
      localProject: s.project,
    },
    { sumpPort: s.port, fluentPort: s.fluent, windowId: 1, switchTo: true },
  );
  expect(provisioned, JSON.stringify(provisioned)).toMatchObject({ ok: true, id: "local" });
  catalog.close();
  const reach = () => ({
    name: "local",
    baseUrl: `http://127.0.0.1:${s.port}`,
    token: tokens.get("local"),
  });
  const call = (m: { method: "GET" | "PUT" | "POST"; path: string; body?: unknown }) =>
    handleSumpRequest({ sump: "local", ...m }, reach);
  return { catalogFile, tokens, call };
}

/** The value of an answer, or fail with what the Sump said. */
function value<T>(reply: SumpReply): T {
  expect(reply.ok, JSON.stringify(reply)).toBe(true);
  return (reply as { value: T }).value;
}

/** The test container's name as Sump `call` lists it on its own stream, once it does. */
async function targetOn(call: Awaited<ReturnType<typeof provision>>["call"]): Promise<string> {
  for (let i = 0; i < 30; i += 1) {
    if (i > 0) await pause(2_000);
    const targets = value<{ containers: { name: string }[] }>(
      await call({ method: "GET", path: "/streams/self/targets" }),
    );
    const own = (targets.containers ?? []).map((c) => c.name).find((n) => n.includes(TARGET));
    if (own) return own;
  }
  throw new Error("the Sump never listed the test's container");
}

describe.runIf(process.env.SUMP_SMOKE === "1")("Sump templates against real Sumps", () => {
  it("TEST-000363-sJpO9KMY, TEST-000364-sJpO9KMY: Save as Template… in the app keeps a real Sump's followed containers and event, nothing secret, and the template sets a fresh Sump up the same", {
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
      "com.docker.compose.service=templates-smoke-target",
      "--entrypoint",
      "sh",
      IMAGE,
      "-c",
      'i=0; while [ $i -lt 900 ]; do i=$((i+1)); echo "templates-smoke line $i"; sleep 1; done',
    ]);
    expect(target.code, target.stderr).toBe(0);

    // 1. The first Sump: following the container, holding an event.
    const first = await provision(SUMPS[0] as (typeof SUMPS)[number]);
    const own = await targetOn(first.call);
    value(
      await first.call({
        method: "PUT",
        path: "/streams/self/followed",
        body: { containers: [own], services: [] },
      }),
    );
    const event = {
      name: "templates smoke alert",
      stream: "self",
      containers: [own],
      host: false,
      conditions: [{ type: "log", pattern: "NEVER-SAID-TEMPLATES" }],
      match: "any",
      action: { kind: "none", minutes: 0, keep_days: 0 },
    };
    value(await first.call({ method: "POST", path: "/events", body: event }));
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

    // 2. Save as Template… on its node, in the running app.
    const app = await _electron.launch({
      executablePath: ELECTRON,
      args: appArgs(),
      env: {
        ...appEnv(home),
        ...env,
        CORRELATE_CATALOG: first.catalogFile,
        CORRELATE_SUMP_TOKEN: first.tokens.get("local") ?? "",
        CORRELATE_LOCAL_PROJECT: SUMPS[0]?.project ?? "",
        DOCKER_CONFIG: process.env.DOCKER_CONFIG ?? path.join(homedir(), ".docker"),
      },
    });
    const file = path.join(data, TEMPLATES_FILE);
    try {
      const main: Page = await app.firstWindow({ timeout: 90_000 });
      await main.waitForSelector("#action-bar .pn-toolbar");
      await row(main, "Ops").waitFor();
      const panel = main.locator('section[aria-label="Project Ops"]');
      const sumpRow = panel.locator('[role="treeitem"][aria-label^="local"] > .pn-row').first();
      await sumpRow.waitFor({ timeout: 60_000 });
      await sumpRow.click({ button: "right" });
      await main.locator('#ctxmenu [role="menuitem"]', { hasText: "Sump Settings…" }).click();
      await main.locator("#us-template").click();
      await main.locator("#save-template-name").fill("smoke template");
      await main.locator("#save-template-ok").click();
      await main.locator("#dlg-save-template").waitFor({ state: "hidden", timeout: 60_000 });
      const said = await main.evaluate(() => window.correlate?.status.history());
      expect(JSON.stringify(said)).toContain("Template smoke template saved from local");
      // Sump Templates… lists it.
      await main.locator('#menubar [data-menu="file"] > .menu-label').click();
      await main.locator('[data-action="sump-templates"]').click();
      await expect
        .poll(() => main.locator("#tpl-name").inputValue(), { timeout: 30_000 })
        .toBe("smoke template");
      await main.locator("#tpl-close").click();
    } finally {
      await app.close();
    }

    // 3. What the file keeps: what it follows, the event; nothing secret.
    const text = readFileSync(file, "utf8");
    const doc = parse(text) as { version: number; templates: Record<string, unknown>[] };
    expect(doc.version).toBe(1);
    expect(doc.templates).toHaveLength(1);
    const saved = doc.templates[0] as Record<string, unknown>;
    expect(saved).toMatchObject({
      name: "smoke template",
      image: { kind: "default" },
      sumpPort: 8790,
      selfFollowed: { containers: [own], services: [] },
      events: [expect.objectContaining({ name: event.name, stream: "self", containers: [own] })],
    });
    for (const word of ["token", "owner", "api_key", "PRIVATE KEY", "smoke@", "127.0.0.1"]) {
      expect(text).not.toContain(word);
    }

    // 4. A fresh Sump, set up from the template read back from the file.
    const second = await provision(SUMPS[1] as (typeof SUMPS)[number]);
    await targetOn(second.call);
    const template = new TemplateStore(file).get(String(saved.id));
    expect(template).toBeDefined();
    if (!template) return;
    const done = await applyTemplate(
      (m) => second.call(m as Parameters<typeof second.call>[0]),
      "local",
      template,
    );
    expect(done.failed, appliedNotices(template.name, "second", done).join("\n")).toEqual([]);
    expect(done.applied).toEqual([
      "what is collected on the Sump's own host",
      `event ${event.name}`,
    ]);
    const streams = value<{ streams: { kind: string; followed: { containers: string[] } }[] }>(
      await second.call({ method: "GET", path: "/streams" }),
    );
    expect(streams.streams.find((s) => s.kind === "self")?.followed.containers).toEqual([own]);
    const events = value<{ events: { name: string; containers: string[]; owner: string }[] }>(
      await second.call({ method: "GET", path: "/events" }),
    );
    expect(events.events).toEqual([
      expect.objectContaining({ name: event.name, containers: [own], owner: "smoke" }),
    ]);
  });
});
