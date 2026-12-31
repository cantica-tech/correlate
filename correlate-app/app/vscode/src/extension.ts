/**
 * correlate in VS Code (REQ-000133-sJpO9KMY): the app's own sidebar in the
 * Primary Side Bar, its projects in one editor tab, its dialogs in floating
 * windows of their own (REQ-000134-sJpO9KMY), and its own main process
 * behind them. Nothing starts until one of them is opened. correlate's
 * settings are its Preferences dialog's; the extension adds none to VS Code's.
 */
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import * as vscode from "vscode";
import { Backend } from "./backend.js";
import { doCall } from "./calls.js";
import { appEnv, dataFolder, prepare, type Taken, takeWindow } from "./data.js";
import { type FloatEvents, Floats, type FloatWindow } from "./floats.js";
import { appPage, messagePage } from "./html.js";
import type { FloatSize, FromBackend, FromPage, PageView, ViewName } from "./protocol.js";
import { Surface } from "./surface.js";

const VIEW = "correlate.sidebar";
const PANEL = "correlate.main";
/** A floating dialog's editor (REQ-000134-sJpO9KMY). */
const DIALOG = "correlate.dialog";
/** What makes a floating dialog's window look and act as a window of its own. */
const COMPACT_ON_TOP = [
  "workbench.action.enableCompactAuxiliaryWindow",
  "workbench.action.enableWindowAlwaysOnTop",
];
/** The scheme of the empty document that opens a floating window, closed once its dialog is there. */
const PLACEHOLDER = "correlate-dialog";
/** VS Code's own number for "a new window" in place of an editor column. */
const NEW_WINDOW = -3;
/** Where the vault's key is in VS Code's secret storage. */
const VAULT_KEY = "vaultKey";
/** How long, and how often, to wait for a window being reloaded to let go, in ms. */
const TAKE_MS = 6_000;
const TAKE_EVERY_MS = 250;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Close the empty documents floating windows opened with. */
async function closePlaceholders(): Promise<void> {
  const tabs = vscode.window.tabGroups.all
    .flatMap((group) => group.tabs)
    .filter(
      ({ input }) => input instanceof vscode.TabInputText && input.uri.scheme === PLACEHOLDER,
    );
  if (tabs.length) await vscode.window.tabGroups.close(tabs, true);
}

