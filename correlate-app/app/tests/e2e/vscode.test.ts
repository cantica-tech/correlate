/**
 * The extension in the real VS Code (REQ-000133-sJpO9KMY): built, then run
 * from `vscode/dist/` with a throwaway home, data folder and VS Code profile,
 * so the user's own are never read or written. VS Code is the one
 * `CORRELATE_VSCODE` names, else the one installed where its installer puts
 * it; skipped without one, and on Linux without a display.
 */
import { execFileSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  _electron,
  type ElectronApplication,
  type Frame,
  type Locator,
  type Page,
} from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readSealed, writeSealed } from "../../main/src/sealed/content.js";
import { formatProjectKey, newProjectKey, parseProjectKey } from "../../main/src/sealed/key.js";
import { archiveYaml, planExport } from "../../main/src/store/archive.js";
import { parseStore } from "../../main/src/store/schema.js";
import { ProjectStore } from "../../main/src/store/store.js";
import { APP, cutOff, headless, row } from "./harness.js";

/** VS Code's executable, if there is one. */
const CODE = [
  process.env.CORRELATE_VSCODE,
  "/Applications/Visual Studio Code.app/Contents/MacOS/Code",
  "/usr/share/code/code",
  path.join(process.env.LOCALAPPDATA ?? "", "Programs", "Microsoft VS Code", "Code.exe"),
].find((file) => file && existsSync(file));

/** Start VS Code on `home`, with the built extension only. */
function start(home: string, profile = "code"): Promise<ElectronApplication> {
  const env = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    CORRELATE_VSCODE_DATA: path.join(home, "data"),
    // The desktop app's project store, which the extension shares
    // (REQ-000137-sJpO9KMY): a throwaway one, never the user's.
    CORRELATE_VSCODE_STORE: path.join(home, "desktop"),
  } as Record<string, string>;
  // The test may itself run inside VS Code, whose variables would mislead this one.
  for (const name of Object.keys(env))
    if (name.startsWith("VSCODE_") || name === "ELECTRON_RUN_AS_NODE") delete env[name];
  return _electron.launch({
    executablePath: CODE as string,
    args: [
      ...(process.platform === "linux" ? ["--no-sandbox"] : []),
      `--extensionDevelopmentPath=${path.join(APP, "vscode", "dist")}`,
      `--user-data-dir=${path.join(home, profile)}`,
      `--extensions-dir=${path.join(home, "extensions")}`,
      // Secrets in memory: the user's keychain is never asked.
      "--use-inmemory-secretstorage",
      "--disable-workspace-trust",
      "--disable-updates",
      "--skip-welcome",
      "--skip-release-notes",
    ],
    env,
    timeout: 60_000,
  });
}

/**
 * Quit VS Code: it is asked to, as the user would, then ended, as its own
 * process can outlive its windows while a test drives it. What matters is
 * that correlate let go of its folder by then.
 */
async function quit(app: ElectronApplication, home: string): Promise<void> {
  const code = app.process();
  const ended = new Promise((resolve) => code.once("exit", resolve));
  void app.evaluate((electron) => electron.app.quit()).catch(() => {});
  await expect
    .poll(() => existsSync(path.join(home, "data", "window.lock")), { timeout: 20_000 })
    .toBe(false);
  await Promise.race([ended, new Promise((resolve) => setTimeout(resolve, 2_000))]);
  code.kill("SIGKILL");
}

/** The webview frame that has `selector`, once it does. */
async function frameWith(page: Page, selector: string): Promise<Frame> {
  const until = Date.now() + 40_000;
  while (Date.now() < until) {
    for (const frame of page.frames())
      if (
        await frame
          .locator(selector)
          .count()
          .catch(() => 0)
      )
        return frame;
    await page.waitForTimeout(200);
  }
  throw new Error(`no webview has ${selector}`);
}

/**
 * The floating dialog that has `selector` (REQ-000134-sJpO9KMY): its frame,
 * in a VS Code window of its own, never `main`'s.
 */
