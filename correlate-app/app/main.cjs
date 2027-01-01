"use strict";

/**
 * Electron main process for correlate-app.
 *
 * Opens the main window on the renderer bundle (`renderer/dist/bundle.js`,
 * built by `build/build-renderer.js`) and answers the renderer's Sump
 * requests through the Sump client (`main/dist/main.cjs`, built from
 * `main/src/` by `build/build-main.js`; br-CONN-000008-sJpO9KMY). It opens the
 * key vault and locks it when the app quits (br-VAULT-000004-sJpO9KMY), and the
 * instance catalog, giving each window its own active Sump
 * (br-SUMP-000001-sJpO9KMY, br-SUMP-000010-sJpO9KMY). The window
 * shell and menus come with Phase 4 of
 * `docs/roadmap/correlate-app-rewrite.md`. CommonJS, as in cttc and
 * correlator, because Electron's own module loads most reliably this way.
 */
const {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  Menu,
  nativeTheme,
  safeStorage,
  shell,
  webContents,
} = require("electron");
const path = require("node:path");
const {
  ActiveStreams,
  ActiveSumps,
  Auditor,
  connectSsh,
  defaultSettingsPath,
  diskDeps,
  markerDeps,
  fieldMenuTemplate,
  filesFromArgv,
  fileRequest,
  handleSumpRequest,
  Forwards,
  HealthProbe,
  IdentityCheck,
  SUMP_IDS_FILE,
  SumpIds,
  Inbox,
  Lifecycle,
  nativeMenuTemplate,
  Notifications,
  notifyLifecycle,
  SUMP_ACTIVE_EVENT,
  SUMP_STATE_EVENT,
  configuredSumps,
  OPEN_FILES_EVENT,
  OpenFiles,
  migrate,
  startStore,
  RECORDING_CHANGED_EVENT,
  RecordingSession,
  readMarker,
  openCatalog,
  openVault,
  vaultSafeStorage,
  registerMenuIpc,
  registerOpenIpc,
  registerAnalysisIpc,
  registerLiveIpc,
  registerLogsIpc,
  registerPickerIpc,
  registerExportIpc,
  registerRecordingIpc,
  registerStoreIpc,
  STORE_CHANGED_EVENT,
  STORE_SHOWN_EVENT,
  Workspace,
  followsOf,
  FileOps,
  Monitor,
  recoverUninstalls,
  uninstallSump,
  leaveSump,
  probeSump,
  registerSeriesIpc,
  registerProvisionIpc,
  registerSetupIpc,
  registerTemplatesIpc,
  registerVaultIpc,
  TEMPLATES_FILE,
  TemplateStore,
  templateApplier,
  readKeyFile,
  reconnectRemote,
  ImportedSumps,
  SEALED_EXTENSION,
  surveySumps,
  exportSealed,
  applySetup,
  listExportKeys,
  removeExportKey,
  registerSidebarIpc,
  registerStreamIpc,
  registerStatusIpc,
  registerSumpIpc,
  registerThemeIpc,
  runCommand,
  reloginWith,
  SessionTokens,
  shownTracks,
  Settings,
  SidebarHost,
  startForwards,
  writeAtomic,
  importCttc,
  logPrefs,
  FiringsFollower,
  registerEventsIpc,
  EVENTS_FIRED_EVENT,
  stream,
  download,
  OwnLog,
  parseOwnLogSettings,
  besideTheApp,
  captureConsole,
  windowError,
  followLocalSump,
  dockerFollow,
  registerShipIpc,
  fetchSumpLog,
  registerAppearanceIpc,
  registerPreferencesIpc,
  loadDockerPolicy,
  registerDockerPolicyIpc,
  releaseUnlessAsking,
  SumpLogBook,
  registerSumpLogIpc,
  startRemoteSumpLogs,
  readBuildInfo,
  sumpAbout,
  aboutText,
  request,
  registerPromoteIpc,
  PROMOTE_TIMEOUT_MS,
  identityPublicKey,
  joinChild,
  ChildReports,
  childrenOf,
  childHostState,
  childAddress,
  uninstallFailure,
  upgradeChild,
  detachChild,
  SumpVersions,
  upgradeRemote,
  upgradeState,
  SumpUpgrades,
  noticeText,
  SUMP_UPGRADES_CHANNEL,
  SUMP_UPGRADES_EVENT,
  Updates,
  registerUpdateIpc,
  UPDATE_CHANGED_EVENT,
} = require("./main/dist/main.cjs");

/** Each window's active Sump (br-SUMP-000010); set once the app is ready. */
let activeSumps;
/** Each window's active data source (REQ-000027). */
const activeStreams = new ActiveStreams();
/** Each window's open file, in the analysis view (REQ-033). */
const openFiles = new OpenFiles();
/** The projects the sidebar shows (correlate-sidebar Phase 2); set once the app is ready. */
let workspace = null;

// Files the OS hands the app (REQ-036): the app runs once; a second launch
// passes its files here and quits; macOS sends them as `open-file`, even
// before the app is ready. They wait for the main window, in order.
/**
 * Whether startup has finished, so a window can be opened: set just before
 * the first window opens, at the end of `whenReady`.
 */
let started = false;
const inbox = new Inbox((arrived) => mainWindow?.webContents.send(OPEN_FILES_EVENT, arrived));
// `CORRELATE_USER_DATA` names the app's own folder (the key vault, Chromium's
// data, the single-instance lock) instead of the OS's per-user one, as
// `CORRELATE_CATALOG` does the catalog's: a test's app then never opens the
// developer's (BUG-000101-sJpO9KMY). Set before the lock, which lives there.
if (process.env.CORRELATE_USER_DATA) {
  app.setPath("userData", path.resolve(process.env.CORRELATE_USER_DATA));
}
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", (_event, argv, workingDirectory) => {
    inbox.push(filesFromArgv(argv, workingDirectory, Boolean(process.defaultApp)));
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    } else if (started) {
      // macOS keeps the app running with no window: a second launch opens one,
      // as clicking the dock icon does, instead of doing nothing visible.
      createWindow();
    }
  });
}
app.on("open-file", (event, file) => {
  event.preventDefault();
  inbox.push(filesFromArgv(["app", file], "/", false));
});
inbox.push(filesFromArgv(process.argv, process.cwd(), Boolean(process.defaultApp)));
/** The main window, the one the sidebar's actions act on (REQ-000021). */
let mainWindow = null;
/** The guides' window, while it is open (REQ-000140). */
let helpWindow = null;
/** The Sumps by id, with their tokens, for About (set once the catalog is open). */
let aboutSumps = null;
/** The app's own log (REQ-048), from the start of `whenReady`. */
let ownLog = null;
/** The sidebar's layout and detached window (REQ-000021); set once the app is ready. */
let sidebar;

/** Sandboxed windows, with the preload bridge as their only link to Node. */
const WEB_PREFERENCES = {
  preload: path.join(__dirname, "preload.cjs"),
  contextIsolation: true,
  nodeIntegration: false,
  sandbox: true,
};

/** Send to every window. */
function broadcast(channel, value) {
  for (const window of BrowserWindow.getAllWindows()) window.webContents.send(channel, value);
}

/**
 * Cut, Copy, Paste and Select All on a right-click in an editable field;
 * Electron gives none by default (REQ-000023, as cttc's attachEditContextMenu).
 */
function attachFieldMenu(window) {
  // A window's uncaught errors go to the own log too (REQ-048).
  window.webContents.on("console-message", (event) => {
    const line = windowError(event);
    if (line) ownLog?.write("ERROR", line);
  });
  window.webContents.on("context-menu", (_event, params) => {
    const template = fieldMenuTemplate(params);
    if (template) Menu.buildFromTemplate(template).popup({ window });
  });
}

