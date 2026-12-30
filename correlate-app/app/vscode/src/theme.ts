/**
 * VS Code's theme, as a webview's page is told it (REQ-000135-sJpO9KMY):
 * VS Code names its kind in the page's `<body>` classes, and changes them
 * when the user changes the theme.
 */

/**
 * Whether VS Code's theme is dark, from the `<body>`'s classes; undefined
 * where they do not say. A light high contrast theme has the class of high
 * contrast too, for older extensions, so it is looked for first.
 */
export function isDark(classes: { contains(name: string): boolean }): boolean | undefined {
  if (classes.contains("vscode-light") || classes.contains("vscode-high-contrast-light"))
    return false;
  if (classes.contains("vscode-dark") || classes.contains("vscode-high-contrast")) return true;
  return undefined;
}