async function floatWith(
  app: ElectronApplication,
  main: Page,
  selector: string,
): Promise<{ window: Page; frame: Frame }> {
  const until = Date.now() + 40_000;
  while (Date.now() < until) {
    for (const window of app.windows()) {
      if (window === main) continue;
      for (const frame of window.frames())
        if (
          await frame
            .locator(selector)
            .count()
            .catch(() => 0)
        )
          return { window, frame };
    }
    await main.waitForTimeout(200);
  }
  throw new Error(`no floating window has ${selector}`);
}

/**
 * What a floating dialog's window has to spare (TEST-000431-sJpO9KMY): under
 * its buttons, and in all, less than nothing when the dialog has to scroll.
 */
function spare(frame: Frame): Promise<{ below: number; room: number }> {
  return frame.locator("dialog[open]").evaluate((dialog) => {
    const actions = dialog.querySelector(".dlg-actions:last-child") as HTMLElement;
    const before = actions.previousElementSibling as HTMLElement;
    return {
      below: innerHeight - actions.getBoundingClientRect().bottom,
      room:
        actions.getBoundingClientRect().top -
        before.getBoundingClientRect().bottom -
        (dialog.scrollHeight - dialog.clientHeight),
    };
  });
}

/** Open the side bar's view. */
async function open(app: ElectronApplication): Promise<Page> {
  const page = await app.firstWindow();
  // A busy machine takes its time to draw VS Code's window.
  await page
    .locator(".activitybar .action-label[aria-label='correlate']")
    .click({ timeout: 90_000 });
  page.setDefaultTimeout(15_000);
  return page;
}

const settings = (home: string) =>
  JSON.parse(readFileSync(path.join(home, "data", "settings.json"), "utf8"));