/**
 * About (REQ-051): the build (its stamp, or a development build with the
 * checkout's commit), the stack, and the main window's Sump (its version and
 * plugins, or why not), in the system's own message box with OK and Copy.
 */
async function showAbout() {
  const build = readBuildInfo(app.getAppPath(), app.getVersion());
  const stack = {
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
  };
  let sump = null;
  const id = mainWindow ? activeSumps?.get(mainWindow.webContents.id) : undefined;
  const target = id && aboutSumps ? aboutSumps(id) : undefined;
  if (target) {
    try {
      const health = await request(target, "GET", "/health", { timeoutMs: 5_000 });
      const plugins = await request(target, "GET", "/plugins", { timeoutMs: 5_000 }).catch(
        () => null,
      );
      sump = sumpAbout(target.name, health, plugins);
    } catch (error) {
      sump = { name: target.name, error: error.message };
    }
  }
  const text = aboutText(build, stack, sump, new Date().getFullYear());
  const options = {
    type: "info",
    title: `About ${app.name}`,
    message: app.name,
    detail: text,
    buttons: ["OK", "Copy"],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  };
  const { response } = mainWindow
    ? await dialog.showMessageBox(mainWindow, options)
    : await dialog.showMessageBox(options);
  if (response === 1) clipboard.writeText(`${app.name}\n${text}`);
}

/**
 * Help (REQ-000140): the guides, built into the app by `build/build-help.js`,
 * in one window of their own beside the main one. Its pages run no script and
 * reach nothing: a link out of the guides opens in the browser, web addresses
 * only. In VS Code the page asks the extension instead, which has its own.
 */
function showHelp() {
  if (helpWindow) {
    if (helpWindow.isMinimized()) helpWindow.restore();
    helpWindow.focus();
    return;
  }
  const window = new BrowserWindow({
    width: 940,
    height: 760,
    title: "correlate-app Help",
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      javascript: false,
    },
  });
  helpWindow = window;
  window.on("closed", () => {
    helpWindow = null;
  });
  const outside = (url) => {
    if (/^https?:/.test(url)) void shell.openExternal(url);
  };
  window.webContents.setWindowOpenHandler(({ url }) => {
    outside(url);
    return { action: "deny" };
  });
  window.webContents.on("will-navigate", (event) => {
    if (event.url.startsWith("file:")) return;
    event.preventDefault();
    outside(event.url);
  });
  window.loadFile(path.join(__dirname, "renderer", "dist", "help", "help.html"));
}

/** Create the main window. */
function createWindow() {
  const window = new BrowserWindow({
    width: 1280,
    height: 800,
    title: "correlate-app",
    webPreferences: WEB_PREFERENCES,
  });
  mainWindow = window;
  // A new window takes the files waiting for it (REQ-036).
  inbox.reset();
  // Each window has its own active Sump, starting on the last one used.
  const id = window.webContents.id;
  activeSumps?.open(id);
  window.on("closed", () => {
    activeSumps?.close(id);
    activeStreams.close(id);
    openFiles.close(id);
    if (mainWindow === window) {
      mainWindow = null;
      // The detached sidebar goes with the main window, and stays detached.
      sidebar?.shutDown();
      // So does help: it is no reason to keep the app running.
      helpWindow?.close();
    }
  });
  attachFieldMenu(window);
  window.loadFile(path.join(__dirname, "renderer", "index.html"));
  sidebar?.start();
}

/**
 * The detached sidebar's window (REQ-000021 Requirement 3): the same page,
 * showing only the sidebar; it has no active Sump of its own.
 */
function createSidebarWindow() {
  const window = new BrowserWindow({
    width: 260,
    height: 680,
    title: "correlate-app Sidebar",
    webPreferences: WEB_PREFERENCES,
  });
  attachFieldMenu(window);
  window.loadFile(path.join(__dirname, "renderer", "index.html"), { query: { view: "sidebar" } });
  return {
    close: () => {
      if (!window.isDestroyed()) window.close();
    },
    focus: () => window.focus(),
    onClosed: (listener) => window.on("closed", listener),
  };
}

