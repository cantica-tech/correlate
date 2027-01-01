/**
 * Driving correlate-app (this repo's dev build) as a user does, through
 * Playwright's Electron support: a project, a Log Sump installed over SSH,
 * its data streams (the Sump's own host, SSH, log-sump), what is followed
 * on them, and the uninstall. Each app run keeps its settings, catalog,
 * vault and logs in a throwaway folder; HOME stays the real one, so macOS's
 * keychain backs the vault.
 */
import { execFileSync } from "node:child_process";
import { accessSync, chmodSync, constants, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as V from "./vscode.mjs";

/** The app under test: this repository's. */
export const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../app");
const require = createRequire(path.join(APP, "package.json"));
const { _electron } = require("playwright-core");
const ELECTRON = require("electron");

/**
 * Where the scenarios run: "electron", the desktop app (this repo's dev
 * build), or "vscode", the extension installed from the .vsix that
 * `SCN_VSIX` names into a VS Code of its own (`run.mjs --vscode VSIX`).
 */
export const surface = () => (process.env.SCN_SURFACE === "vscode" ? "vscode" : "electron");
/** The VS Code extensions folder of this suite run, made once (`prepareVsCode`). */
const VSCODE_EXT = path.join(tmpdir(), `scn-vscode-ext-${process.pid}`);
let vsixInstalled = false;

/** Install the .vsix into this run's extensions folder, once. */
function prepareVsCode() {
  if (vsixInstalled) return;
  const vsix = process.env.SCN_VSIX;
  if (!vsix || !existsSync(vsix)) throw new Error(`no .vsix at ${vsix} (SCN_VSIX)`);
  if (!V.haveCode()) throw new Error(`no VS Code at ${V.CODE}`);
  const profile = mkdtempSync(path.join(tmpdir(), "scn-vscode-install-"));
  V.installVsix(vsix, VSCODE_EXT, profile);
  rmSync(profile, { recursive: true, force: true });
  vsixInstalled = true;
}

/** Remove this run's VS Code extensions folder. */
export function forgetVsCode() {
  rmSync(VSCODE_EXT, { recursive: true, force: true });
}

/**
 * Start VS Code with the extension, its data in `data`, and open
 * correlate's view: `{ app, main }`, `main` standing in for the app's window.
 */
async function startVsCode(env, data) {
  prepareVsCode();
  const userData = path.join(data, "vscode-profile");
  const app = await _electron.launch({
    executablePath: V.CODE,
    args: V.codeArgs(userData, VSCODE_EXT),
    env: {
      ...V.withoutVsCodeVars(env),
      CORRELATE_VSCODE_DATA: path.join(data, "vscode-data"),
      // The desktop app's project store, which the extension shares: this
      // run's own, never the user's ~/.correlate.
      CORRELATE_VSCODE_STORE: path.join(data, "desktop-store"),
    },
    timeout: 90_000,
  });
  const workbench = await app.firstWindow({ timeout: 90_000 });
  // A busy machine takes its time to draw VS Code's window.
  await workbench.locator(".activitybar .action-label[aria-label='correlate']").click({ timeout: 90_000 });
  return { app, main: new V.VsWindow(app, workbench) };
}

/**
 * Quit VS Code as the user would, then end it: its process can outlive its
 * windows while a test drives it. Waits for the extension to let go of its
 * data folder first.
 */
async function quitVsCode(app, data) {
  const code = app.process();
  const ended = new Promise((resolve) => code.once("exit", resolve));
  void app.evaluate((electron) => electron.app.quit()).catch(() => {});
  const lock = path.join(data, "vscode-data", "window.lock");
  for (let i = 0; i < 100 && existsSync(lock); i++) await pause(200);
  await Promise.race([ended, pause(2_000)]);
  code.kill("SIGKILL");
}

/** Wait `ms` milliseconds. */
export const pause = (ms) => new Promise((r) => setTimeout(r, ms));

let built = false;
/** Build the app's bundles once per suite run (the desktop app's; VS Code runs the .vsix). */
export function buildApp() {
  if (built || surface() === "vscode") return;
  execFileSync(process.execPath, ["build/build-main.js"], { cwd: APP, stdio: "ignore" });
  execFileSync(process.execPath, ["build/build-renderer.js"], { cwd: APP, stdio: "ignore" });
  built = true;
}

/** Whether `dir` holds an executable `docker`. */
function hasDocker(dir) {
  try {
    accessSync(path.join(dir, "docker"), constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * `env` as a computer without Docker sees it: PATH without any folder that
 * holds a `docker` (Docker Desktop's /usr/local/bin link, ~/.docker/bin...),
 * and DOCKER_HOST at a socket that does not exist, so nothing the app runs
 * can reach this Mac's Docker. The folders left out, for the log.
 */
export function withoutDocker(env) {
  const dirs = (env.PATH ?? "").split(path.delimiter).filter(Boolean);
  const hidden = [...new Set(dirs.filter(hasDocker))];
  return {
    env: {
      ...env,
      PATH: dirs.filter((d) => !hasDocker(d)).join(path.delimiter),
      DOCKER_HOST: "unix:///nonexistent/correlate-scenarios/docker.sock",
    },
    hidden,
  };
}

/**
 * Start the app; `ctx.say` logs, `ctx.shot(name)` saves OUT/<name>.png.
 * `key` answers the app's key file chooser, `imageFile` (if given) its
 * Server image file chooser (the one whose filter is `.tar`).
 * `noDocker`: the app runs as on a computer without Docker (`withoutDocker`);
 * `refuseDocker`: Docker is there, but the first start's question is
 * answered "Never Use Docker Here" (otherwise "Use Docker When Installed");
 * `spyDocker`: a `docker` first on the app's PATH notes each run in
 * `ctx.dockerLog`, then runs the real one (`dockerCalls`);
 * `env`: more environment variables for the app.
 */
export async function launch(
  out,
  say,
  key,
  imageFile,
  {
    noDocker = false,
    refuseDocker = false,
    spyDocker = false,
    keepFirstStartSump = null,
    env: extra = {},
  } = {},
) {
  buildApp();
  const data = mkdtempSync(path.join(tmpdir(), "scn-app-"));
  let env = {
    ...process.env,
    ...extra,
    CORRELATE_SETTINGS: path.join(data, ".correlate", "settings.json"),
    CORRELATE_CATALOG: path.join(data, ".correlate", "catalog.db"),
    CORRELATE_USER_DATA: path.join(data, "user-data"),
  };
  delete env.ELECTRON_RUN_AS_NODE;
  if (noDocker) {
    const bare = withoutDocker(env);
    env = bare.env;
    say(`no Docker for the app: PATH leaves out ${bare.hidden.join(", ") || "(no folder had docker)"}`);
  }
  const dockerLog = path.join(data, "docker-calls.log");
  if (spyDocker) {
    const real = (env.PATH ?? "").split(path.delimiter).map((d) => path.join(d, "docker")).find(existsSync);
    const bin = path.join(data, "spy-bin");
    mkdirSync(bin);
    const spy = path.join(bin, "docker");
    writeFileSync(spy, `#!/bin/sh\necho "$*" >> '${dockerLog}'\n${real ? `exec '${real}' "$@"` : "exit 127"}\n`);
    chmodSync(spy, 0o755);
    writeFileSync(dockerLog, "");
    env.PATH = `${bin}${path.delimiter}${env.PATH ?? ""}`;
    say(`docker spied for the app (the real one: ${real ?? "none"})`);
  }
  let app;
  let main;
  if (surface() === "vscode") ({ app, main } = await startVsCode(env, data));
  else app = await _electron.launch({ executablePath: ELECTRON, args: [APP], env });
  // VS Code's file choosers are its main process's, as the desktop app's are.
  await app.evaluate(
    ({ dialog }, [k, image]) => {
      dialog.showOpenDialog = async (...args) => {
        const options = args.at(-1) ?? {};
        const wantsImage = (options.filters ?? []).some((f) => f.extensions?.includes("tar"));
        return { canceled: false, filePaths: [wantsImage && image ? image : k] };
      };
    },
    [key, imageFile],
  );
  main ??= await app.firstWindow({ timeout: 90_000 });
  await main.waitForSelector("#action-bar .pn-toolbar", { timeout: 90_000 });
  // The first start asks whether Docker may be used here (FR-000378).
  const question = main.locator("#dlg-docker-question[open]");
  if (await question.waitFor({ timeout: 5_000 }).then(() => true, () => false)) {
    await main.locator(refuseDocker ? "#dq-never" : "#dq-allow").click();
    await question.waitFor({ state: "hidden" });
    say(`first start: Docker ${refuseDocker ? "never used here" : "used when installed"}`);
  } else if (refuseDocker) {
    throw new Error("the first start did not ask whether Docker may be used");
  }
  // Refused with no Sump known, the first start names a project, then opens
  // Add Log Sump… in it (FR-000384): kept (`keepFirstStartSump`, the
  // project's name) for the scenario that fills it in, cancelled otherwise.
  let firstStartSump = false;
  let firstPanel = null;
  if (refuseDocker) {
    const name = main.getByRole("textbox", { name: "New project name" });
    firstStartSump = await name.waitFor({ timeout: 10_000 }).then(() => true, () => false);
    say(`first start: a project name ${firstStartSump ? "asked" : "NOT asked"} for Add Log Sump…`);
    if (firstStartSump && keepFirstStartSump) {
      await name.fill(keepFirstStartSump);
      await main.keyboard.press("Enter");
      await main.locator(`[role="treeitem"][aria-level="1"][aria-label^="${keepFirstStartSump}"]`).first().waitFor();
      firstPanel = main.locator(`section[aria-label^="Project ${keepFirstStartSump}"]`).first();
      const gateway = main.locator("#dlg-gateway-setup");
      firstStartSump = await gateway.waitFor({ state: "visible", timeout: 10_000 }).then(() => true, () => false);
      say(`first start: project ${keepFirstStartSump} created; Add Log Sump… ${firstStartSump ? "opened" : "NOT opened"}`);
    } else if (firstStartSump) {
      await main.keyboard.press("Escape");
      await name.waitFor({ state: "detached" });
    }
  }
  const ctx = {
    app,
    main,
    data,
    firstStartSump,
    dockerLog: spyDocker ? dockerLog : null,
    say,
    panel: firstPanel,
    shot: async (name) => {
      await main.screenshot({ path: path.join(out, `${name}.png`) }).catch(() => {});
    },
    close: async () => {
      if (surface() === "vscode") await quitVsCode(app, data).catch(() => {});
      else await app.close().catch(() => {});
      if (spyDocker) ctx.dockerCallsAtClose = dockerCalls(ctx);
      rmSync(data, { recursive: true, force: true });
    },
  };
  say("app started");
  return ctx;
}

/** Create the project `name` and make it the panel scenarios work in. */
export async function createProject(ctx, name) {
  const { main } = ctx;
  await main.getByRole("button", { name: "Create a new project" }).click();
  await main.getByRole("textbox", { name: "New project name" }).fill(name);
  await main.keyboard.press("Enter");
  await main.locator(`[role="treeitem"][aria-level="1"][aria-label^="${name}"]`).first().waitFor();
  ctx.panel = main.locator(`section[aria-label^="Project ${name}"]`).first();
  ctx.say(`project ${name} created`);
}

/** Open a tree row's context menu and pick `item`. */
async function menu(ctx, row, item) {
  await row.click({ button: "right" });
  await ctx.main.locator('#ctxmenu [role="menuitem"]', { hasText: item }).first().click();
}

/** Expand a tree item if it is collapsed. */
async function expand(ctx, item) {
  if ((await item.getAttribute("aria-expanded")) === "false") {
    await item.focus();
    await ctx.main.keyboard.press("ArrowRight");
  }
}

/**
 * Add Log Sump… on `user@host:port` with the key file; waits until it is
 * provisioned (or the dialog says why not). Returns its tree item. `image`,
 * if given, is the Server image's registry reference: an image the host
 * cannot pull is copied from this computer's Docker (a Sump built here).
 */
export async function newLogSump(ctx, { host, user, port = 22, label = host, image, imageFile, opened = false, kept = false }) {
  const { main, panel, say } = ctx;
  // `opened`: the dialog is already open (the first start's, FR-000384).
  if (!opened) {
    const group = panel.locator('[role="treeitem"][aria-label^="Log Sumps"] > .pn-row').first();
    await group.waitFor({ timeout: 30_000 });
    await menu(ctx, group, "Add Log Sump…");
  }
  await main.locator("#dlg-gateway-setup").waitFor({ state: "visible", timeout: 30_000 });
  await main.locator("#gw-target").fill(`${user}@${host}`);
  await main.locator("#gw-ssh-port").fill(String(port));
  if (image || imageFile || kept) await main.locator("#gw-more > summary").click();
  if (image) {
    await main.locator('input[name="gw-image-source"][value="registry"]').check();
    await main.locator("#gw-image-ref").fill(image);
  }
  if (imageFile) {
    await main.locator('input[name="gw-image-source"][value="tarball"]').check();
    await main.locator("#gw-image-tarball-browse").click();
    await main.waitForFunction(() => document.querySelector("#gw-image-tarball-path")?.value);
  }
  // Keep on this host until I remove it (br-SUMP-000016-sJpO9KMY).
  if (kept) await main.locator("#gw-kept").check();
  await main.locator("#gw-btn-connect").click();
  await main.locator("#gw-keys > summary").click();
  await main.locator("#gw-btn-browse").click();
  await main.waitForFunction(() => document.querySelector("#gw-key-path")?.value);
  await main.locator("#gw-btn-connect").click();
  const from = image ?? imageFile;
  say(`installing a Sump on ${user}@${host}:${port}${from ? ` from ${from}` : ""}`);
  let last = "";
  const deadline = Date.now() + 20 * 60_000;
  for (;;) {
    if (Date.now() > deadline) throw new Error("provisioning took over 20 minutes");
    const open = await main.locator("#dlg-gateway-setup").isVisible();
    if (!open) break;
    // Installed: the scenario chooses the containers itself, later.
    const notNow = main.locator("#gw-btn-cancel", { hasText: "Not Now" });
    if (await notNow.isVisible()) {
      await notNow.click();
      break;
    }
    const err = ((await main.locator("#gw-error").textContent().catch(() => "")) ?? "").trim();
    const wait = ((await main.locator("#gw-wait-msg").textContent().catch(() => "")) ?? "").trim();
    if (wait && wait !== last) say(`  ${(last = wait)}`);
    if (err) {
      await ctx.shot("error-install");
      throw new Error(`New Log Sump failed: ${err}`);
    }
    await pause(2_000);
  }
  say("Sump provisioned");
  await pause(8_000); // a health probe and a monitor pass
  if (!panel) return null; // no project yet: the caller finds the Sump
  const row = panel.locator(`[role="treeitem"][aria-label*="${label}"]`).first();
  await row.waitFor({ timeout: 30_000 });
  await expand(ctx, row);
  return row;
}

/** The first data source's row of the project's (only) Sump: its own host's. */
function streamsRow(ctx) {
  return ctx.panel.locator('[data-id^="st:"] > .pn-row').first();
}

/**
 * Open Choose Containers… on the Sump's own host, retrying until the Sump answers with its streams
 * (the `self` one at least); the dialog is left open.
 */
export async function openStreams(ctx) {
  const { main, say } = ctx;
  // The group is folded until something in it is collected.
  const group = ctx.panel.locator('[role="treeitem"][aria-label^="Data Sources"]').first();
  await group.waitFor({ timeout: 30_000 });
  await expand(ctx, group);
  const row = streamsRow(ctx);
  await row.waitFor({ timeout: 30_000 });
  const dialog = main.locator("#dlg-set");
  const opened = Date.now();
  for (let attempt = 1; ; attempt++) {
    await menu(ctx, row, "Choose Containers…");
    await dialog.waitFor({ state: "visible" });
    await pause(1_500);
    const values = await main.locator("#stream-select option").evaluateAll((os) => os.map((o) => o.value));
    if (values.includes("self")) return values;
    if (Date.now() - opened > 120_000) throw new Error(`the streams dialog never offered self (${values})`);
    say(`  streams not ready (attempt ${attempt}): ${JSON.stringify(values)}`);
    await main.locator("#dlg-cancel").click();
    await dialog.waitFor({ state: "hidden" });
    await pause(5_000);
  }
}

/** The error line of the open data source dialog, either of them. */
async function dialogError(ctx) {
  const said = await ctx.main
    .locator("dialog[open] #docker-error, dialog[open] #as-error")
    .first()
    .textContent({ timeout: 2_000 })
    .catch(() => "");
  return (said ?? "").trim();
}

/** Wait until the open dialog lists targets, or says why not. */
async function waitTargets(ctx, timeoutMs = 90_000) {
  const { main } = ctx;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if ((await main.locator("dialog[open] #docker-targets input[type=checkbox]").count()) > 0) return;
    const err = await dialogError(ctx);
    if (err) throw new Error(`the dialog says: ${err}`);
    await pause(1_000);
  }
  throw new Error("no targets listed");
}

/** The ids of the Sump's data sources, as it lists them. */
async function sourceIds(ctx) {
  const reply = await ctx.main.evaluate(() =>
    window.correlate?.sump.request({ method: "GET", path: "/streams" }),
  );
  if (!reply?.ok) throw new Error(`the Sump's data sources: ${JSON.stringify(reply).slice(0, 300)}`);
  return reply.value.streams.map((s) => s.id);
}

/** Close Choose Containers…, when `openStreams` left it open, and open Add Data Source…. */
async function openAddSource(ctx) {
  const { main } = ctx;
  if (await main.locator("#dlg-set").isVisible()) {
    await main.locator("#dlg-cancel").click();
    await main.locator("#dlg-set").waitFor({ state: "hidden" });
  }
  const group = ctx.panel.locator('[role="treeitem"][aria-label^="Data Sources"] > .pn-row').first();
  await menu(ctx, group, "Add Data Source…");
  await main.locator("#dlg-add-source").waitFor({ state: "visible" });
}

/** Go to the last step, which lists the containers; the new data source's id. */
async function reachSource(ctx, before) {
  await ctx.main.locator("#as-next").click();
  await waitTargets(ctx);
  const id = (await sourceIds(ctx)).find((s) => !before.includes(s));
  if (!id) throw new Error("the Sump lists no new data source");
  return id;
}

/**
 * Add Data Source… on `target` (user@host) over SSH: `authorize(keyline)` is
 * given the Sump's public key, from the command the dialog shows, to put in
 * the host's authorized_keys. Returns its id; the dialog stays open at its
 * last step, which `setFollowed` ends.
 */
export async function addSshStream(ctx, { target, port = 22, authorize }) {
  const { main, say } = ctx;
  const before = await sourceIds(ctx);
  await openAddSource(ctx);
  await main.locator("#as-target").fill(target);
  await main.locator("#as-port").fill(String(port));
  await main.locator("#as-next").click();
  await main.waitForFunction(() => /ssh-\S+ \S+/.test(document.querySelector("#as-command")?.textContent ?? ""));
  const command = (await main.locator("#as-command").textContent()) ?? "";
  const keyline = /'(ssh-[^']+)'/.exec(command)?.[1];
  if (!keyline) throw new Error(`no key in the command: ${command}`);
  say(`the Sump's key: ${keyline.slice(0, 40)}…`);
  await authorize(keyline);
  const id = await reachSource(ctx, before);
  say(`SSH data source ${id} reached`);
  return id;
}

/**
 * Add Data Source… on the Docker host `hostId` of the log-sump at `url` with
 * `apiKey`. Returns its id; the dialog stays open at its last step, which
 * `setFollowed` ends.
 */
export async function addLogSumpStream(ctx, { url, apiKey, hostId }) {
  const { main, say } = ctx;
  const before = await sourceIds(ctx);
  await openAddSource(ctx);
  await main.locator('input[name="as-kind"][value="logsump"]').check();
  await main.locator("#as-url").fill(url);
  await main.locator("#as-next").click();
  await main.locator("#as-api-key").fill(apiKey);
  await main.locator("#as-hosts").click();
  const deadline = Date.now() + 120_000;
  while ((await main.locator("#as-docker-host option").count()) === 0) {
    const err = await dialogError(ctx);
    if (err) throw new Error(`List Its Hosts: ${err}`);
    if (Date.now() > deadline) throw new Error("the log-sump listed no Docker host");
    await pause(1_000);
  }
  await main.locator("#as-docker-host").selectOption(hostId);
  const id = await reachSource(ctx, before);
  say(`log-sump data source ${id} reached`);
  return id;
}

/**
 * In the open data source dialog, on `stream`, tick `follow` and untick
 * `unfollow` (container names), then end it: Add, when it is Add Data
 * Source…, Collect Selected otherwise. Lists again until every name to
 * collect is there.
 */
export async function setFollowed(ctx, { stream, follow = [], unfollow = [] }) {
  const { main, say } = ctx;
  const adding = await main.locator("#dlg-add-source").isVisible();
  const dialog = main.locator(adding ? "#dlg-add-source" : "#dlg-set");
  if (!adding && (await main.locator("#stream-select").inputValue()) !== stream) {
    await main.locator("#stream-select").selectOption(stream);
  }
  const deadline = Date.now() + 120_000;
  for (;;) {
    if (!adding) await main.locator("#btn-ps-refresh").click();
    await pause(2_000);
    const names = await dialog
      .locator("#docker-targets input[type=checkbox]")
      .evaluateAll((bs) => bs.map((b) => b.value));
    if (follow.every((n) => names.includes(n))) break;
    if (adding || Date.now() > deadline)
      throw new Error(`${follow.filter((n) => !names.includes(n))} never listed on ${stream} (${names})`);
    await pause(3_000);
  }
  for (const n of follow) await dialog.locator(`#docker-targets input[type="checkbox"][value="${n}"]`).check();
  for (const n of unfollow) await dialog.locator(`#docker-targets input[type="checkbox"][value="${n}"]`).uncheck();
  await main.locator(adding ? "#as-next" : "#dlg-ok").click();
  await dialog.waitFor({ state: "hidden", timeout: 60_000 }).catch(async () => {
    throw new Error(`the dialog did not close: ${await dialogError(ctx)}`);
  });
  say(`on ${stream}: following ${follow.join(", ") || "-"}${unfollow.length ? `; unfollowed ${unfollow.join(", ")}` : ""}`);
}

/** Open the streams dialog and follow `names` on `stream`. */
export async function follow(ctx, stream, names) {
  await openStreams(ctx);
  await setFollowed(ctx, { stream, follow: names });
}

/**
 * The Sump's log records of `source` (`<stream id>/<target>`) between two
 * Dates, as `{ ts, text }`, through the app's own bridge.
 */
export async function records(ctx, source, since, until) {
  const rows = [];
  let cursor = null;
  for (let page = 0; page < 50; page++) {
    const reply = await ctx.main.evaluate(
      ([s, from, to, c]) =>
        window.correlate?.sump.request({
          method: "GET",
          path: "/records",
          query: { source: s, kind: "log", from, to, limit: 1000, ...(c ? { log_cursor: c } : {}) },
        }),
      [source, since.toISOString(), until.toISOString(), cursor],
    );
    if (!reply?.ok) throw new Error(`records of ${source}: ${JSON.stringify(reply).slice(0, 300)}`);
    for (const r of reply.value.records ?? []) rows.push({ ts: r.ts, text: r.text ?? r.message ?? "" });
    cursor = reply.value.next_log_cursor;
    if (!cursor) break;
  }
  return rows;
}

/** The status bar's Sump dot and the host telemetry heading, as shown now. */
export async function lookAround(ctx) {
  const pill = await ctx.main.locator("#server-status").getAttribute("data-state").catch(() => "none");
  const heading = await ctx.main
    .locator("text=/^Host telemetry — /")
    .first()
    .textContent({ timeout: 5_000 })
    .catch(() => "none");
  return { pill, heading };
}

/** The tree item of the data source labeled `label` (expanding Data Sources). */
async function streamItem(ctx, label) {
  const group = ctx.panel.locator('[role="treeitem"][aria-label^="Data Sources"]').first();
  await expand(ctx, group);
  const item = group.locator(`[role="treeitem"][aria-label*="${label}"] > .pn-row`).first();
  await item.waitFor({ timeout: 30_000 });
  return item;
}

/**
 * Pause Collecting on the data source labeled `label` (the tree's name for it
 * since REQ-000127-sJpO9KMY; Pause Collecting in the status bar too): collection stops.
 */
export async function closeStream(ctx, label) {
  await menu(ctx, await streamItem(ctx, label), "Pause Collecting");
  await pause(3_000);
  ctx.say(`stream ${label} paused`);
}

/**
 * Remove Data Source… on the data source labeled `label`, check the dialog has
 * that stream (`id`) chosen already (BUG-000114-sJpO9KMY), and confirm.
 */
export async function removeStream(ctx, label, id) {
  const { main } = ctx;
  await menu(ctx, await streamItem(ctx, label), "Remove Data Source…");
  const dialog = main.locator("#dlg-remove-daemon");
  await dialog.waitFor({ state: "visible" });
  await main.waitForFunction(
    (v) => [...document.querySelectorAll("#remove-daemon-select option")].some((o) => o.value === v),
    id,
    { timeout: 30_000 },
  );
  // Opened from the stream's own menu, the dialog has it chosen (BUG-000114).
  const chosen = await main.locator("#remove-daemon-select").inputValue();
  if (chosen !== id) throw new Error(`Remove Data Source… on ${label} chose "${chosen}", not ${id}`);
  await main.locator("#dlg-remove-daemon-delete").click();
  await dialog.waitFor({ state: "hidden", timeout: 120_000 });
  ctx.say(`stream ${label} removed`);
}

/** Add Sub-Sump… on the data source labeled `label`, and confirm. */
export async function promote(ctx, label) {
  const { main, say } = ctx;
  await menu(ctx, await streamItem(ctx, label), "Add Sub-Sump…");
  const dialog = main.locator("#dlg-promote");
  await dialog.waitFor({ state: "visible" });
  await main.locator("#dlg-promote-ok").click();
  let last = "";
  const deadline = Date.now() + 20 * 60_000;
  while (await dialog.isVisible()) {
    if (Date.now() > deadline) throw new Error("the sub-Sump took over 20 minutes");
    const s = ((await main.locator("#promote-status").textContent().catch(() => "")) ?? "").trim();
    if (s && s !== last) say(`  ${(last = s)}`);
    if (/^No sub-Sump was created/.test(s)) {
      await ctx.shot("error-promote");
      throw new Error(`Create Sub-Sump failed: ${s}`);
    }
    await pause(2_000);
  }
  say(`sub-Sump created on ${label}`);
}

/** Close whatever dialog is open (Escape), so the tree takes clicks again. */
export async function dismissDialogs(ctx) {
  for (let i = 0; i < 3; i++) {
    if ((await ctx.main.locator("dialog[open]").count()) === 0) return;
    await ctx.main.keyboard.press("Escape");
    await pause(500);
  }
}

/**
 * Wait until `row`'s state (its accessible name) matches `pattern` (or, with
 * `want` false, no longer does); that name.
 */
export async function waitRowState(ctx, row, pattern, want = true, timeoutMs = 120_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const name = (await row.getAttribute("aria-label")) ?? "";
    if (pattern.test(name) === want) return name;
    if (Date.now() > deadline) throw new Error(`the row still reads "${name}"`);
    await pause(2_000);
  }
}

/**
 * Upgrade… on `sumpRow` (FR-000391-sJpO9KMY), confirmed; what the status
 * bar's History then says of it.
 */
export async function upgrade(ctx, sumpRow) {
  const { main, say } = ctx;
  await dismissDialogs(ctx);
  await menu(ctx, sumpRow.locator("> .pn-row").first(), "Upgrade…");
  const confirm = main.locator("#dlg-confirm-delete");
  await confirm.waitFor({ state: "visible" });
  await confirm.locator("button").last().click();
  say("upgrading");
  const deadline = Date.now() + 20 * 60_000;
  for (;;) {
    const lines = ((await main.evaluate(() => window.correlate?.status.history())) ?? []).map((e) => e.text);
    const done = lines.find((l) => /^(Upgraded|Could not upgrade) /.test(l));
    if (done) return done;
    if (Date.now() > deadline) throw new Error("the upgrade took over 20 minutes");
    await pause(2_000);
  }
}

/**
 * Upgrade… on `sumpRow` from the local image file `file` (REQ-000130-sJpO9KMY):
 * the confirmation's "From a local .tar or .tar.gz image file", Browse…
 * answered with `file`, confirmed; what the status bar's History then says
 * of this upgrade (not of an earlier one).
 */
export async function upgradeFrom(ctx, sumpRow, file) {
  const { app, main, say } = ctx;
  await app.evaluate(({ dialog }, f) => {
    const before = dialog.showOpenDialog;
    dialog.showOpenDialog = async (...args) => {
      const options = args.at(-1) ?? {};
      const wantsImage = (options.filters ?? []).some((x) => x.extensions?.includes("tar"));
      return wantsImage ? { canceled: false, filePaths: [f] } : before(...args);
    };
  }, file);
  const history = async () =>
    ((await main.evaluate(() => window.correlate?.status.history())) ?? [])
      .map((e) => e.text)
      .filter((l) => /^(Upgraded|Could not upgrade) /.test(l));
  const seen = (await history()).length;
  await dismissDialogs(ctx);
  await menu(ctx, sumpRow.locator("> .pn-row").first(), "Upgrade…");
  const confirm = main.locator("#dlg-confirm-delete");
  await confirm.waitFor({ state: "visible" });
  await confirm.locator('input[name="upgrade-image"][value="file"]').check();
  const go = confirm.locator("button").last();
  if (!(await go.isDisabled())) throw new Error("Upgrade was enabled with no file chosen");
  await confirm.locator("#upgrade-image-browse").click();
  await main.waitForFunction(
    (f) => document.querySelector("#upgrade-image-path")?.value === f,
    file,
  );
  await go.click();
  say(`upgrading from ${file}`);
  const deadline = Date.now() + 30 * 60_000;
  for (;;) {
    const lines = await history();
    // The History lists oldest first: the newest outcome is the last.
    if (lines.length > seen) return lines.at(-1);
    if (Date.now() > deadline) throw new Error("the upgrade took over 30 minutes");
    await pause(2_000);
  }
}

/** Remove Log Sump… on `sumpRow`, uninstalling it (the last way offered); waits until it is gone. */
export async function uninstall(ctx, sumpRow) {
  const { main } = ctx;
  await dismissDialogs(ctx);
  await menu(ctx, sumpRow.locator("> .pn-row").first(), "Remove Log Sump…");
  const confirm = main.locator("#dlg-confirm-delete");
  await confirm.waitFor({ state: "visible" });
  const ways = confirm.locator('input[name="remove-way"]');
  if ((await ways.count()) > 0) await ways.last().check();
  await confirm.locator("button").last().click();
  await sumpRow.waitFor({ state: "detached", timeout: 10 * 60_000 });
  ctx.say("Sump uninstalled");
}

/**
 * What the running app knows of Docker on this computer: its Add Sump plan
 * (`{ docker, offers }`, br-CONN-000006), the folders of its PATH that hold
 * a `docker`, and what `docker version` does when its main process runs it.
 */
export async function dockerAsTheAppSees(ctx) {
  const plan = await ctx.main.evaluate(() => window.correlate.sump.plan());
  const { pathDirs, run } = await ctx.app.evaluate(async () => {
    const req = process.mainModule?.require ?? globalThis.require;
    const { spawnSync } = req("node:child_process");
    const r = spawnSync("docker", ["version"], { encoding: "utf8", timeout: 10_000 });
    return {
      pathDirs: (process.env.PATH ?? "").split(":"),
      run: r.error ? `cannot run: ${r.error.code ?? r.error.message}` : `exit ${r.status}`,
    };
  });
  return { plan, withDocker: pathDirs.filter(hasDocker), run };
}

/** The `docker` runs the spy noted (`launch`'s `spyDocker`), one per line. */
export function dockerCalls(ctx) {
  if (!ctx.dockerLog) return [];
  return readFileSync(ctx.dockerLog, "utf8").split("\n").filter(Boolean);
}

/** The catalog id of the Sump whose tree item is `row` (`s:<project>:<sump>`). */
export async function sumpIdOf(row) {
  const id = (await row.getAttribute("data-id")) ?? "";
  return id.split(":")[2] ?? "";
}

/** The app's book of Sump `id`'s own log (REQ-000123): `{ state, detail, lines }`. */
export function sumpLog(ctx, id) {
  return ctx.main.evaluate((sid) => window.correlate.sumpLog.get(sid), id);
}

/** Wait until the app follows Sump `id`'s log; its last view. */
export async function waitSumpLogFollowed(ctx, id, timeoutMs = 120_000) {
  const deadline = Date.now() + timeoutMs;
  let view = await sumpLog(ctx, id);
  while (view.state !== "following") {
    if (Date.now() > deadline) throw new Error(`the Sump's log is ${view.state} (${view.detail ?? ""})`);
    await pause(2_000);
    view = await sumpLog(ctx, id);
  }
  return view;
}

/** Show Sump Log on the Sump's menu: its tab's lines, as shown. */
export async function showSumpLog(ctx, sumpRow) {
  await menu(ctx, sumpRow.locator("> .pn-row").first(), "Show Sump Log");
  const lines = ctx.main.locator("#sump-log-lines .sump-log-line");
  await lines.first().waitFor({ timeout: 30_000 });
  return {
    state: ((await ctx.main.locator("#sump-log-state").textContent()) ?? "").trim(),
    lines: await lines.count(),
  };
}

// --- Events (REQ-000046, REQ-000047, REQ-000131-sJpO9KMY) -----------------------

/**
 * New Event… on `sumpRow`, filled in as a user does, and Create. `spec`:
 * `{ name, stream = "self", containers = [], host = false, trigger =
 * "conditions" | "once" | "cron", onceAt (a Date, whole minutes), cron,
 * conditions: [{ log: "regex" } | { metric, op, threshold }], match,
 * action: { kind: "snapshot" | "recording" | "around", minutes },
 * keepDays }`. The event as the Sump then answers it.
 */
export async function newEvent(ctx, sumpRow, spec) {
  const { main, say } = ctx;
  await dismissDialogs(ctx);
  await menu(ctx, sumpRow.locator("> .pn-row").first(), "New Event…");
  const form = main.locator("#dlg-event-form");
  await form.waitFor({ state: "visible" });
  await form.locator("#event-name").fill(spec.name);
  await form.locator("#event-stream").selectOption(spec.stream ?? "self");
  for (const c of spec.containers ?? []) {
    const box = form.locator(`input[data-event-system][value="${c}"]`);
    await box.waitFor({ timeout: 15_000 });
    await box.check();
  }
  if (spec.host) await form.locator('input[data-event-system][value="__host__"]').check();
  const trigger = spec.trigger ?? "conditions";
  await form.locator("#event-trigger").selectOption(trigger);
  if (trigger === "once") {
    const d = spec.onceAt;
    const pad = (n) => String(n).padStart(2, "0");
    const local = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
    await form.locator("#event-once-at").fill(local);
  }
  if (trigger === "cron") await form.locator("#event-cron").fill(spec.cron);
  if (trigger === "conditions") {
    const conditions = spec.conditions ?? [];
    for (let i = 1; i < conditions.length; i++) await form.locator("#event-add-condition").click();
    const rows = form.locator("[data-condition-row]");
    for (let i = 0; i < conditions.length; i++) {
      const c = conditions[i];
      const row = rows.nth(i);
      if (c.log !== undefined) {
        await row.locator('select[data-field="type"]').selectOption("log");
        await row.locator('input[data-field="pattern"]').fill(c.log);
      } else {
        await row.locator('select[data-field="type"]').selectOption("metric");
        await row.locator('select[data-field="metric"]').selectOption(c.metric);
        await row.locator('select[data-field="op"]').selectOption(c.op);
        await row.locator('input[data-field="threshold"]').fill(String(c.threshold));
      }
    }
    if (spec.match) await form.locator("#event-match").selectOption(spec.match);
  }
  const action = spec.action ?? { kind: "snapshot", minutes: 1 };
  await form.locator("#event-action-kind").selectOption(action.kind);
  const field = { snapshot: "#event-action-minutes", recording: "#event-action-duration", around: "#event-action-around" }[action.kind];
  await form.locator(field).fill(String(action.minutes));
  if (spec.keepDays) {
    await form.locator("#event-safe").check();
    await form.locator("#event-keep-days").fill(String(spec.keepDays));
  }
  await form.locator("#dlg-event-create").click();
  await form.waitFor({ state: "hidden", timeout: 15_000 });
  const made = (await sumpEvents(ctx)).find((e) => e.name === spec.name);
  if (!made) throw new Error(`the event "${spec.name}" was not made`);
  say(`event "${spec.name}" made: ${made.id}`);
  return made;
}

/** A GET on the window's Sump; its value, or a thrown error. */
async function sumpGet(ctx, path) {
  const reply = await ctx.main.evaluate((p) => window.correlate?.sump.request({ method: "GET", path: p }), path);
  if (!reply?.ok) throw new Error(`GET ${path}: ${JSON.stringify(reply).slice(0, 300)}`);
  return reply.value;
}

/** The window's Sump's events, as it answers them. */
export async function sumpEvents(ctx) {
  return (await sumpGet(ctx, "/events")).events;
}

/** One event, as the Sump answers it now. */
export async function sumpEvent(ctx, id) {
  return (await sumpEvents(ctx)).find((e) => e.id === id);
}

/** An event's artifacts, newest first. */
export async function eventArtifacts(ctx, id) {
  return (await sumpGet(ctx, `/events/${encodeURIComponent(id)}/artifacts`)).artifacts;
}

/** Wait until `check()` answers something truthy (checked every `everyMs`); that answer. */
export async function waitUntil(what, check, timeoutMs = 60_000, everyMs = 1_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const got = await check();
    if (got) return got;
    if (Date.now() > deadline) throw new Error(`${what}: not within ${timeoutMs / 1000} s`);
    await pause(everyMs);
  }
}

