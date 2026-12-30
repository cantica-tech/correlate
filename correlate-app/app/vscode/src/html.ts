/**
 * The webviews' pages (REQ-000133-sJpO9KMY): the app's own, the counterpart
 * of `renderer/index.html`, and a plain one with a message and a button for
 * when the app is not running here.
 */
import { randomBytes } from "node:crypto";
import type { PageView, ThemeMode } from "./protocol.js";

/** Text made safe in an element or a quoted attribute. */
export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

/** What the app's page needs. */
export interface PageOptions {
  view: PageView;
  theme: ThemeMode;
  /** The app's styles (`bundle.css`), written in the page so that its theme can be chosen. */
  css: string;
  /** The page's scripts, in order, as addresses the webview can load. */
  scripts: string[];
  /** The webview's own source, for its Content Security Policy. */
  cspSource: string;
  /** The first number of the page's calls: a floating dialog's own, so that their replies find it. */
  calls?: number;
}

/**
 * The app's page. As in the app, it can load its own files and connect to
 * nothing (br-CONN-000008-sJpO9KMY).
 */
export function appPage({ view, theme, css, scripts, cspSource, calls = 0 }: PageOptions): string {
  const nonce = randomBytes(16).toString("base64");
  const csp = [
    "default-src 'none'",
    `script-src 'nonce-${nonce}'`,
    `style-src 'nonce-${nonce}'`,
    `img-src ${cspSource} data:`,
    `font-src ${cspSource}`,
    "connect-src 'none'",
  ].join("; ");
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta http-equiv="Content-Security-Policy" content="${csp}" />
    <meta name="correlate-view" content="${view}" />
    <meta name="correlate-theme" content="${theme}" />
    <meta name="correlate-calls" content="${calls}" />
    <title>correlate</title>
    <style nonce="${nonce}">html, body { padding: 0; }</style>
    <style nonce="${nonce}" id="correlate-styles">${css}</style>
  </head>
  <body>
    <div id="root"></div>
${scripts.map((src) => `    <script nonce="${nonce}" src="${escapeHtml(src)}"></script>`).join("\n")}
  </body>
</html>
`;
}

/** A message in place of the app, with a button that starts it, if `button` is given. */
export function messagePage(text: string, button?: string): string {
  const nonce = randomBytes(16).toString("base64");
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'" />
    <title>correlate</title>
    <style nonce="${nonce}">
      body { padding: 12px 20px; color: var(--vscode-foreground); font: var(--vscode-font-size) var(--vscode-font-family); }
      button { padding: 6px 14px; border: 0; border-radius: 2px; cursor: pointer; color: var(--vscode-button-foreground); background: var(--vscode-button-background); }
    </style>
  </head>
  <body>
    <p role="status">${escapeHtml(text)}</p>
    ${button ? `<button type="button" id="start">${escapeHtml(button)}</button>` : ""}
    <script nonce="${nonce}">
      const vscode = acquireVsCodeApi();
      document.getElementById("start")?.addEventListener("click", () => vscode.postMessage({ t: "start" }));
    </script>
  </body>
</html>
`;
}
