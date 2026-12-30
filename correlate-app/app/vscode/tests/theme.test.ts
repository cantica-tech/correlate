/**
 * TEST-000425-sJpO9KMY (FR-000424-sJpO9KMY): the pages are dark or light as
 * VS Code's theme is, from the classes VS Code gives a webview's `<body>`.
 */
import { describe, expect, it } from "vitest";
import { isDark } from "../src/theme.js";

/** `isDark` of a body with these classes. */
const dark = (...names: string[]) => isDark({ contains: (name) => names.includes(name) });

describe("TEST-000425-sJpO9KMY: VS Code's theme in the pages", () => {
  it("is dark or light as VS Code says, high contrast included", () => {
    expect(dark("vscode-dark")).toBe(true);
    expect(dark("vscode-light")).toBe(false);
    expect(dark("vscode-high-contrast")).toBe(true);
    // VS Code gives a light high contrast theme both classes.
    expect(dark("vscode-high-contrast-light", "vscode-high-contrast")).toBe(false);
  });

  it("does not guess where VS Code does not say", () => {
    expect(dark("other")).toBeUndefined();
  });
});