/**
 * Edit Events… on the project's Events node, then Download… on the
 * artifact of event `name` that is complete (the newest first), answered
 * with `file`; waits until the status bar says it is saved. The dialog is
 * closed again.
 */
export async function downloadArtifact(ctx, name, file) {
  const { app, main, say } = ctx;
  await app.evaluate(({ dialog }, f) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: f });
  }, file);
  await dismissDialogs(ctx);
  const events = ctx.panel.locator('[role="treeitem"][aria-label^="Events"] > .pn-row').first();
  await menu(ctx, events, "Edit Events…");
  const list = main.locator("#dlg-event-list");
  await list.waitFor({ state: "visible" });
  const block = list.locator("#events-list > div").filter({ hasText: `${name} --` }).first();
  const button = block.locator(".event-artifact button:not([disabled])", { hasText: "Download…" }).first();
  await button.waitFor({ timeout: 30_000 });
  const seen = (await main.evaluate(() => window.correlate?.status.history()) ?? []).length;
  await button.click();
  await waitUntil(`the artifact of "${name}" saved`, async () => {
    const lines = ((await main.evaluate(() => window.correlate?.status.history())) ?? []).slice(seen).map((e) => e.text);
    const failed = lines.find((l) => /^could not save event artifact/.test(l));
    if (failed) throw new Error(failed);
    return lines.find((l) => l.startsWith("event artifact saved: "));
  }, 60_000);
  await main.locator("#dlg-event-list-close").click();
  say(`artifact of "${name}" saved to ${file}`);
  return file;
}

