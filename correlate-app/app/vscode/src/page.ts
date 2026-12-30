/**
 * What the app's `preload.cjs` gets for `require("electron")` in a VS Code
 * webview (REQ-000133-sJpO9KMY): `contextBridge` and `ipcRenderer` over the
 * webview's messages. Bundled with `preload.cjs`, it runs before the app's
 * renderer, says which page this is (`window.correlateHost`), carries the
 * messages of its floating dialogs (REQ-000134-sJpO9KMY), and applies the
 * app's theme choice, which only Electron's `nativeTheme` could otherwise.
 */
import type { FromPage, PageView, Reply, ThemeMode, ToPage } from "./protocol.js";

declare function acquireVsCodeApi(): { postMessage(message: FromPage): void };

const vscode = acquireVsCodeApi();
/** A value the extension wrote in the page (`html.ts`). */
const meta = (name: string) =>
  document.querySelector<HTMLMetaElement>(`meta[name="correlate-${name}"]`)?.content;

/** What the page's floating dialogs hear (REQ-000134-sJpO9KMY, `renderer/src/floating`). */
const hostListeners = new Set<(message: ToPage) => void>();
const view = meta("view");

(
  window as {
    correlateHost?: {
      view: PageView;
      post(message: FromPage): void;
      onMessage(listener: (message: ToPage) => void): () => void;
    };
  }
).correlateHost = {
  view: view === "sidebar" || view === "dialog" ? view : "main",
  post: (message) => vscode.postMessage(message),
  onMessage(listener) {
    hostListeners.add(listener);
    return () => hostListeners.delete(listener);
  },
};

/** A floating dialog's page numbers its calls from its own first one, so that their replies find it. */
let calls = Number(meta("calls")) || 0;
const waiting = new Map<number, (reply: Reply) => void>();
type Listener = (event: unknown, value: unknown) => void;
const listeners = new Map<string, Set<Listener>>();

export const contextBridge = {
  exposeInMainWorld(name: string, value: unknown): void {
    (window as unknown as Record<string, unknown>)[name] = value;
  },
};

export const ipcRenderer = {
  invoke(channel: string, ...args: unknown[]): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const call = ++calls;
      waiting.set(call, (reply) =>
        reply.ok ? resolve(reply.value) : reject(new Error(reply.error)),
      );
      vscode.postMessage({ t: "invoke", call, channel, args });
    });
  },
  on(channel: string, listener: Listener): void {
    const known = listeners.get(channel) ?? new Set();
    listeners.set(channel, known);
    known.add(listener);
    if (known.size === 1) vscode.postMessage({ t: "listening", channel });
  },
  removeListener(channel: string, listener: Listener): void {
    listeners.get(channel)?.delete(listener);
  },
};

/** The theme now: read by `matchMedia` below. */
let theme: ThemeMode = "system";
const DARK = "prefers-color-scheme";
const systemMedia = window.matchMedia.bind(window);
/** The charts ask whether the page is dark: answered with the app's choice. */
window.matchMedia = (query: string) => {
  const media = systemMedia(query);
  if (theme === "system" || !query.includes(DARK)) return media;
  const matches = query.includes("dark") === (theme === "dark");
  return Object.defineProperty(media, "matches", { value: matches });
};

/** Each dark rule block of the app's styles, with its own condition. */
const darkRules: { rule: CSSMediaRule; own: string }[] = [];
for (const sheet of document.styleSheets) {
  if ((sheet.ownerNode as Element | null)?.id !== "correlate-styles") continue;
  for (const rule of sheet.cssRules)
    if (rule instanceof CSSMediaRule && rule.conditionText.includes(DARK))
      darkRules.push({ rule, own: rule.conditionText });
}

/** Show the page in `mode`: "system" follows the system, as in the app. */
function applyTheme(mode: ThemeMode): void {
  theme = mode;
  for (const { rule, own } of darkRules)
    rule.media.mediaText = mode === "system" ? own : mode === "dark" ? "all" : "not all";
  document.documentElement.style.colorScheme = mode === "system" ? "light dark" : mode;
}
applyTheme((meta("theme") as ThemeMode | undefined) ?? "system");

window.addEventListener("message", (event: MessageEvent<ToPage>) => {
  const message = event.data;
  if (message.t === "reply") {
    waiting.get(message.call)?.(message);
    waiting.delete(message.call);
  } else if (message.t === "send") {
    for (const listener of [...(listeners.get(message.channel) ?? [])])
      listener(undefined, message.value);
  } else if (message.t === "theme") applyTheme(message.mode);
  else for (const listener of [...hostListeners]) listener(message);
});
window.addEventListener("error", (event) => {
  vscode.postMessage({
    t: "problem",
    message: event.message,
    source: event.filename.split("/").pop() ?? "",
    line: event.lineno,
  });
});
window.addEventListener("unhandledrejection", (event) => {
  const message = `Uncaught (in promise) ${String(event.reason)}`;
  vscode.postMessage({ t: "problem", message, source: "", line: 0 });
});
