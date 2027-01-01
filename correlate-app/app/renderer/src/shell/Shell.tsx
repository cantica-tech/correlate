/**
 * The app's shell (REQ-000021-sJpO9KMY): cttc's `#app-body`, the sidebar on
 * the side it docks to, its splitter, and the main content beside it; or, in
 * the detached window, the sidebar alone. The layout comes from the main
 * process and every change goes back to it, so both windows show the same.
 */
import {
  type MouseEvent as ReactMouseEvent,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { ChartBlock } from "../charts/ChartBlock.js";
import type { ViewState } from "../charts/viewState.js";
import { ContextMenu } from "../components/index.js";
import type { Artifact, SumpEvent } from "../events/api.js";
import { EventFormDialog } from "../events/EventFormDialog.js";
import { EventListDialog } from "../events/EventListDialog.js";
import { ExportMetricsDialog, type MetricsChoice } from "../exports/ExportMetricsDialog.js";
import { HelpProvider } from "../help/HelpProvider.js";
import { HelpView } from "../help/HelpView.js";
import { HelpContext } from "../help/helpContext.js";
import { Lanes } from "../logs/Lanes.js";
import { Panels, useLogPrefs } from "../logs/Panels.js";
import { IS_MAC, MenuBar } from "../menubar/MenuBar.js";
import { shortcutFor } from "../menubar/menus.js";
import { AbandonProvider, useConfirmAbandon } from "../recording/Abandon.js";
import { bandsAt, type Recorded, recordedOf } from "../recording/bands.js";
import { RecoveryDialog } from "../recording/RecoveryDialog.js";
import { Transport } from "../recording/Transport.js";
import { StatusBar } from "../statusbar/StatusBar.js";
import { AddSourceDialog } from "../streams/AddSourceDialog.js";
import { listStreams, pauseStream, setFollowed } from "../streams/api.js";
import { PromoteDialog } from "../streams/PromoteDialog.js";
import { RemoveDialog } from "../streams/RemoveDialog.js";
import { StreamsDialog } from "../streams/StreamsDialog.js";
import { setAppearance } from "../theme/appearance.js";
import type {
  CaptureRequest,
  LayoutChange,
  LiveSettings,
  OpenList,
  RecordingState,
  SetupScript,
  ShellBridge,
  ShowAnswer,
  SidebarLayout,
  SidebarTarget,
  SumpRequester,
  ThemeMode,
  UpdateState,
  UpgradeNotice,
  WorkspaceView,
} from "./bridge.js";
import { DelayDialog } from "./DelayDialog.js";
import { DockerQuestionDialog, offersNewSump } from "./DockerQuestionDialog.js";
import { inVsCode } from "./host.js";
import { NewSumpDialog } from "./NewSumpDialog.js";
import { PreferencesDialog } from "./PreferencesDialog.js";
import { type EditedSump, EditSumpDialog } from "./projects/EditSumpDialog.js";
import { UninstallSumpDialog } from "./projects/ProjectDialogs.js";
import { type NodeAction, ProjectsArea } from "./projects/ProjectsArea.js";
import { SetupWizard } from "./SetupWizard.js";
import { Sidebar } from "./Sidebar.js";
import { SumpLogTab } from "./SumpLogTab.js";
import { EmptyView, TabStrip } from "./TabStrip.js";
import { TemplatesDialog } from "./TemplatesDialog.js";
import { forgetTab, TabMemoryProvider } from "./tabMemory.js";
import { recordingBlock, stepTab } from "./tabs.js";
import { UpdateDialog } from "./UpdateDialog.js";

/** The splitter's bounds, as the main process checks them. */
const MIN_WIDTH = 120;
const MAX_WIDTH = 480;

/** Apply a change here at once; the main process's answer follows. */
function applyChange(layout: SidebarLayout, change: LayoutChange): SidebarLayout {
  return { ...layout, ...change };
}

/** The shell's props. */
export interface ShellProps {
  bridge: ShellBridge;
  /** The detached sidebar's window. */
  detached?: boolean;
}

/** The shell, asking before a recording is abandoned (REQ-000039-sJpO9KMY). */
export function Shell(props: ShellProps) {
  return (
    <HelpProvider bridge={props.bridge} detached={props.detached === true}>
      <AbandonProvider bridge={props.bridge}>
        <ShellBody {...props} />
      </AbandonProvider>
    </HelpProvider>
  );
}

/** The shell's body. */
function ShellBody({ bridge, detached = false }: ShellProps) {
  const [layout, setLayout] = useState<SidebarLayout | null>(null);
  const [preferences, setPreferences] = useState(false);
  const [theme, setTheme] = useState<ThemeMode>("system");
  const [statusBar, setStatusBar] = useState(true);
  const [live, setLive] = useState<LiveSettings | null>(null);
  const [streams, setStreams] = useState<"new" | "edit" | null>(null);
  /** The stream Choose Containers… opens on, from a stream node's menu (FR-000374-sJpO9KMY). */
  const [streamsOn, setStreamsOn] = useState<string | null>(null);
  /** Remove Data Source… open, and the stream it was asked for, if any. */
  const [removing, setRemoving] = useState<false | { stream?: string }>(false);
  const [promoting, setPromoting] = useState(false);
  /** The Add Log Sump dialog: closed, Add Log Sump…, or Join Log Sump… (FR-000377-sJpO9KMY). */
  const [newSump, setNewSump] = useState<false | "new" | "join">(false);
  /** The first start's Docker question (FR-000378-sJpO9KMY), in the main window only. */
  const [dockerAsk, setDockerAsk] = useState(false);
  /** The first start's Add Log Sump…, asked of the projects area (FR-000384-sJpO9KMY). */
  const [firstSump, setFirstSump] = useState(0);
  useEffect(() => {
    if (detached) return;
    void bridge.preferences?.docker?.().then((choice) => setDockerAsk(choice.ask));
  }, [bridge, detached]);
  /** Sump Templates… (REQ-000115-sJpO9KMY). */
  const [templatesOpen, setTemplatesOpen] = useState(false);
  /** The update state and Check for Updates… (FEAT-000102-sJpO9KMY). */
  const [update, setUpdate] = useState<UpdateState | null>(null);
  const [updateOpen, setUpdateOpen] = useState(false);
  useEffect(() => {
    if (detached || !bridge.update) return;
    let on = true;
    void bridge.update.state().then((s) => on && setUpdate(s));
    const stop = bridge.update.onChanged(setUpdate);
    return () => {
      on = false;
      stop();
    };
  }, [bridge, detached]);
  /** The window's Sump, and the Sumps being upgraded: its views paused (FEAT-000102-sJpO9KMY). */
  const [windowSump, setWindowSump] = useState<{ id: string; name: string } | null>(null);
  const [upgrades, setUpgrades] = useState<Record<string, UpgradeNotice>>({});
  useEffect(() => {
    let on = true;
    void bridge.sump.active().then((s) => on && setWindowSump(s));
    const stopActive = bridge.sump.onActive?.((s) => setWindowSump(s)) ?? (() => {});
    void bridge.upgrades?.get().then((u) => on && setUpgrades(u));
    const stopUpgrades = bridge.upgrades?.onChanged(setUpgrades) ?? (() => {});
    return () => {
      on = false;
      stopActive();
      stopUpgrades();
    };
  }, [bridge]);
  const paused = windowSump ? upgrades[windowSump.id] : undefined;
  /** The Setup Wizard: closed, empty, or filled from a script (REQ-000128-sJpO9KMY). */
  const [setup, setSetup] = useState<
    false | { script: SetupScript; ask: string[]; notes: string[] } | null
  >(false);
  // Events (REQ-000046-sJpO9KMY): the form (creating, or the event edited),
  // the list, and a version bumped by each firing or save.
  const [eventForm, setEventForm] = useState<{
    editing: SumpEvent | null;
    /** The containers a new event starts with (FR-000439-sJpO9KMY). */
    containers?: string[];
  } | null>(null);
  const [eventList, setEventList] = useState(false);
  const [eventsVersion, setEventsVersion] = useState(0);
  const [activeStream, setActiveStream] = useState<string | null>(null);
  const [streamsVersion, setStreamsVersion] = useState(0);
  // A stream or event changed: the views read again, and the window's Sump
  // is asked again for its lists (REQ-000069-sJpO9KMY).
  const streamsChanged = useCallback(() => {
    setStreamsVersion((v) => v + 1);
    void bridge.sump.active().then((s) => (s ? bridge.store?.revalidate?.(s.id) : undefined));
  }, [bridge]);
  // The Sump menu's Edit… and its chart commands (correlate-sidebar Phase 3).
  const [editing, setEditing] = useState<EditedSump | null>(null);
  /** The Sump the status bar's Uninstall Log Sump… asks about (REQ-000070-sJpO9KMY). */
  const [uninstalling, setUninstalling] = useState<{ id: string; name: string } | null>(null);
  const [chartCommand, setChartCommand] = useState<{
    kind: "capture" | "snapshot";
    seq: number;
  } | null>(null);
  /** Show Logs' container, until its panel is in view (FR-000439-sJpO9KMY). */
  const [reveal, setReveal] = useState<{ stream: string; container: string } | null>(null);
  const confirmAbandon = useConfirmAbandon();
  /** The dialogs' help, over what the main area shows (REQ-000145-sJpO9KMY). */
  const help = useContext(HelpContext);
  const showHelp = help.show;
  const logs = useLogPrefs(bridge);
  // A live view's pause countdown, held in the status bar (REQ-000031-sJpO9KMY).
  const [liveStatus, setLiveStatus] = useState("");
  // The window's open files and the one shown, null for live
  // (REQ-000033-sJpO9KMY, REQ-000034-sJpO9KMY), shown from the project
  // panels (correlate-sidebar Phase 2); `shown` counts every show, so each
  // one frames the file anew.
  const [open, setOpen] = useState<OpenList>({ files: [], active: null });
  const [shown, setShown] = useState(0);
  const [tracksVersion, setTracksVersion] = useState(0);
  // A track's right-click menu and its Delay… dialog (REQ-000035-sJpO9KMY Requirement 5).
  const [trackMenu, setTrackMenu] = useState<{ name: string; x: number; y: number } | null>(null);
  const [delaying, setDelaying] = useState<{ name: string; secs: number } | null>(null);
  // The recording session (REQ-000037-sJpO9KMY), and what Start would record.
  const [recording, setRecording] = useState<RecordingState["status"]>("idle");
  // The Sump it records from: its tab is its project's (REQ-000079-sJpO9KMY).
  const [recordingSump, setRecordingSump] = useState<string | null>(null);
  // The Export metrics dialog, of the shown file (REQ-000042-sJpO9KMY).
  const [exportOpen, setExportOpen] = useState(false);
  // Capture mode, said in the status bar while armed (REQ-000041-sJpO9KMY).
  const [captureArmed, setCaptureArmed] = useState(false);
  // What it has captured, banded on the live view (REQ-000040-sJpO9KMY).
  const [recorded, setRecorded] = useState<Recorded | null>(null);
  // A crash's interrupted recording, offered to resume until chosen or put off (REQ-000038-sJpO9KMY).
  const [interrupted, setInterrupted] = useState<{ sumpGone: boolean } | null>(null);
  const recordTarget = useRef<{ stream: string; containers: string[]; host: boolean } | null>(null);
  const analysis = open.files.find((f) => f.path === open.active) ?? null;
  const openRef = useRef(open);
  openRef.current = open;

  // The tabs (correlate-sidebar Phase 5, REQ-000077 to REQ-000080-sJpO9KMY),
  // as the main process keeps them in the store's view.
  const [workspace, setWorkspace] = useState<WorkspaceView | null>(null);
  useEffect(() => {
    if (detached || !bridge.store) return;
    let live = true;
    void bridge.store.get().then((v) => {
      if (live) setWorkspace(v);
    });
    const stop = bridge.store.onChanged(setWorkspace);
    return () => {
      live = false;
      stop();
    };
  }, [bridge, detached]);
  const tabs = workspace?.tabs ?? [];
  const activeKey = workspace?.activeTab ?? null;
  const activeTab = tabs.find((t) => t.key === activeKey) ?? null;
  // The latest active tab, for a shortcut pressed before the next render
  // (Ctrl+W twice in a row closes two tabs, not the same one twice).
  const activeKeyRef = useRef(activeKey);
  activeKeyRef.current = activeKey;
  const tabPanel = activeTab?.project
    ? workspace?.panels.find((p) => p.id === activeTab.project)
    : undefined;
  /** The active project tab's Sump: its project's selected one. */
  const tabSump =
    activeTab?.kind === "project" ? (tabPanel?.sumps.find((s) => s.selected)?.id ?? null) : null;
  /** The tab whose view is ready (its Sump switched to, or its file read), and why one is not. */
  const [shownKey, setShownKey] = useState<string | null>(null);
  const [tabProblem, setTabProblem] = useState<{ key: string; text: string } | null>(null);
  // Each tab's kept view state (REQ-000078-sJpO9KMY): its time window, and what its components keep.
  const viewStates = useRef(new Map<string, ViewState>()).current;
  const tabMemory = useRef(new Map<string, unknown>()).current;
  const keepTabView = useCallback(
    (state: ViewState) => {
      if (activeKey) viewStates.set(activeKey, state);
    },
    [activeKey, viewStates],
  );
  // The recording's tab: the loaded project holding its Sump (REQ-000079-sJpO9KMY).
  const recordingPanel =
    recording !== "idle" && recordingSump
      ? workspace?.panels.find((p) => p.sumps.some((s) => s.id === recordingSump))
      : undefined;
  const recordingLabel = recordingPanel?.sumps.find((s) => s.id === recordingSump)?.label;
  const recordingTab = recordingPanel ? `p:${recordingPanel.id}` : null;
  /** Why the active tab cannot act on the recording, or null when it can. */
  const recordBlock = recordingBlock(
    activeTab,
    recordingPanel
      ? {
          project: recordingPanel.id,
          projectName: recordingPanel.name,
          sump: recordingLabel ?? "a Sump",
        }
      : null,
  );
  // The live view, kept while a file is shown, restored on the way back.
  const liveView = useRef<ViewState | null>(null);
  const keepLiveView = useCallback((state: ViewState) => {
    liveView.current = state;
  }, []);

  /** A file was shown (or refused): the open list taken, each refusal said, the view framed anew. */
  const takeShown = useCallback(
    (r: ShowAnswer | undefined) => {
      if (!r) return;
      for (const why of r.refused) void bridge.status.add(why);
      for (const warning of r.warnings) void bridge.status.add(warning);
      if (!r.ok && !r.cancelled && r.message) void bridge.status.add(r.message);
      setOpen(r.open);
      if (r.ok && r.open.active) {
        setShown((n) => n + 1);
        setLiveStatus("");
      }
    },
    [bridge],
  );
  // The open files at start; then each file shown from the tree, from either window.
  useEffect(() => {
    if (detached) return;
    void bridge.analysis?.list().then(setOpen);
    return bridge.store?.onShown((list) => {
      setOpen(list);
      if (list.active) {
        setShown((n) => n + 1);
        setLiveStatus("");
      }
    });
  }, [bridge, detached]);

  /**
   * Files the OS handed the app (REQ-000036-sJpO9KMY): `.correlator`
   * projects migrated into the store, once each, their panels shown
   * (br-PROJ-000003-sJpO9KMY); captures shown, joining the selected project.
   */
  const received = useCallback(
    (got: { files: string[]; ignored: string[] }) => {
      for (const file of got.ignored)
        void bridge.status.add(`Not a project or a recording: ${file}`);
      const projects = got.files.filter((f) => f.toLowerCase().endsWith(".correlator"));
      const captures = got.files.filter((f) => !f.toLowerCase().endsWith(".correlator"));
      if (projects.length > 0)
        void bridge.store?.adopt(projects).then((r) => {
          if (r.message) void bridge.status.add(r.message);
        });
      if (captures.length > 0) void bridge.store?.addPaths(captures).then(takeShown);
    },
    [bridge, takeShown],
  );
  // Taken once the window is ready; later ones as they come.
  const receivedRef = useRef(received);
  receivedRef.current = received;
  useEffect(() => {
    if (detached || !bridge.opened) return;
    void bridge.opened.take().then((a) => receivedRef.current(a));
    return bridge.opened.onFiles((a) => receivedRef.current(a));
  }, [bridge, detached]);
  // cttc import (REQ-000055-sJpO9KMY): the summary said, the files shown.
  const importCttc = useCallback(
    () =>
      void bridge.store?.importCttc().then((r) => {
        takeShown(r);
        if (r.ok && r.message) void bridge.status.add(r.message);
      }),
    [bridge, takeShown],
  );
  /**
   * Run Setup Script… (FR-000400-sJpO9KMY): a script chosen and checked by the
   * main process opens the wizard filled from it; a refused one says why.
   */
  const runSetupScript = useCallback(async () => {
    const r = await bridge.setup?.open();
    if (!r) return void bridge.status.add("Setup scripts are not available here");
    if (r.ok) return setSetup({ script: r.script, ask: r.ask, notes: r.notes });
    if (!r.cancelled)
      void bridge.status.add(`The setup script is refused: ${r.problems.join("; ")}`);
  }, [bridge]);
  /** Save the selected project (File > Save Project, Ctrl+S). */
  const saveSelected = useCallback(async () => {
    const view = await bridge.store?.get();
    // The active tab's project (design section 6), else the selected one.
    const tab = view?.tabs?.find((t) => t.key === view.activeTab);
    const panel = view?.panels.find((p) => p.id === (tab?.project ?? view.selected));
    if (!bridge.store || !panel) return void bridge.status.add("No project is selected to save");
    const r = await bridge.store.save(panel.id);
    void bridge.status.add(
      r.ok
        ? `Saved ${panel.name}.`
        : `${panel.name} was not saved, its changes are kept: ${r.message ?? "the store refused"}`,
    );
  }, [bridge]);
  /**
   * Save Project's shortcut in the detached sidebar, whose window has no menu
   * bar to run it; the other shortcuts act on the main window (BUG-000124-sJpO9KMY).
   */
  useEffect(() => {
    if (!detached) return;
    const keys = (event: KeyboardEvent) => {
      if (shortcutFor(event, IS_MAC) !== "save-project") return;
      event.preventDefault();
      void saveSelected();
    };
    window.addEventListener("keydown", keys);
    return () => window.removeEventListener("keydown", keys);
  }, [detached, saveSelected]);
  /**
   * A project tab's Sump becomes the window's (br-SUMP-000010-sJpO9KMY). A
   * recording is bound to its own Sump, so nothing is asked
   * (br-REC-000001 as narrowed 2026-12-15, REQ-000079-sJpO9KMY).
   */
  const goToSump = useCallback(
    async (sump: string): Promise<{ ok: boolean; message?: string }> => {
      const current = await bridge.sump.active();
      if (current?.id === sump) return { ok: true };
      const r = await bridge.sump.switchTo({ id: sump });
      if (!r.ok) return { ok: false, message: r.message };
      streamsChanged();
      return { ok: true };
    },
    [bridge, streamsChanged],
  );
  /** The detached sidebar asked for the selected project's Sump. */
  const goToSelectedSump = useCallback(async () => {
    const view = await bridge.store?.get();
    const sump = view?.panels.find((p) => p.id === view.selected)?.sumps.find((s) => s.selected);
    if (sump) await goToSump(sump.id);
  }, [bridge, goToSump]);

  /**
   * Show the active tab (REQ-000077, REQ-000078-sJpO9KMY): a project tab's
   * Sump and stream become the window's and the live view is shown; a file
   * tab's file is read if needed and shown; with no tab, nothing. Only the
   * shown tab's view is mounted, so background tabs neither poll nor draw.
   */
  // biome-ignore lint/correctness/useExhaustiveDependencies: the tab's identity, Sump, stream and file drive it.
  useEffect(() => {
    if (detached || !workspace) return;
    let cancelled = false;
    const tab = activeTab;
    const done = (problem?: string) => {
      if (cancelled || !tab) return;
      setTabProblem(problem ? { key: tab.key, text: problem } : null);
      setShownKey(tab.key);
    };
    void (async () => {
      if (!tab) {
        if (openRef.current.active) void bridge.analysis?.close();
        setOpen((o) => ({ ...o, active: null }));
        setShownKey(null);
        return;
      }
      if (tab.kind === "metric") {
        if (tab.path && openRef.current.active !== tab.path) {
          const r = await bridge.store?.open(tab.key, { tab: false });
          if (r && !r.ok) return done(r.message ?? `${tab.label} could not be read.`);
        }
        return done();
      }
      if (openRef.current.active) {
        void bridge.analysis?.close();
        setOpen((o) => ({ ...o, active: null }));
      }
      if (!tabSump) return done();
      const went = await goToSump(tabSump);
      if (!went.ok) return done(went.message ?? "Its Sump cannot be reached now.");
      if (tab.stream && (await bridge.stream?.active()) !== tab.stream) {
        const r = await bridge.stream?.setActive(tab.stream);
        if (r?.ok) streamsChanged();
      }
      done();
    })();
    return () => {
      cancelled = true;
    };
  }, [activeKey, tabSump, activeTab?.stream, activeTab?.path, workspace !== null, detached]);

  // Capture mode is the shown view's: another tab disarms it (REQ-000079-sJpO9KMY).
  const lastKey = useRef(activeKey);
  useEffect(() => {
    if (lastKey.current === activeKey) return;
    lastKey.current = activeKey;
    setCaptureArmed((armed) => {
      if (armed) void bridge.status.add("Capture mode is off: another tab is shown.");
      return false;
    });
  }, [activeKey, bridge]);

  /** Activate a tab. */
  const activateTab = useCallback((key: string) => void bridge.store?.activateTab?.(key), [bridge]);
  /** Close a tab (REQ-000080-sJpO9KMY); a recording in it goes on, said. */
  const closeTab = useCallback(
    async (key: string) => {
      const tab = tabs.find((t) => t.key === key);
      const r = await bridge.store?.closeTab?.(key);
      if (r && !r.ok) return void bridge.status.add(r.message ?? "The tab was not closed.");
      forgetTab(tabMemory, key);
      viewStates.delete(key);
      if (tab && key === recordingTab)
        void bridge.status.add(
          `The recording on ${recordingLabel ?? "its Sump"} continues; ${tab.label} shows ⏺.`,
        );
    },
    [bridge, tabs, tabMemory, viewStates, recordingTab, recordingLabel],
  );
  /** The next or previous tab (Ctrl+Tab, Ctrl+Shift+Tab; Ctrl on macOS too). */
  useEffect(() => {
    if (detached) return;
    const keys = (event: KeyboardEvent) => {
      // In VS Code, Ctrl+Tab moves between its editors (REQ-000133-sJpO9KMY).
      if (inVsCode() || !event.ctrlKey || event.key !== "Tab" || tabs.length === 0) return;
      event.preventDefault();
      const next = stepTab(tabs, activeKey, event.shiftKey ? -1 : 1);
      if (next) activateTab(next.key);
    };
    window.addEventListener("keydown", keys);
    return () => window.removeEventListener("keydown", keys);
  }, [detached, tabs, activeKey, activateTab]);

  // A bridge answering from the shown file: the views ask it as they ask a Sump,
  // and nothing of it reaches one (br-ANLYS-000001-sJpO9KMY). Its tracks'
  // visibility is kept in the project (REQ-000035-sJpO9KMY).
  const fileBridge = useMemo<ShellBridge | null>(() => {
    const filesApi = bridge.analysis;
    const storeApi = bridge.store;
    if (!analysis || !filesApi || !storeApi) return null;
    return {
      ...bridge,
      sump: { ...bridge.sump, request: filesApi.request },
      stream: { active: async () => "file", setActive: async () => ({ ok: true }) },
      series: {
        get: async () => {
          const { tracks } = await storeApi.tracks();
          return { order: [], hidden: Object.keys(tracks).filter((n) => tracks[n]?.hidden) };
        },
        // Kept in the selected project, unsaved (•) until Save; a file outside it keeps none.
        set: async ({ hidden }) => {
          const { kept, tracks } = await storeApi.tracks();
          if (!kept) return { ok: false };
          const names = new Set([...Object.keys(tracks), ...hidden]);
          for (const name of names) {
            const wanted = hidden.includes(name);
            if ((tracks[name]?.hidden ?? false) !== wanted) {
              const r = await storeApi.setTrack({ container: name, hidden: wanted });
              if (!r.ok && r.message) void bridge.status.add(r.message);
            }
          }
          return { ok: true };
        },
      },
    };
  }, [bridge, analysis]);

  // The session, told by the main process; a saved recording joined the project.
  useEffect(() => {
    if (detached || !bridge.recording) return;
    // Offered once per interruption: Decide later is not asked again.
    let offered: number | null = null;
    const offer = (r: RecordingState) => {
      if (!r.interrupted) return setInterrupted(null);
      if (r.interrupted.restartAt === offered) return;
      offered = r.interrupted.restartAt;
      setInterrupted({ sumpGone: r.sumpGone === true });
    };
    void bridge.recording.get().then((r) => {
      setRecording(r.status);
      setRecordingSump(r.target?.sump ?? null);
      setRecorded(recordedOf(r));
      offer(r);
    });
    return bridge.recording.onChanged((r) => {
      offer(r);
      setRecorded(recordedOf(r));
      setRecording(r.status);
      setRecordingSump(r.target?.sump ?? null);
    });
  }, [bridge, detached]);
  const startRecording = useCallback(() => {
    if (recordBlock) return void bridge.status.add(recordBlock);
    const target = recordTarget.current;
    void bridge.recording?.start(target ?? undefined);
  }, [bridge, recordBlock]);
  // A captured range (br-EXPORT-000003-sJpO9KMY): saved where the user chooses,
  // then added to the project, which shows it in the analysis view.
  const capture = useCallback(
    async (request: CaptureRequest) => {
      const r = await bridge.exports?.capture(request);
      if (!r) return;
      if (!r.ok) {
        if (!r.cancelled) void bridge.status.add(`metrics export failed: ${r.message}`);
        return;
      }
      void bridge.status.add(
        r.empty
          ? `metrics saved, but no data in the selected range: ${r.file}`
          : `metrics saved: ${r.file}`,
      );
      if (bridge.store) takeShown(await bridge.store.addPaths([r.file]));
    },
    [bridge, takeShown],
  );
  const pauseRecording = useCallback(() => {
    if (recordBlock) return void bridge.status.add(recordBlock);
    void bridge.recording?.pause();
  }, [bridge, recordBlock]);
  const stopRecording = useCallback(() => {
    if (recordBlock) return void bridge.status.add(recordBlock);
    void bridge.recording?.stop();
  }, [bridge, recordBlock]);
  /** The status bar's recording text: its tab, opened if closed (REQ-000079-sJpO9KMY). */
  const goToRecording = useCallback(() => {
    if (recordingPanel) void bridge.store?.openTab?.(`p:${recordingPanel.id}`);
  }, [bridge, recordingPanel]);

  /**
   * Back to live (REQ-000077-sJpO9KMY): the live view is a project's tab, so
   * the tab of the shown file's project, or of the selected project, is
   * opened; the files stay open in theirs.
   */
  const backToLive = useCallback(() => {
    const project = activeTab?.project ?? workspace?.selected ?? null;
    if (!project || !bridge.store?.openTab)
      return void bridge.status.add("Open a project to see its live view.");
    void bridge.store.openTab(`p:${project}`);
  }, [bridge, activeTab, workspace]);
  /** A track's delay, set from its legend entry's menu. */
  const setDelay = useCallback(
    async (name: string, secs: number) => {
      const { kept } = (await bridge.store?.tracks()) ?? { kept: false };
      if (!kept)
        return void bridge.status.add(
          "This file is not in the selected project: its delays are not kept",
        );
      const r = await bridge.store?.setTrack({ container: name, delaySecs: secs });
      if (r && !r.ok && r.message) void bridge.status.add(r.message);
      setTracksVersion((v) => v + 1);
    },
    [bridge],
  );

  useEffect(() => {
    let live = true;
    void bridge.sidebar.get().then((l) => {
      if (live) setLayout(l);
    });
    const stop = bridge.sidebar.onLayout(setLayout);
    return () => {
      live = false;
      stop();
    };
  }, [bridge]);

  const openPreferences = useCallback(() => {
    void bridge.theme.get().then(setTheme);
    void bridge.status.visible().then(setStatusBar);
    void bridge.live?.get().then(setLive);
    setPreferences(true);
  }, [bridge]);

  // Pause Collecting: pause the window's active stream, its selection kept.
  const closeActive = useCallback(async () => {
    const id = await bridge.stream?.active();
    if (!id) return void bridge.status.add("No data source to pause");
    const r = await pauseStream(bridge.sump.request, id, true);
    void bridge.status.add(
      r.ok ? `Paused collecting ${id}; its containers are kept chosen` : r.message,
    );
    streamsChanged();
  }, [bridge, streamsChanged]);

  /**
   * Stop Collecting on a container's or service's row (FR-000439-sJpO9KMY):
   * the set its Sump has now, without it; a recording of that data source is
   * asked about first, as any change of its set is (br-REC-000001-sJpO9KMY).
   */
  const stopCollecting = useCallback(
    async ({ sump, stream, container, service }: SidebarTarget) => {
      const name = container ?? service;
      if (!sump || !stream || !name) return;
      const say = (text: string) => void bridge.status.add(text);
      const request: SumpRequester = (m) => bridge.sump.request({ ...m, sump });
      const listed = await listStreams(request);
      if (!listed.ok) return say(`Could not stop collecting ${name}: ${listed.message}`);
      const source = listed.value.find((s) => s.id === stream);
      if (!source?.followed) return say(`${name} is not collected any more.`);
      const go = await confirmAbandon(
        `Stopping the collection of ${name}`,
        (recording) => recording.target?.stream === stream && recording.target.sump === sump,
      );
      if (!go) return;
      const r = await setFollowed(request, source, {
        containers: source.followed.containers.filter((n) => n !== container),
        services: source.followed.services.filter((n) => n !== service),
      });
      say(
        r.ok
          ? `Stopped collecting ${name}; its records stay`
          : `Could not stop collecting ${name}: ${r.message}`,
      );
      setStreamsVersion((v) => v + 1);
      await bridge.store?.revalidate?.(sump);
    },
    [bridge, confirmAbandon],
  );

  /**
   * A tree node's action (correlate-sidebar Phase 3, REQ-000070-sJpO9KMY): the
   * window goes to the node's Sump (asking first if a recording runs) and
   * stream, back to live for the chart's commands, then opens the dialog.
   */
  const runNode = useCallback(
    async (name: string, target: SidebarTarget) => {
      // Nothing to show: the window stays on what it shows.
      if (name === "show-help" && target.topic) return showHelp(target.topic);
      if (name === "stop-collecting") return void (await stopCollecting(target));
      if (target.sump) {
        // The node's project's tab, on that Sump (REQ-000077-sJpO9KMY).
        const owner = workspace?.panels.find((p) => p.sumps.some((s) => s.id === target.sump));
        if (owner) await bridge.store?.openTab?.(`p:${owner.id}`, target.sump, target.stream);
        const went = await goToSump(target.sump);
        if (!went.ok) return void bridge.status.add(went.message ?? "That Sump cannot be reached.");
      }
      if (target.stream) {
        const r = await bridge.stream?.setActive(target.stream);
        if (r && !r.ok && r.message) return void bridge.status.add(r.message);
        streamsChanged();
      }
      if (
        name === "capture-metrics" ||
        name === "take-snapshot" ||
        name === "use-stream" ||
        name === "show-logs"
      )
        backToLive();
      if (name === "show-logs" && target.stream && target.container)
        setReveal({ stream: target.stream, container: target.container });
      // Edit… on a Sump or a sub-Sump (FR-000392-sJpO9KMY), named as its tree shows it.
      if (name === "edit-sump") {
        const listed = (await bridge.sump.list()).find((s) => s.id === target.sump);
        const shown = (await bridge.store?.get())?.panels
          .flatMap((p) => p.sumps)
          .find((s) => s.id === target.sump);
        if (listed || shown)
          setEditing({
            id: target.sump ?? "",
            name: shown?.label ?? listed?.name ?? "",
            kind: listed?.kind ?? "child",
            sshTarget: listed?.sshTarget,
          });
      }
      if (name === "capture-metrics")
        setChartCommand((c) => ({ kind: "capture", seq: (c?.seq ?? 0) + 1 }));
      if (name === "take-snapshot")
        setChartCommand((c) => ({ kind: "snapshot", seq: (c?.seq ?? 0) + 1 }));
      if (name === "new-data-stream") setStreams("new");
      if (name === "edit-data-streams") {
        setStreamsOn(target.stream ?? null);
        setStreams("edit");
      }
      if (name === "remove-data-stream") setRemoving({ stream: target.stream });
      if (name === "promote-data-stream") setPromoting(true);
      if (name === "create-event" || name === "edit-events" || name === "edit-event")
        void bridge.stream?.active().then(setActiveStream);
      if (name === "create-event")
        setEventForm({
          editing: null,
          ...(target.container ? { containers: [target.container] } : {}),
        });
      if (name === "edit-events") setEventList(true);
      if (name === "edit-event" && target.event) {
        const r = await bridge.sump.request({
          method: "GET",
          path: `/events/${encodeURIComponent(target.event)}`,
        });
        if (r.ok) setEventForm({ editing: r.value as SumpEvent });
        else void bridge.status.add(`Could not read the event: ${r.error.message}`);
      }
    },
    [bridge, goToSump, streamsChanged, backToLive, workspace, stopCollecting, showHelp],
  );

  /**
   * The status bar's Uninstall Log Sump…, confirmed (REQ-000070-sJpO9KMY): the
   * store's Remove Log Sump…, which also uninstalls a Sump in no project. It
   * is an explicit removal: a kept Sump is removed when its deployer asks,
   * and its host refuses anyone else (br-SUMP-000016-sJpO9KMY).
   */
  const uninstall = useCallback(
    async (sump: { id: string; name: string }) => {
      if (!bridge.store?.deleteSump)
        return void bridge.status.add("Uninstalling a Sump is not available here.");
      void bridge.status.add(`Uninstalling ${sump.name}…`);
      const answer = await bridge.store.deleteSump(sump.id, { removeKept: true });
      if (answer.message) void bridge.status.add(answer.message);
      streamsChanged();
    },
    [bridge, streamsChanged],
  );

  // The main window runs the actions; the detached one only asks for them.
  useEffect(() => {
    if (detached) return;
    return bridge.sidebar.onRun((name, target) => {
      if (target) return void runNode(name, target);
      if (name === "new-data-stream") setStreams("new");
      if (name === "edit-data-streams") setStreams("edit");
      if (name === "remove-data-stream") setRemoving({});
      if (name === "new-sump") setNewSump("new");
      if (name === "join-sump") setNewSump("join");
      if (name === "create-event" || name === "edit-events") {
        void bridge.stream?.active().then(setActiveStream);
        if (name === "create-event") setEventForm({ editing: null });
        else setEventList(true);
      }
      if (name === "close-data-streams") void closeActive();
      if (name === "preferences") openPreferences();
      // From the project panels, docked or detached (correlate-sidebar Phase 2).
      if (name === "use-selected-sump") void goToSelectedSump();
      if (name === "show-live") backToLive();
    });
  }, [bridge, detached, closeActive, openPreferences, goToSelectedSump, backToLive, runNode]);

  /** Keep a live setting; the field shows what the main process kept. */
  const changeLive = useCallback(
    async (change: Partial<LiveSettings>) => {
      const r = await bridge.live?.set(change);
      if (r?.ok && r.settings) setLive(r.settings);
      else if (r?.message) void bridge.status.add(r.message);
    },
    [bridge],
  );

  const change = useCallback(
    (c: LayoutChange) => {
      setLayout((l) => (l ? applyChange(l, c) : l));
      void bridge.sidebar.set(c);
    },
    [bridge],
  );
  const action = useCallback((name: string) => void bridge.sidebar.action(name), [bridge]);
  // The File menu's project entries run here; the others in the main process.
  // Events (REQ-000046-sJpO9KMY): said in the status bar; firings refresh the list.
  const say = useCallback((text: string) => void bridge.status.add(text), [bridge]);
  useEffect(() => {
    if (detached || !bridge.events) return;
    return bridge.events.onFired(() => setEventsVersion((v) => v + 1));
  }, [bridge, detached]);
  /** A stale edit: the event as the Sump has it now, in the form again. */
  const reloadEvent = useCallback(
    async (event: SumpEvent) => {
      const r = await bridge.sump.request({ method: "GET", path: `/events/${event.id}` });
      setEventsVersion((v) => v + 1);
      if (r.ok) setEventForm({ editing: r.value as SumpEvent });
    },
    [bridge],
  );
  /** Download… a complete artifact into the project (cttc bug 26: checked first). */
  const downloadArtifact = useCallback(
    async (event: SumpEvent, artifact: Artifact) => {
      const r = await bridge.events?.download({
        artifact: artifact.id,
        name: event.name,
        size: artifact.size,
      });
      if (!r) return;
      if (!r.ok) {
        if (!r.cancelled) void bridge.status.add(`could not save event artifact: ${r.message}`);
        return;
      }
      void bridge.status.add(`event artifact saved: ${r.file}`);
      if (bridge.store) takeShown(await bridge.store.addPaths([r.file]));
    },
    [bridge, takeShown],
  );
  // The Appearance pane's colors, as the main process keeps them (REQ-000050-sJpO9KMY).
  useEffect(() => {
    if (!bridge.appearance) return;
    void bridge.appearance.get().then(setAppearance);
    return bridge.appearance.onChanged(setAppearance);
  }, [bridge]);
  // Ship Logs… (REQ-000049-sJpO9KMY): said in the status bar.
  const shipLogs = useCallback(async () => {
    const r = await bridge.logs?.ship?.();
    if (!r) return;
    if (!r.ok) {
      if (!r.cancelled) void bridge.status.add(`could not ship the logs: ${r.message}`);
      return;
    }
    const erased = r.erased ? `; ${r.erased} local files erased` : "";
    void bridge.status.add(`logs shipped: ${r.file} (${r.local} local files${erased})`);
  }, [bridge]);
  // Export Metrics… (REQ-000042-sJpO9KMY): only while a file is shown.
  const openExport = useCallback(() => {
    if (analysis) return setExportOpen(true);
    void bridge.status.add("Export Metrics needs a file shown in the analysis view");
  }, [analysis, bridge]);
  const exportMetrics = useCallback(
    async (choice: MetricsChoice) => {
      const r = await bridge.exports?.metrics(choice);
      if (!r) return false;
      if (r.ok) void bridge.status.add(`metrics exported: ${r.file}`);
      else if (!r.cancelled) void bridge.status.add(`metrics export failed: ${r.message}`);
      return r.ok;
    },
    [bridge],
  );
  const menuAction = useCallback(
    (name: string) => {
      // The project items (correlate-sidebar Phase 2): New and Load in the
      // sidebar, wherever it is; Save on the selected project.
      if (name === "new-project") return void bridge.sidebar.action("ask-new-project");
      if (name === "load-project") return void bridge.sidebar.action("ask-load-project");
      if (name === "save-project") return void saveSelected();
      if (name === "import-project") return void bridge.sidebar.action("ask-import-project");
      if (name === "export-project") return void bridge.sidebar.action("ask-export-project");
      if (name === "import-cttc") return importCttc();
      if (name === "start-recording") return startRecording();
      if (name === "pause-recording") return pauseRecording();
      if (name === "stop-recording") return stopRecording();
      if (name === "export-metrics") return openExport();
      if (name === "ship-logs") return void shipLogs();
      if (name === "sump-templates") return setTemplatesOpen(true);
      if (name === "setup-wizard") return setSetup(null);
      if (name === "run-setup-script") return void runSetupScript();
      if (name === "check-updates") {
        setUpdateOpen(true);
        return void bridge.update?.check();
      }
      // In VS Code the guides open in its own preview (REQ-000140-sJpO9KMY).
      if (name === "help" && inVsCode()) return window.correlateHost?.post?.({ t: "help" });
      // Ctrl+W closes the active tab, and the window only with no tab left (design section 6).
      if (name === "close" && activeKeyRef.current) return void closeTab(activeKeyRef.current);
      void bridge.menu.action(name);
    },
    [
      closeTab,
      openExport,
      shipLogs,
      bridge,
      saveSelected,
      importCttc,
      runSetupScript,
      startRecording,
      pauseRecording,
      stopRecording,
    ],
  );

  // Drag the splitter to resize, as cttc's (app.js:4512-4536).
  const drag = (event: ReactMouseEvent) => {
    if (!layout || layout.collapsed || layout.dock === "detached") return;
    event.preventDefault();
    const splitter = event.currentTarget;
    splitter.classList.add("dragging");
    const startX = event.clientX;
    const startWidth = layout.width;
    const sign = layout.dock === "right" ? -1 : 1;
    let width = startWidth;
    const move = (e: MouseEvent) => {
      width = Math.round(
        Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, startWidth + sign * (e.clientX - startX))),
      );
      setLayout((l) => (l ? { ...l, width } : l));
    };
    const up = () => {
      window.removeEventListener("mousemove", move);
      splitter.classList.remove("dragging");
      if (width !== startWidth) void bridge.sidebar.set({ width });
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up, { once: true });
  };

  // With the project store, the view is the active tab's (REQ-000077-sJpO9KMY);
  // without it (a component alone), the one live view, as before.
  const tabbed = Boolean(bridge.store);
  const dirtyProjects = new Set((workspace?.panels ?? []).filter((p) => p.dirty).map((p) => p.id));
  const recordingMenu: Record<string, string> =
    tabbed && recordBlock
      ? {
          "start-recording": recordBlock,
          "pause-recording": recordBlock,
          "stop-recording": recordBlock,
        }
      : {};
  const chart = (
    <ChartBlock
      key={tabbed ? `tab:${activeKey}` : analysis ? `file:${analysis.path}:${shown}` : "live"}
      bridge={fileBridge ?? bridge}
      version={streamsVersion + tracksVersion}
      transport={(target) => {
        recordTarget.current = target;
        return (
          <Transport
            status={recording}
            onStart={startRecording}
            onPause={pauseRecording}
            onStop={stopRecording}
            blocked={tabbed ? recordBlock : null}
          />
        );
      }}
      recorded={recorded}
      onCapture={capture}
      onCaptureMode={setCaptureArmed}
      command={chartCommand}
      reveal={analysis ? null : reveal}
      onRevealed={() => setReveal(null)}
      onLegendMenu={analysis ? (name, x, y) => setTrackMenu({ name, x, y }) : undefined}
      analysis={analysis}
      onBackToLive={backToLive}
      onExportMetrics={analysis ? openExport : undefined}
      initialView={
        tabbed ? (viewStates.get(activeKey ?? "") ?? null) : analysis ? null : liveView.current
      }
      onViewState={tabbed ? keepTabView : analysis ? undefined : keepLiveView}
      onLiveStatus={setLiveStatus}
      hostOpen={logs.hostOpen}
      onHostToggle={logs.setHostOpen}
      lanes={(shown) => (
        <Lanes
          request={(fileBridge ?? bridge).sump.request}
          stream={shown.stream.id}
          containers={shown.containers}
          slots={shown.slots}
          view={shown.view}
          open={logs.lanesOpen}
          onToggle={logs.setLanesOpen}
          shownView={shown.shownView}
          nowT={shown.nowT}
          bands={
            analysis ? undefined : bandsAt(recorded, shown.stream.id, shown.nowT ?? Date.now())
          }
          cursorT={shown.cursorT}
          cursorLive={shown.cursorLive}
          onCursor={shown.setCursor}
          onRecenter={shown.recenterAt}
          onZoom={shown.zoomTo}
          captureArmed={shown.captureArmed}
          onCapture={shown.capture}
          onTimeMenu={shown.timeMenu}
        />
      )}
      panels={(shown) => (
        <Panels
          bridge={fileBridge ?? bridge}
          shown={shown}
          order={logs.order}
          onOrder={logs.setOrder}
        />
      )}
    />
  );

  if (!layout) return null;
  const sidebar = (
    <Sidebar
      layout={layout}
      detached={detached}
      onChange={change}
      projects={
        <ProjectsArea
          bridge={bridge}
          firstSump={firstSump}
          collapsed={!detached && layout.collapsed}
          onExpand={() => change({ collapsed: false })}
          say={say}
          // The main window runs these; the detached one asks it to.
          onPreferences={() =>
            detached ? void bridge.sidebar.action("preferences") : openPreferences()
          }
          onSumpChanged={streamsChanged}
          onNewSump={(mode) =>
            detached
              ? void bridge.sidebar.action(mode === "join" ? "join-sump" : "new-sump")
              : setNewSump(mode === "join" ? "join" : "new")
          }
          onNode={(name: NodeAction, target: SidebarTarget) =>
            detached ? void bridge.sidebar.action(name, target) : void runNode(name, target)
          }
        />
      }
    />
  );
  if (detached) return sidebar;
  return (
    <>
      <MenuBar onAction={menuAction} disabled={recordingMenu} />
      <div id="app-body" data-dock={layout.dock}>
        {/* Detached, it is in its own window: a hidden copy here would answer
            the File menu a second time (BUG-000122-sJpO9KMY). */}
        {layout.dock === "detached" ? null : sidebar}
        {/* biome-ignore lint/a11y/noStaticElementInteractions: cttc's splitter; the sidebar keeps its size without it. */}
        <div id="action-bar-splitter" title="Drag to resize the sidebar" onMouseDown={drag} />
        <div id="main-content" data-help={help.at ? "true" : undefined}>
          <HelpView />
          {tabbed ? (
            <TabStrip
              tabs={tabs}
              active={activeKey}
              dirty={dirtyProjects}
              recording={recordingTab}
              onActivate={activateTab}
              onClose={(key) => void closeTab(key)}
            />
          ) : null}
          {paused && windowSump && !analysis ? (
            <div id="sump-paused" className="sump-paused" role="status">
              {`Paused: ${windowSump.name} is being upgraded to ${paused.to} by ${paused.by}. The views go on when it answers again, nothing missed.`}
            </div>
          ) : null}
          {!tabbed ? (
            chart
          ) : !activeTab ? (
            <EmptyView />
          ) : shownKey !== activeTab.key ||
            (activeTab.kind === "metric" && analysis?.path !== activeTab.path && !tabProblem) ? (
            <div className="tab-note" id="tab-view" role="tabpanel" aria-busy="true">
              {`Opening ${activeTab.label}…`}
            </div>
          ) : tabProblem?.key === activeTab.key ? (
            <div className="tab-note" id="tab-view" role="tabpanel">
              {tabProblem.text}
            </div>
          ) : activeTab.kind === "sumplog" ? (
            <SumpLogTab
              key={activeTab.key}
              bridge={bridge}
              sump={activeTab.key.slice(activeTab.key.indexOf(":", 2) + 1)}
              label={activeTab.label.replace(/^Sump Log — /, "")}
            />
          ) : activeTab.kind === "project" && (tabPanel?.sumps.length ?? 0) === 0 ? (
            <div className="tab-note" id="tab-view" role="tabpanel">
              {`${activeTab.label} has no Log Sump yet: Add Log Sump… on its menu adds one.`}
            </div>
          ) : (
            <TabMemoryProvider tab={activeTab.key} values={tabMemory}>
              {chart}
            </TabMemoryProvider>
          )}
        </div>
        <PreferencesDialog
          open={preferences}
          onClose={() => setPreferences(false)}
          bridge={bridge}
          theme={theme}
          onTheme={(mode) => {
            setTheme(mode);
            void bridge.theme.set(mode);
          }}
          statusBar={statusBar}
          onStatusBar={(visible) => {
            setStatusBar(visible);
            void bridge.status.setVisible(visible);
          }}
          live={live}
          onLive={(c) => void changeLive(c)}
          onShipLogs={() => void shipLogs()}
          say={say}
        />
      </div>
      <StreamsDialog
        bridge={bridge}
        open={streams === "edit"}
        stream={streamsOn}
        onClose={() => {
          setStreams(null);
          setStreamsOn(null);
          streamsChanged();
        }}
      />
      <AddSourceDialog
        bridge={bridge}
        open={streams === "new"}
        onClose={() => {
          setStreams(null);
          streamsChanged();
        }}
      />
      {trackMenu ? (
        <ContextMenu
          x={trackMenu.x}
          y={trackMenu.y}
          label={`Track ${trackMenu.name}`}
          onClose={() => setTrackMenu(null)}
          entries={[
            {
              label: "Delay…",
              title: "Shift this track's data, to line up captures from clocks that differ",
              onSelect: () => {
                const name = trackMenu.name;
                void bridge.store
                  ?.tracks()
                  .then(({ tracks }) => setDelaying({ name, secs: tracks[name]?.delaySecs ?? 0 }));
              },
            },
          ]}
        />
      ) : null}
      <ExportMetricsDialog
        open={exportOpen}
        onExport={exportMetrics}
        onClose={() => setExportOpen(false)}
      />
      <RecoveryDialog
        open={interrupted !== null}
        sumpGone={interrupted?.sumpGone ?? false}
        onInterruption={() => {
          setInterrupted(null);
          void bridge.recording?.resume("interruption");
        }}
        onNow={() => {
          setInterrupted(null);
          void bridge.recording?.resume("now");
        }}
        onLater={() => setInterrupted(null)}
      />
      <DelayDialog
        delaying={delaying}
        onClose={() => setDelaying(null)}
        onSet={(name, secs) => void setDelay(name, secs)}
      />
      <EventFormDialog
        open={eventForm !== null}
        editing={eventForm?.editing ?? null}
        containers={eventForm?.containers ?? null}
        request={bridge.sump.request}
        activeStream={activeStream}
        say={say}
        onSaved={() => {
          setEventsVersion((v) => v + 1);
          streamsChanged();
        }}
        onStale={reloadEvent}
        onClose={() => setEventForm(null)}
      />
      <EventListDialog
        open={eventList}
        request={bridge.sump.request}
        version={eventsVersion}
        say={say}
        onEdit={(event) => setEventForm({ editing: event })}
        onDownload={downloadArtifact}
        onClose={() => setEventList(false)}
      />
      <RemoveDialog
        bridge={bridge}
        open={removing !== false}
        stream={removing ? removing.stream : undefined}
        onClose={() => setRemoving(false)}
        onRemoved={streamsChanged}
      />
      <DockerQuestionDialog
        open={dockerAsk}
        onAnswer={(refused) => {
          setDockerAsk(false);
          void bridge.preferences?.setDocker?.(refused).then((kept) => {
            if (!offersNewSump(refused, kept)) return;
            // Asked of whichever window shows the sidebar (BUG-000122-sJpO9KMY).
            if (layout.dock === "detached") void bridge.sidebar.action("ask-first-sump");
            else setFirstSump((n) => n + 1);
          });
        }}
        onDismiss={() => setDockerAsk(false)}
      />
      <NewSumpDialog
        bridge={bridge}
        open={newSump !== false}
        joining={newSump === "join"}
        onClose={() => setNewSump(false)}
        onAdded={streamsChanged}
      />
      {bridge.update && update ? (
        <UpdateDialog
          update={bridge.update}
          state={update}
          open={updateOpen}
          onClose={() => setUpdateOpen(false)}
        />
      ) : null}
      <SetupWizard
        bridge={bridge}
        open={setup !== false}
        from={setup || null}
        onClose={() => {
          setSetup(false);
          streamsChanged();
        }}
        say={say}
      />
      <TemplatesDialog
        bridge={bridge}
        open={templatesOpen}
        onClose={() => setTemplatesOpen(false)}
        say={say}
      />
      <EditSumpDialog
        bridge={bridge}
        sump={editing}
        onClose={() => setEditing(null)}
        say={say}
        onChanged={streamsChanged}
      />
      <PromoteDialog
        bridge={bridge}
        open={promoting}
        onClose={() => setPromoting(false)}
        onPromoted={streamsChanged}
      />
      <UninstallSumpDialog
        name={uninstalling?.name ?? null}
        onCancel={() => setUninstalling(null)}
        onUninstall={() => {
          const sump = uninstalling;
          setUninstalling(null);
          if (sump) void uninstall(sump);
        }}
      />
      <StatusBar
        bridge={bridge}
        onSumpAction={(name, sump) => {
          if (name === "new-sump") setNewSump("new");
          else if (sump && name === "edit-sump") void runNode("edit-sump", { sump: sump.id });
          else if (sump) setUninstalling(sump);
        }}
        onStreamAction={(name) =>
          // Promote… is the pill's own (cttc's sidebar has no such entry).
          name === "promote-data-stream" ? setPromoting(true) : action(name)
        }
        streamsVersion={streamsVersion}
        update={
          update && (update.status === "available" || update.status === "downloaded")
            ? { label: `Update to ${update.release.version}`, run: () => setUpdateOpen(true) }
            : undefined
        }
        persistent={captureArmed ? "capture mode ✂️" : liveStatus}
        blink={captureArmed}
        mode={analysis ? "analysis" : "live"}
        recording={recording}
        onBackToLive={backToLive}
        onRecording={recordingPanel ? goToRecording : undefined}
        adopt={
          tabbed && bridge.store?.adoptSump
            ? {
                label: `Add to ${tabPanel?.name ?? "a Project"}`,
                disabled: !workspace?.windowSump
                  ? "no Sump in this window"
                  : workspace.windowSump.project
                    ? `${workspace.windowSump.label} is already in ${workspace.windowSump.project}`
                    : activeTab?.kind !== "project" || !tabPanel
                      ? "show a project's tab first: the Sump joins that project"
                      : null,
                run: () =>
                  void bridge.store?.adoptSump?.().then((r) => {
                    if (r.message) void bridge.status.add(r.message);
                  }),
              }
            : undefined
        }
        sumpLocked={
          tabbed && activeTab?.kind === "metric"
            ? `${activeTab.label} is ${activeTab.project ? `in ${workspace?.panels.find((p) => p.id === activeTab.project)?.name ?? "its project"}` : "in Kept Files"}: the Sump switcher acts in a project's tab`
            : null
        }
      />
    </>
  );
}
