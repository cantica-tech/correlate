/**
 * The scenarios in VS Code: the correlate extension, installed from its
 * .vsix into a VS Code of its own (a throwaway profile, extensions folder and
 * data folder), driven as `app.mjs` drives the desktop app.
 *
 * In VS Code the app's pages are webviews: the side bar's view, the editor
 * panel, and each dialog in a floating window of its own (REQ-000134). The
 * scenarios were written for one window, so `VsWindow` stands in for it:
 * its locators find their element in whichever of those frames has it, and
 * act there; the keyboard goes to the window of the last element used, or
 * to the floating window of an open dialog.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";

/** VS Code's executable, and its command line tool. */
export const CODE = "/Applications/Visual Studio Code.app/Contents/MacOS/Code";
const CODE_CLI = "/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code";

/** How long a locator waits for its element by default, in ms (Playwright's own default). */
const WAIT_MS = 30_000;
/** How often the frames are looked at again while waiting, in ms. */
const POLL_MS = 200;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Install the extension from `vsix` into `extensions` (a folder of the
 * suite's own), once per suite run; the extension's id.
 */
export function installVsix(vsix, extensions, userData) {
  mkdirSync(extensions, { recursive: true });
  execFileSync(
    CODE_CLI,
    [
      "--extensions-dir",
      extensions,
      "--user-data-dir",
      userData,
      "--install-extension",
      vsix,
      "--force",
    ],
    { stdio: "ignore", env: withoutVsCodeVars(process.env) },
  );
}

/** `env` without the variables of a VS Code this suite may itself run in. */
export function withoutVsCodeVars(env) {
  const out = { ...env };
  for (const name of Object.keys(out))
    if (name.startsWith("VSCODE_") || name === "ELECTRON_RUN_AS_NODE") delete out[name];
  return out;
}

/** The arguments that start VS Code on `home` (profile) with `extensions`. */
export function codeArgs(userData, extensions) {
  return [
    `--user-data-dir=${userData}`,
    `--extensions-dir=${extensions}`,
    // The environment the suite gives is the one the app sees: VS Code
    // must not add the login shell's (PATH with Docker on it, say).
    "--force-disable-user-env",
    // Secrets in memory: the user's keychain is never asked.
    "--use-inmemory-secretstorage",
    "--disable-workspace-trust",
    "--disable-updates",
    "--skip-welcome",
    "--skip-release-notes",
    "--new-window",
  ];
}

/** Whether VS Code and its command line tool are here. */
export function haveCode() {
  return existsSync(CODE) && existsSync(CODE_CLI);
}

/**
 * Stands in for the desktop app's window: `locator`, `getByRole`,
 * `keyboard`, `evaluate`, `waitForFunction`, `waitForSelector` and
 * `screenshot`, over every frame of the app's pages in VS Code.
 */
export class VsWindow {
  /** `app`: VS Code (Playwright's ElectronApplication); `workbench`: its first window. */
  constructor(app, workbench) {
    this.app = app;
    this.workbench = workbench;
    /** The window of the element last acted on. */
    this.lastPage = workbench;
    this.keyboard = { press: (key) => this.press(key) };
  }

  /** The frames of the app's pages, the floating windows' first. */
  frames() {
    const windows = this.app.windows();
    const ordered = [...windows.filter((w) => w !== this.workbench), this.workbench];
    const out = [];
    for (const w of ordered) {
      if (w.isClosed()) continue;
      for (const f of w.frames()) if (f !== w.mainFrame() && !f.isDetached()) out.push(f);
    }
    return out;
  }

  locator(selector, options) {
    return new VsLocator(this, [["locator", [selector, options]]]);
  }

  getByRole(role, options) {
    return new VsLocator(this, [["getByRole", [role, options]]]);
  }

  getByText(text, options) {
    return new VsLocator(this, [["getByText", [text, options]]]);
  }

  /**
   * Press `key` where the user would: in the floating window of an open
   * dialog if there is one, else in the window last acted on.
   */
  async press(key) {
    for (const f of this.frames()) {
      if (f.page() === this.workbench) continue;
      const open = await f
        .locator("dialog[open]")
        .count()
        .catch(() => 0);
      if (open) return f.page().keyboard.press(key);
    }
    return this.lastPage.keyboard.press(key);
  }

  /**
   * `fn(arg)` in the main window's page that has the app's bridge, the
   * editor panel's first (its active Sump is the one the bridge's calls
   * default to, as the desktop app's main window), else the side bar's.
   */
  async evaluate(fn, arg) {
    const deadline = Date.now() + WAIT_MS;
    for (;;) {
      const ours = [];
      for (const f of this.frames()) {
        if (f.page() !== this.workbench) continue;
        const has = await f
          .evaluate(() => (typeof window.correlate === "object" ? (document.querySelector("#main-content") ? 2 : 1) : 0))
          .catch(() => 0);
        if (has) ours.push({ f, has });
      }
      ours.sort((a, b) => b.has - a.has);
      if (ours.length) return ours[0].f.evaluate(fn, arg);
      if (Date.now() > deadline) throw new Error("no page of the app has its bridge");
      await sleep(POLL_MS);
    }
  }

  /** Wait until `fn(arg)` is truthy in one of the frames; that value. */
  async waitForFunction(fn, arg, options = {}) {
    const deadline = Date.now() + (options.timeout ?? WAIT_MS);
    for (;;) {
      for (const f of this.frames()) {
        const got = await f.evaluate(fn, arg).catch(() => undefined);
        if (got) return got;
      }
      if (Date.now() > deadline) throw new Error(`waitForFunction: not within ${options.timeout ?? WAIT_MS} ms`);
      await sleep(POLL_MS);
    }
  }

  waitForSelector(selector, options = {}) {
    return this.locator(selector).waitFor({ state: "visible", ...options });
  }

  /** The main window, and every floating window beside it (`<path>-float-N.png`). */
  async screenshot(options = {}) {
    await this.workbench.screenshot(options);
    if (!options.path) return;
    let n = 0;
    for (const w of this.app.windows()) {
      if (w === this.workbench || w.isClosed()) continue;
      n++;
      await w.screenshot({ ...options, path: options.path.replace(/\.png$/, `-float-${n}.png`) }).catch(() => {});
    }
  }
}

/**
 * A locator over every frame of the app's pages: the chain of calls is
 * replayed in each frame; an action waits for a frame that has the element
 * and acts there.
 */
class VsLocator {
  constructor(win, chain) {
    this.win = win;
    this.chain = chain;
  }

  /** This chain, then `method(...args)`. */
  then_(method, args) {
    return new VsLocator(this.win, [...this.chain, [method, args]]);
  }

  locator(selector, options) {
    return this.then_("locator", [selector, options]);
  }
  getByRole(role, options) {
    return this.then_("getByRole", [role, options]);
  }
  getByText(text, options) {
    return this.then_("getByText", [text, options]);
  }
  filter(options) {
    return this.then_("filter", [options]);
  }
  first() {
    return this.then_("first", []);
  }
  last() {
    return this.then_("last", []);
  }
  nth(i) {
    return this.then_("nth", [i]);
  }

  /** This locator in frame `f`. */
  in(f) {
    let l = f;
    for (const [method, args] of this.chain) l = l[method](...args);
    return l;
  }

  /** The frames' locators that match now, with their frames. */
  async matches() {
    const out = [];
    for (const f of this.win.frames()) {
      const l = this.in(f);
      const n = await l.count().catch(() => 0);
      if (n) out.push({ f, l, n });
    }
    return out;
  }

  /** The first frame's locator that matches, waiting up to `timeout` ms for one. */
  async found(timeout = WAIT_MS) {
    const deadline = Date.now() + timeout;
    for (;;) {
      const [m] = await this.matches();
      if (m) {
        this.win.lastPage = m.f.page();
        return { l: m.l, left: Math.max(1_000, deadline - Date.now()) };
      }
      if (Date.now() > deadline) throw new Error(`no page of the app has ${this.describe()} (${timeout} ms)`);
      await sleep(POLL_MS);
    }
  }

  /** The chain, for errors. */
  describe() {
    return this.chain.map(([m, a]) => `${m}(${a.map((x) => JSON.stringify(x) ?? "").join(", ")})`).join(".");
  }

  /** An action on the element: found, then done there with the time left. */
  async act(method, args, options = {}) {
    const { l, left } = await this.found(options.timeout ?? WAIT_MS);
    return l[method](...args, { ...options, timeout: left });
  }

  click(options = {}) {
    return this.act("click", [], options);
  }
  fill(value, options = {}) {
    return this.act("fill", [value], options);
  }
  /**
   * Check the box or radio. A dialog's page in a floating window can draw
   * the change a moment after the click, which Playwright takes for none:
   * then it is enough that the box is checked once it has.
   */
  async check(options = {}) {
    try {
      return await this.act("check", [], options);
    } catch (error) {
      if (!/did not change its state/.test(String(error?.message))) throw error;
      const deadline = Date.now() + 5_000;
      while (Date.now() < deadline) {
        const { l } = await this.found(2_000);
        if (await l.isChecked().catch(() => false)) return;
        await sleep(POLL_MS);
      }
      throw error;
    }
  }
  uncheck(options = {}) {
    return this.act("uncheck", [], options);
  }
  focus(options = {}) {
    return this.act("focus", [], options);
  }
  press(key, options = {}) {
    return this.act("press", [key], options);
  }
  selectOption(values, options = {}) {
    return this.act("selectOption", [values], options);
  }
  inputValue(options = {}) {
    return this.act("inputValue", [], options);
  }
  textContent(options = {}) {
    return this.act("textContent", [], options);
  }
  isDisabled(options = {}) {
    return this.act("isDisabled", [], options);
  }
  getAttribute(name, options = {}) {
    return this.act("getAttribute", [name], options);
  }
  screenshot(options = {}) {
    return this.act("screenshot", [], options);
  }

  async evaluate(fn, arg, options = {}) {
    const { l, left } = await this.found(options.timeout ?? WAIT_MS);
    return l.evaluate(fn, arg, { timeout: left });
  }

  /** Every match's frame: `fn` over the first frame that has some, else over none. */
  async evaluateAll(fn, arg) {
    const [m] = await this.matches();
    if (m) return m.l.evaluateAll(fn, arg);
    return fn([], arg);
  }

  async allTextContents() {
    const [m] = await this.matches();
    return m ? m.l.allTextContents() : [];
  }

  /** How many elements match, over every frame. */
  async count() {
    return (await this.matches()).reduce((sum, m) => sum + m.n, 0);
  }

  /** Whether the element is visible in one of the frames (no waiting, as Playwright's). */
  async isVisible() {
    for (const m of await this.matches()) if (await m.l.first().isVisible().catch(() => false)) return true;
    return false;
  }

  /** Wait for `state` (visible, attached, hidden, detached) over every frame. */
  async waitFor({ state = "visible", timeout = WAIT_MS } = {}) {
    const deadline = Date.now() + timeout;
    for (;;) {
      const ms = await this.matches();
      let visible = false;
      for (const m of ms)
        if (await m.l.first().isVisible().catch(() => false)) {
          visible = true;
          this.win.lastPage = m.f.page();
          break;
        }
      const done =
        state === "visible"
          ? visible
          : state === "attached"
            ? ms.length > 0
            : state === "hidden"
              ? !visible
              : ms.length === 0;
      if (done) return;
      if (Date.now() > deadline) throw new Error(`${this.describe()} not ${state} within ${timeout} ms`);
      await sleep(POLL_MS);
    }
  }
}
