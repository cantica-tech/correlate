/**
 * Visual parity of the component primitives with cttc
 * (br-STYLE-000001-sJpO9KMY, REQ-000020-sJpO9KMY Requirement 2), as decided
 * in FEAT-000021-sJpO9KMY: Electron renders each fixture from cttc's own
 * markup under cttc's own `style.css` (`page/cttc.html`) and from our
 * components under our CSS (`page/ours.tsx`), in light and dark, and the two
 * pictures are compared pixel by pixel.
 *
 * macOS only: fonts and anti-aliasing differ between systems, and cttc's
 * references are macOS captures. On a failure the three pictures are written
 * to `out/`.
 */

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import type { ElectronApplication, Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { clock } from "../../renderer/src/logs/api.js";
import { departuresCss, TOKEN_DEPARTURES } from "../../renderer/src/theme/departures.js";
import { launch } from "../e2e/launch.js";
import { COMPONENT_LIMIT, compare, type Mask, readPng, writePng } from "./compare.js";
import {
  cttcAbandonDialog,
  cttcBackToLive,
  cttcChartBlock,
  cttcEventFormDialog,
  cttcEventListDialog,
  cttcExportMetricsDialog,
  cttcHostBlock,
  cttcNav,
  cttcNavScript,
  cttcPreferencesDialog,
  cttcRecoveryDialog,
  cttcSnapshotDialog,
  cttcSwatchScript,
  cttcTransport,
} from "./cttcCharts.js";
import { CTTC_DIALOGS } from "./cttcDialogs.js";
import { cttcLivePrefs } from "./cttcLive.js";
import { cttcLanesHead, cttcPanels, cttcRowsScript } from "./cttcLogs.js";
import { cttcMenuBar } from "./cttcMenuBar.js";
import { cttcNewSumpDialog } from "./cttcNewSump.js";
import { cttcSidebar, cttcWidthScript } from "./cttcSidebar.js";
import { cttcPillMenu, cttcStatusBar } from "./cttcStatusBar.js";
import { cttcRemoveDialog, cttcStreamsDialog } from "./cttcStreams.js";
import { ARTIFACT_FIXTURE } from "./eventsFixture.js";
import { LOG_ROWS } from "./logsData.js";
import { DIALOG_CASES } from "./page/dialogs-cases.js";
import { SIDEBAR_CASES } from "./page/sidebar-cases.js";
import { ARRIVING, HISTORY, STATUSBAR_CASES } from "./page/statusbar-data.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.join(here, "out");

/** The fixtures of both pages. */
const FIXTURES = [
  "button-default",
  "button-primary",
  "button-danger",
  "button-disabled",
  "button-fetch",
  "seg-control",
  "switch",
  "panel",
] as const;

/**
 * Intended differences from cttc, each with its reason: a fixture listed
 * here is masked or allowed more. The design tokens that depart from cttc's
 * (`TOKEN_DEPARTURES`, renderer/src/theme/departures.ts: the light `--muted`
 * and `--accent`, darkened for WCAG AA contrast, RM-000094-sJpO9KMY) are not
 * listed here: cttc's pages load them after cttc's own stylesheet
 * (`dist/cttc-departures.css`, written by `buildOurs`), so every fixture
 * compares cttc's rules drawn in the app's colors, strictly.
 */
const STEPS_REASON =
  "the list of steps (.pn-steps) is new to correlate-app: cttc never said what a delete or an uninstall does step by step; drawn from page/dialogs.css on cttc's side as from shell.css on ours, so the rest is held to cttc strictly";
const INTENDED: Partial<Record<string, { masks?: Mask[]; limit?: number; reason: string }>> = {
  "dialog-confirm-delete": {
    reason: `${STEPS_REASON}; a sub-Sump's choice (.pn-child-choice, FR-000340-sJpO9KMY) is new too, a fieldset of two radios`,
  },
  "dialog-delete-steps": { reason: STEPS_REASON },
  "dialog-export-missing": { reason: `${STEPS_REASON}; here the missing files` },
  "dialog-delete-entry": { reason: STEPS_REASON },
  "dialog-uninstall": { reason: STEPS_REASON },
  "dialog-use-sump": { reason: STEPS_REASON },
  "dialog-move-to": {
    reason:
      "Move to… (REQ-000073-sJpO9KMY) is new to correlate-app: its list box (.pn-choices) fills the dialog's width in the dialog's own type; drawn from page/dialogs.css on cttc's side as from shell.css on ours",
  },
  "newsump-dialog": {
    reason:
      "cttc's one long form is asked in steps (REQ-000148-sJpO9KMY): the list of steps, the choices' second lines and More Options are new; drawn from addsource.css on both sides, so the boxes, fields and actions are held to cttc strictly",
  },
  "live-prefs-window": {
    reason:
      "cttc's Time window help points to its toolbar's Frequency field, which the app does not have; ours says the charts are read every 5 s (REQ-000031-sJpO9KMY); the rest of the fieldset is held to cttc by live-prefs-tracking's strict check of the same markup",
    limit: 0.02,
  },
};

const THEMES = ["light", "dark"] as const;

let app: ElectronApplication | undefined;
let page: Page;

/**
 * Bundle our side of the parity checks into `dist/`, and write there the
 * token departures cttc's pages load after cttc's stylesheet.
 */
async function buildOurs(): Promise<void> {
  mkdirSync(path.join(here, "dist"), { recursive: true });
  writeFileSync(path.join(here, "dist", "cttc-departures.css"), departuresCss(TOKEN_DEPARTURES));
  await build({
    entryPoints: [
      path.join(here, "page/ours.tsx"),
      path.join(here, "page/ours-sidebar.tsx"),
      path.join(here, "page/ours-projects.tsx"),
      path.join(here, "page/ours-statusbar.tsx"),
      path.join(here, "page/ours-menubar.tsx"),
      path.join(here, "page/ours-streams.tsx"),
      path.join(here, "page/ours-remove.tsx"),
      path.join(here, "page/ours-newsump.tsx"),
      path.join(here, "page/ours-charts.tsx"),
      path.join(here, "page/ours-logs.tsx"),
      path.join(here, "page/ours-dialogs.tsx"),
    ],
    outdir: path.join(here, "dist"),
    bundle: true,
    format: "iife",
    jsx: "automatic",
    jsxImportSource: "react",
    logLevel: "silent",
    define: { "process.env.NODE_ENV": '"production"' },
  });
}

async function show(side: "cttc" | "ours", theme: (typeof THEMES)[number]): Promise<void> {
  // Playwright fixes the page's color scheme itself, so it is set here, not
  // through Electron's nativeTheme.
  await page.emulateMedia({ colorScheme: theme });
  await page.goto(pathToFileURL(path.join(here, `page/${side}.html`)).href);
  await page.waitForSelector('[data-fixture="panel"]');
  await page.evaluate("document.fonts.ready.then(() => true)");
  const dark = await page.evaluate('matchMedia("(prefers-color-scheme: dark)").matches');
  expect(dark).toBe(theme === "dark");
}

/** How a picture is taken. */
const STILL = { animations: "disabled", caret: "hide" } as const;

/**
 * What is ours alone in a dialog's title, left out of the pictures so the
 * dialog is otherwise held to cttc strictly, its size too: the question mark
 * (REQ-000145-sJpO9KMY), hidden in its place, and the icon left of the title,
 * which takes no place here, as it would move the title it stands before.
 */
const OURS_ALONE =
  ".dlg-help { visibility: hidden !important; } .dlg-icon { display: none !important; }";

/**
 * A picture of an element, or of the whole page, without what is ours alone.
 * The rule is an adopted stylesheet: the pages' Content-Security-Policy
 * refuses the `<style>` of Playwright's own `style` option, silently.
 */
async function shoot(selector?: string): Promise<Buffer> {
  await page.evaluate(
    `(() => { const s = new CSSStyleSheet(); s.replaceSync(${JSON.stringify(OURS_ALONE)}); document.adoptedStyleSheets = [s]; })()`,
  );
  const picture = await (selector ? page.locator(selector) : page).screenshot({ ...STILL });
  await page.evaluate("document.adoptedStyleSheets = []");
  return picture;
}

async function openDialog(side: "cttc" | "ours"): Promise<void> {
  if (side === "cttc") {
    await page.evaluate('document.getElementById("dlg-fixture").showModal()');
  } else {
    await page.evaluate("window.parity.openDialog()");
  }
  await page.waitForSelector("#dlg-fixture[open]");
}

/** Every picture of one side, by name. */
async function capture(side: "cttc" | "ours"): Promise<Map<string, Buffer>> {
  const pictures = new Map<string, Buffer>();
  for (const theme of THEMES) {
    await show(side, theme);
    for (const name of FIXTURES) {
      pictures.set(`${name}-${theme}`, await shoot(`[data-fixture="${name}"]`));
    }
    await openDialog(side);
    pictures.set(`dialog-${theme}`, await shoot("#dlg-fixture"));
    pictures.set(`dialog-page-${theme}`, await shoot());
  }
  return pictures;
}

/**
 * The sidebar in each of its cases (REQ-000021-sJpO9KMY Requirement 5): on
 * cttc's page, cttc's markup for the case written into the stage; on ours,
 * our sidebar for it.
 */
async function captureSidebar(side: "cttc" | "ours", pictures: Map<string, Buffer>): Promise<void> {
  for (const theme of THEMES) {
    await page.emulateMedia({ colorScheme: theme });
    for (const [name, { layout, detached }] of Object.entries(SIDEBAR_CASES)) {
      if (side === "cttc") {
        await page.goto(pathToFileURL(path.join(here, "page/cttc-sidebar.html")).href);
        const aside = cttcSidebar(layout, detached);
        const html = detached
          ? aside
          : `<div id="app-body" data-dock="${layout.dock}">${aside}<div id="action-bar-splitter"></div><div id="main-content"></div></div>`;
        await page.evaluate(
          `(() => { const s = document.getElementById("stage"); s.className = ${JSON.stringify(detached ? "detached" : "")}; s.innerHTML = ${JSON.stringify(html)}; ${cttcWidthScript(layout, detached)} })()`,
        );
      } else {
        const url = pathToFileURL(path.join(here, "page/ours-sidebar.html"));
        url.searchParams.set("case", name);
        await page.goto(url.href);
      }
      await page.waitForSelector("#action-bar");
      await page.evaluate("document.fonts.ready.then(() => true)");
      pictures.set(`sidebar-${name}-${theme}`, await shoot("#stage"));
    }
  }
}

/**
 * The status bar with each thing open (REQ-000022-sJpO9KMY Requirement 5):
 * on cttc's page, cttc's markup for it written into the stage; on ours, our
 * bar, opened by clicking as a user would. The context menu is compared on
 * its own, wherever it opens.
 */
async function captureStatusBar(
  side: "cttc" | "ours",
  pictures: Map<string, Buffer>,
): Promise<void> {
  for (const theme of THEMES) {
    await page.emulateMedia({ colorScheme: theme });
    for (const name of STATUSBAR_CASES) {
      const url = pathToFileURL(path.join(here, `page/${side}-statusbar.html`)).href;
      await page.goto(name === "analysis" || name === "recording" ? `${url}?${name}` : url);
      if (side === "cttc") {
        const times: Record<string, string> = {};
        for (const n of [...HISTORY, ARRIVING]) {
          times[n.at] = String(
            await page.evaluate(`new Date(${JSON.stringify(n.at)}).toLocaleTimeString()`),
          );
        }
        await page.evaluate(
          `document.getElementById("stage").innerHTML = ${JSON.stringify(cttcStatusBar(name, times))}`,
        );
        if (name === "menu") {
          await page.evaluate(
            `(() => { document.body.insertAdjacentHTML("beforeend", ${JSON.stringify(cttcPillMenu())}); document.querySelector("#ctxmenu button:not(:disabled)").focus(); })()`,
          );
        }
      } else {
        await page.waitForSelector("#server-status");
        await page.waitForFunction(
          () =>
            (
              globalThis as unknown as {
                document: { getElementById(id: string): { textContent: string } | null };
              }
            ).document.getElementById("app-status-bar-text")?.textContent !== "",
        );
        if (name === "switcher") {
          await page.click("#server-status-btn");
          await page.waitForSelector(".gateway-item");
        } else if (name === "menu") {
          await page.click("#server-status-btn", { button: "right" });
          await page.waitForSelector("#ctxmenu");
        } else if (name === "status") {
          await page.click("#server-status-btn", { button: "right" });
          await page.click('#ctxmenu button:has-text("Current Status")');
          await page.waitForSelector("#connection-info-popup");
        } else if (name === "history") {
          await page.click("#status-bar-history-btn");
          await page.waitForSelector(".status-bar-history-row");
        }
        // Away from anything it would light up on hover.
        await page.mouse.move(1, 1);
      }
      await page.evaluate("document.fonts.ready.then(() => true)");
      pictures.set(
        `statusbar-${name}-${theme}`,
        await shoot(name === "menu" ? "#ctxmenu" : "#stage"),
      );
    }
  }
}

/** The menu bar's cases: closed, then each menu open. */
const MENUBAR_CASES = ["closed", "file", "edit", "view", "window", "help"] as const;

/**
 * The menu bar, closed and with each menu open (REQ-000023-sJpO9KMY
 * Requirement 5): on cttc's page, cttc's markup with that menu `.open`; on
 * ours, our bar, the menu opened by clicking its label. Shortcuts as on
 * macOS, where this runs.
 */
async function captureMenuBar(side: "cttc" | "ours", pictures: Map<string, Buffer>): Promise<void> {
  for (const theme of THEMES) {
    await page.emulateMedia({ colorScheme: theme });
    for (const name of MENUBAR_CASES) {
      await page.goto(pathToFileURL(path.join(here, `page/${side}-menubar.html`)).href);
      if (side === "cttc") {
        const open = name === "closed" ? null : name;
        // Nothing there answers a pointer: the Mac's own, resting where the
        // window opens, lit up the menu entry under it.
        await page.evaluate(
          `{ const stage = document.getElementById("stage"); stage.style.pointerEvents = "none"; stage.innerHTML = ${JSON.stringify(cttcMenuBar(open, true))}; }`,
        );
      } else {
        await page.waitForSelector("#menubar");
        if (name !== "closed") {
          await page.click(`[data-menu="${name}"] .menu-label`);
          await page.waitForSelector(`[data-menu="${name}"].open`);
        }
        // Away from the bar, so no label is lit up by hover.
        await page.mouse.move(590, 310);
      }
      await page.evaluate("document.fonts.ready.then(() => true)");
      pictures.set(`menubar-${name}-${theme}`, await shoot("#stage"));
    }
  }
}

/**
 * The picker, opened as Edit after its fetch (REQ-000025-sJpO9KMY
 * Requirement 5): on cttc's page, cttc's `#dlg-set` written in and opened;
 * on ours, our dialog on a bridge answering with fixed data.
 */
async function captureStreams(side: "cttc" | "ours", pictures: Map<string, Buffer>): Promise<void> {
  for (const theme of THEMES) {
    await page.emulateMedia({ colorScheme: theme });
    await page.goto(pathToFileURL(path.join(here, `page/${side}-streams.html`)).href);
    if (side === "cttc") {
      await page.evaluate(
        `(() => { document.body.insertAdjacentHTML("beforeend", ${JSON.stringify(cttcStreamsDialog())}); document.getElementById("dlg-set").showModal(); })()`,
      );
    }
    await page.waitForSelector("#dlg-set[open] #docker-targets label.unavailable");
    // No field or button lit up by focus or hover: the same on both pages.
    await page.evaluate("document.activeElement?.blur()");
    await page.mouse.move(1, 1);
    await page.evaluate("document.fonts.ready.then(() => true)");
    pictures.set(`streams-dialog-${theme}`, await shoot("#dlg-set"));
  }
}

/** The Remove dialog, open, nothing picked (REQ-000027-sJpO9KMY Requirement 5). */
async function captureRemove(side: "cttc" | "ours", pictures: Map<string, Buffer>): Promise<void> {
  for (const theme of THEMES) {
    await page.emulateMedia({ colorScheme: theme });
    await page.goto(pathToFileURL(path.join(here, `page/${side}-remove.html`)).href);
    if (side === "cttc") {
      await page.evaluate(
        `(() => { document.body.insertAdjacentHTML("beforeend", ${JSON.stringify(cttcRemoveDialog())}); document.getElementById("dlg-remove-daemon").showModal(); })()`,
      );
    }
    await page.waitForSelector('#dlg-remove-daemon[open] option[value="ssh:ops@lab:22"]', {
      state: "attached",
    });
    await page.evaluate("document.activeElement?.blur()");
    await page.mouse.move(1, 1);
    await page.evaluate("document.fonts.ready.then(() => true)");
    pictures.set(`remove-dialog-${theme}`, await shoot("#dlg-remove-daemon"));
  }
}

/** The Add Log Sump dialog, open, nothing filled in (REQ-000058-sJpO9KMY). */
async function captureNewSump(side: "cttc" | "ours", pictures: Map<string, Buffer>): Promise<void> {
  for (const theme of THEMES) {
    await page.emulateMedia({ colorScheme: theme });
    await page.goto(pathToFileURL(path.join(here, `page/${side}-newsump.html`)).href);
    if (side === "cttc") {
      await page.evaluate(
        `(() => { document.body.insertAdjacentHTML("beforeend", ${JSON.stringify(cttcNewSumpDialog())}); document.getElementById("dlg-gateway-setup").showModal(); })()`,
      );
    }
    // Ours offers this computer once Docker answered.
    await page.waitForFunction(
      `document.querySelector('#dlg-gateway-setup[open] [name="gw-where"][value="local"]')?.disabled === false`,
    );
    await page.evaluate("document.activeElement?.blur()");
    await page.mouse.move(1, 1);
    await page.evaluate("document.fonts.ready.then(() => true)");
    pictures.set(`newsump-dialog-${theme}`, await shoot("#dlg-gateway-setup"));
  }
}

/**
 * The charts' head and legend (REQ-000028-sJpO9KMY Requirement 4): on cttc's
 * page, cttc's chart block with its swatches colored by script; on ours, our
 * ChartBlock on fixed data. The strips' drawing is the ported
 * `drawChartStrip`, tested on its own, so it is not compared here.
 */
async function captureCharts(side: "cttc" | "ours", pictures: Map<string, Buffer>): Promise<void> {
  for (const theme of THEMES) {
    await page.emulateMedia({ colorScheme: theme });
    await page.goto(pathToFileURL(path.join(here, `page/${side}-charts.html`)).href);
    if (side === "cttc") {
      await page.evaluate(
        `(() => { document.getElementById("stage").innerHTML = ${JSON.stringify(cttcChartBlock())}; ${cttcSwatchScript()} })()`,
      );
    }
    await page.waitForSelector("#legend .legend-item:nth-child(2)");
    await page.mouse.move(1, 1);
    await page.evaluate("document.fonts.ready.then(() => true)");
    pictures.set(`charts-head-${theme}`, await shoot("#chart-head"));
    pictures.set(`charts-legend-${theme}`, await shoot("#legend"));
    // The navigator, live and paused (REQ-000031-sJpO9KMY).
    for (const paused of [false, true]) {
      const url = pathToFileURL(path.join(here, `page/${side}-charts.html`)).href;
      await page.goto(paused ? `${url}?paused` : url);
      if (side === "cttc") {
        await page.evaluate(
          `(() => { document.getElementById("stage").innerHTML = ${JSON.stringify(cttcChartBlock())}; document.getElementById("charts").insertAdjacentHTML("afterend", ${JSON.stringify(cttcNav(!paused))}); document.getElementById("chart-block").insertAdjacentHTML("beforeend", ${JSON.stringify(cttcHostBlock(true, false))}); ${cttcSwatchScript()} ${cttcNavScript(!paused)} })()`,
        );
      }
      await page.waitForSelector(`.tl-now-label[data-live="${!paused}"]`);
      await page.waitForTimeout(100);
      await page.mouse.move(1, 1);
      await page.evaluate("document.fonts.ready.then(() => true)");
      // Our page's stream collects, so its host block is there too, as on cttc's.
      pictures.set(`charts-nav${paused ? "-paused" : ""}-${theme}`, await shoot("#chart-nav"));
    }
    // The host block: open, folded, loading (REQ-000032-sJpO9KMY).
    for (const [name, open, loading] of [
      ["host-head", true, false],
      ["host-head-folded", false, false],
      ["host-loading", true, true],
    ] as const) {
      const flag = !open ? "?host-folded" : loading ? "?host-loading" : "";
      await page.goto(`${pathToFileURL(path.join(here, `page/${side}-charts.html`)).href}${flag}`);
      if (side === "cttc") {
        await page.evaluate(
          `(() => { document.getElementById("stage").innerHTML = ${JSON.stringify(cttcChartBlock())}; document.getElementById("chart-block").insertAdjacentHTML("beforeend", ${JSON.stringify(cttcHostBlock(open, loading))}); })()`,
        );
      }
      await page.waitForSelector("#host-head");
      if (loading) await page.waitForSelector("#host-loading:not([hidden])");
      else if (open) await page.waitForSelector("#host-charts:not([hidden])");
      await page.mouse.move(1, 1);
      await page.evaluate("document.fonts.ready.then(() => true)");
      pictures.set(`${name}-${theme}`, await shoot("#host-head"));
      if (loading) {
        await page.evaluate(
          'document.querySelectorAll(".hourglass").forEach((el) => { el.style.animation = "none"; })',
        );
        pictures.set(`host-loading-line-${theme}`, await shoot("#host-loading"));
      }
    }
    // The recording transport, idle, recording and paused (REQ-000037-sJpO9KMY).
    for (const status of ["idle", "recording", "paused"] as const) {
      await page.goto(
        `${pathToFileURL(path.join(here, `page/${side}-charts.html`)).href}?rec=${status}`,
      );
      if (side === "cttc") {
        await page.evaluate(
          `(() => { document.getElementById("stage").innerHTML = ${JSON.stringify(cttcChartBlock())}; document.getElementById("chart-head").insertAdjacentHTML("beforeend", ${JSON.stringify(cttcTransport(status))}); })()`,
        );
      }
      await page.waitForSelector("#recording-transport");
      await page.mouse.move(1, 1);
      await page.evaluate("document.fonts.ready.then(() => true)");
      pictures.set(`recording-transport-${status}-${theme}`, await shoot("#recording-transport"));
    }
    // The "Recording interrupted" dialog (REQ-000038-sJpO9KMY).
    await page.goto(`${pathToFileURL(path.join(here, `page/${side}-charts.html`)).href}?recovery`);
    if (side === "cttc") {
      await page.evaluate(
        `(() => { document.body.insertAdjacentHTML("beforeend", ${JSON.stringify(cttcRecoveryDialog())}); document.getElementById("dlg-recording-resume-choice").showModal(); })()`,
      );
    }
    await page.waitForSelector("#dlg-recording-resume-choice[open]");
    await page.evaluate("document.activeElement?.blur()");
    await page.mouse.move(1, 1);
    await page.evaluate("document.fonts.ready.then(() => true)");
    pictures.set(`recording-recovery-${theme}`, await shoot("#dlg-recording-resume-choice"));
    // The "Abandon the recording?" dialog (REQ-000039-sJpO9KMY).
    await page.goto(`${pathToFileURL(path.join(here, `page/${side}-charts.html`)).href}?abandon`);
    if (side === "cttc") {
      await page.evaluate(
        `(() => { document.body.insertAdjacentHTML("beforeend", ${JSON.stringify(cttcAbandonDialog())}); document.getElementById("dlg-abandon-recording").showModal(); })()`,
      );
    }
    await page.waitForSelector("#dlg-abandon-recording[open]");
    await page.evaluate("document.activeElement?.blur()");
    await page.mouse.move(1, 1);
    await page.evaluate("document.fonts.ready.then(() => true)");
    pictures.set(`recording-abandon-${theme}`, await shoot("#dlg-abandon-recording"));
    // The Preferences dialog, Settings then Appearance (REQ-000050-sJpO9KMY).
    await page.goto(
      `${pathToFileURL(path.join(here, `page/${side}-charts.html`)).href}?preferences`,
    );
    if (side === "cttc") {
      await page.evaluate(
        `(() => { document.body.insertAdjacentHTML("beforeend", ${JSON.stringify(cttcPreferencesDialog())}); document.getElementById("dlg-preferences").showModal(); })()`,
      );
    }
    await page.waitForSelector("#dlg-preferences[open]");
    await page.waitForFunction(
      'document.getElementById("log-collect-status")?.textContent.startsWith("Folder")',
    );
    await page.evaluate("document.activeElement?.blur()");
    await page.mouse.move(1, 1);
    await page.evaluate("document.fonts.ready.then(() => true)");
    pictures.set(`preferences-settings-${theme}`, await shoot("#dlg-preferences"));
    // Appearance: on cttc's side as its selectPreferencesPane does.
    if (side === "cttc") {
      await page.evaluate(
        `(() => { document.getElementById("pane-settings").hidden = true; document.getElementById("pane-preferences").hidden = false; for (const b of document.querySelectorAll(".mac-settings-item")) b.toggleAttribute("data-active", b.dataset.pane === "pane-preferences"); document.querySelector('[data-pane="pane-preferences"]').dataset.active = "true"; })()`,
      );
    } else {
      await page.click('[data-pane="pane-preferences"]');
    }
    await page.evaluate("document.activeElement?.blur()");
    await page.mouse.move(1, 1);
    pictures.set(`preferences-appearance-${theme}`, await shoot("#dlg-preferences"));
    // The events' event-form dialog (REQ-000046-sJpO9KMY).
    await page.goto(
      `${pathToFileURL(path.join(here, `page/${side}-charts.html`)).href}?event-form`,
    );
    if (side === "cttc") {
      await page.evaluate(
        `(() => { document.body.insertAdjacentHTML("beforeend", ${JSON.stringify(cttcEventFormDialog())}); document.getElementById("dlg-event-form").showModal(); })()`,
      );
    }
    await page.waitForSelector("#dlg-event-form[open]");
    await page.waitForSelector('#event-systems input[value="web"]');
    await page.evaluate("document.activeElement?.blur()");
    await page.mouse.move(1, 1);
    await page.evaluate("document.fonts.ready.then(() => true)");
    pictures.set(`event-form-${theme}`, await shoot("#dlg-event-form"));
    // The events' event-list dialog (REQ-000046-sJpO9KMY).
    await page.goto(
      `${pathToFileURL(path.join(here, `page/${side}-charts.html`)).href}?event-list`,
    );
    if (side === "cttc") {
      await page.evaluate(
        `(() => { document.body.insertAdjacentHTML("beforeend", ${JSON.stringify(cttcEventListDialog(clock(ARTIFACT_FIXTURE.created_at)))}); document.getElementById("dlg-event-list").showModal(); })()`,
      );
    }
    await page.waitForSelector("#dlg-event-list[open]");
    await page.waitForSelector(".event-artifact");
    await page.evaluate("document.activeElement?.blur()");
    await page.mouse.move(1, 1);
    await page.evaluate("document.fonts.ready.then(() => true)");
    pictures.set(`event-list-${theme}`, await shoot("#dlg-event-list"));
    // The Export metrics dialog, step 1 then step 2 (REQ-000042-sJpO9KMY).
    await page.goto(
      `${pathToFileURL(path.join(here, `page/${side}-charts.html`)).href}?export-metrics`,
    );
    if (side === "cttc") {
      await page.evaluate(
        `(() => { document.body.insertAdjacentHTML("beforeend", ${JSON.stringify(cttcExportMetricsDialog())}); document.getElementById("dlg-export-metrics").showModal(); })()`,
      );
    }
    await page.waitForSelector("#dlg-export-metrics[open]");
    await page.evaluate("document.activeElement?.blur()");
    await page.mouse.move(1, 1);
    await page.evaluate("document.fonts.ready.then(() => true)");
    pictures.set(`export-metrics-step1-${theme}`, await shoot("#dlg-export-metrics"));
    // Step 2: Next…, on cttc's side as its handler does.
    if (side === "cttc") {
      await page.evaluate(
        `(() => { document.getElementById("export-metrics-step1").hidden = true; document.getElementById("export-metrics-step2").hidden = false; })()`,
      );
    } else {
      await page.click("#dlg-export-metrics-next");
    }
    await page.evaluate("document.activeElement?.blur()");
    await page.mouse.move(1, 1);
    pictures.set(`export-metrics-step2-${theme}`, await shoot("#dlg-export-metrics"));
    // The snapshot dialog, filled (REQ-000041-sJpO9KMY).
    await page.goto(`${pathToFileURL(path.join(here, `page/${side}-charts.html`)).href}?snapshot`);
    if (side === "cttc") {
      await page.evaluate(
        `(() => { document.body.insertAdjacentHTML("beforeend", ${JSON.stringify(cttcSnapshotDialog())}); document.getElementById("dlg-snapshot").showModal(); })()`,
      );
    }
    await page.waitForSelector("#dlg-snapshot[open]");
    await page.waitForFunction(
      'document.getElementById("snapshot-meta")?.textContent.startsWith("t = ")',
    );
    await page.evaluate("document.activeElement?.blur()");
    await page.mouse.move(1, 1);
    await page.evaluate("document.fonts.ready.then(() => true)");
    pictures.set(`export-snapshot-${theme}`, await shoot("#dlg-snapshot"));
    // The analysis view's head: "Back to live tracking" (REQ-000033-sJpO9KMY).
    await page.goto(`${pathToFileURL(path.join(here, `page/${side}-charts.html`)).href}?file`);
    if (side === "cttc") {
      await page.evaluate(
        `(() => { document.getElementById("stage").innerHTML = ${JSON.stringify(cttcChartBlock())}; document.getElementById("chart-head").insertAdjacentHTML("beforeend", ${JSON.stringify(cttcBackToLive())}); })()`,
      );
    }
    await page.waitForSelector("#btn-back-to-live");
    await page.mouse.move(1, 1);
    await page.evaluate("document.fonts.ready.then(() => true)");
    pictures.set(`charts-head-analysis-${theme}`, await shoot("#chart-head"));
    // The live settings' fieldsets (REQ-000031-sJpO9KMY).
    const prefsUrl = pathToFileURL(path.join(here, `page/${side}-charts.html`)).href;
    await page.goto(`${prefsUrl}?prefs`);
    if (side === "cttc") {
      await page.evaluate(
        `(() => { const stage = document.getElementById("stage"); stage.className = "prefs-stage"; stage.innerHTML = ${JSON.stringify(cttcLivePrefs())}; })()`,
      );
    }
    await page.waitForSelector(".prefs-stage fieldset:nth-of-type(2)");
    await page.mouse.move(1, 1);
    await page.evaluate("document.fonts.ready.then(() => true)");
    pictures.set(`live-prefs-window-${theme}`, await shoot(".prefs-stage fieldset:nth-of-type(1)"));
    pictures.set(
      `live-prefs-tracking-${theme}`,
      await shoot(".prefs-stage fieldset:nth-of-type(2)"),
    );
  }
}

/**
 * A log panel with rows, and the lanes' head (REQ-000029-sJpO9KMY Requirement
 * 5): on cttc's page, cttc's markup with its rows placed by script; on ours,
 * our Panels on the same rows and our folded Lanes.
 */
async function captureLogs(side: "cttc" | "ours", pictures: Map<string, Buffer>): Promise<void> {
  for (const theme of THEMES) {
    await page.emulateMedia({ colorScheme: theme });
    await page.goto(pathToFileURL(path.join(here, `page/${side}-logs.html`)).href);
    if (side === "cttc") {
      await page.evaluate(
        `(() => { document.getElementById("stage").innerHTML = '<div id="lanes-stage">' + ${JSON.stringify(cttcLanesHead())} + '</div>' + ${JSON.stringify(cttcPanels())}; ${cttcRowsScript()} })()`,
      );
    }
    await page.waitForFunction(
      (n) =>
        (
          globalThis as unknown as {
            document: { querySelectorAll(s: string): { length: number } };
          }
        ).document.querySelectorAll(".panel .log-row").length === n,
      LOG_ROWS.length,
    );
    await page.mouse.move(1, 1);
    await page.evaluate("document.fonts.ready.then(() => true)");
    pictures.set(`logs-panel-${theme}`, await shoot(".panel"));
    pictures.set(`logs-lanes-head-${theme}`, await shoot("#lanes-head"));
  }
}

/**
 * The dialogs new to correlate-app (TEST-000367-sJpO9KMY, br-STYLE-000001-sJpO9KMY): on cttc's
 * page, the dialog's words in cttc's markup (`cttcDialogs.ts`); on ours, our
 * dialog on fixed data (`page/ours-dialogs.tsx`). Each alone, opened, with
 * nothing focused.
 */
async function captureDialogs(side: "cttc" | "ours", pictures: Map<string, Buffer>): Promise<void> {
  for (const theme of THEMES) {
    await page.emulateMedia({ colorScheme: theme });
    for (const [name, c] of Object.entries(DIALOG_CASES)) {
      const url = pathToFileURL(path.join(here, `page/${side}-dialogs.html`));
      if (side === "ours") url.searchParams.set("d", name);
      await page.goto(url.href);
      if (side === "cttc") {
        await page.evaluate(
          `(() => { document.body.insertAdjacentHTML("beforeend", ${JSON.stringify(CTTC_DIALOGS[name])}); document.getElementById(${JSON.stringify(c.id)}).showModal(); })()`,
        );
      }
      await page.waitForSelector(`#${c.id}[open] ${c.ready}`, { state: "attached" });
      await page.evaluate("document.activeElement?.blur()");
      await page.mouse.move(1, 1);
      await page.evaluate("document.fonts.ready.then(() => true)");
      pictures.set(`dialog-${name}-${theme}`, await shoot(`#${c.id}`));
    }
  }
}

let cttc: Map<string, Buffer>;
let ours: Map<string, Buffer>;

describe.skipIf(process.platform !== "darwin")(
  "br-STYLE-000001-sJpO9KMY: visual parity with cttc",
  () => {
    beforeAll(async () => {
      rmSync(out, { recursive: true, force: true });
      await buildOurs();
      const env = { ...process.env } as Record<string, string>;
      delete env.ELECTRON_RUN_AS_NODE;
      app = await launch({
        executablePath: createRequire(import.meta.url)("electron") as string,
        args: [path.join(here, "harness/main.cjs")],
        env,
      });
      page = await app.firstWindow();
      cttc = await capture("cttc");
      ours = await capture("ours");
      await captureSidebar("cttc", cttc);
      await captureSidebar("ours", ours);
      await captureStatusBar("cttc", cttc);
      await captureStatusBar("ours", ours);
      await captureMenuBar("cttc", cttc);
      await captureMenuBar("ours", ours);
      await captureStreams("cttc", cttc);
      await captureStreams("ours", ours);
      await captureRemove("cttc", cttc);
      await captureRemove("ours", ours);
      await captureNewSump("cttc", cttc);
      await captureNewSump("ours", ours);
      await captureCharts("cttc", cttc);
      await captureCharts("ours", ours);
      await captureLogs("cttc", cttc);
      await captureLogs("ours", ours);
      await captureDialogs("cttc", cttc);
      await captureDialogs("ours", ours);
    }, 240_000);

    afterAll(async () => {
      await app?.close();
    });

    const names = [
      ...FIXTURES,
      "dialog",
      "dialog-page",
      ...Object.keys(SIDEBAR_CASES).map((c) => `sidebar-${c}`),
      ...STATUSBAR_CASES.map((c) => `statusbar-${c}`),
      ...MENUBAR_CASES.map((c) => `menubar-${c}`),
      "streams-dialog",
      "remove-dialog",
      "newsump-dialog",
      "charts-head",
      "charts-legend",
      "charts-nav",
      "charts-nav-paused",
      "charts-head-analysis",
      "recording-transport-idle",
      "recording-transport-recording",
      "recording-transport-paused",
      "recording-recovery",
      "recording-abandon",
      "preferences-settings",
      "preferences-appearance",
      "event-form",
      "event-list",
      "export-snapshot",
      "export-metrics-step1",
      "export-metrics-step2",
      "host-head",
      "host-head-folded",
      "host-loading-line",
      "live-prefs-window",
      "live-prefs-tracking",
      "logs-panel",
      "logs-lanes-head",
      ...Object.keys(DIALOG_CASES).map((d) => `dialog-${d}`),
    ].flatMap((n) => THEMES.map((t) => `${n}-${t}`));

    it.each(names)("%s looks as in cttc", (name) => {
      const expected = cttc.get(name);
      const actual = ours.get(name);
      if (!expected || !actual) throw new Error(`no picture of ${name}`);
      const intended = INTENDED[name.replace(/-(light|dark)$/, "")];
      const result = compare(
        readPng(expected),
        readPng(actual),
        intended?.limit ?? COMPONENT_LIMIT,
        intended?.masks,
      );
      if (!result.ok) {
        mkdirSync(out, { recursive: true });
        writeFileSync(path.join(out, `${name}-cttc.png`), expected);
        writeFileSync(path.join(out, `${name}-ours.png`), actual);
        if (result.diff) writeFileSync(path.join(out, `${name}-diff.png`), writePng(result.diff));
      }
      expect(result.ok, `${name}: ${result.reason}; pictures in tests/parity/out/`).toBe(true);
    });
  },
);

describe.skipIf(process.platform !== "darwin")(
  "br-STYLE-000001-sJpO9KMY: the dialog's behavior",
  () => {
    it("closes on Escape and tells its owner; a click on the backdrop does nothing", async () => {
      const env = { ...process.env } as Record<string, string>;
      delete env.ELECTRON_RUN_AS_NODE;
      const electron = await launch({
        executablePath: createRequire(import.meta.url)("electron") as string,
        args: [path.join(here, "harness/main.cjs")],
        env,
      });
      try {
        const p = await electron.firstWindow();
        await p.goto(pathToFileURL(path.join(here, "page/ours.html")).href);
        await p.waitForSelector('[data-fixture="panel"]');
        await p.evaluate("window.parity.openDialog()");
        await p.waitForSelector("#dlg-fixture[open]");
        // Focus moved inside, onto the first button.
        expect(await p.evaluate("document.activeElement?.textContent")).toBe("Close");
        await p.mouse.click(5, 5);
        expect(await p.evaluate('document.getElementById("dlg-fixture").open')).toBe(true);
        await p.keyboard.press("Escape");
        await p.waitForSelector("#dlg-fixture:not([open])", { state: "attached" });
        // The close event comes after the dialog closes.
        await p.waitForFunction(
          () => (globalThis as unknown as { parity: { closes: number } }).parity.closes === 1,
          undefined,
          { timeout: 5_000 },
        );
        expect(await p.evaluate("window.parity.closes")).toBe(1);
        // It opens again after a close.
        await p.evaluate("window.parity.openDialog()");
        await p.waitForSelector("#dlg-fixture[open]");
      } finally {
        await electron.close();
      }
    }, 60_000);
  },
);

/**
 * The redesign's own pictures (correlate-sidebar Phase 6, REQ-000083-sJpO9KMY;
 * design section 12): the panels and trees, the toolbar, the tab strip and
 * the view with no tab have no cttc counterpart, so each is compared with a
 * reference image of its own in `reference/`, recorded on macOS. A missing
 * one is recorded and fails until reviewed and committed; after an intended
 * change, `UPDATE_REFERENCES=1` records them again.
 */
const reference = path.join(here, "reference");
const OWN_CASES = ["tabs", "empty"] as const;
/**
 * Why each of the redesign's pictures differs from cttc, recorded here as
 * br-STYLE-000001-sJpO9KMY asks: its CSS is an `ours:` block of `shell.css`,
 * and the light theme's two token departures are `departures.ts`'s.
 */
const OWN_DIFFERENCES: Record<(typeof OWN_CASES)[number], string> = {
  tabs: "the project panels, their trees and toolbar, and the tab strip are new to correlate-app (correlate-sidebar, FEAT-000062-sJpO9KMY): cttc has no projects and one view, so they have no cttc counterpart; their CSS keeps cttc's tokens, type and spacing",
  empty:
    "the view with no tab open is new to correlate-app (correlate-sidebar Phase 5, REQ-000077-sJpO9KMY): cttc always shows its one view",
};
/** The share of pixels a reference may differ by across Macs (see the test). */
const OWN_LIMIT = 0.03;

describe.skipIf(process.platform !== "darwin")(
  "br-STYLE-000001-sJpO9KMY: the redesign's own reference images",
  () => {
    const shots = new Map<string, Buffer>();
    let own: ElectronApplication | undefined;
    beforeAll(async () => {
      await buildOurs();
      const env = { ...process.env } as Record<string, string>;
      delete env.ELECTRON_RUN_AS_NODE;
      own = await launch({
        executablePath: createRequire(import.meta.url)("electron") as string,
        // At 1x, so a Retina Mac and CI's runners draw the same pixels.
        args: ["--force-device-scale-factor=1", path.join(here, "harness/main.cjs")],
        env,
      });
      const p = await own.firstWindow();
      for (const theme of THEMES) {
        await p.emulateMedia({ colorScheme: theme });
        for (const name of OWN_CASES) {
          const url = pathToFileURL(path.join(here, "page/ours-projects.html"));
          url.searchParams.set("case", name);
          await p.goto(url.href);
          await p.waitForSelector(".pn-panel");
          await p.evaluate("document.fonts.ready.then(() => true)");
          // The pointer over an empty part of the view, so no row shows a hover.
          await p.mouse.move(600, 400);
          shots.set(
            `projects-${name}-${theme}`,
            await p.locator("#stage").screenshot({ animations: "disabled", caret: "hide" }),
          );
        }
      }
    }, 120_000);
    afterAll(async () => {
      await own?.close();
    });

    it.each(OWN_CASES.flatMap((c) => THEMES.map((t) => `projects-${c}-${t}`)))(
      "%s looks as recorded",
      (name) => {
        const actual = shots.get(name);
        if (!actual) throw new Error(`no picture of ${name}`);
        const file = path.join(reference, `${name}.png`);
        const update = process.env.UPDATE_REFERENCES === "1";
        if (update || !existsSync(file)) {
          mkdirSync(reference, { recursive: true });
          writeFileSync(file, actual);
          if (!update)
            throw new Error(`${name}: no reference yet; recorded in ${file}, to review and commit`);
          return;
        }
        // Recorded on one Mac, compared on others (CI's): their font
        // rendering differs by about 1 % of the pixels, so 3 % is allowed. A
        // moved panel or a lost row changes far more; finer changes are left
        // to the review of a recording.
        const result = compare(readPng(readFileSync(file)), readPng(actual), OWN_LIMIT);
        if (!result.ok) {
          mkdirSync(out, { recursive: true });
          writeFileSync(path.join(out, `${name}-reference.png`), readFileSync(file));
          writeFileSync(path.join(out, `${name}-ours.png`), actual);
          if (result.diff) writeFileSync(path.join(out, `${name}-diff.png`), writePng(result.diff));
        }
        const why =
          OWN_DIFFERENCES[
            name.replace(/^projects-|-(light|dark)$/g, "") as (typeof OWN_CASES)[number]
          ];
        expect(why, `${name}: no recorded reason for differing from cttc`).toBeTruthy();
        expect(
          result.ok,
          `${name} (differs from cttc: ${why}): ${result.reason}; pictures in tests/parity/out/`,
        ).toBe(true);
      },
    );
  },
);