/**
 * A `.recording` file's segment: `{ from, to, sources: [names], logs:
 * { name: [{ ts (ISO), text }] }, stats: [names] }`, read with this
 * computer's Python (zipfile) from a script kept outside the file's folder.
 */
export function readRecording(file) {
  const script = [
    "import json, sys, zipfile",
    "z = zipfile.ZipFile(sys.argv[1])",
    "m = json.loads(z.read('manifest.json'))",
    "seg = m['segments'][0]",
    "out = {'from': seg['from'], 'to': seg['to'], 'sources': [], 'logs': {}, 'stats': []}",
    "for s in seg['sources']:",
    "    out['sources'].append(s['name'])",
    "    if s['type'] == 'log':",
    "        body = z.read(s['file']).decode()",
    "        out['logs'][s['name']] = [json.loads(l) for l in body.splitlines() if l.strip()]",
    "    else:",
    "        out['stats'].append(s['name'])",
    "        series = json.loads(z.read(s['file'])).get('series', {})",
    "        out.setdefault('cpuMax', {})",
    "        for n, rows in series.items():",
    "            cpu = [r[1] for r in rows if len(r) > 1 and isinstance(r[1], (int, float))]",
    "            out['cpuMax'][n] = max(cpu) if cpu else None",
    "print(json.dumps(out))",
  ].join("\n");
  const raw = execFileSync("python3", ["-I", "-c", script, file], { encoding: "utf8" });
  const out = JSON.parse(raw);
  for (const name of Object.keys(out.logs))
    out.logs[name] = out.logs[name].map((r) => ({ ts: new Date(r.ts).toISOString(), text: r.text }));
  return out;
}

