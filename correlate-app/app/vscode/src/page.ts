/**
 * What the app's `preload.cjs` gets for `require("electron")` in a VS Code
 * webview (REQ-000133-sJpO9KMY): `contextBridge` and `ipcRenderer` over the
 * webview's messages. Bundled with `preload.cjs`, it runs before the app's
 * renderer, says which page this is (`window.correlateHost`), carries the
 * messages of its floating dialogs (REQ-000134-sJpO9KMY), and shows the page
 * dark or light as VS Code's theme is, whatever the system's.
 */
import type { FromPage, PageView, Reply, ToPage } from "./protocol.js";
import { isDark } from "./theme.js";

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

const SCHEME = "prefers-color-scheme";
const systemMedia = window.matchMedia.bind(window);
/** Whether the page is dark now: as VS Code's theme, or as the system until VS Code says. */
let dark = false;
/** The app's questions about the color scheme, each answered by the same list. */
const schemes = new Map<string, MediaQueryList>();
/** The charts ask whether the page is dark, and hear it change: answered with VS Code's theme. */
window.matchMedia = (query: string) => {
  if (!query.includes(SCHEME)) return systemMedia(query);
  let list = schemes.get(query);
  if (!list) {
    list = systemMedia(query);
    Object.defineProperty(list, "matches", { get: () => query.includes("dark") === dark });
    schemes.set(query, list);
  }
  return list;
};

/** Each dark rule block of the app's styles. */
const darkRules: CSSMediaRule[] = [];
for (const sheet of document.styleSheets) {
  if ((sheet.ownerNode as Element | null)?.id !== "correlate-styles") continue;
  for (const rule of sheet.cssRules)
    if (rule instanceof CSSMediaRule && rule.conditionText.includes(SCHEME)) darkRules.push(rule);
}

/** Show the page dark or light as VS Code's theme is; what draws by itself hears it. */
function followTheme(): void {
  dark = isDark(document.body.classList) ?? systemMedia(`(${SCHEME}: dark)`).matches;
  for (const rule of darkRules) rule.media.mediaText = dark ? "all" : "not all";
  document.documentElement.style.colorScheme = dark ? "dark" : "light";
  for (const list of schemes.values()) list.dispatchEvent(new Event("change"));
}
followTheme();
new MutationObserver(followTheme).observe(document.body, { attributeFilter: ["class"] });

window.addEventListener("message", (event: MessageEvent<ToPage>) => {
  const message = event.data;
  if (message.t === "reply") {
    waiting.get(message.call)?.(message);
    waiting.delete(message.call);
  } else if (message.t === "send") {
    for (const listener of [...(listeners.get(message.channel) ?? [])])
      listener(undefined, message.value);
  } else for (const listener of [...hostListeners]) listener(message);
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
