/**
 * br-CONN-000008-sJpO9KMY (REQ-000007-sJpO9KMY Requirement 3): only the Sump
 * client talks to a Sump. This suite fails if any other app source opens a
 * connection, if the renderer's Content Security Policy lets it connect, or
 * if the preload bridge exposes more than the one Sump call. The one other
 * module allowed to connect is the update check (as narrowed for
 * FEAT-000102-sJpO9KMY), and only to GitHub over HTTPS
 * (`main/src/update/tests/updates.test.ts` checks that).
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { describe, expect, it } from "vitest";

const APP = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

/** The one folder allowed to open connections: the Sump client. */
const CLIENT = path.join("main", "src", "sump");

/** The update check: the one other module that connects, to GitHub's releases only. */
const UPDATES = path.join("main", "src", "update", "updates.ts");

/** Ways to open a connection, each with the name the check reports. */
const NETWORK: [RegExp, string][] = [
  [/\bfetch\s*\(/, "fetch"],
  [/\bglobalThis\.fetch\b/, "fetch"],
  [/\bXMLHttpRequest\b/, "XMLHttpRequest"],
  [/\bEventSource\b/, "EventSource"],
  [/\bWebSocket\b/, "WebSocket"],
  // Imported or required, not any string that happens to read "http".
  [
    /(?:\bfrom\s*|\brequire\s*\(\s*|\bimport\s*\(\s*)["'](node:)?(http|https|http2|net|tls|dgram)["']/,
    "a Node network module",
  ],
  [/\bnet\.request\b|\bClientRequest\b/, "Electron's net module"],
];

/** Source folders and files to scan, relative to `app/`. */
const ROOTS = ["main.cjs", "preload.cjs", "main/src", "renderer/src", "build", "vscode/src"];
const SOURCE = /\.(c?js|mjs|tsx?)$/;

/** Every app source file, tests and build output left out. */
function sources(): string[] {
  const found: string[] = [];
  const walk = (relative: string) => {
    const full = path.join(APP, relative);
    let entries: string[];
    try {
      entries = readdirSync(full);
    } catch {
      if (SOURCE.test(relative)) found.push(relative);
      return;
    }
    for (const entry of entries) {
      if (entry === "tests" || entry === "dist" || entry === "node_modules") continue;
      walk(path.join(relative, entry));
    }
  };
  for (const root of ROOTS) walk(root);
  return found;
}

/** The ways `text` opens a connection, ignoring comments. */
function networkUses(text: string): string[] {
  const code = text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
  return NETWORK.filter(([pattern]) => pattern.test(code)).map(([, name]) => name);
}

describe("br-CONN-000008-sJpO9KMY: only the Sump client talks to a Sump", () => {
  it("finds the app's sources", () => {
    const files = sources();
    expect(files).toContain("preload.cjs");
    expect(files).toContain(path.join(CLIENT, "client.ts"));
    expect(files.some((f) => f.startsWith(path.join("renderer", "src")))).toBe(true);
  });

  it("finds no connection outside the Sump client", () => {
    const offenders = sources()
      .filter((file) => !file.startsWith(CLIENT + path.sep) && file !== UPDATES)
      .flatMap((file) =>
        networkUses(readFileSync(path.join(APP, file), "utf8")).map((use) => `${file}: ${use}`),
      );
    expect(offenders).toEqual([]);
  });

  it.each([
    ["const r = await fetch(url);", "fetch"],
    ["new WebSocket(url)", "WebSocket"],
    ["new EventSource('/live')", "EventSource"],
    ['import http from "node:http";', "a Node network module"],
    ['const net = require("net");', "a Node network module"],
    ['const tls = await import("node:tls");', "a Node network module"],
  ])("catches %s", (line, use) => {
    expect(networkUses(line)).toContain(use);
  });

  it("ignores a string that only reads like a module name", () => {
    expect(networkUses('const kind = "http"; type K = { kind: "net" };')).toEqual([]);
  });

  it("ignores comments", () => {
    expect(networkUses("// no fetch() here\n/* nor fetch() */")).toEqual([]);
  });

  it("is used by the client itself", () => {
    expect(networkUses(readFileSync(path.join(APP, CLIENT, "client.ts"), "utf8"))).toContain(
      "fetch",
    );
  });
});

describe("br-CONN-000008-sJpO9KMY: the renderer cannot connect", () => {
  it("has a Content Security Policy with connect-src 'none'", () => {
    const html = readFileSync(path.join(APP, "renderer", "index.html"), "utf8");
    const csp = html.match(/http-equiv="Content-Security-Policy" content="([^"]*)"/)?.[1] ?? "";
    expect(csp.split(";").map((d) => d.trim())).toContain("connect-src 'none'");
  });

  it("gets only the Sump calls from the preload bridge, all read-only but request", async () => {
    const exposed: Record<string, unknown> = {};
    const invoked: unknown[][] = [];
    const listeners = new Map<string, (event: unknown, record: unknown) => void>();
    const electron = {
      contextBridge: {
        exposeInMainWorld: (key: string, api: unknown) => {
          exposed[key] = api;
        },
      },
      ipcRenderer: {
        invoke: async (...args: unknown[]) => {
          invoked.push(args);
          return { ok: true, value: null };
        },
        on: (channel: string, handler: (event: unknown, record: unknown) => void) => {
          listeners.set(channel, handler);
        },
        removeListener: (channel: string) => {
          listeners.delete(channel);
        },
      },
    };
    const code = readFileSync(path.join(APP, "preload.cjs"), "utf8");
    vm.runInNewContext(code, { require: (name: string) => (name === "electron" ? electron : {}) });

    expect(Object.keys(exposed)).toEqual(["correlate"]);
    const api = exposed.correlate as {
      sump: {
        active: () => Promise<unknown>;
        states: () => Promise<unknown>;
        onState: (listener: (record: unknown) => void) => () => void;
        request: (m: unknown) => Promise<unknown>;
      };
    };
    expect(Object.keys(api)).toEqual([
      "update",
      "upgrades",
      "theme",
      "sump",
      "setup",
      "templates",
      "vault",
      "sidebar",
      "status",
      "menu",
      "picker",
      "stream",
      "analysis",
      "store",
      "exports",
      "events",
      "recording",
      "opened",
      "live",
      "appearance",
      "sumpLog",
      "preferences",
      "series",
      "logs",
    ]);
    // The analysis view's file: only its own channels (REQ-000033-sJpO9KMY).
    const analysis = (exposed.correlate as { analysis: Record<string, (m?: unknown) => unknown> })
      .analysis;
    expect(Object.keys(analysis)).toEqual(["list", "request", "close"]);
    await analysis.list?.();
    await analysis.request?.({ method: "GET", path: "/streams" });
    await analysis.close?.();
    expect(invoked.splice(0)).toEqual([
      ["analysis:list"],
      ["analysis:request", { method: "GET", path: "/streams" }],
      ["analysis:close"],
    ]);
    // Sump templates (FEAT-000096-sJpO9KMY): only the templates' channels; Save as
    // Template… reads the Sump in the main process, never from the window.
    const templates = (exposed.correlate as { templates: Record<string, (m?: unknown) => unknown> })
      .templates;
    expect(Object.keys(templates)).toEqual(["list", "save", "update", "remove"]);
    await templates.list?.();
    await templates.save?.({ sump: "s1", name: "web" });
    await templates.update?.({ id: "tpl-1", change: { name: "api" } });
    await templates.remove?.({ id: "tpl-1" });
    expect(invoked.splice(0)).toEqual([
      ["templates:list"],
      ["templates:save", { sump: "s1", name: "web" }],
      ["templates:update", { id: "tpl-1", change: { name: "api" } }],
      ["templates:delete", { id: "tpl-1" }],
    ]);
    // The setup wizard (REQ-000128-sJpO9KMY): only its own channels; a script is
    // read and written by the main process, never by the window.
    const setup = (exposed.correlate as { setup: Record<string, (m?: unknown) => unknown> }).setup;
    expect(Object.keys(setup)).toEqual(["open", "save", "run", "resume", "stop", "onProgress"]);
    await setup.open?.();
    await setup.save?.({ script: {} });
    await setup.run?.({ script: {}, secrets: {} });
    await setup.resume?.({ script: {}, secrets: {} });
    await setup.stop?.();
    expect(invoked.splice(0)).toEqual([
      ["setup:open"],
      ["setup:save", { script: {} }],
      ["setup:run", { script: {}, secrets: {} }],
      ["setup:resume", { script: {}, secrets: {} }],
      ["setup:stop"],
    ]);
    // The key vault's passphrase (BUG-000104-sJpO9KMY): its state, create and unlock;
    // the passphrase goes to the main process and nothing else is read back.
    const vault = (exposed.correlate as { vault: Record<string, (m?: unknown) => unknown> }).vault;
    expect(Object.keys(vault)).toEqual(["state", "create", "unlock"]);
    await vault.state?.({ create: true });
    await vault.create?.({ passphrase: "p1", confirmation: "p1" });
    await vault.unlock?.({ passphrase: "p1" });
    expect(invoked.splice(0)).toEqual([
      ["vault:state", { create: true }],
      ["vault:create", { passphrase: "p1", confirmation: "p1" }],
      ["vault:unlock", { passphrase: "p1" }],
    ]);
    // The projects the sidebar shows: only the store's channels (correlate-sidebar Phase 2).
    const store = (exposed.correlate as { store: Record<string, (...m: unknown[]) => unknown> })
      .store;
    expect(Object.keys(store)).toEqual([
      "get",
      "create",
      "load",
      "close",
      "select",
      "rename",
      "remove",
      "save",
      "refresh",
      "resolve",
      "open",
      "addPaths",
      "importCttc",
      "adopt",
      "revalidate",
      "acceptSump",
      "relabelSump",
      "removeNamed",
      "removeMissing",
      "deleteSump",
      "leaveSump",
      "sumpUsers",
      "keepSump",
      "upgradeChild",
      "upgradeSump",
      "detachChild",
      "newFolder",
      "renameEntry",
      "moveEntries",
      "duplicate",
      "trash",
      "describe",
      "folders",
      "reveal",
      "exportProject",
      "importProject",
      "exportSealed",
      "exportedKeys",
      "revokeKey",
      "openTab",
      "adoptSump",
      "reconnectSump",
      "hideSump",
      "showSumps",
      "activateTab",
      "closeTab",
      "tracks",
      "setTrack",
      "onChanged",
      "onShown",
    ]);
    await store.get?.();
    await store.create?.("Payments");
    await store.select?.("prj-1", "s1");
    await store.open?.("m:prj-1:a.recording");
    await store.addPaths?.(["/r.recording"]);
    await store.adopt?.(["/p.correlator"]);
    // Phase 3 (REQ-000069 to REQ-000071-sJpO9KMY): the tree's Sump channels.
    await store.revalidate?.("s1");
    await store.removeNamed?.("s1", "stream", "st1");
    await store.removeMissing?.("m:prj-1:gone.recording");
    await store.deleteSump?.("s1");
    // Phase 4 (REQ-000073, REQ-000074-sJpO9KMY): the explorer and archive channels.
    await store.newFolder?.("p:prj-1/metrics", "Runs");
    await store.renameEntry?.("m:prj-1:a.recording", "b");
    await store.moveEntries?.(["m:prj-1:a.recording"], "f:prj-1:Runs", true);
    await store.duplicate?.("m:prj-1:a.recording");
    await store.trash?.("m:prj-1:a.recording");
    await store.describe?.("f:prj-1:Runs");
    await store.folders?.("m:prj-1:a.recording");
    await store.reveal?.("m:prj-1:a.recording");
    await store.exportProject?.("prj-1", true);
    await store.importProject?.("/p.zip", "Copy");
    // REQ-000149-sJpO9KMY: the encrypted project files and their keys.
    await store.exportSealed?.("prj-1", { metrics: true, without: ["s1"] });
    await store.exportedKeys?.("s1");
    await store.revokeKey?.("s1", "0123456789ab");
    // Phase 5 (REQ-000077-sJpO9KMY): the tabs.
    await store.openTab?.("p:prj-1", "s1", "api");
    await store.adoptSump?.();
    await store.reconnectSump?.("imp-1", { target: "me@h", sshPort: 2222, keyFile: "/k" });
    await store.activateTab?.("p:prj-1");
    await store.closeTab?.("p:prj-1");
    expect(invoked.splice(0)).toEqual([
      ["store:get"],
      ["store:create", { name: "Payments" }],
      ["store:select", { id: "prj-1", sump: "s1" }],
      ["store:open", { id: "m:prj-1:a.recording" }],
      ["store:addPaths", ["/r.recording"]],
      ["store:adopt", ["/p.correlator"]],
      ["store:revalidate", { sump: "s1" }],
      ["store:removeNamed", { sump: "s1", kind: "stream", id: "st1" }],
      ["store:removeMissing", { id: "m:prj-1:gone.recording" }],
      ["store:deleteSump", { sump: "s1" }],
      ["store:newFolder", { row: "p:prj-1/metrics", name: "Runs" }],
      ["store:renameEntry", { row: "m:prj-1:a.recording", name: "b" }],
      [
        "store:moveEntries",
        { rows: ["m:prj-1:a.recording"], target: "f:prj-1:Runs", keepBoth: true },
      ],
      ["store:duplicate", { row: "m:prj-1:a.recording" }],
      ["store:trash", { row: "m:prj-1:a.recording" }],
      ["store:describe", { row: "f:prj-1:Runs" }],
      ["store:folders", { row: "m:prj-1:a.recording" }],
      ["store:reveal", { row: "m:prj-1:a.recording" }],
      ["store:exportProject", { id: "prj-1", goOn: true }],
      ["store:importProject", { file: "/p.zip", name: "Copy" }],
      ["store:exportSealed", { id: "prj-1", metrics: true, without: ["s1"] }],
      ["store:exportedKeys", { sump: "s1" }],
      ["store:revokeKey", { sump: "s1", key: "0123456789ab" }],
      ["store:openTab", { row: "p:prj-1", sump: "s1", stream: "api" }],
      ["store:adoptSump"],
      ["store:reconnectSump", { sump: "imp-1", target: "me@h", sshPort: 2222, keyFile: "/k" }],
      ["store:activateTab", { key: "p:prj-1" }],
      ["store:closeTab", { key: "p:prj-1" }],
    ]);
    // The recording session: only its own channels (REQ-000037-sJpO9KMY).
    const rec = (exposed.correlate as { recording: Record<string, (m?: unknown) => unknown> })
      .recording;
    expect(Object.keys(rec)).toEqual([
      "get",
      "start",
      "pause",
      "stop",
      "resume",
      "discard",
      "onChanged",
    ]);
    await rec.get?.();
    await rec.start?.({ stream: "self", containers: ["web"], host: true });
    await rec.pause?.();
    await rec.stop?.();
    await rec.resume?.("now");
    await rec.discard?.();
    expect(invoked.splice(0)).toEqual([
      ["recording:get"],
      ["recording:start", { stream: "self", containers: ["web"], host: true }],
      ["recording:pause"],
      ["recording:stop"],
      ["recording:resume", "now"],
      ["recording:discard"],
    ]);
    const stopRec = rec.onChanged?.(() => {}) as () => void;
    expect(listeners.has("recording:changed")).toBe(true);
    stopRec();
    // Captures and snapshots: only their own channels (REQ-000041-sJpO9KMY).
    const exp = (exposed.correlate as { exports: Record<string, (m?: unknown) => unknown> })
      .exports;
    expect(Object.keys(exp)).toEqual(["capture", "saveSnapshot", "metrics"]);
    const range = {
      view: "live",
      stream: "self",
      containers: ["web"],
      host: false,
      from: 1,
      to: 2,
    };
    await exp.capture?.(range);
    await exp.saveSnapshot?.({ name: "s.txt", content: "x", kind: "txt" });
    const choice = { stats: true, logs: false, format: "json", detail: "full" };
    await exp.metrics?.(choice);
    expect(invoked.splice(0)).toEqual([
      ["export:capture", range],
      ["export:saveSnapshot", { name: "s.txt", content: "x", kind: "txt" }],
      ["export:metrics", choice],
    ]);
    // Event artifacts and firings: only their own channels (REQ-000046-sJpO9KMY).
    const ev = (exposed.correlate as { events: Record<string, (m?: unknown) => unknown> }).events;
    expect(Object.keys(ev)).toEqual(["download", "onFired"]);
    const wanted = { artifact: "0123456789abcdef", name: "busy", size: 3 };
    await ev.download?.(wanted);
    expect(invoked.splice(0)).toEqual([["events:download", wanted]]);
    const stopFired = ev.onFired?.(() => {}) as () => void;
    expect(listeners.has("events:fired")).toBe(true);
    stopFired();
    // Files the OS handed the app: only their own channels (REQ-000036-sJpO9KMY).
    const opened = (exposed.correlate as { opened: Record<string, (m?: unknown) => unknown> })
      .opened;
    expect(Object.keys(opened)).toEqual(["take", "onFiles"]);
    await opened.take?.();
    expect(invoked.splice(0)).toEqual([["open:take"]]);
    const stopFiles = opened.onFiles?.(() => {}) as () => void;
    expect(listeners.has("open:files")).toBe(true);
    stopFiles();
    // The live view's settings: only their own channels (REQ-000031-sJpO9KMY).
    const live = (exposed.correlate as { live: Record<string, (m?: unknown) => unknown> }).live;
    expect(Object.keys(live)).toEqual(["get", "set", "onChanged"]);
    await live.get?.();
    await live.set?.({ windowSecs: 3 });
    expect(invoked.splice(0)).toEqual([["live:get"], ["live:set", { windowSecs: 3 }]]);
    const stopLive = live.onChanged?.(() => {}) as () => void;
    expect(listeners.has("live:changed")).toBe(true);
    stopLive();
    // Each stream's containers' order and hidden set: only their own channels (REQ-000030-sJpO9KMY).
    const series = (exposed.correlate as { series: Record<string, (m?: unknown) => unknown> })
      .series;
    expect(Object.keys(series)).toEqual(["get", "set"]);
    await series.get?.("self");
    await series.set?.({ stream: "self", order: ["web"], hidden: [] });
    expect(invoked.splice(0)).toEqual([
      ["series:get", "self"],
      ["series:set", { stream: "self", order: ["web"], hidden: [] }],
    ]);
    // The log panels' choices and Export .log: only their own channels (REQ-000029-sJpO9KMY).
    const logs = (exposed.correlate as { logs: Record<string, (m?: unknown) => unknown> }).logs;
    expect(Object.keys(logs)).toEqual(["prefs", "setPrefs", "exportLog", "ship"]);
    await logs.prefs?.();
    await logs.setPrefs?.({ order: "oldest" });
    await logs.exportLog?.({ source: "self/web" });
    await logs.ship?.();
    expect(invoked.splice(0)).toEqual([
      ["logs:prefs"],
      ["logs:setPrefs", { order: "oldest" }],
      ["logs:export", { source: "self/web" }],
      ["logs:ship"],
    ]);
    const stream = (exposed.correlate as { stream: Record<string, (m?: unknown) => unknown> })
      .stream;
    expect(Object.keys(stream)).toEqual(["active", "setActive", "promote"]);
    await stream.active?.();
    await stream.setActive?.("self");
    // Promote… (REQ-000052-sJpO9KMY): the main process asks the Sump.
    await stream.promote?.("ssh:ops@lab:22");
    expect(invoked.splice(0)).toEqual([
      ["stream:active"],
      ["stream:setActive", "self"],
      ["streams:promote", { stream: "ssh:ops@lab:22" }],
    ]);
    const picker = (exposed.correlate as { picker: Record<string, (m?: unknown) => unknown> })
      .picker;
    expect(Object.keys(picker)).toEqual(["lastStream", "setLastStream"]);
    await picker.lastStream?.("local");
    await picker.setLastStream?.({ sump: "local", stream: "self" });
    expect(invoked.splice(0)).toEqual([
      ["picker:lastStream", "local"],
      ["picker:setLastStream", { sump: "local", stream: "self" }],
    ]);
    const menu = (exposed.correlate as { menu: Record<string, (m?: unknown) => unknown> }).menu;
    expect(Object.keys(menu)).toEqual(["action"]);
    await menu.action?.("zoom-in");
    expect(invoked.splice(0)).toEqual([["menu:action", "zoom-in"]]);
    const status = (exposed.correlate as { status: Record<string, (m?: unknown) => unknown> })
      .status;
    expect(Object.keys(status)).toEqual([
      "history",
      "add",
      "clear",
      "visible",
      "setVisible",
      "onNotice",
      "onVisibility",
    ]);
    await status.history?.();
    await status.add?.("hello");
    await status.clear?.();
    await status.visible?.();
    await status.setVisible?.(false);
    expect(invoked.splice(0)).toEqual([
      ["status:history"],
      ["status:add", "hello"],
      ["status:clear"],
      ["status:visible"],
      ["status:setVisible", false],
    ]);
    const stopNotice = status.onNotice?.(() => {}) as () => void;
    expect(listeners.has("status:notice")).toBe(true);
    stopNotice();
    expect(listeners.has("status:notice")).toBe(false);
    const sidebar = (
      exposed.correlate as {
        sidebar: Record<string, (m?: unknown) => unknown>;
      }
    ).sidebar;
    expect(Object.keys(sidebar)).toEqual(["get", "set", "action", "onLayout", "onRun", "onAsk"]);
    await sidebar.get?.();
    await sidebar.set?.({ width: 300 });
    await sidebar.action?.("about");
    expect(invoked.splice(0)).toEqual([
      ["sidebar:get"],
      ["sidebar:set", { width: 300 }],
      ["sidebar:action", "about"],
    ]);
    const runs: unknown[] = [];
    const stopRun = sidebar.onRun?.((name: unknown) => runs.push(name)) as () => void;
    listeners.get("sidebar:run")?.({}, "preferences");
    expect(runs).toEqual(["preferences"]);
    stopRun();
    expect(listeners.has("sidebar:run")).toBe(false);
    const stopLayout = sidebar.onLayout?.(() => {}) as () => void;
    expect(listeners.has("sidebar:layout")).toBe(true);
    stopLayout();
    const theme = (
      exposed.correlate as { theme: Record<string, (m?: unknown) => Promise<unknown>> }
    ).theme;
    expect(Object.keys(theme)).toEqual(["get", "set"]);
    await theme.get?.();
    await theme.set?.("dark");
    expect(invoked.splice(0)).toEqual([["theme:get"], ["theme:set", "dark"]]);
    expect(Object.keys(api.sump)).toEqual([
      "active",
      "states",
      "onState",
      "onActive",
      "plan",
      "provisionLocal",
      "provisionRemote",
      "join",
      "freePorts",
      "identityKey",
      "chooseFile",
      "list",
      "rename",
      "replaceKey",
      "switchTo",
      "uninstall",
      "audit",
      "request",
    ]);
    await api.sump.active();
    expect(invoked.shift()).toEqual(["sump:active"]);
    await api.sump.states();
    expect(invoked.shift()).toEqual(["sump:states"]);
    const heard: unknown[] = [];
    const stop = api.sump.onState((record) => heard.push(record));
    listeners.get("sump:state")?.({}, { id: "local", state: "active" });
    expect(heard).toEqual([{ id: "local", state: "active" }]);
    stop();
    expect(listeners.has("sump:state")).toBe(false);
    const message = { sump: "local", method: "GET", path: "/health" };
    await expect(api.sump.request(message)).resolves.toEqual({ ok: true, value: null });
    expect(invoked).toEqual([["sump:request", message]]);
  });
});