/**
 * In Edit Events…, press `label` (Update, Disable, Enable, Reset, Erase) on
 * the event named `name`; the dialog is closed again.
 */
export async function eventListAction(ctx, name, label) {
  const { main, say } = ctx;
  await dismissDialogs(ctx);
  const events = ctx.panel.locator('[role="treeitem"][aria-label^="Events"] > .pn-row').first();
  await menu(ctx, events, "Edit Events…");
  const list = main.locator("#dlg-event-list");
  await list.waitFor({ state: "visible" });
  const block = list.locator("#events-list > div").filter({ hasText: `${name} --` }).first();
  await block.locator("button", { hasText: label }).first().click();
  await pause(2_000);
  if (await list.isVisible()) await main.locator("#dlg-event-list-close").click();
  say(`${label} on event "${name}"`);
}

/** The window's Sump's answer to who use it (`GET /users/summary`). */
export async function sumpSummary(ctx) {
  return sumpGet(ctx, "/users/summary");
}

/** A tree row's context menu as shown: `[{ label, disabled, title }]`; closed again. */
export async function menuItems(ctx, row) {
  await dismissDialogs(ctx);
  await row.click({ button: "right" });
  const items = ctx.main.locator('#ctxmenu [role="menuitem"]');
  await items.first().waitFor();
  await pause(1_500); // the Sump's answer to who use it
  await ctx.main.keyboard.press("Escape");
  await row.click({ button: "right" });
  await items.first().waitFor();
  const out = await items.evaluateAll((els) =>
    els.map((e) => ({ label: e.textContent, disabled: e.disabled === true, title: e.title })),
  );
  await ctx.main.keyboard.press("Escape");
  return out;
}

/** Choose `item` on a tree row's context menu. */
export async function rowMenu(ctx, row, item) {
  await dismissDialogs(ctx);
  await menu(ctx, row, item);
}

/** Choose `item` on the status bar Sump pill's menu. */
export async function pillMenu(ctx, item) {
  await dismissDialogs(ctx);
  await ctx.main.locator("#server-status-btn").click({ button: "right" });
  await ctx.main.locator('#ctxmenu [role="menuitem"]', { hasText: item }).first().click();
}