describe.skipIf(!CODE || headless)("REQ-000133-sJpO9KMY: correlate in VS Code", () => {
  let home: string;
  let app: ElectronApplication;
  let page: Page;
  let sidebar: Frame;
  let main: Frame;
  /** Preferences, floating (REQ-000134-sJpO9KMY). */
  let prefs: { window: Page; frame: Frame };
  /** The first VS Code's process, ended whatever happens. */
  let code: ReturnType<ElectronApplication["process"]>;

  beforeAll(async () => {
    execFileSync(process.execPath, ["build/build-vscode.js"], { cwd: APP, stdio: "ignore" });
    home = mkdtempSync(path.join(tmpdir(), "cvs-"));
    mkdirSync(path.join(home, "extensions"));
    app = await start(home);
    code = app.process();
    page = await open(app);
    sidebar = await frameWith(page, "#action-bar .pn-toolbar");
    main = await frameWith(page, "#main-content");
  }, 200_000);
  afterAll(async () => {
    if (process.env.CORRELATE_VSCODE_SHOT)
      await page?.screenshot({ path: process.env.CORRELATE_VSCODE_SHOT }).catch(() => {});
    code?.kill("SIGKILL");
    rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
  }, 60_000);

  it("TEST-000416, TEST-000417, TEST-000423: the first start asks about Docker in a window of its own, then for the Log Sump in the side bar", async () => {
    const docker = await floatWith(app, page, "#dlg-docker-question[open]");
    // The editor tab waits under its shade, as under a modal.
    await main.locator(".floating-shade").waitFor();
    // Dimmed, with nothing written over it.
    expect(await main.locator(".floating-shade").textContent()).toBe("");
    // TEST-000431: as tall as the question, no more and no less.
    const left = await spare(docker.frame);
    expect(left.below).toBeLessThan(30);
    expect(left.room).toBeGreaterThanOrEqual(0);
    expect(left.room).toBeLessThan(30);
    if (process.env.CORRELATE_VSCODE_DIALOG_SHOT)
      await docker.window.screenshot({ path: process.env.CORRELATE_VSCODE_DIALOG_SHOT });
    await docker.frame.getByRole("button", { name: "Never Use Docker Here" }).click();
    await expect.poll(() => docker.window.isClosed(), { timeout: 15_000 }).toBe(true);
    expect(await main.locator(".floating-shade").count()).toBe(0);
    // BUG-000122-sJpO9KMY: asked where the sidebar is, once.
    await sidebar.getByRole("textbox", { name: "New project name" }).waitFor();
    expect(await main.getByRole("textbox", { name: "New project name" }).count()).toBe(0);
    await sidebar.getByRole("textbox", { name: "New project name" }).press("Escape");
    expect(settings(home).docker.refused).toBe(true);
  }, 60_000);

  it("TEST-000416: a project made in the side bar opens in the editor tab, opened again if closed", async () => {
    await sidebar.getByRole("button", { name: "Create a new project" }).click();
    const name = sidebar.getByRole("textbox", { name: "New project name" });
    await name.fill("Shop");
    await name.press("Enter");
    const shop = row(sidebar as unknown as Page, "Shop");
    await shop.click();
    await shop.press("Enter");
    await main.getByRole("tab", { name: /Shop/ }).waitFor();
    await page
      .locator(".tabs-container .tab", { hasText: "correlate" })
      .locator(".tab-actions a")
      .first()
      .click();
    await expect.poll(() => main.isDetached()).toBe(true);
    // Preferences are the main page's: kept for it until it is there.
    await sidebar.getByRole("button", { name: "Preferences" }).click();
    main = await frameWith(page, "#main-content");
    prefs = await floatWith(app, page, "#dlg-preferences[open]");
    await main.getByRole("tab", { name: /Shop/, includeHidden: true }).waitFor();
  }, 60_000);

  it("TEST-000420, TEST-000425: every page follows VS Code's theme, with no Mode to choose; VS Code's own entries are left out", async () => {
    const dialog = prefs.frame;
    /** Choose VS Code's theme, as its own settings do. */
    const choose = (theme: string) => {
      const user = path.join(home, "code", "User");
      mkdirSync(user, { recursive: true });
      const text = JSON.stringify({ "workbench.colorTheme": theme });
      writeFileSync(path.join(user, "settings.json"), text);
    };
    /** Each page's: whether it says it is dark, and its background. */
    const pages = () =>
      Promise.all(
        [main, sidebar, dialog].map((frame) =>
          frame.evaluate(() => ({
            dark: matchMedia("(prefers-color-scheme: dark)").matches,
            page: getComputedStyle(document.documentElement).getPropertyValue("--page").trim(),
          })),
        ),
      );
    const all = (dark: boolean) => [dark, dark, dark];
    const wait = { timeout: 15_000 };
    choose("Visual Studio Dark");
    await expect.poll(async () => (await pages()).map((p) => p.dark), wait).toEqual(all(true));
    const night = (await pages()).map((p) => p.page);
    choose("Visual Studio Light");
    await expect.poll(async () => (await pages()).map((p) => p.dark), wait).toEqual(all(false));
    const day = (await pages()).map((p) => p.page);
    expect(new Set(night).size).toBe(1);
    expect(new Set(day).size).toBe(1);
    expect(day[0]).not.toBe(night[0]);
    choose("Default High Contrast");
    await expect.poll(async () => (await pages()).map((p) => p.dark), wait).toEqual(all(true));
    choose("Default High Contrast Light");
    await expect.poll(async () => (await pages()).map((p) => p.dark), wait).toEqual(all(false));
    await dialog.locator('#dlg-preferences [data-pane="pane-preferences"]').click();
    await dialog.locator("#theme-hl-color").waitFor();
    expect(await dialog.locator("#theme-mode-switch").count()).toBe(0);
    await dialog.locator("#dlg-theme-close").click();
    await expect.poll(() => prefs.window.isClosed(), { timeout: 15_000 }).toBe(true);
    expect(await main.locator("#menubar .menu-label").allTextContents()).toEqual(["File", "Help"]);
    expect(await main.locator('[data-action="quit"], [data-action="restart"]').count()).toBe(0);
    expect(await sidebar.locator("#ab-redock").isVisible()).toBe(false);
  }, 90_000);

  it("TEST-000423, TEST-000429, TEST-000447: a dialog's window is compact and on top; closing it is its Escape, and the dialog opens again when asked", async () => {
    await sidebar.getByRole("button", { name: "Preferences" }).click();
    const again = await floatWith(app, page, "#dlg-preferences[open]");
    // TEST-000429 (REQ-000136): a window of its own, compact and on top: no
    // tabs and no status bar, and it alone is always on top.
    await expect
      .poll(() => again.window.locator(".part.statusbar").isVisible(), { timeout: 15_000 })
      .toBe(false);
    expect(await again.window.locator(".tabs-and-actions-container .tab").count()).toBe(0);
    const onTop = await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().map((w) => w.isAlwaysOnTop()),
    );
    expect(onTop.filter(Boolean)).toHaveLength(1);
    // TEST-000431 (REQ-000138): the window is the dialog: its size, filled by
    // it, and nothing else open in it.
    const size = await (await app.browserWindow(again.window)).evaluate((w) => w.getBounds());
    expect(size).toMatchObject({ width: 760, height: 640 });
    const beside = await again.frame.locator("#dlg-preferences").evaluate((dialog) => {
      const box = dialog.getBoundingClientRect();
      return [box.x, box.y, innerWidth - box.width, innerHeight - box.height];
    });
    expect(beside).toEqual([0, 0, 0, 0]);
    expect(await page.locator(".tab", { hasText: "correlate-dialog" }).count()).toBe(0);
    expect(await page.evaluate(() => document.querySelector(".part.statusbar") !== null)).toBe(
      true,
    );
    await again.window.close();
    // VS Code takes its time to close a window under load.
    await expect.poll(() => main.locator(".floating-shade").count(), { timeout: 15_000 }).toBe(0);
    // Gone, so the next float found is the new one, not this one closing.
    await expect.poll(() => again.window.isClosed(), { timeout: 15_000 }).toBe(true);
    // Dismissed: asked again, it opens again.
    await sidebar.getByRole("button", { name: "Preferences" }).click();
    const third = await floatWith(app, page, "#dlg-preferences[open]");
    // TEST-000447 (REQ-000145): its question mark opens its guide in the editor
    // tab, above the shade; the dialog stays in its window.
    await third.frame.locator("#dlg-preferences .dlg-help").click();
    await main.locator("#help-view h1", { hasText: "Preferences" }).waitFor();
    if (process.env.CORRELATE_HELP_SHOTS)
      await page.screenshot({ path: path.join(process.env.CORRELATE_HELP_SHOTS, "vscode.png") });
    expect(await third.frame.locator("#dlg-preferences[open]").count()).toBe(1);
    await main.locator("#help-close").click();
    await main.locator("#help-view").waitFor({ state: "detached" });
    // The window can be gone before the key is let go, which `press` then
    // rejects for: that it closes is checked next.
    await third.frame
      .locator("#dlg-preferences")
      .press("Escape")
      .catch(() => {});
    await expect.poll(() => third.window.isClosed(), { timeout: 15_000 }).toBe(true);
  }, 60_000);

  it("BUG-000129: a dialog opens in its own window when that window does not get the focus", async () => {
    // As on a busy computer: VS Code's main window keeps the focus, the new
    // one never has it.
    await page.evaluate(() => {
      const open = window.open;
      const own = document as { hasFocus?: () => boolean };
      own.hasFocus = () => true;
      window.open = (...args) => {
        const made = open.apply(window, args) as (Window & typeof globalThis) | null;
        if (made) made.Document.prototype.hasFocus = () => false;
        return made;
      };
      window.dispatchEvent(new Event("focus"));
      Object.assign(window, {
        unfocused: () => {
          window.open = open;
          delete own.hasFocus;
        },
      });
    });
    try {
      await sidebar.getByRole("button", { name: "Preferences" }).click();
      const alone = await floatWith(app, page, "#dlg-preferences[open]");
      expect(await page.locator(".tab", { hasText: "Preferences" }).count()).toBe(0);
      // A click on the page that waits brings it forward, and leaves it there.
      await main.getByRole("button", { name: "Show the open dialog" }).click();
      await page.waitForTimeout(1_000);
      expect(alone.window.isClosed()).toBe(false);
      expect(await page.locator(".tab", { hasText: "Preferences" }).count()).toBe(0);
      await alone.window.close();
      await expect.poll(() => main.locator(".floating-shade").count(), { timeout: 15_000 }).toBe(0);
    } finally {
      await page.evaluate(() => (window as unknown as { unfocused(): void }).unfocused());
    }
  }, 60_000);

  it("TEST-000418, REQ-000137: the projects are the desktop app's store, everything else the extension's own", async () => {
    expect(existsSync(path.join(home, "desktop", "store.yaml"))).toBe(true);
    expect(existsSync(path.join(home, "data", "store.yaml"))).toBe(false);
    expect(existsSync(path.join(home, "data", "session.yaml"))).toBe(true);
    expect(existsSync(path.join(home, "data", "catalog.db"))).toBe(true);
    expect(existsSync(path.join(home, "desktop", "catalog.db"))).toBe(false);
    expect(settings(home).sidebar.dock).toBe("detached");
    expect(existsSync(path.join(home, ".correlate"))).toBe(false);
  });

  it("BUG-000123, BUG-000124: a side bar dialog's buttons are in reach in its window, and ⌘S or Ctrl+S in the side bar saves", async () => {
    await row(sidebar as unknown as Page, "Shop").focus();
    await page.keyboard.press("Delete");
    const asked = await floatWith(app, page, "#dlg-confirm-delete[open]");
    expect(await cutOff(asked.frame)).toEqual([]);
    // Clicked, not only seen: Cancel leaves the project.
    await asked.frame.getByRole("button", { name: "Cancel" }).click();
    await expect.poll(() => asked.window.isClosed(), { timeout: 15_000 }).toBe(true);
    await row(sidebar as unknown as Page, "Shop").focus();
    await page.keyboard.press("ControlOrMeta+s");
    await expect
      .poll(() => sidebar.evaluate(() => window.correlate?.status.history()))
      .toContainEqual(expect.objectContaining({ text: "Saved Shop." }));
  }, 60_000);

  it("TEST-000436, TEST-000437: the version is in the sidebar's title; About and Help open from the Command Palette", async () => {
    const { version } = JSON.parse(readFileSync(path.join(APP, "package.json"), "utf8"));
    await expect
      .poll(() => page.locator(".part.sidebar .title-label").textContent(), { timeout: 15_000 })
      .toContain(`Projects (${version})`);
    const run = async (command: string) => {
      await page.keyboard.press("F1");
      await page.locator(".quick-input-widget input").first().fill(`>correlate: ${command}`);
      await page.keyboard.press("Enter");
    };
    // The app's own About. A modal message is the system's: answered here as OK.
    await app.evaluate(({ dialog }) => {
      const asked: string[] = [];
      Object.assign(globalThis, { asked });
      dialog.showMessageBox = (async (...args: unknown[]) => {
        asked.push(JSON.stringify(args[args.length - 1]));
        return { response: 0, checkboxChecked: false };
      }) as never;
    });
    await run("About");
    await expect
      .poll(() => app.evaluate(() => (globalThis as { asked?: string[] }).asked?.join()), {
        timeout: 15_000,
      })
      .toContain(`Version ${version}`);
    await run("Help");
    const start = await frameWith(page, "h1#getting-started");
    await start.locator('a[href*="projects.md"]').first().click();
    await frameWith(page, "h1#projects-sumps-and-metrics");
  }, 90_000);

  it("TEST-000417: Restart stops the app and starts it again, its projects as they were", async () => {
    const log = () => readdirSync(path.join(home, "data", "logs")).length;
    const before = log();
    await page.keyboard.press("F1");
    await page.locator(".quick-input-widget input").first().fill(">correlate: Restart");
    await page.keyboard.press("Enter");
    // Each run has a log file of its own.
    await expect.poll(log, { timeout: 30_000 }).toBe(before + 1);
    sidebar = await frameWith(page, "#action-bar .pn-toolbar");
    await row(sidebar as unknown as Page, "Shop").waitFor();
  }, 60_000);

  it("TEST-000419: a second VS Code is told correlate is open, and has it once the first closes", async () => {
    const second = await start(home, "other");
    try {
      const other = await open(second);
      const told = await frameWith(other, "#start");
      expect(await told.locator("p").textContent()).toContain("open in another VS Code window");
      await quit(app, home);
      await told.locator("#start").click();
      const again = await frameWith(other, "#action-bar .pn-toolbar");
      await row(again as unknown as Page, "Shop").waitFor();
    } finally {
      await quit(second, home);
    }
  }, 200_000);
});

