/**
 * A floating dialog's window is as tall as the dialog (TEST-000431-sJpO9KMY):
 * each dialog is opened as in VS Code, in a window of the size its page asks
 * for, less VS Code's title bar. `CORRELATE_FLOATING_SHOTS` names a folder to
 * keep a picture of each in.
 */
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import { _electron, type ElectronApplication, type Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TITLE_BAR } from "../../renderer/src/floating/fit.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const shots = process.env.CORRELATE_FLOATING_SHOTS;

/** A dialog's window, as it opens. */
interface Opened {
  width: number;
  height: number;
  /** The height the dialog's content needs, VS Code's title bar included. */
  needs: number;
  /** From its last buttons to the window's edge. */
  below: number;
}

/**
 * The dialogs whose windows do not fit what they hold here, and by how much at
 * most: they have steps or panes, or load what can be long, and open with room
 * for it.
 */
const ROOM: Record<string, number> = {
  "export-metrics": 15,
  promote: 15,
  templates: 15,
  "new-sump": 15,
  "new-stream": 70,
  "edit-stream": 70,
  events: 110,
  setup: 270,
  snapshot: 350,
  preferences: 640,
};

let app: ElectronApplication;
let page: Page;
const address = (name: string, more = "") =>
  `${pathToFileURL(path.join(here, "page/ours-floating.html")).href}?f=${name}${more}`;

/** Open dialog `name` in a window of the size it asks for. */
async function opened(name: string): Promise<Opened> {
  // The screen is as big as the page here: room for any dialog.
  await page.setViewportSize({ width: 1600, height: 1200 });
  await page.goto(address(name));
  const size = (await (await page.waitForFunction("window.asked")).jsonValue()) as {
    width: number;
    height: number;
  };
  await page.setViewportSize({ width: size.width, height: size.height - TITLE_BAR });
  await page.goto(address(name, "&view=dialog"));
  await page.waitForSelector("dialog[open]");
  // What it asks for is answered at once: drawn by then.
  await page.waitForTimeout(100);
  if (shots) await page.screenshot({ path: path.join(shots, `${name}.png`) });
  const below = Number(
    await page.evaluate(`(() => {
      const actions = [...document.querySelectorAll("dialog[open] .dlg-actions")];
      const last = actions.filter((e) => e.offsetHeight).at(-1);
      return innerHeight - last.getBoundingClientRect().bottom;
    })()`),
  );
  await page.setViewportSize({ width: size.width, height: 100 });
  const needs = await page.evaluate("document.querySelector('dialog[open]').scrollHeight");
  return { ...size, needs: TITLE_BAR + Number(needs), below };
}

describe("REQ-000138-sJpO9KMY: a dialog's window is as tall as the dialog", () => {
  let names: string[];
  beforeAll(async () => {
    if (shots) mkdirSync(shots, { recursive: true });
    await build({
      entryPoints: [path.join(here, "page/ours-floating.tsx")],
      outdir: path.join(here, "dist"),
      bundle: true,
      format: "iife",
      jsx: "automatic",
      jsxImportSource: "react",
      logLevel: "silent",
      define: { "process.env.NODE_ENV": '"production"' },
    });
    const env = { ...process.env } as Record<string, string>;
    delete env.ELECTRON_RUN_AS_NODE;
    app = await _electron.launch({
      executablePath: createRequire(import.meta.url)("electron") as string,
      args: [path.join(here, "harness/main.cjs")],
      env,
    });
    page = await app.firstWindow();
    await page.goto(address(""));
    names = JSON.parse(await page.title());
  }, 60_000);
  afterAll(async () => {
    await app?.close();
  });

  it("TEST-000431: no window is taller than its dialog, nor leaves space below its buttons", async () => {
    const wrong: string[] = [];
    for (const name of names) {
      const at = await opened(name);
      const spare = at.height - at.needs;
      if (spare < 0 || spare > (ROOM[name] ?? 2) || at.below > 30)
        wrong.push(`${name}: ${JSON.stringify(at)}`);
    }
    expect(names).toContain("docker");
    expect(wrong).toEqual([]);
  }, 60_000);

  it("TEST-000431: what appears in a window that just fits is scrolled to, above the buttons", async () => {
    const { width, height } = await opened("reconnect");
    await page.setViewportSize({ width, height: height - TITLE_BAR });
    /** Whether `selector` is in sight, above the buttons. */
    const inSight = (selector: string) =>
      page.evaluate(
        ([s]) => {
          const at = (q: string) => document.querySelector(q)?.getBoundingClientRect();
          const [it, actions] = [at(s as string), at("dialog .dlg-actions")];
          return Boolean(it && actions && it.top >= 0 && it.bottom <= actions.top + 1);
        },
        [selector],
      );
    await page.getByLabel("A key file").check();
    await expect.poll(() => inSight("fieldset .ctl")).toBe(true);
    await page.getByLabel("SSH target").fill("nobody");
    await page.getByRole("button", { name: "Reconnect" }).click();
    await expect.poll(() => inSight("dialog .error")).toBe(true);
  }, 30_000);
});