app.whenReady().then(() => {
  // The theme first, so no window paints in the wrong one (REQ-000018).
  const settings = new Settings(defaultSettingsPath(process.env));
  // The own log, on by default next to the app, falling back once to the
  // data folder (br-DIAG-000001); everything the console says, and the local
  // Sump's container log, classified (br-DIAG-000003, REQ-048).
  ownLog = new OwnLog({
    read: () => parseOwnLogSettings(settings.part("ownLog")),
    write: (value) => settings.setPart("ownLog", value),
    defaultDir: app.isPackaged
      ? besideTheApp(process.execPath, process.platform)
      : app.getAppPath(),
    fallbackDir: app.getPath("userData"),
    warn: (text) => console.warn(text),
  });
  ownLog.start();
  captureConsole(ownLog);
  // "Never use Docker on this computer" (br-CONN-000010), before anything
  // here could run docker; said once per start in the own log. Never chosen,
  // Docker is held refused until the catalog says whether the first start asks.
  if (loadDockerPolicy(settings))
    console.log("Docker is not used on this computer (Preferences > Settings)");
  // Each installed Sump's log, for "Show Sump Log" (REQ-000123): the local
  // one's here; the remote ones' once the catalog and the vault are open.
  const sumpLogs = new SumpLogBook();
  const stopSumpLog = followLocalSump(ownLog, dockerFollow, {
    onLine: (line) => sumpLogs.add("local", line),
    onState: (following) =>
      sumpLogs.setState(
        "local",
        following ? "following" : "unreachable",
        following ? null : "the local Sump is not running",
      ),
  });
  app.on("will-quit", () => stopSumpLog());
  registerSumpLogIpc(ipcMain, sumpLogs, broadcast);
  nativeTheme.themeSource = settings.themeMode();
  // cttc's menu bar is drawn in the window; on macOS a minimal native menu
  // (app menu, Edit and Help) keeps the system shortcuts working (REQ-000023).
  const nativeMenu = nativeMenuTemplate(
    process.platform,
    app.name,
    () => void showAbout(),
    showHelp,
  );
  Menu.setApplicationMenu(nativeMenu ? Menu.buildFromTemplate(nativeMenu) : null);
  // The menus' About is the app's own (REQ-051), not Electron's panel.
  const menuApp = {
    quit: () => app.quit(),
    relaunch: () => app.relaunch(),
    exit: (code) => app.exit(code),
    showAboutPanel: () => void showAbout(),
    showHelp,
  };
  registerMenuIpc(ipcMain, (event) => BrowserWindow.fromWebContents(event.sender), menuApp);
  // The data-stream picker opens on the stream last edited on each Sump (REQ-000026).
  registerPickerIpc(ipcMain, settings);
  registerThemeIpc(ipcMain, settings, (mode) => {
    nativeTheme.themeSource = mode;
  });
  // The sidebar's layout, shared by the main window and the detached one;
  // About and Quit run here, every other action in the main window.
  sidebar = new SidebarHost(
    settings,
    {
      broadcast,
      sendToMain: (channel, value) => mainWindow?.webContents.send(channel, value),
      openDetached: createSidebarWindow,
    },
    {
      quit: () => app.quit(),
      about: () => void showAbout(),
    },
  );
  registerSidebarIpc(ipcMain, sidebar);
  app.on("before-quit", () => sidebar.shutDown());
  // Session tokens live in memory only: quitting forgets them (br-CONN-000004).
  // A refused token is renewed by logging in with the vault's SSH key
  // (br-CONN-000007).
  const tokens = new SessionTokens();
  // `CORRELATE_SAFE_STORAGE=off`: a passphrase vault, the keychain never asked (BUG-000108).
  const vault = openVault(app.getPath("userData"), vaultSafeStorage(safeStorage));
  // Its passphrase from the window where safe storage cannot be used (BUG-000104).
  registerVaultIpc(ipcMain, vault);
  // The instance catalog, ~/.correlate/catalog.db; a corrupt one is left
  // untouched and the app runs without it (br-SUMP-000001).
  const catalog = openCatalog(process.env);
  // Never chose about Docker and Sumps known (as before the preference):
  // Docker allowed at once; a first start keeps it refused until answered.
  const dockerPolicy = {
    settings,
    firstStart: () => (catalog?.list() ?? []).length === 0,
    log: (text) => console.log(text),
  };
  releaseUnlessAsking(dockerPolicy);
  // Every live remote Sump's log over SSH while the app runs (br-DIAG-000004),
  // kept in step with the catalog every 30 s, stopped at quit.
  const remoteSumpLogs = startRemoteSumpLogs({
    catalog,
    vault,
    connect: connectSsh,
    ownLog,
    book: sumpLogs,
  });
  app.on("will-quit", () => remoteSumpLogs.stop());
  activeSumps = new ActiveSumps(catalog);
  // A window whose Sump changes (provisioning, Switch, an uninstall moving it)
  // is told, so its status bar follows (BUG-000109).
  activeSumps.subscribe((windowId) => {
    const contents = webContents.fromId(windowId);
    if (contents && !contents.isDestroyed()) {
      contents.send(SUMP_ACTIVE_EVENT, activeSumps.describe(windowId));
    }
  });
  // Every Sump's lifecycle state, held here only; windows are told of each
  // change and can only read it (br-SUMP-000011).
  const lifecycle = new Lifecycle(catalog);
  // Remote Sumps are reached only through their SSH forward, each kept up in
  // the background (br-SUMP-000008, -000009, -000010).
  const forwards = new Forwards({ lifecycle });
  const sumps = configuredSumps(process.env, tokens, catalog, forwards);
  aboutSumps = sumps;
  startForwards(forwards, catalog, vault);
  lifecycle.subscribe((record) => {
    for (const window of BrowserWindow.getAllWindows()) {
      window.webContents.send(SUMP_STATE_EVENT, record);
    }
  });
  // After each successful connect, the other Sumps are audited in the
  // background; nothing is switched or added (br-SUMP-000005).
  // A sub-Sump is audited through its parent's GET /children/{id}, never
  // reached itself (REQ-000105). `askSump` is defined below; the audit first
  // runs after a connect, once this setup is done.
  const auditor = catalog
    ? new Auditor({
        catalog,
        vault,
        forwards,
        connect: connectSsh,
        askChild: (parentId, childId) =>
          askSump(parentId, `/children/${encodeURIComponent(childId)}`),
      })
    : undefined;
  const afterConnect = () => auditor?.soon();
  const relogin = reloginWith(vault, sumps, tokens, process.env, catalog, lifecycle, afterConnect);
  // Sumps being upgraded (FEAT-000102): their views' calls wait, their row
  // says so, a recording on one pauses and goes on after, every window told.
  const sumpUpgrades = new SumpUpgrades({
    changed: (id, notice) => {
      broadcast(SUMP_UPGRADES_EVENT, sumpUpgrades.all());
      storeChanged?.();
      if (notice) recording.upgradePaused(id, noticeText(notice));
      else recording.upgradeResumed(id);
    },
  });
  ipcMain.handle(SUMP_UPGRADES_CHANNEL, () => sumpUpgrades.all());
  registerSumpIpc(
    ipcMain,
    sumps,
    tokens,
    relogin,
    activeSumps,
    lifecycle,
    (id) => sumpUpgrades.wait(id),
    // As its project calls it, which a rename changes; else as the Sump list does.
    (id) => workspace?.sumpName(id) ?? catalog?.get(id)?.name,
  );
  // Sub-Sumps' states, from their parents' GET /children, read by the health
  // probe; a listed one the catalog does not know joins it, and its parent's
  // project if in none (FR-000324, br-SUMP-000011 as narrowed).
  const childReports = catalog
    ? new ChildReports({
        catalog,
        lifecycle,
        adopt: (entry, parentId) => {
          if (workspace?.adoptChild(parentId, entry.childId, entry.id, entry.name))
            storeChanged?.();
        },
        changed: () => storeChanged?.(),
        logger: console,
      })
    : undefined;
  /** The store's view has changed; set once the workspace exists. */
  let storeChanged = null;
  // Each window's active data source, on its active Sump (REQ-000027). A
  // recording is bound to the Sump and stream it started on: switching
  // never abandons it (br-REC-000001 as narrowed 2026-12-15, REQ-000079), so
  // no guard asks. The main window's choice is its active tab's (REQ-000080).
  registerStreamIpc(ipcMain, activeStreams, activeSumps, (window, stream) => {
    if (!workspace || window !== mainWindow?.webContents.id) return;
    workspace.tabStream(stream);
    broadcast(STORE_CHANGED_EVENT, workspace.view());
  });
  registerOpenIpc(ipcMain, inbox);
  // Each stream's containers: their order and those hidden (REQ-000030).
  registerSeriesIpc(ipcMain, settings, activeSumps);
  // The log panels' order and lanes, and Export .log: the save dialog
  // first, then the rows through the window's Sump (REQ-000029).
  registerLogsIpc(ipcMain, settings, {
    ask: async (event, defaultName) => {
      const window = BrowserWindow.fromWebContents(event.sender) ?? undefined;
      const options = {
        title: "Export .log",
        defaultPath: defaultName,
        filters: [{ name: "Log", extensions: ["log"] }],
      };
      const r = window
        ? await dialog.showSaveDialog(window, options)
        : await dialog.showSaveDialog(options);
      return r.canceled || !r.filePath ? null : r.filePath;
    },
    // In the analysis view, Export reads the window's open file (REQ-033).
    request: async (event, message) =>
      message.file
        ? fileRequest(openFiles, event.sender.id, message)
        : handleSumpRequest(
            message,
            sumps,
            tokens,
            relogin,
            activeSumps.get(event.sender.id),
            lifecycle,
          ),
  });
  // The analysis view: a cttc file opened read-only, its data answered here,
  // never sent to a Sump (REQ-033); the shown file's tracks' delays are its
  // project's (correlate-sidebar Phase 2).
  registerAnalysisIpc(ipcMain, openFiles, (window) => {
    if (!workspace) return {};
    const { tracks } = shownTracks(workspace, openFiles, window);
    return Object.fromEntries(Object.entries(tracks).map(([name, t]) => [name, t.delaySecs]));
  });
  const windowOfEvent = (event) => BrowserWindow.fromWebContents(event.sender) ?? undefined;
  // Notifications and their History, one feed for every window; a Sump a
  // window is on that is lost or comes back is notified (REQ-000022).
  const notifications = new Notifications();
  // The Sumps being uninstalled: not announced as lost while they go (BUG-000106).
  const uninstalling = new Set();
  notifyLifecycle(
    lifecycle,
    notifications,
    (id) => activeSumps.windowsOn(id).length > 0,
    (id) => catalog?.get(id)?.name ?? id,
    (id) => uninstalling.has(id),
  );
  registerStatusIpc(ipcMain, notifications, settings, broadcast);
  // The project store (correlate-sidebar Phases 1 and 2): its lock, the store
  // opened (read-only if another process has it), the `.correlator` projects
  // not migrated yet migrated once each, every problem and migration told in
  // the status bar; then the panels the sidebar shows, over it.
  // The app's own folder, and the project store's: the same, unless
  // CORRELATE_STORE_DIR names a store shared with another app (the VS Code
  // extension uses the desktop app's `~/.correlate`), which then keeps
  // what it has open in a session file of its own.
  const ownDir = path.dirname(defaultSettingsPath(process.env));
  const storeDir = process.env.CORRELATE_STORE_DIR
    ? path.resolve(process.env.CORRELATE_STORE_DIR)
    : ownDir;
  const sumpLabel = (id) => {
    const entry = catalog?.get(id);
    return entry ? (entry.sshTarget ?? entry.name) : undefined;
  };
  const legacy = settings.part("projects");
  const projectStore = startStore({
    dataDir: storeDir,
    ...(storeDir !== ownDir
      ? { sessionFile: path.join(ownDir, "session.yaml"), mergeFrom: ownDir }
      : {}),
    defaultProject: path.join(ownDir, "default.correlator"),
    recent: Array.isArray(legacy?.recent) ? legacy.recent.filter((f) => typeof f === "string") : [],
    labelOf: sumpLabel,
    notify: (text) => notifications.add(text),
    log: (text) => console.info(text),
  });
  // Who answers at each Sump's address (br-PROJ-000008, FEAT-000078):
  // identities kept in sump-ids.yaml beside the store, checked on each
  // /health; a Sump answering as another one is shown disabled.
  const identities = new IdentityCheck(new SumpIds(path.join(ownDir, SUMP_IDS_FILE)), {
    changed: () => storeChanged?.(),
    notify: (text) => notifications.add(text),
  });
  // Each Sump's version, as its /health answers, against the app's: a Sump
  // of another version "needs upgrading" (FR-000391).
  const sumpVersions = new SumpVersions();
  const withUpgrade = (id, record) => {
    const upgrade = upgradeState(catalog?.get(id), sumpVersions.get(id), app.getVersion());
    const withState = record && upgrade ? { ...record, ...upgrade } : record;
    // Being upgraded (FEAT-000102): a spinner, and no "not answering" meanwhile.
    const notice = sumpUpgrades.get(id);
    return withState && notice
      ? {
          ...withState,
          state: withState.state === "unreachable" ? "active" : withState.state,
          busy: noticeText(notice),
          needsUpgrade: false,
        }
      : withState;
  };
  // A remote Sump's address as the catalog has it (an archive's, and the
  // store's for the other app sharing it, REQ-000137); never a key.
  const describeSump = (id) => {
    const entry = catalog?.get(id);
    if (entry?.kind !== "remote" || !entry.sshTarget) return undefined;
    const target =
      entry.sshTarget.includes("@") || !entry.user
        ? entry.sshTarget
        : `${entry.user}@${entry.sshTarget}`;
    return { target, sshPort: entry.sshPort ?? 22, sumpPort: entry.sumpPort };
  };
  // The Sumps of encrypted project files, until connected (REQ-000149).
  const importedSumps = new ImportedSumps(path.dirname(projectStore.store.file), vault);
  workspace = new Workspace(projectStore.store, {
    // A project is not deleted while a recording runs on one of its Sumps.
    recordingOn: (ids) => {
      const state = recording.state();
      const sump = state.target?.sump;
      if (!sump || state.status === "idle" || !ids.includes(sump)) return null;
      return sumpLabel(sump) ?? sump;
    },
    // The Sump rows' marks (REQ-000069): ⏺ while a recording is not saved, the lifecycle's state.
    recordingSump: () => {
      const state = recording.state();
      return state.status === "idle" ? null : (state.target?.sump ?? null);
    },
    // A sub-Sump's state is its parent's report, "unknown" while the parent is silent (FR-000324).
    // A top Sump's, its lifecycle's state with its version against the app's (FR-000391).
    sumpState: (id) => childReports?.shown(id) ?? withUpgrade(id, lifecycle.get(id)),
    sumpMismatch: (id) => identities.reason(id),
    // The main window's Sump, for adding it to a project (REQ-000086).
    windowSump: () => {
      const id = mainWindow && !mainWindow.isDestroyed() ? mainWindow.webContents.id : null;
      return id === null ? null : (activeSumps?.get(id) ?? null);
    },
    sumpLabel,
    // A store shared with the other app (REQ-000137): its Sumps this app has
    // no entry for need Reconnect… here; every remote Sump's address is kept.
    known: (id) => !catalog || catalog.get(id) !== undefined,
    describe: describeSump,
    imported: (id) => importedSumps.view(id),
  });
  storeChanged = () => {
    workspace.recordRemotes();
    broadcast(STORE_CHANGED_EVENT, workspace.view());
  };
  workspace.recordRemotes();
  // Read-only, another app has the projects (REQ-000137): what it changes is
  // read again, and they are taken over once it lets go.
  if (projectStore.store.mode === "read-only") {
    const retry = setInterval(() => {
      if (projectStore.store.mode !== "read-only") return clearInterval(retry);
      if (projectStore.retake()) {
        clearInterval(retry);
        notifications.add(
          "The other correlate app let go of the projects: they can be changed here again.",
        );
        workspace.recordRemotes();
        storeChanged();
        return;
      }
      const before = JSON.stringify(projectStore.store.list());
      workspace.refresh();
      if (JSON.stringify(projectStore.store.list()) !== before) storeChanged();
    }, 10_000);
    retry.unref?.();
  }
  // The tabs of the last run (REQ-000080): those whose project or file is
  // gone left out, said once.
  for (const text of workspace.restoreTabs()) notifications.add(text);
  // A Sump's data sources and events, from the Sump itself (REQ-000069,
  // REQ-000072): one request each, logging in as a switch does.
  const askSump = (sump, path) =>
    handleSumpRequest(
      { sump, method: "GET", path, timeoutMs: 10_000 },
      sumps,
      tokens,
      relogin,
      undefined,
      lifecycle,
    );
  const sumpProblem = (error) =>
    error.kind === "login-needed"
      ? `Could not log in: ${error.message}`
      : error.kind === "refused"
        ? "Not connected on this run: its SSH forward is not up."
        : `Did not answer: ${error.message}`;
  const monitor = new Monitor(workspace, {
    ask: async (sump) => {
      const streams = await askSump(sump, "/streams");
      if (!streams.ok) return { ok: false, problem: sumpProblem(streams.error) };
      const events = await askSump(sump, "/events");
      if (!events.ok) return { ok: false, problem: sumpProblem(events.error) };
      return {
        ok: true,
        value: {
          streams: (streams.value?.streams ?? []).map((s) => ({ id: s.id, name: s.label ?? s.id })),
          events: (events.value?.events ?? []).map((e) => ({ id: e.id, name: e.name ?? e.id })),
          // The events turned off, shown so in the tree (FR-000395).
          off: (events.value?.events ?? []).filter((e) => e.enabled === false).map((e) => e.id),
          // The streams a sub-Sump collects: "via <host> (sub-Sump)" (FR-000324).
          via: Object.fromEntries(
            (streams.value?.streams ?? [])
              .filter((s) => typeof s.secondary?.host === "string")
              .map((s) => [s.id, s.secondary.host]),
          ),
          // What each collects, listed under its host (FR-000437).
          follows: followsOf(streams.value?.streams ?? []),
        },
      };
    },
    // Not a Sump that does not answer, is retired, or is being uninstalled.
    canAsk: (sump) => {
      // A sub-Sump is asked through its parent only (br-PROJ-000008 as narrowed).
      if (catalog?.get(sump)?.kind === "child") return false;
      // Not one answering as another Sump: its lists are not this one's.
      if (identities.mismatch(sump)) return false;
      const state = lifecycle.get(sump)?.state;
      if (state && state !== "active") return false;
      return (
        projectStore.store.ownerOfSump(sump)?.sumps.find((s) => s.id === sump)?.state === "active"
      );
    },
    changed: storeChanged,
  });
  // A Sump answering again is asked for its lists at once.
  lifecycle.subscribe((record) => {
    if (record.state === "active") void monitor.pass([record.id]);
  });
  // The metric file explorer (REQ-000073): deletes to the system trash, views
  // of what moves following it, of what is deleted closed first.
  const shownChanged = () => {
    const main = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
    if (main) main.webContents.send(STORE_SHOWN_EVENT, openFiles.list(main.webContents.id));
  };
  const fileOps = new FileOps(workspace, {
    trash: (file) => shell.trashItem(file),
    moved: (from, to) => {
      if (openFiles.rename(from, to).length > 0) shownChanged();
    },
    closing: (file) => {
      if (openFiles.closeUnder(file).length > 0) shownChanged();
    },
    isOpen: (file) => openFiles.showing(file),
  });
  // The first export's folder: Downloads, or the home folder where the system
  // cannot say where Downloads is (it throws on some Windows profiles).
  const downloadsFolder = () => {
    try {
      return app.getPath("downloads");
    } catch {
      return app.getPath("home");
    }
  };
  // The store's and provisioning's handlers, kept as well as registered, so
  // the setup wizard runs its steps through them, as the dialogs do
  // (REQ-000128, FR-000399).
  const appHandlers = new Map();
  const keptIpc = {
    handle: (channel, listener) => {
      appHandlers.set(channel, listener);
      ipcMain.handle(channel, listener);
    },
  };
  /** A live Sump of this app reached over SSH: whose host holds exported keys. */
  const remoteEntry = (id) => {
    const entry = catalog?.get(id);
    if (entry?.kind !== "remote" || entry.retiredAt !== undefined)
      throw new Error("That Sump is not reached over SSH from this app.");
    return entry;
  };
  const sealedDeps = () => ({
    hosts: remoteCtx,
    entry: (id) => {
      const entry = catalog?.get(id);
      return entry?.retiredAt === undefined ? entry : undefined;
    },
    call: remoteCtx.sumpCall,
    describe: describeSump,
    appVersion: app.getVersion(),
  });
  registerStoreIpc(keptIpc, workspace, openFiles, {
    fileOps,
    // Show in Finder / Explorer / Files (FR-000396).
    reveal: (file) => shell.showItemInFolder(file),
    // Check Again asks /health again; Review the Change… keeps who answered (br-PROJ-000008).
    identity: {
      recheck: (id) => probe.recheck(id),
      accept: (id) => identities.accept(id),
    },
    // Reconnecting an imported Sump (REQ-000087): one this machine knows at
    // that address, this machine's local Sump, or over SSH, let in there.
    reconnect: {
      known: (remote) => {
        const found = (catalog?.list() ?? []).find(
          (e) =>
            e.kind === "remote" &&
            e.retiredAt === undefined &&
            (e.sshTarget ?? "").toLowerCase() === remote.target.toLowerCase() &&
            (e.sshPort ?? 22) === remote.sshPort &&
            e.sumpPort === remote.sumpPort,
        );
        return found?.id ?? null;
      },
      local: () => {
        const entry = catalog?.get("local");
        return entry && entry.retiredAt === undefined ? entry.id : null;
      },
      remote: (remote, options) =>
        reconnectRemote(
          remoteCtx,
          {
            sshTarget: remote.target,
            sshPort: remote.sshPort,
            sumpPort: remote.sumpPort,
            name: options.name,
            hostKey: options.hostKey,
          },
          {
            keyPem: options.keyPem,
            accessKey: options.accessKey,
            ...(options.id ? { id: options.id } : {}),
          },
        ),
      label: (id) => catalog?.get(id)?.name,
      keyFile: (file) => readKeyFile(file),
    },
    // A tab opened from the detached sidebar shows in the main window, brought forward.
    focusMain: () => {
      if (!mainWindow || mainWindow.isDestroyed()) return;
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    },
    moved: (from, to) => {
      if (openFiles.rename(from, to).length > 0) shownChanged();
    },
    mainWindow: () => mainWindow?.webContents.id ?? null,
    broadcast,
    toMain: (channel, value) => mainWindow?.webContents.send(channel, value),
    // cttc import (REQ-055): files, and folders where the dialog allows both (macOS).
    askImport: async (event) => {
      const options = {
        title: "Import Metrics File",
        buttonLabel: "Import",
        properties: [
          "openFile",
          "multiSelections",
          ...(process.platform === "darwin" ? ["openDirectory"] : []),
        ],
        filters: [
          {
            name: "Recordings and metrics",
            extensions: ["recording", "track", "cttc-record", "cttc-metric"],
          },
        ],
      };
      const window = windowOfEvent(event);
      const r = window
        ? await dialog.showOpenDialog(window, options)
        : await dialog.showOpenDialog(options);
      return r.canceled ? [] : r.filePaths;
    },
    // Written beside each original, never over a file, the original only read.
    importCttc: (chosen) => importCttc(chosen),
    // Project archives (REQ-000074): saved where the last export went (the
    // Downloads folder the first time); a Sump's address from the catalog,
    // never a key.
    askExportPath: async (event, suggested) => {
      const last = settings.part("lastExportDir");
      const folder = typeof last === "string" && last ? last : downloadsFolder();
      const options = {
        title: "Export Project",
        defaultPath: path.join(folder, suggested),
        filters: [
          suggested.endsWith(`.${SEALED_EXTENSION}`)
            ? { name: "Encrypted project", extensions: [SEALED_EXTENSION] }
            : { name: "Project archive", extensions: ["zip"] },
        ],
      };
      const window = windowOfEvent(event);
      const r = window
        ? await dialog.showSaveDialog(window, options)
        : await dialog.showSaveDialog(options);
      if (r.canceled || !r.filePath) return null;
      settings.setPart("lastExportDir", path.dirname(r.filePath));
      return r.filePath;
    },
    askImportArchive: async (event) => {
      const options = {
        title: "Import Project",
        buttonLabel: "Import",
        properties: ["openFile"],
        filters: [{ name: "Project", extensions: [SEALED_EXTENSION, "zip"] }],
      };
      const window = windowOfEvent(event);
      const r = window
        ? await dialog.showOpenDialog(window, options)
        : await dialog.showOpenDialog(options);
      return r.canceled ? null : (r.filePaths[0] ?? null);
    },
    describeSump,
    // Encrypted project files, and the keys they carry (REQ-000149).
    sealed: {
      survey: (sumps) => surveySumps(sealedDeps(), sumps),
      write: (plan, surveyed, target) => exportSealed(sealedDeps(), plan, surveyed, target),
      imported: importedSumps,
      apply: (sump, setup, apiKeys) => applySetup(remoteCtx.sumpCall, sump, setup, apiKeys),
      keys: (sump) => listExportKeys(remoteCtx, remoteEntry(sump)),
      revoke: (sump, key) => removeExportKey(remoteCtx, remoteEntry(sump), key),
    },
    // `.correlator` files the OS hands the app: migrated once each (br-PROJ-000003).
    migrate: (files) =>
      migrate(
        projectStore.store,
        files.map((file) => ({ file, isDefault: false })),
        { labelOf: sumpLabel },
      ),
    monitor,
    // Deleting Sumps and projects (REQ-000071): the recording on the Sump
    // abandoned first, unsaved, as the confirmation named it
    // (br-REC-000001, REQ-000107), then the uninstall itself.
    uninstall: {
      abandonRecording: (sump) => recording.discardOn(sump),
      // A kept Sump is uninstalled only by its deployer's Remove Log Sump…;
      // a Delete is refused with `kept`, and only leaves the project (br-SUMP-000016).
      uninstall: async (sump, options) => {
        const r = await uninstallSump(remoteCtx, sump, {
          confirmed: true,
          removeKept: options?.removeKept === true,
        });
        if (r.ok) return { ok: true };
        const failed = { ok: false, message: uninstallFailure(r) || "it failed" };
        return r.kept === true ? { ...failed, kept: true } : failed;
      },
      // A sub-Sump upgraded or detached through its parent (FR-000338, FR-000339).
      upgrade: async (sump) => {
        const r = await upgradeChild(remoteCtx, sump);
        if (!r.ok) return { ok: false, message: `${r.step}: ${r.message}` };
        // The child as the parent answered it: no longer "needs upgrading".
        if (r.child) childReports?.reportChild(r.parentId, r.child);
        return { ok: true, version: r.child?.version ?? null };
      },
      // A Sump of a project upgraded on its host over SSH (FR-000391): its
      // version asked again at once.
      upgradeTop: async (sump, options) => {
        // Never back to an older version (FEAT-000102): a newer Sump waits for the app's update.
        const state = upgradeState(catalog?.get(sump), sumpVersions.get(sump), app.getVersion());
        if (state?.cannotUpgrade) return { ok: false, message: state.cannotUpgrade };
        const r = await upgradeRemote(remoteCtx, sump, {
          // This app's views on it pause too, until the new Sump answers (FEAT-000102).
          paused: (notice) => (notice ? sumpUpgrades.set(sump, notice) : sumpUpgrades.clear(sump)),
          // The image from a file chosen in the confirmation (REQ-000130).
          imageFile: options?.imageFile,
        });
        if (!r.ok) return { ok: false, message: `${r.step}: ${r.message}` };
        sumpVersions.forget(sump);
        void probe.recheck(sump);
        return { ok: true, version: typeof r.version === "string" ? r.version : null };
      },
      detach: async (sump) => {
        const r = await detachChild(remoteCtx, sump);
        return r.ok ? { ok: true } : { ok: false, message: `${r.step}: ${r.message}` };
      },
      // An unreachable parent is only taken out; its sub-Sumps stay orphaned,
      // with where each runs, for Reconnect… (FR-000341).
      reachable: (sump) => lifecycle.get(sump)?.state === "active",
      address: (sump) => childAddress(catalog?.get(sump), childReports?.shown(sump)?.stream),
      // An orphan's child entry, once removed or reconnected: retired, kept as history (FR-000341).
      retireChild: (sump) => {
        const entry = catalog?.get(sump);
        if (entry?.kind !== "child" || entry.retiredAt !== undefined) return;
        const state = lifecycle.get(sump)?.state;
        if (state && state !== "retired")
          lifecycle.move(sump, "retired", "orphan left the project");
        else catalog.retire(sump);
      },
      // A shared Sump (FEAT-000097): left by a user, and asked who use it
      // before its menu offers Delete (FR-000369, FR-000370).
      leave: async (sump) => {
        const r = await leaveSump(remoteCtx, sump);
        return r.ok ? { ok: true } : { ok: false, message: `${r.step}: ${r.message}` };
      },
      users: async (sump) => {
        const r = await remoteCtx.sumpCall({
          sump,
          method: "GET",
          path: "/users/summary",
          timeoutMs: 10_000,
        });
        if (!r.ok) return { ok: false, message: r.error.message };
        const v = r.value ?? {};
        return {
          ok: true,
          users: Number(v.users ?? 1),
          alone: v.alone !== false,
          owner: typeof v.owner === "string" ? v.owner : null,
          // A private Sump, and whether this user owns it (FR-000376-sJpO9KMY).
          private: v.private === true,
          mine: typeof v.owner === "string" && v.owner === v.you,
          // Who deployed it, and whether it is kept on its host (br-SUMP-000016).
          deployer: typeof v.deployer === "string" ? v.deployer : null,
          kept: v.kept === true,
          deployedByYou: typeof v.deployer === "string" && v.deployer === v.you,
        };
      },
      // Keep on Host, its deployer's (FR-000414): the Sump says who may.
      keep: async (sump, kept) => {
        const r = await remoteCtx.sumpCall({
          sump,
          method: "PUT",
          path: "/users/kept",
          body: { kept },
          timeoutMs: 10_000,
        });
        if (r.ok) return { ok: true };
        const detail = r.error.kind === "http" ? r.error.detail?.detail : undefined;
        return { ok: false, message: typeof detail === "string" ? detail : r.error.message };
      },
      changed: storeChanged,
      nameOf: (sump) => catalog.get(sump)?.name,
    },
  });
  // The live view's settings, every window told of a change (REQ-000031).
  registerLiveIpc(ipcMain, settings, broadcast);
  // The Appearance pane's colors and styles, and the status bar's message time (REQ-050).
  registerAppearanceIpc(ipcMain, settings, broadcast);
  // The Settings pane: the own log's switch (asking for a folder) and Hard
  // Reset, confirmed by the system, preferences only (REQ-050).
  // The Settings pane's "Never use Docker on this computer", which the first
  // start asks while no Sump is known (REQ-000122).
  registerDockerPolicyIpc(ipcMain, dockerPolicy);
  registerPreferencesIpc(ipcMain, {
    ownLog,
    settings,
    askFolder: async (event, start) => {
      const owner = BrowserWindow.fromWebContents(event.sender) ?? mainWindow;
      const options = {
        title: "Choose a folder for correlate-app's own logs",
        defaultPath: start ?? undefined,
        properties: ["openDirectory", "createDirectory"],
      };
      const r = owner
        ? await dialog.showOpenDialog(owner, options)
        : await dialog.showOpenDialog(options);
      return r.canceled || !r.filePaths[0] ? null : r.filePaths[0];
    },
    confirmReset: async (event) => {
      const owner = BrowserWindow.fromWebContents(event.sender) ?? mainWindow;
      const options = {
        type: "warning",
        buttons: ["Cancel", "Hard Reset"],
        defaultId: 0,
        cancelId: 0,
        message: "Hard Reset",
        detail:
          "This erases every correlate-app preference on this machine (theme, colors, live settings, window layout, recent projects) and relaunches the app. Your Sumps, keys, projects, recordings and log files are kept. This cannot be undone.",
      };
      const r = owner
        ? await dialog.showMessageBox(owner, options)
        : await dialog.showMessageBox(options);
      return r.response === 1;
    },
    relaunch: () => {
      app.relaunch();
      app.exit(0);
    },
  });
  // The recording session (REQ-037): one for the app; its segments come from
  // the Sump it started on, saved where the user chooses, joining the project.
  const dataDir = path.dirname(defaultSettingsPath(process.env));
  const recording = new RecordingSession({
    scratch: path.join(dataDir, "recording-in-progress.recording"),
    fetchSegment: (sump, query) =>
      handleSumpRequest(
        { sump, method: "GET", path: "/records/segment", query },
        sumps,
        tokens,
        relogin,
        undefined,
        lifecycle,
      ),
    ...diskDeps,
    // The marker follows the session for crash recovery (REQ-038).
    ...markerDeps(path.join(dataDir, "recording-marker.json")),
    askSave: async (suggested) => {
      // Into its Sump's project, no dialog (REQ-000068); asked only with no project.
      const target = workspace?.saveTarget(recording.state().target?.sump ?? null, suggested);
      if (target) return target;
      const options = {
        title: "Save Recording",
        defaultPath: path.join(workspace?.metricsDir() ?? dataDir, suggested),
        filters: [{ name: "Recordings", extensions: ["recording"] }],
      };
      const r = mainWindow
        ? await dialog.showSaveDialog(mainWindow, options)
        : await dialog.showSaveDialog(options);
      return r.canceled || !r.filePath ? null : r.filePath;
    },
    // A recording saved outside the store (no project) is copied into the
    // orphaned area, as an import (REQ-000073, ADR-000003).
    addToProject: (file) => {
      try {
        workspace?.importFile(file);
      } catch (error) {
        notifications.add(
          `The recording was saved but not copied into Kept Files: ${error.message}`,
        );
      }
      storeChanged();
    },
    notify: (text) => notifications.add(text),
    changed: (state) => broadcast(RECORDING_CHANGED_EVENT, state),
  });
  registerRecordingIpc(ipcMain, recording, (event) => activeSumps.get(event.sender.id));
  // Captures and snapshots (REQ-041): the destination asked first, then the
  // window's Sump or its shown file read, written atomically.
  const askSaveIn = async (event, options) => {
    const owner = BrowserWindow.fromWebContents(event.sender) ?? mainWindow;
    const defaultPath = path.join(workspace?.metricsDir() ?? dataDir, options.name);
    const r = owner
      ? await dialog.showSaveDialog(owner, { ...options, defaultPath })
      : await dialog.showSaveDialog({ ...options, defaultPath });
    return r.canceled || !r.filePath ? null : r.filePath;
  };
  registerExportIpc(ipcMain, {
    capture: (event) => ({
      // Into the live Sump's project, or the selected one's for a file's
      // slice, no dialog (REQ-000068); asked only with no project.
      askSave: (name, view) =>
        workspace?.saveTarget(view === "live" ? activeSumps.get(event.sender.id) : null, name) ??
        askSaveIn(event, {
          title: "Save Capture",
          name,
          filters: [{ name: "Recordings", extensions: ["recording"] }],
        }),
      fetchSegment: (query) => {
        const sump = activeSumps.get(event.sender.id);
        if (!sump)
          return Promise.resolve({ ok: false, error: { message: "this window has no Sump" } });
        return handleSumpRequest(
          { sump, method: "GET", path: "/records/segment", query },
          sumps,
          tokens,
          relogin,
          undefined,
          lifecycle,
        );
      },
      shownFile: () => openFiles.get(event.sender.id),
      write: (file, bytes) => writeAtomic(file, bytes),
    }),
    // The shown file's export (REQ-042): its containers not hidden in the
    // legend, its host when the host block is open, its tracks' delays.
    metrics: (event) => ({
      scope: () => {
        const window = event.sender.id;
        const file = openFiles.get(window);
        if (!file) return undefined;
        const { tracks } = shownTracks(workspace, openFiles, window);
        return {
          file,
          containers: file.containers.filter((name) => !tracks[name]?.hidden),
          host: logPrefs(settings).hostOpen,
          delays: Object.fromEntries(
            Object.entries(tracks).map(([name, t]) => [name, t.delaySecs ?? 0]),
          ),
        };
      },
      askSave: (name, format) =>
        askSaveIn(event, {
          title: "Export Metrics",
          name,
          filters: [
            format === "json"
              ? { name: "JSON", extensions: ["json"] }
              : { name: "Text", extensions: ["txt"] },
          ],
        }),
      write: (file, content) => writeAtomic(file, content),
    }),
    askSaveSnapshot: (event, name, kind) =>
      askSaveIn(event, {
        title: "Save Snapshot",
        name,
        filters: [
          kind === "json"
            ? { name: "JSON", extensions: ["json"] }
            : { name: "Text", extensions: ["txt"] },
        ],
      }),
    write: (file, content) => writeAtomic(file, content),
  });
  recording.startTicking();
  // A recording interrupted by a crash comes back paused, its choice offered
  // to the main window; its Sump known only if still in the catalog (REQ-038).
  void readMarker(path.join(dataDir, "recording-marker.json"), (text) =>
    notifications.add(text),
  ).then((marker) => {
    if (marker)
      recording.recover(
        marker,
        Boolean(catalog?.get(marker.target.sump) ?? marker.target.sump === "local"),
      );
  });
  // A Sump a window is on is probed every 5 s, the others every 30 s; each
  // probed Sump's GET /children gives its sub-Sumps' states (FR-000324).
  const probe = new HealthProbe(lifecycle, sumps, {
    inUse: () => activeSumps.inUse(),
    identity: (id, health) => {
      identities.seen(id, health);
      // Its version, the tree told when it changes (FR-000391).
      const was = sumpVersions.get(id);
      sumpVersions.seen(id, health);
      // An upgrade announced, or over once it answers without (FEAT-000102).
      sumpUpgrades.seen(id, health);
      if (sumpVersions.get(id) !== was) storeChanged?.();
    },
    children: childReports && {
      isChild: (id) => catalog?.get(id)?.kind === "child",
      report: (parentId, children) => childReports.report(parentId, children),
      read: async (parentId) => {
        const r = await askSump(parentId, "/children");
        if (r.ok) return childrenOf(r.value);
        // A Sump older than sub-Sumps has no such route: it has none.
        return r.error.kind === "http" && r.error.status === 404 ? [] : null;
      },
    },
  });
  probe.start();
  // The lists of the panels' Sumps now and every 60 s (REQ-000072); an
  // uninstall a stop cut off finished, put back or kept (REQ-000071).
  monitor.start();
  void recoverUninstalls(workspace, {
    isRetired: (id) => catalog?.get(id)?.retiredAt !== undefined,
    hostState: async (id) => {
      const entry = catalog?.get(id);
      // In a store shared with the other app (REQ-000137), a Sump this app
      // has no entry for may be that app's own uninstall: left to it.
      if (!entry) return storeDir === ownDir ? "gone" : "unknown";
      // A sub-Sump: asked of its parent, never reached directly (FR-000322).
      if (entry.kind === "child")
        return childHostState(
          await askSump(entry.parentId, `/children/${encodeURIComponent(entry.childId)}`),
        );
      const seen = await probeSump(
        { catalog, vault, forwards, connect: connectSsh },
        entry,
        10_000,
      );
      return seen.healthOk ? "there" : seen.portRefused ? "gone" : "unknown";
    },
  }).then((told) => {
    for (const text of told) notifications.add(text);
    if (told.length > 0) storeChanged();
    void monitor.pass();
  });
  // Startup plan and provisioning, for the Add Sump screens (REQ-000014).
  const remoteCtx = {
    run: runCommand,
    lifecycle,
    tokens,
    vault,
    env: process.env,
    appVersion: app.getVersion(),
    // The local Sump's compose project: its own in the real-Sump smoke tests
    // (REQ-000081), so they never touch the developer's local Sump.
    localProject: process.env.CORRELATE_LOCAL_PROJECT || undefined,
    catalog,
    active: activeSumps,
    pending: new Map(),
    uninstalling,
    resolve: sumps,
    forwards,
    afterConnect,
    audit: auditor ? () => auditor.run() : undefined,
    // A Sump asked through its session: a sub-Sump's parent (FR-000322).
    sumpCall: (message) => handleSumpRequest(message, sumps, tokens, relogin, undefined, lifecycle),
  };
  // Sump templates (FEAT-000096): templates.yaml beside the store, for every
  // project; saved from a Sump and set up on a new one through its session.
  const templatesCtx = {
    store: new TemplateStore(path.join(ownDir, TEMPLATES_FILE)),
    call: remoteCtx.sumpCall,
    sumpOf: (id) => catalog?.get(id),
    notify: (text) => notifications.add(text),
  };
  registerTemplatesIpc(ipcMain, templatesCtx);
  // The Add Log Sump dialog's file choosers (REQ-058): an SSH key, or a Sump image file.
  registerProvisionIpc(keptIpc, remoteCtx, {
    applyTemplate: templateApplier(templatesCtx),
    learnIdentity: async (id) => {
      const r = await remoteCtx.sumpCall({
        sump: id,
        method: "GET",
        path: "/health",
        timeoutMs: 10_000,
      });
      if (r.ok) identities.learn(id, r.value);
    },
    chooseFile: async (event, kind) => {
      const options =
        kind === "image"
          ? {
              title: "Sump image file",
              properties: ["openFile"],
              filters: [{ name: "Docker image (docker save)", extensions: ["tar", "gz", "tgz"] }],
            }
          : {
              title: "SSH private key",
              properties: ["openFile", "showHiddenFiles"],
              defaultPath: path.join(app.getPath("home"), ".ssh"),
            };
      const window = windowOfEvent(event);
      const r = window
        ? await dialog.showOpenDialog(window, options)
        : await dialog.showOpenDialog(options);
      return r.canceled ? null : (r.filePaths[0] ?? null);
    },
    // A Sump of another project is never offered; one chosen or made joins,
    // or is selected in, the selected project (br-PROJ-000004, br-SUMP-000010).
    projects: {
      check: (id) => {
        if (workspace.allowedSump(id) !== "other") return { ok: true };
        const owner = projectStore.store.ownerOfSump(id);
        return {
          ok: false,
          message: `That Sump belongs to the project ${owner?.name ?? "another"}.`,
        };
      },
      chosen: (id) => {
        if (workspace.allowedSump(id) === "free") workspace.adoptSump(id, sumpLabel(id) ?? id);
        else workspace.sumpChosen(id);
        storeChanged();
      },
    },
  });
  // The setup wizard and its scripts (REQ-000128): a script chosen, read and
  // saved here (the window never reads files); a run's steps through the
  // store's and provisioning's own handlers, its streams and events through
  // the Sump's session.
  // Updates from published releases (FEAT-000102, br-BUILD-000011): checked
  // at start and daily in a packaged app (or with CORRELATE_RELEASES_URL),
  // on demand from Help > Check for Updates…; nothing downloaded unconfirmed.
  const updates = new Updates({
    appVersion: app.getVersion(),
    platform: process.platform,
    arch: process.arch,
    downloads: () => {
      try {
        return app.getPath("downloads");
      } catch {
        return app.getPath("home");
      }
    },
    opener: {
      openPath: (file) => shell.openPath(file),
      showItemInFolder: (file) => shell.showItemInFolder(file),
    },
    changed: (state) => broadcast(UPDATE_CHANGED_EVENT, state),
    // Another release address only outside a packaged app (tests, development).
    ...(process.env.CORRELATE_RELEASES_URL && !app.isPackaged
      ? { url: process.env.CORRELATE_RELEASES_URL }
      : {}),
    log: (text) => console.warn(text),
  });
  registerUpdateIpc(ipcMain, updates);
  if (app.isPackaged || process.env.CORRELATE_RELEASES_URL) updates.start();

  registerSetupIpc(ipcMain, {
    invoke: async (channel, event, message) => {
      const handler = appHandlers.get(channel);
      if (!handler) return { ok: false, message: `No ${channel} here.` };
      return handler(event, message);
    },
    call: remoteCtx.sumpCall,
    projectNames: () => projectStore.store.names(),
    templates: () => {
      const listed = templatesCtx.store.list();
      return listed.ok ? listed.value : [];
    },
    chooseOpen: async (event) => {
      const options = {
        title: "Run Setup Script",
        properties: ["openFile"],
        filters: [{ name: "Setup script", extensions: ["yaml", "yml"] }],
      };
      const window = windowOfEvent(event);
      const r = window
        ? await dialog.showOpenDialog(window, options)
        : await dialog.showOpenDialog(options);
      return r.canceled ? null : (r.filePaths[0] ?? null);
    },
    chooseSave: async (event, suggested) => {
      // Documents may not exist (a new Windows profile): the home folder then.
      let folder = app.getPath("home");
      try {
        folder = app.getPath("documents");
      } catch {}
      const options = {
        title: "Save as Setup Script",
        defaultPath: path.join(folder, suggested),
        filters: [{ name: "Setup script", extensions: ["yaml", "yml"] }],
      };
      const window = windowOfEvent(event);
      const r = window
        ? await dialog.showSaveDialog(window, options)
        : await dialog.showSaveDialog(options);
      return r.canceled || !r.filePath ? null : r.filePath;
    },
    readFile: (file) => require("node:fs").readFileSync(file, "utf8"),
    writeFile: (file, text) => writeAtomic(file, text),
    fileExists: (file) => require("node:fs").existsSync(file),
    expandPath: (file) =>
      file === "~" || file.startsWith("~/") ? path.join(app.getPath("home"), file.slice(1)) : file,
    log: (line) => console.log(line),
  });
  // Add Sub-Sump… (FR-000324): the window's Sump creates a
  // sub-Sump for a stream, after the user's consent; it joins the catalog and
  // the store under its parent, with no connection of the app's own.
  registerPromoteIpc(ipcMain, (event) => ({
    sump: () => {
      const id = activeSumps.get(event.sender.id);
      return id ? sumps(id) : undefined;
    },
    publicKey: () => {
      if (vault.state === "none" && !vault.needsPassphrase()) vault.create();
      if (vault.state !== "unlocked") throw new Error("the key vault is locked");
      return identityPublicKey(vault);
    },
    post: (sump, path, body) =>
      request(sump, "POST", path, { body, timeoutMs: PROMOTE_TIMEOUT_MS }),
    join: (parentId, child) =>
      joinChild(
        {
          catalog,
          lifecycle,
          adopt: (entry, parent) => {
            if (workspace?.adoptChild(parent, entry.childId, entry.id, entry.name))
              storeChanged?.();
          },
        },
        parentId,
        child,
      ),
  }));
  // The passphrase's derived key lives only for the session.
  // Events' firings, from every Sump the app is logged in to (REQ-046, D7):
  // said in the status bar and its history, told to the windows.
  const firings = new FiringsFollower({
    sumps: () => tokens.sumps(),
    resolve: (id) => sumps(id),
    name: (id) => catalog?.get(id)?.name ?? id,
    open: (sump, streamPath, onEvent, options) => stream(sump, streamPath, onEvent, options),
    notify: (text) => notifications.add(text),
    told: (firing) => broadcast(EVENTS_FIRED_EVENT, firing),
  });
  firings.start();
  // An event's artifact, saved where the user chooses, checked before it is
  // written (REQ-046, cttc bug 26).
  registerEventsIpc(ipcMain, {
    askSave: (event, suggested) =>
      askSaveIn(event, {
        title: "Save Event Artifact",
        name: suggested,
        filters: [{ name: "Recordings", extensions: ["recording"] }],
      }),
    bytes: async (event, artifact) => {
      const id = activeSumps.get(event.sender.id);
      const sump = id ? sumps(id) : undefined;
      if (!sump) throw new Error("this window has no Sump");
      const chunks = [];
      await download(sump, `/artifacts/${artifact}`, (chunk) => {
        chunks.push(Buffer.from(chunk));
      });
      return Buffer.concat(chunks);
    },
    write: (file, bytes) => writeAtomic(file, bytes),
  });
  // Ship Logs (REQ-049): the own log's files and the window's Sump's log,
  // asked where first, the local files erased only on a yes.
  registerShipIpc(ipcMain, (event) => ({
    dir: () => {
      const current = ownLog.current();
      return current ? path.dirname(current) : ownLog.settings().dir;
    },
    current: () => ownLog.current(),
    sumpLog: () => {
      const id = activeSumps.get(event.sender.id);
      return fetchSumpLog(id ? sumps(id) : undefined, download);
    },
    askSave: (name) =>
      askSaveIn(event, {
        title: "Ship Logs",
        name,
        filters: [{ name: "Zip archive", extensions: ["zip"] }],
      }),
    confirmErase: async (count) => {
      const owner = BrowserWindow.fromWebContents(event.sender) ?? mainWindow;
      const options = {
        type: "question",
        buttons: ["Keep them", `Erase ${count} local log files`],
        defaultId: 0,
        cancelId: 0,
        message: "The logs are shipped.",
        detail: "Erase the local log files now in the zip? The file this run writes is kept.",
      };
      const r = owner
        ? await dialog.showMessageBox(owner, options)
        : await dialog.showMessageBox(options);
      return r.response === 1;
    },
    write: (file, bytes) => writeAtomic(file, bytes),
  }));
  app.on("will-quit", () => {
    // Unsaved project changes saved, the store's lock released.
    const storeProblem = projectStore.close();
    if (storeProblem) console.warn(storeProblem.text);
    firings.stopAll();
    probe.stop();
    forwards.stopAll();
    vault?.lock();
    catalog?.close();
  });
  started = true;
  createWindow();
  // macOS: re-open a window when the dock icon is clicked and none is open.
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

// Quit when every window is closed, except on macOS, where apps stay active.
app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