describe.skipIf(!CODE || headless)(
  "REQ-000137-sJpO9KMY: the projects the desktop app saved",
  () => {
    it("TEST-000430: shows them in VS Code, a Sump set up there needing Reconnect… and left active in the store", async () => {
      const home = mkdtempSync(path.join(tmpdir(), "cvs-shared-"));
      mkdirSync(path.join(home, "extensions"));
      // The desktop app's store, as it saves it.
      const desktop = new ProjectStore({ dir: path.join(home, "desktop") });
      desktop.open();
      const saved = desktop.create("Saved in Desktop");
      desktop.addSump(saved.id, {
        id: "cat-desktop",
        label: "ops@box",
        state: "active",
        remote: { target: "ops@box", sshPort: 22, sumpPort: 8765 },
        streams: [],
        events: [],
      });
      desktop.save(saved.id);
      // Open there, as the desktop app keeps it.
      desktop.setSession({ ...desktop.session(), panels: [saved.id], selected: saved.id });
      const app = await start(home);
      try {
        const page = await open(app);
        const docker = await floatWith(app, page, "#dlg-docker-question[open]");
        await docker.frame.getByRole("button", { name: "Never Use Docker Here" }).click();
        const sidebar = await frameWith(page, "#action-bar .pn-toolbar");
        // A first start's question for a project name, if any, is let go.
        const named = sidebar.getByRole("textbox", { name: "New project name" });
        if (
          await named.waitFor({ timeout: 5_000 }).then(
            () => true,
            () => false,
          )
        )
          await named.press("Escape");
        const project = row(sidebar as unknown as Page, "Saved in Desktop");
        await project.waitFor({ timeout: 30_000 });
        await project.click();
        const sump = sidebar.locator('[role="treeitem"][aria-label*="ops@box"]').first();
        await expect
          .poll(() => sump.getAttribute("aria-label"), { timeout: 30_000 })
          .toMatch(/set up in the other correlate app: Reconnect… to use it here/);
        const store = parseStore(readFileSync(path.join(home, "desktop", "store.yaml"), "utf8"));
        expect(store.projects[0]?.sumps[0]).toMatchObject({ id: "cat-desktop", state: "active" });
        expect(existsSync(path.join(home, "data", "store.yaml"))).toBe(false);
      } finally {
        await quit(app, home);
        rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
      }
    }, 200_000);

    it("TEST-000433, TEST-000434, TEST-000435: while the desktop app has them, a Sump set up there says what is wrong and can be reconnected or removed here", async () => {
      const home = mkdtempSync(path.join(tmpdir(), "cvs-held-"));
      mkdirSync(path.join(home, "extensions"));
      const file = path.join(home, "desktop", "store.yaml");
      const desktop = new ProjectStore({ dir: path.join(home, "desktop") });
      desktop.open();
      const saved = desktop.create("Saved in Desktop");
      // As an older desktop app left it: no address.
      desktop.addSump(saved.id, {
        id: "cat-desktop",
        label: "ops@box",
        state: "active",
        streams: [],
        events: [],
      });
      desktop.save(saved.id);
      desktop.setSession({ ...desktop.session(), panels: [saved.id], selected: saved.id });
      // This test's process stands in for the desktop app, still open.
      writeFileSync(
        path.join(home, "desktop", "store.lock"),
        `${JSON.stringify({ pid: process.pid, started: new Date().toISOString() })}\n`,
      );
      const before = readFileSync(file, "utf8");
      const app = await start(home);
      try {
        const page = await open(app);
        const docker = await floatWith(app, page, "#dlg-docker-question[open]");
        await docker.frame.getByRole("button", { name: "Never Use Docker Here" }).click();
        const sidebar = await frameWith(page, "#action-bar .pn-toolbar");
        const sump = sidebar.locator('[data-id^="s:"][data-id$=":cat-desktop"] > .pn-row');
        await sump.waitFor({ timeout: 30_000 });
        await sump.locator(".pn-mark").hover();
        const tip = sidebar.getByRole("tooltip");
        expect(await tip.textContent()).toMatch(/^Set up in the other correlate app: Reconnect…/);
        // Whole inside the narrow side bar.
        const box = await tip.evaluate((el) => {
          const r = el.getBoundingClientRect();
          return r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight;
        });
        expect(box).toBe(true);
        if (process.env.CORRELATE_VSCODE_TIP_SHOT)
          await page.screenshot({ path: process.env.CORRELATE_VSCODE_TIP_SHOT });

        await sump.click({ button: "right" });
        const entry = (name: string) => sidebar.getByRole("menuitem", { name });
        await entry("Reconnect…").click();
        const asked = await floatWith(app, page, "#dlg-reconnect-sump[open]");
        expect(await asked.frame.getByLabel("SSH target").inputValue()).toBe("ops@box");
        expect(await asked.frame.getByLabel("Sump port").inputValue()).toBe("8765");
        expect(await cutOff(asked.frame)).toEqual([]);
        const left = await spare(asked.frame);
        expect(left.below).toBeLessThan(30);
        expect(left.room).toBeGreaterThanOrEqual(0);
        expect(left.room).toBeLessThan(30);
        await asked.frame.getByRole("button", { name: "Cancel" }).click();
        await expect.poll(() => asked.window.isClosed(), { timeout: 15_000 }).toBe(true);

        await sump.click({ button: "right" });
        await entry("Remove Log Sump…").click();
        const sure = await floatWith(app, page, "#dlg-confirm-delete[open]");
        await sure.frame.getByRole("button", { name: "Hide ops@box" }).click();
        await expect.poll(() => sump.count(), { timeout: 15_000 }).toBe(0);
        await sidebar.locator('[data-id$="/sumps"] > .pn-row').click({ button: "right" });
        await entry("Show Removed Log Sumps").click();
        await sump.waitFor();
        expect(readFileSync(file, "utf8")).toBe(before);
      } finally {
        await quit(app, home);
        rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
      }
    }, 200_000);

    it("TEST-000458, TEST-000460: exports an encrypted project file, and imports the desktop app's", async () => {
      const home = mkdtempSync(path.join(tmpdir(), "cvs-sealed-"));
      mkdirSync(path.join(home, "extensions"));
      // VS Code's own file dialogs, that a test can type in, and not the system's.
      mkdirSync(path.join(home, "code", "User"), { recursive: true });
      writeFileSync(
        path.join(home, "code", "User", "settings.json"),
        JSON.stringify({ "files.simpleDialog.enable": true }),
      );
      const desktop = new ProjectStore({ dir: path.join(home, "desktop") });
      desktop.open();
      const saved = desktop.create("Saved in Desktop");
      desktop.save(saved.id);
      desktop.setSession({ ...desktop.session(), panels: [saved.id], selected: saved.id });
      // A file from someone else's correlate, with one Sump and its key.
      const incoming = path.join(home, "Theirs.correlate-project");
      const theirs = newProjectKey();
      const other = new ProjectStore({ dir: path.join(home, "other") });
      other.open();
      const their = other.create("Theirs");
      other.addSump(their.id, {
        id: "cat-theirs",
        label: "ops@box",
        state: "active",
        streams: [],
        events: [],
      });
      await writeSealed(incoming, theirs, {
        yaml: archiveYaml(
          planExport(other, their.id),
          () => ({ target: "ops@box", sshPort: 22, sumpPort: 8765 }),
          new Date(),
        ),
        sumps: [
          {
            sshKey: generateKeyPairSync("ed25519").privateKey.export({
              type: "pkcs8",
              format: "pem",
            }) as string,
          },
        ],
        files: [],
        appVersion: "1",
        at: new Date(),
      });
      const app = await start(home);
      try {
        const page = await open(app);
        const docker = await floatWith(app, page, "#dlg-docker-question[open]");
        await docker.frame.getByRole("button", { name: "Never Use Docker Here" }).click();
        const sidebar = await frameWith(page, "#action-bar .pn-toolbar");
        await row(sidebar as unknown as Page, "Saved in Desktop").waitFor({ timeout: 30_000 });
        // A first start's question for a project name, if any, is let go.
        const named = sidebar.getByRole("textbox", { name: "New project name" });
        if (
          await named.waitFor({ timeout: 5_000 }).then(
            () => true,
            () => false,
          )
        )
          await named.press("Escape");
        await row(sidebar as unknown as Page, "Saved in Desktop").click();
        /** Answer VS Code's file dialog, in whichever of its windows it opened. */
        const choose = async (file: string) => {
          const inputs = () =>
            app.windows().map((w) => w.locator(".quick-input-widget input[type='text']").first());
          let input: Locator | undefined;
          await expect
            .poll(
              async () => {
                for (const i of inputs())
                  if (await i.isVisible().catch(() => false)) {
                    input = i;
                    return true;
                  }
                return false;
              },
              { timeout: 30_000 },
            )
            .toBe(true);
          if (!input) throw new Error("no file dialog");
          await input.fill(file);
          await input.press("Enter");
        };

        const exporting = sidebar.getByRole("button", { name: /^Export the selected project/ });
        await expect.poll(() => exporting.getAttribute("aria-disabled")).not.toBe("true");
        await exporting.click();
        const asked = await floatWith(app, page, "#dlg-export-project[open]");
        expect(await cutOff(asked.frame)).toEqual([]);
        expect((await spare(asked.frame)).room).toBeGreaterThanOrEqual(0);
        await asked.frame.locator("#ep-export").click();
        const mine = path.join(home, "Mine.correlate-project");
        await choose(mine);
        const shown = await floatWith(app, page, "#ep-key");
        const key = await shown.frame.locator("#ep-key").inputValue();
        const read = await readSealed(mine, parseProjectKey(key));
        expect(read.definition.name).toBe("Saved in Desktop");
        await shown.frame.locator("#ep-done").click();
        await expect.poll(() => shown.window.isClosed(), { timeout: 15_000 }).toBe(true);

        await sidebar.getByRole("button", { name: /^Import a project/ }).click();
        await choose(incoming);
        const locked = await floatWith(app, page, "#dlg-import-key[open]");
        await locked.frame.locator("#ik-key").fill(formatProjectKey(newProjectKey()));
        await locked.frame.locator("#ik-open").click();
        await expect
          .poll(() => locked.frame.locator("#ik-error").textContent(), { timeout: 15_000 })
          .toBe("That key does not open this file.");
        await locked.frame.locator("#ik-key").fill(formatProjectKey(theirs));
        await locked.frame.locator("#ik-open").click();
        const connect = await floatWith(app, page, "#dlg-connect-imported[open]");
        expect(await connect.frame.locator("dialog[open]").textContent()).toContain("ops@box:22");
        await connect.frame.getByRole("button", { name: "Not Now" }).click();
        await row(sidebar as unknown as Page, "Theirs").waitFor({ timeout: 15_000 });
      } finally {
        await quit(app, home);
        rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
      }
    }, 200_000);
  },
);
