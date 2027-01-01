"use strict";

/**
 * Preload bridge: the only path between the sandboxed renderer and the main
 * process. It exposes `window.correlate.theme` (`get()`, `set()`: the theme
 * choice, REQ-000018-sJpO9KMY) and `window.correlate.sump`, the renderer's only way to a
 * Sump (br-CONN-000008-sJpO9KMY): `active()` says which Sump this window is
 * on (br-SUMP-000010-sJpO9KMY), `states()` and `onState()` read the Sumps'
 * lifecycle states, never set them (br-SUMP-000011-sJpO9KMY), `plan()` and
 * `provisionLocal()`/`provisionRemote()` drive the Add Sump flow
 * (REQ-000014-sJpO9KMY), `list()`, `rename()`, `replaceKey()`, `switchTo()`
 * and `uninstall()` manage Sumps (REQ-000015-sJpO9KMY), `audit()` checks
 * them (REQ-000017-sJpO9KMY), and
 * `request()` names a Sump (by default the window's), a method and a path,
 * never a URL, and resolves to
 * `{ ok: true, value }` or `{ ok: false, error }` (see
 * `main/src/sump/ipc.ts`). Every call is time-bounded in the main process
 * (br-CONN-000005-sJpO9KMY). `window.correlate.sidebar` reads and changes the
 * sidebar's layout, shared by every window, and asks for its actions by name
 * (REQ-000021-sJpO9KMY). `window.correlate.status` reads and adds to the
 * notifications' History and shows or hides the status bar
 * (REQ-000022-sJpO9KMY). `window.correlate.menu.action()` runs a menu bar
 * entry by name on this window (REQ-000023-sJpO9KMY).
 * `window.correlate.picker` remembers the data-stream picker's last stream
 * per Sump (REQ-000026-sJpO9KMY). `window.correlate.stream` reads and sets
 * this window's active data source (REQ-000027-sJpO9KMY). `window.correlate.logs`
 * keeps the log panels' choices and runs Export .log (REQ-000029-sJpO9KMY);
 * `window.correlate.series` keeps each stream's containers' order and hidden
 * set (REQ-000030-sJpO9KMY); `window.correlate.live` the live view's
 * settings (REQ-000031-sJpO9KMY); `window.correlate.analysis` the analysis
 * view's open files, read by the main process (REQ-000033-sJpO9KMY);
 * `window.correlate.store` the projects the sidebar shows (correlate-sidebar Phase 2);
 * `window.correlate.opened` the files the OS hands the app (REQ-000036-sJpO9KMY);
 * `window.correlate.recording` the recording session (REQ-000037-sJpO9KMY).
 * `window.correlate.exports` captures and snapshots (REQ-000041-sJpO9KMY).
 * `window.correlate.events` event artifacts' downloads and firings (REQ-000046-sJpO9KMY).
 */
const { contextBridge, ipcRenderer } = require("electron");

