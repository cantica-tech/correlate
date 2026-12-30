// @vitest-environment jsdom
/**
 * TEST-000425-sJpO9KMY (FR-000424-sJpO9KMY): Preferences offer the app's Mode
 * in the app, and not in VS Code, whose theme the pages follow.
 */
import type { ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { PreferencesDialog } from "../PreferencesDialog.js";

afterEach(() => {
  window.correlateHost = undefined;
});

/** Preferences as drawn, closed: every pane is in it. */
const drawn = () =>
  renderToStaticMarkup(
    <PreferencesDialog
      {...({
        open: false,
        theme: "system",
        statusBar: true,
        onTheme() {},
        onStatusBar() {},
        onClose() {},
      } as unknown as ComponentProps<typeof PreferencesDialog>)}
    />,
  );

describe("TEST-000425-sJpO9KMY: the Mode choice", () => {
  it("is in the app's Preferences, not in VS Code's", () => {
    expect(drawn()).toContain("theme-mode-switch");
    window.correlateHost = { view: "dialog" };
    const inVsCode = drawn();
    expect(inVsCode).not.toContain("theme-mode-switch");
    expect(inVsCode).toContain("theme-hl-color");
  });
});