/** The app in this VS Code window. */
class Correlate {
  private view: vscode.WebviewView | undefined;
  private panel: vscode.WebviewPanel | undefined;
  private backend: Backend | undefined;
  private taken: Extract<Taken, { ok: true }> | undefined;
  private starting: Promise<void> | undefined;
  private disposed = false;
  /** Why the app does not run here, in place of its pages, and what starts it. */
  private message: { text: string; button?: string } | undefined = { text: "Starting correlate…" };
  private readonly css: string;
  private readonly main = this.surface("main", () => this.showPanel());
  private readonly sidebar = this.surface(
    "sidebar",
    () => void vscode.commands.executeCommand(`${VIEW}.focus`),
  );
  /** The pages' dialogs, each in a floating window of its own (REQ-000134-sJpO9KMY). */
  private readonly floats = new Floats(
    (calls, events, size) => this.openFloat(calls, events, size),
    (message) => this.backend?.send(message),
  );
  /** Floating windows are made one after the other: each opens in the window made just before it. */
  private floating: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly output: vscode.OutputChannel,
  ) {
    this.css = readFileSync(this.file("page", "bundle.css").fsPath, "utf8");
  }

  private surface(view: ViewName, reveal: () => void): Surface {
    return new Surface(view, (message) => this.backend?.send(message), reveal);
  }

  /** A file of the extension. */
  private file(...parts: string[]): vscode.Uri {
    return vscode.Uri.joinPath(this.context.extensionUri, ...parts);
  }

  /** VS Code opened the side bar's view. */
  openView(view: vscode.WebviewView): void {
    this.view = view;
    view.onDidDispose(() => {
      if (this.view !== view) return;
      this.view = undefined;
      this.floats.closeOwned(this.sidebar);
      this.sidebar.closed();
    });
    this.listen(view.webview, this.sidebar);
    this.load(view.webview, this.sidebar);
    void this.start();
  }

  /** Open the editor tab, or bring it forward. */
  showPanel(): void {
    if (this.panel) {
      this.panel.reveal(undefined, false);
      return;
    }
    const panel = vscode.window.createWebviewPanel(PANEL, "correlate", vscode.ViewColumn.Active, {
      enableScripts: true,
      retainContextWhenHidden: true,
      localResourceRoots: [this.file("page")],
    });
    this.panel = panel;
    panel.iconPath = this.file("icon.png");
    panel.onDidDispose(() => {
      if (this.panel !== panel) return;
      this.panel = undefined;
      this.floats.closeOwned(this.main);
      this.main.closed();
    });
    this.listen(panel.webview, this.main);
    this.load(panel.webview, this.main);
    void this.start();
  }

  private listen(webview: vscode.Webview, surface: Surface): void {
    webview.onDidReceiveMessage((message: FromPage) => {
      if (message.t === "start") void this.start();
      else if (!this.floats.fromOwner(surface, message)) surface.fromPage(message);
    });
  }

  /**
   * A window for a floating dialog: an empty floating window first, then the
   * dialog's editor opened in it, showing the app's page for that dialog
   * alone. Never an editor moved out after it opened: the move loads its page
   * again and acts on whichever editor is active then, which under load left
   * a window blank. The windows are made one after the other; one closed
   * before it was made is made and closed, so that no empty window stays,
   * and one that cannot be made is its dialog dismissed.
   */
  private openFloat(calls: number, events: FloatEvents, size?: FloatSize): FloatWindow {
    let panel: vscode.WebviewPanel | undefined;
    let closed = false;
    this.floating = this.floating
      .then(async () => {
        const sized = size !== undefined && (await this.openSized(size));
        if (!sized) await this.openPlain();
        const made = vscode.window.createWebviewPanel(
          DIALOG,
          "correlate",
          { viewColumn: vscode.ViewColumn.Active, preserveFocus: false },
          {
            enableScripts: true,
            retainContextWhenHidden: true,
            localResourceRoots: [this.file("page")],
          },
        );
        // The window has its dialog: what held it open can go.
        // Compact again: VS Code leaves that as a second editor opens.
        if (sized) {
          await closePlaceholders();
          await vscode.commands.executeCommand(COMPACT_ON_TOP[0]).then(undefined, () => {});
        }
        if (closed) return made.dispose();
        panel = made;
        made.iconPath = this.file("icon.png");
        made.webview.onDidReceiveMessage((message: FromPage) => events.message(message));
        made.onDidDispose(() => events.closed());
        made.webview.html = this.appHtml(made.webview, "dialog", calls);
      })
      .catch((error: Error) => {
        this.output.appendLine(`correlate could not float a dialog: ${error.message}`);
        if (!closed) events.closed();
      });
    return {
      post: (message) => void panel?.webview.postMessage(message),
      reveal: () => panel?.reveal(undefined, false),
      setTitle: (title) => {
        if (panel) panel.title = title;
      },
      close: () => {
        closed = true;
        panel?.dispose();
      },
    };
  }

  /**
   * An empty window of `size` (REQ-000138-sJpO9KMY), compact and on top from
   * the start, over the middle of VS Code's: false if this VS Code cannot.
   * Only an editor opened in a new window says that window's size, so an empty
   * placeholder is; the command is the one VS Code's own `vscode.openWith`
   * runs, called by its own name as that one drops the size.
   */
  private async openSized(size: FloatSize): Promise<boolean> {
    const before = vscode.window.tabGroups.all.length;
    try {
      await vscode.commands.executeCommand(
        "_workbench.openWith",
        vscode.Uri.from({ scheme: PLACEHOLDER, path: "/correlate" }),
        "default",
        [NEW_WINDOW, { auxiliary: { bounds: size, compact: true, alwaysOnTop: true } }],
      );
    } catch (error) {
      this.output.appendLine(`correlate could not size a dialog's window: ${error}`);
    }
    if (vscode.window.tabGroups.all.length > before) return true;
    // Opened, if at all, in a window that was there: not the dialog's.
    await closePlaceholders();
    return false;
  }

  /**
   * An empty window of VS Code's own size, made compact and on top: both act
   * on the focused window, the one just made. A VS Code without them shows
   * the dialog all the same.
   */
  private async openPlain(): Promise<void> {
    await vscode.commands.executeCommand("workbench.action.newEmptyEditorWindow");
    for (const command of COMPACT_ON_TOP)
      await vscode.commands.executeCommand(command).then(undefined, () => {});
  }

  /** The app's page for `view`. */
  private appHtml(webview: vscode.Webview, view: PageView, calls?: number): string {
    return appPage({
      view,
      css: this.css,
      scripts: ["preload.js", "bundle.js"].map((name) =>
        webview.asWebviewUri(this.file("page", name)).toString(),
      ),
      cspSource: webview.cspSource,
      calls,
    });
  }

  /** Load a page: the app's, or the message in its place. */
  private load(webview: vscode.Webview, surface: Surface): void {
    webview.options = { enableScripts: true, localResourceRoots: [this.file("page")] };
    // A page loaded again has none of the dialogs it floated.
    this.floats.closeOwned(surface);
    if (this.message) {
      surface.closed();
      webview.html = messagePage(this.message.text, this.message.button);
      return;
    }
    surface.opened((message) => void webview.postMessage(message));
    webview.html = this.appHtml(webview, surface.view);
  }

  /** Load both pages, those that are open. */
  private loadAll(message?: { text: string; button?: string }): void {
    this.message = message;
    if (this.view) this.load(this.view.webview, this.sidebar);
    if (this.panel) this.load(this.panel.webview, this.main);
  }

  /** Start the app unless it runs, or is starting. */
  start(): Promise<void> {
    if (this.backend || this.disposed) return Promise.resolve();
    this.starting ??= this.run()
      .catch((error: Error) => {
        this.output.appendLine(`correlate could not start: ${error.stack ?? error.message}`);
        this.letGo();
        this.loadAll({ text: `correlate could not start: ${error.message}`, button: "Try Again" });
      })
      .finally(() => {
        this.starting = undefined;
      });
    return this.starting;
  }

  private async run(): Promise<void> {
    const dir = dataFolder();
    const name = vscode.workspace.name ?? "a window with no folder";
    // A window being reloaded still holds it for a moment.
    const until = Date.now() + TAKE_MS;
    let taken = takeWindow(dir, name);
    while (!taken.ok && Date.now() < until) {
      await sleep(TAKE_EVERY_MS);
      taken = takeWindow(dir, name);
    }
    if (!taken.ok) {
      const where = taken.where ? `: ${taken.where}` : "";
      return this.loadAll({
        text: `correlate is open in another VS Code window${where}. Close it there to use it here.`,
        button: "Try Again",
      });
    }
    this.taken = taken;
    const { asks } = prepare(dir);
    const key = await this.vaultKey();
    if (this.disposed) return this.letGo();
    const root = this.context.extensionUri.fsPath;
    const version = String(this.context.extension.packageJSON.version);
    this.backend = new Backend({
      file: this.file("main.cjs").fsPath,
      env: appEnv(dir, version, root),
      key,
      onMessage: (message) => this.fromBackend(message),
      onOutput: (text) => this.output.append(text),
      onExit: (how) => this.ended(how),
    });
    this.loadAll();
    // The first start's question, or a recording's recovery, is the main page's.
    if (asks) this.showPanel();
  }

  /**
   * The key the vault encrypts with, made the first time; null on Linux,
   * where VS Code may keep secrets only obfuscated, without saying so: the
   * vault asks for a passphrase there (br-VAULT-000001-sJpO9KMY).
   */
  private async vaultKey(): Promise<string | null> {
    if (process.platform === "linux" || process.env.CORRELATE_SAFE_STORAGE === "off") return null;
    const kept = await this.context.secrets.get(VAULT_KEY);
    if (kept) return kept;
    const made = randomBytes(32).toString("base64");
    await this.context.secrets.store(VAULT_KEY, made);
    return made;
  }

  private fromBackend(message: FromBackend): void {
    switch (message.t) {
      case "window":
        this[message.view].ready(message.id);
        break;
      case "show":
        if (this.main.is(message.id)) this.showPanel();
        else void vscode.commands.executeCommand(`${VIEW}.focus`);
        break;
      case "reload":
        // A page loaded again has none of the dialogs it floated (`load`).
        if (this.main.is(message.id) && this.panel) this.load(this.panel.webview, this.main);
        else if (this.sidebar.is(message.id) && this.view)
          this.load(this.view.webview, this.sidebar);
        break;
      case "page":
        if (this.floats.toFloats(message.id, message.message)) break;
        (this.main.is(message.id) ? this.main : this.sidebar).toPage(message.message);
        break;
      case "call": {
        const { call } = message;
        const backend = this.backend;
        doCall(message.name, message.options).then(
          (value) => backend?.send({ t: "reply", call, ok: true, value }),
          (error: Error) => backend?.send({ t: "reply", call, ok: false, error: error.message }),
        );
        break;
      }
      case "exit":
        break;
    }
  }

  /** The app's process ended: started again if it asked, else said. */
  private ended({ relaunch, asked }: { relaunch: boolean; asked: boolean }): void {
    this.backend = undefined;
    this.floats.closeAll();
    this.main.stopped();
    this.sidebar.stopped();
    this.letGo();
    if (this.disposed) return;
    if (relaunch) {
      this.loadAll({ text: "Starting correlate…" });
      void this.start();
      return;
    }
    this.loadAll({
      text: asked
        ? "correlate is stopped."
        : "correlate stopped unexpectedly. The correlate output says why.",
      button: "Start",
    });
  }

  /** Let another window have correlate. */
  private letGo(): void {
    this.taken?.release();
    this.taken = undefined;
  }

  /** Stop the app and start it again. */
  async restart(): Promise<void> {
    await this.starting;
    await this.backend?.stop();
    await this.start();
  }

  /** The window closes, or the extension goes: everything put away. */
  async stop(): Promise<void> {
    this.disposed = true;
    await this.backend?.stop();
    this.letGo();
  }
}

let correlate: Correlate | undefined;

/** Called by VS Code when correlate's view, or one of its commands, is first used. */
export function activate(context: vscode.ExtensionContext): void {
  const output = vscode.window.createOutputChannel("correlate");
  const here = new Correlate(context, output);
  correlate = here;
  context.subscriptions.push(
    output,
    vscode.window.registerWebviewViewProvider(
      VIEW,
      { resolveWebviewView: (view) => here.openView(view) },
      { webviewOptions: { retainContextWhenHidden: true } },
    ),
    vscode.workspace.registerTextDocumentContentProvider(PLACEHOLDER, {
      provideTextDocumentContent: () => "",
    }),
    vscode.commands.registerCommand("correlate.open", () => here.showPanel()),
    vscode.commands.registerCommand("correlate.restart", () => here.restart()),
  );
}

/** Called by VS Code before the window goes; it waits up to 5 s. */
export function deactivate(): Promise<void> | undefined {
  return correlate?.stop();
}