/** Must match the channels in `main/src/sump/ipc.ts`. */
const SUMP_REQUEST_CHANNEL = "sump:request";
const SUMP_ACTIVE_CHANNEL = "sump:active";
const SUMP_STATES_CHANNEL = "sump:states";
const SUMP_STATE_EVENT = "sump:state";
const SUMP_ACTIVE_EVENT = "sump:activeChanged";
/** Must match the channels in `main/src/provision/upgrading.ts`. */
const SUMP_UPGRADES_CHANNEL = "sump:upgrades";
const SUMP_UPGRADES_EVENT = "sump:upgradesChanged";
/** Must match the channels in `main/src/update/ipc.ts`. */
const UPDATE_STATE_CHANNEL = "update:state";
const UPDATE_CHECK_CHANNEL = "update:check";
const UPDATE_DOWNLOAD_CHANNEL = "update:download";
const UPDATE_OPEN_CHANNEL = "update:open";
const UPDATE_CHANGED_EVENT = "update:changed";
/** Must match the channels in `main/src/provision/ipc.ts`. */
const PLAN_CHANNEL = "sump:plan";
const PROVISION_LOCAL_CHANNEL = "sump:provisionLocal";
const PROVISION_REMOTE_CHANNEL = "sump:provisionRemote";
const IDENTITY_KEY_CHANNEL = "sump:identityKey";
const CHOOSE_FILE_CHANNEL = "sump:chooseFile";
const JOIN_CHANNEL = "sump:join";
const FREE_PORTS_CHANNEL = "sump:freePorts";
const LIST_CHANNEL = "sump:list";
const RENAME_CHANNEL = "sump:rename";
const REPLACE_KEY_CHANNEL = "sump:replaceKey";
const SWITCH_CHANNEL = "sump:switch";
const UNINSTALL_CHANNEL = "sump:uninstall";
const AUDIT_CHANNEL = "sump:audit";
/** Must match the channels in `main/src/templates/ipc.ts`. */
const TEMPLATES_LIST_CHANNEL = "templates:list";
const TEMPLATES_SAVE_CHANNEL = "templates:save";
const TEMPLATES_UPDATE_CHANNEL = "templates:update";
const TEMPLATES_DELETE_CHANNEL = "templates:delete";
/** Must match the channels in `main/src/setup/ipc.ts`. */
const SETUP_OPEN_CHANNEL = "setup:open";
const SETUP_SAVE_CHANNEL = "setup:save";
const SETUP_RUN_CHANNEL = "setup:run";
const SETUP_RESUME_CHANNEL = "setup:resume";
const SETUP_STOP_CHANNEL = "setup:stop";
const SETUP_PROGRESS_CHANNEL = "setup:progress";
/** Must match the channels in `main/src/vault/ipc.ts`. */
const VAULT_STATE_CHANNEL = "vault:state";
const VAULT_CREATE_CHANNEL = "vault:create";
const VAULT_UNLOCK_CHANNEL = "vault:unlock";
/** Must match the channels in `main/src/theme.ts`. */
const THEME_GET_CHANNEL = "theme:get";
const THEME_SET_CHANNEL = "theme:set";
/** Must match the channels in `main/src/sidebar.ts`. */
const SIDEBAR_GET_CHANNEL = "sidebar:get";
const SIDEBAR_SET_CHANNEL = "sidebar:set";
const SIDEBAR_ACTION_CHANNEL = "sidebar:action";
const SIDEBAR_LAYOUT_EVENT = "sidebar:layout";
const SIDEBAR_RUN_EVENT = "sidebar:run";
const SIDEBAR_ASK_EVENT = "sidebar:ask";
/** Must match the channels in `main/src/notify.ts`. */
const STATUS_HISTORY_CHANNEL = "status:history";
const STATUS_ADD_CHANNEL = "status:add";
const STATUS_CLEAR_CHANNEL = "status:clear";
const STATUS_VISIBLE_CHANNEL = "status:visible";
const STATUS_SET_VISIBLE_CHANNEL = "status:setVisible";
const STATUS_NOTICE_EVENT = "status:notice";
const STATUS_VISIBILITY_EVENT = "status:visibility";
/** Must match the channel in `main/src/menu.ts`. */
const MENU_ACTION_CHANNEL = "menu:action";
/** Must match the channels in `main/src/picker.ts`. */
const PICKER_LAST_CHANNEL = "picker:lastStream";
const PICKER_SET_LAST_CHANNEL = "picker:setLastStream";
/** Must match the channels in `main/src/analysis/ipc.ts`. */
const ANALYSIS_LIST_CHANNEL = "analysis:list";
const ANALYSIS_REQUEST_CHANNEL = "analysis:request";
const ANALYSIS_CLOSE_CHANNEL = "analysis:close";
/** Must match the channels in `main/src/store/ipc.ts`. */
const STORE_CHANNELS = {
  get: "store:get",
  create: "store:create",
  load: "store:load",
  close: "store:close",
  select: "store:select",
  rename: "store:rename",
  remove: "store:remove",
  save: "store:save",
  refresh: "store:refresh",
  resolve: "store:resolve",
  open: "store:open",
  addPaths: "store:addPaths",
  importCttc: "store:importCttc",
  tracks: "store:tracks",
  setTrack: "store:setTrack",
  adopt: "store:adopt",
  revalidate: "store:revalidate",
  acceptSump: "store:acceptSump",
  relabelSump: "store:relabelSump",
  removeNamed: "store:removeNamed",
  removeMissing: "store:removeMissing",
  deleteSump: "store:deleteSump",
  leaveSump: "store:leaveSump",
  sumpUsers: "store:sumpUsers",
  keepSump: "store:keepSump",
  upgradeChild: "store:upgradeChild",
  upgradeSump: "store:upgradeSump",
  detachChild: "store:detachChild",
  newFolder: "store:newFolder",
  renameEntry: "store:renameEntry",
  moveEntries: "store:moveEntries",
  duplicate: "store:duplicate",
  trash: "store:trash",
  describe: "store:describe",
  folders: "store:folders",
  reveal: "store:reveal",
  exportProject: "store:exportProject",
  importProject: "store:importProject",
  exportSealed: "store:exportSealed",
  exportedKeys: "store:exportedKeys",
  revokeKey: "store:revokeKey",
  openTab: "store:openTab",
  adoptSump: "store:adoptSump",
  reconnectSump: "store:reconnectSump",
  hideSump: "store:hideSump",
  showSumps: "store:showSumps",
  activateTab: "store:activateTab",
  closeTab: "store:closeTab",
};
const STORE_CHANGED_EVENT = "store:changed";
const STORE_SHOWN_EVENT = "store:shown";
/** Must match the channels in `main/src/opened.ts`. */
const OPEN_TAKE_CHANNEL = "open:take";
const OPEN_FILES_EVENT = "open:files";
/** Must match the channels in `main/src/exports/ipc.ts`. */
const EXPORT_CAPTURE_CHANNEL = "export:capture";
const EXPORT_SAVE_SNAPSHOT_CHANNEL = "export:saveSnapshot";
const EXPORT_METRICS_CHANNEL = "export:metrics";
/** Must match the channels in `main/src/events/ipc.ts`. */
const EVENTS_DOWNLOAD_CHANNEL = "events:download";
const EVENTS_FIRED_EVENT = "events:fired";
/** Must match the channels in `main/src/recording/ipc.ts`. */
const RECORDING_CHANNELS = {
  get: "recording:get",
  start: "recording:start",
  pause: "recording:pause",
  stop: "recording:stop",
  resume: "recording:resume",
  discard: "recording:discard",
  changed: "recording:changed",
};
/** Must match the channels in `main/src/live.ts`. */
const LIVE_GET_CHANNEL = "live:get";
const LIVE_SET_CHANNEL = "live:set";
const LIVE_CHANGED_EVENT = "live:changed";
/** Must match the channels in `main/src/series.ts`. */
const SERIES_GET_CHANNEL = "series:get";
const SERIES_SET_CHANNEL = "series:set";
/** Must match the channels in `main/src/logs.ts`. */
const LOGS_PREFS_CHANNEL = "logs:prefs";
const LOGS_SET_PREFS_CHANNEL = "logs:setPrefs";
const LOGS_EXPORT_CHANNEL = "logs:export";
const LOGS_SHIP_CHANNEL = "logs:ship";
/** Must match the channels in `main/src/streams.ts`. */
const STREAM_ACTIVE_CHANNEL = "stream:active";
const STREAM_SET_ACTIVE_CHANNEL = "stream:setActive";
const STREAM_PROMOTE_CHANNEL = "streams:promote";

/** Listen on `channel`; returns the function that stops listening. */
function listen(channel, listener) {
  const handler = (_event, value) => listener(value);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

contextBridge.exposeInMainWorld("correlate", {
  /** Updates from published releases (FEAT-000102-sJpO9KMY); each answers the update state. */
  update: {
    state: () => ipcRenderer.invoke(UPDATE_STATE_CHANNEL),
    check: () => ipcRenderer.invoke(UPDATE_CHECK_CHANNEL),
    /** Download the newer release's installer, check it and open it: only after the user confirmed. */
    download: () => ipcRenderer.invoke(UPDATE_DOWNLOAD_CHANNEL),
    open: () => ipcRenderer.invoke(UPDATE_OPEN_CHANNEL),
    onChanged: (listener) => listen(UPDATE_CHANGED_EVENT, listener),
  },
  /** Sumps being upgraded, `{ [sumpId]: { to, by, since } }` (FEAT-000102-sJpO9KMY). */
  upgrades: {
    get: () => ipcRenderer.invoke(SUMP_UPGRADES_CHANNEL),
    onChanged: (listener) => listen(SUMP_UPGRADES_EVENT, listener),
  },
  theme: {
    /** The theme choice: "system", "light" or "dark". */
    get: () => ipcRenderer.invoke(THEME_GET_CHANNEL),
    /** Change the theme everywhere, remembered across runs (REQ-000018-sJpO9KMY). */
    set: (mode) => ipcRenderer.invoke(THEME_SET_CHANNEL, mode),
  },
  sump: {
    /** This window's active Sump, `{ id, name, kind }`, or null. */
    active: () => ipcRenderer.invoke(SUMP_ACTIVE_CHANNEL),
    /** Every Sump's lifecycle state (br-SUMP-000011-sJpO9KMY); read-only. */
    states: () => ipcRenderer.invoke(SUMP_STATES_CHANNEL),
    /** Hear each lifecycle change; returns the function that stops listening. */
    onState: (listener) => {
      const handler = (_event, record) => listener(record);
      ipcRenderer.on(SUMP_STATE_EVENT, handler);
      return () => ipcRenderer.removeListener(SUMP_STATE_EVENT, handler);
    },
    /** Hear this window's active Sump change (`{ id, name, kind }` or null); returns the stop. */
    onActive: (listener) => {
      const handler = (_event, sump) => listener(sump);
      ipcRenderer.on(SUMP_ACTIVE_EVENT, handler);
      return () => ipcRenderer.removeListener(SUMP_ACTIVE_EVENT, handler);
    },
    /** What the Add Sump flow offers: `{ firstRun, docker, offers, notices }`. */
    plan: () => ipcRenderer.invoke(PLAN_CHANNEL),
    /** Provision a Sump here; `{ switchTo: true }` moves this window to it once connected. */
    provisionLocal: (options) => ipcRenderer.invoke(PROVISION_LOCAL_CHANNEL, options),
    /**
     * Provision a Sump on a host over SSH: `{ sshTarget, sshPort, sumpPort, name, keyPem | keyFile,
     * image: { kind: "default" | "registry" | "file", ref, path }, switchTo, template }`; a
     * template's id sets its streams and events up on the new Sump (REQ-000114-sJpO9KMY).
     */
    provisionRemote: (details) => ipcRenderer.invoke(PROVISION_REMOTE_CHANNEL, details),
    /**
     * Join the host's running shared Sump that provisionRemote offered
     * (`answer.join`): `{ sshTarget, sshPort, sumpPort, name, keyPem | keyFile, switchTo }`;
     * or this machine's running Sump that provisionLocal offered (`answer.joinLocal`):
     * `{ local: true, sumpPort, switchTo }`;
     * `{ ok, id, already }` or `{ ok: false, step, message }` (FR-000368-sJpO9KMY).
     */
    join: (details) => ipcRenderer.invoke(JOIN_CHANNEL, details),
    /**
     * The next free Sump and log input ports on a host, for a private Sump
     * (FR-000375-sJpO9KMY): `{ sshTarget, sshPort, keyPem | keyFile }`.
     */
    freePorts: (details) => ipcRenderer.invoke(FREE_PORTS_CHANNEL, details),
    /** The app's own public key, for a host's authorized_keys: `{ ok, publicKey }`. */
    identityKey: () => ipcRenderer.invoke(IDENTITY_KEY_CHANNEL),
    /** A file chosen with the system's dialog: "key" or "image"; its path, or null. */
    chooseFile: (kind) => ipcRenderer.invoke(CHOOSE_FILE_CHANNEL, kind),
    /** The live Sumps, with their state and whether this window is on one. */
    list: () => ipcRenderer.invoke(LIST_CHANNEL),
    /** Rename a Sump: `{ id, name }`. */
    rename: (change) => ipcRenderer.invoke(RENAME_CHANNEL, change),
    /** Give a remote Sump a new SSH key, proven by a login first: `{ id, keyPem }`. */
    replaceKey: (change) => ipcRenderer.invoke(REPLACE_KEY_CHANNEL, change),
    /** Move this window to a Sump that answers: `{ id }`. */
    switchTo: (target) => ipcRenderer.invoke(SWITCH_CHANNEL, target),
    /** Uninstall a Sump, everything removed, once `{ id, confirmed: true }`. */
    uninstall: (target) => ipcRenderer.invoke(UNINSTALL_CHANNEL, target),
    /** Audit every known Sump now: `{ ok, results: [{ id, existence, ... }] }`. */
    audit: () => ipcRenderer.invoke(AUDIT_CHANNEL),
    /** Send one request to a Sump; resolves to its reply, never rejects. */
    request: (message) => ipcRenderer.invoke(SUMP_REQUEST_CHANNEL, message),
  },
  /** The setup wizard and its scripts (REQ-000128-sJpO9KMY). */
  setup: {
    /** Run Setup Script…: a script chosen and checked, `{ ok, file, script, ask, notes }` or `{ ok: false, problems }`. */
    open: () => ipcRenderer.invoke(SETUP_OPEN_CHANNEL),
    /** Save as Setup Script…: `{ script }`, with no secret. */
    save: (request) => ipcRenderer.invoke(SETUP_SAVE_CHANNEL, request),
    /** Run a setup: `{ script, secrets }`; answers when it ends. */
    run: (request) => ipcRenderer.invoke(SETUP_RUN_CHANNEL, request),
    /** Resume it from the failed step: `{ script, secrets }`. */
    resume: (request) => ipcRenderer.invoke(SETUP_RESUME_CHANNEL, request),
    /** Stop it after the step running. */
    stop: () => ipcRenderer.invoke(SETUP_STOP_CHANNEL),
    /** Each step's change, as the list of steps. */
    onProgress: (listener) => listen(SETUP_PROGRESS_CHANNEL, listener),
  },
  /** Sump templates (FEAT-000096-sJpO9KMY); each answers `{ ok, value }` or `{ ok: false, message }`. */
  templates: {
    /** Every template, by name. */
    list: () => ipcRenderer.invoke(TEMPLATES_LIST_CHANNEL),
    /** Save as Template…: `{ sump, name }`, copied from that Sump. */
    save: (request) => ipcRenderer.invoke(TEMPLATES_SAVE_CHANNEL, request),
    /** Change a template's fields: `{ id, change }`. */
    update: (request) => ipcRenderer.invoke(TEMPLATES_UPDATE_CHANNEL, request),
    /** Delete a template: `{ id }`. */
    remove: (request) => ipcRenderer.invoke(TEMPLATES_DELETE_CHANNEL, request),
  },
  /** The key vault's passphrase (BUG-000104-sJpO9KMY); create and unlock answer `{ ok }` or `{ ok: false, message }`. */
  vault: {
    /**
     * `{ state: "none" | "locked" | "unlocked", needsPassphrase, minLength }`;
     * `{ create: true }` also asks whether creating one needs a passphrase.
     */
    state: (request) => ipcRenderer.invoke(VAULT_STATE_CHANNEL, request),
    /** Create it: `{ passphrase, confirmation }` when it needs a passphrase. */
    create: (request) => ipcRenderer.invoke(VAULT_CREATE_CHANNEL, request),
    /** Unlock it for this run: `{ passphrase }`. */
    unlock: (request) => ipcRenderer.invoke(VAULT_UNLOCK_CHANNEL, request),
  },
  sidebar: {
    /** The sidebar's layout: `{ dock, lastDock, width, collapsed }`. */
    get: () => ipcRenderer.invoke(SIDEBAR_GET_CHANNEL),
    /** Change part of it, for every window: `{ ok, layout }` or `{ ok: false, message }`. */
    set: (change) => ipcRenderer.invoke(SIDEBAR_SET_CHANNEL, change),
    /** Ask for an entry's action by name; it runs in the main window. */
    action: (name, target) =>
      ipcRenderer.invoke(SIDEBAR_ACTION_CHANNEL, target ? { name, target } : name),
    /** Hear each change of the layout; returns the function that stops listening. */
    onLayout: (listener) => listen(SIDEBAR_LAYOUT_EVENT, listener),
    /** Hear the actions this window should run; returns the function that stops listening. */
    onRun: (listener) =>
      listen(SIDEBAR_RUN_EVENT, (value) =>
        typeof value === "string" ? listener(value) : listener(value?.name, value?.target),
      ),
    /** What the window showing the sidebar is asked to do: `new-project`, `load-project`. */
    onAsk: (listener) => listen(SIDEBAR_ASK_EVENT, listener),
  },
  status: {
    /** Every notification, oldest first: `[{ at, text }]`. */
    history: () => ipcRenderer.invoke(STATUS_HISTORY_CHANNEL),
    /** Add a message (plain text, at most 500 characters). */
    add: (text) => ipcRenderer.invoke(STATUS_ADD_CHANNEL, text),
    /** Forget every notification, for every window. */
    clear: () => ipcRenderer.invoke(STATUS_CLEAR_CHANNEL),
    /** Whether the status bar is shown. */
    visible: () => ipcRenderer.invoke(STATUS_VISIBLE_CHANNEL),
    /** Show or hide the status bar, remembered. */
    setVisible: (visible) => ipcRenderer.invoke(STATUS_SET_VISIBLE_CHANNEL, visible),
    /** Hear each new notification and each clear; returns the function that stops listening. */
    onNotice: (listener) => listen(STATUS_NOTICE_EVENT, listener),
    /** Hear the bar shown or hidden; returns the function that stops listening. */
    onVisibility: (listener) => listen(STATUS_VISIBILITY_EVENT, listener),
  },
  menu: {
    /** Run a menu bar entry by name ("reload", "zoom-in", "copy", ...) on this window. */
    action: (name) => ipcRenderer.invoke(MENU_ACTION_CHANNEL, name),
  },
  picker: {
    /** The stream last submitted in the data-stream picker on Sump `sump`, or null. */
    lastStream: (sump) => ipcRenderer.invoke(PICKER_LAST_CHANNEL, sump),
    /** Remember `{ sump, stream }` as the last stream submitted on that Sump. */
    setLastStream: (choice) => ipcRenderer.invoke(PICKER_SET_LAST_CHANNEL, choice),
  },
  stream: {
    /** This window's active data source on its Sump, or null. */
    active: () => ipcRenderer.invoke(STREAM_ACTIVE_CHANNEL),
    /** Make a stream this window's active one: `{ ok, stream }` or `{ ok: false, message }`. */
    setActive: (stream) => ipcRenderer.invoke(STREAM_SET_ACTIVE_CHANNEL, stream),
    /**
     * Promote an SSH stream to a secondary Sump on its host (REQ-000052):
     * `{ ok, secondary, catalog }` or `{ ok: false, message }`.
     */
    promote: (stream) => ipcRenderer.invoke(STREAM_PROMOTE_CHANNEL, { stream }),
  },
  analysis: {
    /** This window's open files and the shown one. */
    list: () => ipcRenderer.invoke(ANALYSIS_LIST_CHANNEL),
    /** One of the views' queries, answered from this window's open file. */
    request: (message) => ipcRenderer.invoke(ANALYSIS_REQUEST_CHANNEL, message),
    /** Back to live: the files stay open. */
    close: () => ipcRenderer.invoke(ANALYSIS_CLOSE_CHANNEL),
  },
  store: {
    /** The projects the sidebar shows: panels, selection, trees, the orphaned area. */
    get: () => ipcRenderer.invoke(STORE_CHANNELS.get),
    /** Create a project named `name`, in a new panel, selected. */
    create: (name) => ipcRenderer.invoke(STORE_CHANNELS.create, { name }),
    /** Show a stored project's panel. */
    load: (id) => ipcRenderer.invoke(STORE_CHANNELS.load, { id }),
    /** Take a panel away; the project stays in the store. */
    close: (id) => ipcRenderer.invoke(STORE_CHANNELS.close, { id }),
    /** Select a project, and one of its Sumps when given. */
    select: (id, sump) => ipcRenderer.invoke(STORE_CHANNELS.select, { id, sump }),
    /** Rename a project; its folder follows. */
    rename: (id, name) => ipcRenderer.invoke(STORE_CHANNELS.rename, { id, name }),
    /**
     * Delete a project; its metrics kept in the orphaned area. `options.children`:
     * per sub-Sump, "uninstall" or "detach" (FR-000340).
     */
    remove: (id, options) =>
      ipcRenderer.invoke(STORE_CHANNELS.remove, {
        id,
        ...(options?.children ? { children: options.children } : {}),
        ...(options?.takeOut ? { takeOut: options.takeOut } : {}),
      }),
    /** Save a project, or every one. */
    save: (id) => ipcRenderer.invoke(STORE_CHANNELS.save, { id }),
    /** Read the store and the folders again. */
    refresh: () => ipcRenderer.invoke(STORE_CHANNELS.refresh),
    /** Settle a conflict: "mine" or "disk". */
    resolve: (id, choice) => ipcRenderer.invoke(STORE_CHANNELS.resolve, { id, choice }),
    /** Show a file of the tree, by its ID, in the main window. */
    open: (id, options) =>
      ipcRenderer.invoke(STORE_CHANNELS.open, options?.tab === false ? { id, tab: false } : { id }),
    /** Show captures, downloads or files the OS handed the app; they join the selected project. */
    addPaths: (paths) => ipcRenderer.invoke(STORE_CHANNELS.addPaths, paths),
    /** Import cttc's files as correlate-app's (the open dialog), then show them. */
    importCttc: (into) => ipcRenderer.invoke(STORE_CHANNELS.importCttc, into),
    /** Migrate `.correlator` files into the store and show their panels. */
    adopt: (paths) => ipcRenderer.invoke(STORE_CHANNELS.adopt, paths),
    /** Ask a Sump (`sump`), or every Sump of the panels, for its streams and events now. */
    revalidate: (sump) => ipcRenderer.invoke(STORE_CHANNELS.revalidate, { sump }),
    /** Review the Change… (br-PROJ-000008): keep the identity `sump` answered with. */
    acceptSump: (sump) => ipcRenderer.invoke(STORE_CHANNELS.acceptSump, { sump }),
    /** Edit…'s name for a Sump or sub-Sump, in its project (FR-000392). */
    relabelSump: (sump, label) => ipcRenderer.invoke(STORE_CHANNELS.relabelSump, { sump, label }),
    /** Take a disabled stream or event (`kind`) out of its project. */
    removeNamed: (sump, kind, id) =>
      ipcRenderer.invoke(STORE_CHANNELS.removeNamed, { sump, kind, id }),
    /** Take a file gone from disk out of its project. */
    removeMissing: (id) => ipcRenderer.invoke(STORE_CHANNELS.removeMissing, { id }),
    /**
     * Uninstall a Sump, then take it out of its project; a parent's sub-Sumps
     * first, as `options.children` says (FR-000340); `options.takeOut` only
     * takes an unreachable Sump out, its sub-Sumps left orphaned (FR-000341).
     */
    deleteSump: (sump, options) =>
      ipcRenderer.invoke(STORE_CHANNELS.deleteSump, {
        sump,
        ...(options?.children ? { children: options.children } : {}),
        ...(options?.takeOut === true ? { takeOut: true } : {}),
        // Out of its project, left running on its host (FR-000444).
        ...(options?.leaveRunning === true ? { leaveRunning: true } : {}),
        // Remove Log Sump… of a kept Sump, by its deployer (FR-000414).
        ...(options?.removeKept === true ? { removeKept: true } : {}),
      }),
    /** Remove Log Sump… (FR-000369): the Sump removes this user, then it leaves its project. */
    leaveSump: (sump) => ipcRenderer.invoke(STORE_CHANNELS.leaveSump, { sump }),
    /** Who use a Sump (FR-000370): `{ ok, users, alone, owner }` or `{ ok: false, message }`. */
    sumpUsers: (sump) => ipcRenderer.invoke(STORE_CHANNELS.sumpUsers, { sump }),
    /** Keep on Host (FR-000414): the deployer keeps the Sump on its host, or not. */
    keepSump: (sump, kept) => ipcRenderer.invoke(STORE_CHANNELS.keepSump, { sump, kept }),
    /** Upgrade… a sub-Sump through its parent (FR-000338). */
    upgradeChild: (sump) => ipcRenderer.invoke(STORE_CHANNELS.upgradeChild, { sump }),
    /** Upgrade… a Sump on its host over SSH, to the app's version (FR-000391). */
    // `imageFile`: a local image file the upgrade loads instead of pulling (REQ-000130).
    upgradeSump: (sump, imageFile) =>
      ipcRenderer.invoke(STORE_CHANNELS.upgradeSump, { sump, imageFile }),
    /** Remove Sub-Sump…: detach a sub-Sump through its parent (FR-000339). */
    detachChild: (sump) => ipcRenderer.invoke(STORE_CHANNELS.detachChild, { sump }),
    /** The metric file explorer (REQ-000073): a folder made in the folder `row`. */
    newFolder: (row, name) => ipcRenderer.invoke(STORE_CHANNELS.newFolder, { row, name }),
    /** Rename a metric file or folder. */
    renameEntry: (row, name) => ipcRenderer.invoke(STORE_CHANNELS.renameEntry, { row, name }),
    /** Move metric files or folders into the folder `target`; `taken` answered unless `keepBoth`. */
    moveEntries: (rows, target, keepBoth) =>
      ipcRenderer.invoke(STORE_CHANNELS.moveEntries, { rows, target, keepBoth }),
    /** Duplicate a metric file or folder beside itself. */
    duplicate: (row) => ipcRenderer.invoke(STORE_CHANNELS.duplicate, { row }),
    /** Send a metric file or folder to the system trash. */
    trash: (row) => ipcRenderer.invoke(STORE_CHANNELS.trash, { row }),
    /** What a delete would say first: `{ name, folder, open }`. */
    describe: (row) => ipcRenderer.invoke(STORE_CHANNELS.describe, { row }),
    /** The folders a row can move to in its own area. */
    folders: (row) => ipcRenderer.invoke(STORE_CHANNELS.folders, { row }),
    /** Show a metric file or folder in the system's file manager. */
    reveal: (row) => ipcRenderer.invoke(STORE_CHANNELS.reveal, { row }),
    /** Write a project as an archive (.zip); the files it misses are answered unless `goOn`. */
    exportProject: (id, goOn) => ipcRenderer.invoke(STORE_CHANNELS.exportProject, { id, goOn }),
    /** Bring an archive in as a new project, under `name` if given; asks for the file unless given. */
    importProject: (file, name, key) =>
      ipcRenderer.invoke(STORE_CHANNELS.importProject, { file, name, key }),
    /** Write a project as an encrypted file; its key is in the answer, this once. */
    exportSealed: (id, options) =>
      ipcRenderer.invoke(STORE_CHANNELS.exportSealed, { id, ...options }),
    /** The keys exports made on a Sump's host. */
    exportedKeys: (sump) => ipcRenderer.invoke(STORE_CHANNELS.exportedKeys, { sump }),
    /** Take an export's key off a Sump's host. */
    revokeKey: (sump, key) => ipcRenderer.invoke(STORE_CHANNELS.revokeKey, { sump, key }),
    /** Open a tree row's tab (a project's on `sump` and `stream` if given), or activate it. */
    openTab: (row, sump, stream) =>
      ipcRenderer.invoke(STORE_CHANNELS.openTab, { row, sump, stream }),
    /** Add the main window's Sump, in no project, to the active tab's project. */
    adoptSump: () => ipcRenderer.invoke(STORE_CHANNELS.adoptSump),
    /** Reconnect an imported Sump, over SSH with a key file or the identity key. */
    reconnectSump: (sump, options) =>
      ipcRenderer.invoke(STORE_CHANNELS.reconnectSump, { sump, ...options }),
    /** Remove a Sump the other app set up from this app only. */
    hideSump: (sump) => ipcRenderer.invoke(STORE_CHANNELS.hideSump, { sump }),
    /** Show a project's Sumps removed from this app only again. */
    showSumps: (project) => ipcRenderer.invoke(STORE_CHANNELS.showSumps, { project }),
    /** Activate an open tab. */
    activateTab: (key) => ipcRenderer.invoke(STORE_CHANNELS.activateTab, { key }),
    /** Close a tab; a file's lets its data go. */
    closeTab: (key) => ipcRenderer.invoke(STORE_CHANNELS.closeTab, { key }),
    /** The shown file's tracks: `{ file, kept, tracks }`. */
    tracks: () => ipcRenderer.invoke(STORE_CHANNELS.tracks),
    /** Change one of the shown file's tracks: `{ container, delaySecs?, hidden? }`. */
    setTrack: (change) => ipcRenderer.invoke(STORE_CHANNELS.setTrack, change),
    /** Every change, in any window. */
    onChanged: (listener) => listen(STORE_CHANGED_EVENT, listener),
    /** The main window's open list, after a file was shown from the tree. */
    onShown: (listener) => listen(STORE_SHOWN_EVENT, listener),
  },
  exports: {
    /** Save `{ view, stream, containers, host, from, to }` as a `.recording`, where the user chooses. */
    capture: (request) => ipcRenderer.invoke(EXPORT_CAPTURE_CHANNEL, request),
    /** Save a snapshot `{ name, content, kind: "txt" | "json" }`, where the user chooses. */
    saveSnapshot: (snapshot) => ipcRenderer.invoke(EXPORT_SAVE_SNAPSHOT_CHANNEL, snapshot),
    /** Export the shown file `{ stats, logs, format, detail }`, where the user chooses (REQ-000042). */
    metrics: (request) => ipcRenderer.invoke(EXPORT_METRICS_CHANNEL, request),
  },
  events: {
    /** Save an artifact `{ artifact, name, size }` of the window's Sump, where the user chooses. */
    download: (artifact) => ipcRenderer.invoke(EVENTS_DOWNLOAD_CHANNEL, artifact),
    /** Called with each firing as the main process hears it; returns an unsubscribe. */
    onFired: (callback) => {
      const listener = (_event, firing) => callback(firing);
      ipcRenderer.on(EVENTS_FIRED_EVENT, listener);
      return () => ipcRenderer.removeListener(EVENTS_FIRED_EVENT, listener);
    },
  },
  recording: {
    /** The recording session's state. */
    get: () => ipcRenderer.invoke(RECORDING_CHANNELS.get),
    /** Start recording `{ stream, containers, host }` on this window's Sump, or resume. */
    start: (target) => ipcRenderer.invoke(RECORDING_CHANNELS.start, target),
    /** Pause: the segment saved to the scratch recording. */
    pause: () => ipcRenderer.invoke(RECORDING_CHANNELS.pause),
    /** Stop: then the save dialog. */
    stop: () => ipcRenderer.invoke(RECORDING_CHANNELS.stop),
    /** After a crash: resume from `"interruption"` or `"now"`. */
    resume: (from) => ipcRenderer.invoke(RECORDING_CHANNELS.resume, from),
    /** Abandon the recording, once the user confirmed (REQ-000039-sJpO9KMY). */
    discard: () => ipcRenderer.invoke(RECORDING_CHANNELS.discard),
    /** Hear the session change; returns the function that stops listening. */
    onChanged: (listener) => listen(RECORDING_CHANNELS.changed, listener),
  },
  opened: {
    /** The window is ready: the files the OS handed the app so far, and those ignored. */
    take: () => ipcRenderer.invoke(OPEN_TAKE_CHANNEL),
    /** Hear files handed later; returns the function that stops listening. */
    onFiles: (listener) => listen(OPEN_FILES_EVENT, listener),
  },
  live: {
    /** The live view's settings: windowSecs, liveTrack, liveTrackSecs, resumeSecs. */
    get: () => ipcRenderer.invoke(LIVE_GET_CHANNEL),
    /** Keep a part of them. */
    set: (change) => ipcRenderer.invoke(LIVE_SET_CHANNEL, change),
    /** Hear them change; returns the function that stops listening. */
    onChanged: (listener) => listen(LIVE_CHANGED_EVENT, listener),
  },
  appearance: {
    /** The Appearance pane's colors and styles, and the status bar's message time (REQ-000050). */
    get: () => ipcRenderer.invoke("appearance:get"),
    /** Keep a part of them. */
    set: (change) => ipcRenderer.invoke("appearance:set", change),
    /** Hear them change; returns the function that stops listening. */
    onChanged: (listener) => listen("appearance:changed", listener),
  },
  sumpLog: {
    /** A Sump's own log: `{ state, detail, lines: [{ at, level, text }] }` (REQ-000123). */
    get: (id) => ipcRenderer.invoke("sumplog:get", id),
    /** Hear each new line or state (`{ id, line }` or `{ id, state, detail }`); returns the stop. */
    onChanged: (listener) => listen("sumplog:changed", listener),
  },
  preferences: {
    /** The own log's `{ enabled, dir, current }`. */
    ownLog: () => ipcRenderer.invoke("ownlog:get"),
    /** Turn it on (asking for a folder) or off; its state after. */
    setOwnLog: (on) => ipcRenderer.invoke("ownlog:set", on),
    /** Hard Reset, after the system's confirmation: preferences only, then a relaunch. */
    hardReset: () => ipcRenderer.invoke("app:hardReset"),
    /** "Never use Docker on this computer": `{ refused, ask }`, `ask` on a first start. */
    docker: () => ipcRenderer.invoke("docker:get"),
    /** Keep the choice (true: never use Docker here); `{ ok, refused, ask }`. */
    setDocker: (refused) => ipcRenderer.invoke("docker:set", refused),
  },
  series: {
    /** A stream's containers' `{ order, hidden }` on this window's Sump. */
    get: (stream) => ipcRenderer.invoke(SERIES_GET_CHANNEL, stream),
    /** Keep `{ stream, order, hidden }`. */
    set: (arrangement) => ipcRenderer.invoke(SERIES_SET_CHANNEL, arrangement),
  },
  logs: {
    /** The log panels' order and whether the lanes are open. */
    prefs: () => ipcRenderer.invoke(LOGS_PREFS_CHANNEL),
    /** Remember `{ order }` or `{ lanesOpen }`. */
    setPrefs: (change) => ipcRenderer.invoke(LOGS_SET_PREFS_CHANNEL, change),
    /** Export .log `{ source, name, from, to, order }`: asks for the file first. */
    exportLog: (request) => ipcRenderer.invoke(LOGS_EXPORT_CHANNEL, request),
    /** Ship Logs: the local log files and the Sump's in one zip, asked where first (REQ-000049). */
    ship: () => ipcRenderer.invoke(LOGS_SHIP_CHANNEL),
  },
});
