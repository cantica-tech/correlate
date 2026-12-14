/**
 * The app's shell (REQ-000021-sJpO9KMY): cttc's `#app-body`, the sidebar on
 * the side it docks to, its splitter, and the main content beside it; or, in
 * the detached window, the sidebar alone. The layout comes from the main
 * process and every change goes back to it, so both windows show the same.
 */
import {
  type MouseEvent as ReactMouseEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { ChartBlock } from "../charts/ChartBlock.js";
import type { ViewState } from "../charts/viewState.js";
import { Button, ContextMenu, Dialog } from "../components/index.js";
import type { Artifact, SumpEvent } from "../events/api.js";
import { EventFormDialog } from "../events/EventFormDialog.js";
import { EventListDialog } from "../events/EventListDialog.js";
import { ExportMetricsDialog, type MetricsChoice } from "../exports/ExportMetricsDialog.js";
import { Lanes } from "../logs/Lanes.js";
import { Panels, useLogPrefs } from "../logs/Panels.js";
import { MenuBar } from "../menubar/MenuBar.js";
import { AbandonProvider, useConfirmAbandon } from "../recording/Abandon.js";
import { bandsAt, type Recorded, recordedOf } from "../recording/bands.js";
import { RecoveryDialog } from "../recording/RecoveryDialog.js";
import { Transport } from "../recording/Transport.js";
import { StatusBar } from "../statusbar/StatusBar.js";
import { pauseStream } from "../streams/api.js";
import { PromoteDialog } from "../streams/PromoteDialog.js";
import { RemoveDialog } from "../streams/RemoveDialog.js";
import { StreamsDialog } from "../streams/StreamsDialog.js";
import { setAppearance } from "../theme/appearance.js";
import type {
  CaptureRequest,
  LayoutChange,
  ListedSump,
  LiveSettings,
  OpenList,
  RecordingState,
  ShellBridge,
  ShowAnswer,
  SidebarLayout,
  SidebarTarget,
  ThemeMode,
} from "./bridge.js";
import { DelayDialog } from "./DelayDialog.js";
import { NewSumpDialog } from "./NewSumpDialog.js";
import { PreferencesDialog } from "./PreferencesDialog.js";
import { type NodeAction, ProjectsArea } from "./projects/ProjectsArea.js";
import { UpdateSumpDialog } from "./projects/UpdateSumpDialog.js";
import { Sidebar } from "./Sidebar.js";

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
    <AbandonProvider bridge={props.bridge}>
      <ShellBody {...props} />
    </AbandonProvider>
  );
}

/** The shell's body. */
function ShellBody({ bridge, detached = false }: ShellProps) {
  const confirmAbandon = useConfirmAbandon();
  const [layout, setLayout] = useState<SidebarLayout | null>(null);
  const [preferences, setPreferences] = useState(false);
  const [theme, setTheme] = useState<ThemeMode>("system");
  const [statusBar, setStatusBar] = useState(true);
  const [live, setLive] = useState<LiveSettings | null>(null);
  const [streams, setStreams] = useState<"new" | "edit" | null>(null);
  const [removing, setRemoving] = useState(false);
  const [promoting, setPromoting] = useState(false);
  const [newSump, setNewSump] = useState(false);
  // Events (REQ-000046-sJpO9KMY): the form (creating, or the event edited),
  // the list, and a version bumped by each firing or save.
  const [eventForm, setEventForm] = useState<{ editing: SumpEvent | null } | null>(null);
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
  // The Sump menu's Update… and its chart commands (correlate-sidebar Phase 3).
  const [updating, setUpdating] = useState<ListedSump | null>(null);
  /** The Sump the status bar's Uninstall Sump… asks about (REQ-000070-sJpO9KMY). */
  const [uninstalling, setUninstalling] = useState<{ id: string; name: string } | null>(null);
  const [chartCommand, setChartCommand] = useState<{
    kind: "capture" | "snapshot";
    seq: number;
  } | null>(null);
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
  /** Save the selected project (File > Save Project, Ctrl+S). */
  const saveSelected = useCallback(async () => {
    const view = await bridge.store?.get();
    const panel = view?.panels.find((p) => p.id === view.selected);
    if (!bridge.store || !panel) return void bridge.status.add("No project is selected to save");
    const r = await bridge.store.save(panel.id);
    void bridge.status.add(
      r.ok
        ? `Saved ${panel.name}.`
        : `${panel.name} was not saved, its changes are kept: ${r.message ?? "the store refused"}`,
    );
  }, [bridge]);
  /**
   * The selected project's Sump becomes the window's (br-SUMP-000010-sJpO9KMY):
   * a live recording is asked about first, as any switch.
   */
  const goToSump = useCallback(
    async (sump: string): Promise<boolean> => {
      const current = await bridge.sump.active();
      if (current?.id === sump) return true;
      if (!(await confirmAbandon("Switching to the project's Sump"))) return false;
      const r = await bridge.sump.switchTo({ id: sump, confirmed: true });
      if (!r.ok) {
        void bridge.status.add(r.message);
        return false;
      }
      streamsChanged();
      return true;
    },
    [bridge, confirmAbandon, streamsChanged],
  );
  /** The detached sidebar asked for the selected project's Sump. */
  const goToSelectedSump = useCallback(async () => {
    const view = await bridge.store?.get();
    const sump = view?.panels.find((p) => p.id === view.selected)?.sumps.find((s) => s.selected);
    if (sump) await goToSump(sump.id);
  }, [bridge, goToSump]);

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
      setRecorded(recordedOf(r));
      offer(r);
    });
    return bridge.recording.onChanged((r) => {
      offer(r);
      setRecorded(recordedOf(r));
      setRecording(r.status);
    });
  }, [bridge, detached]);
  const startRecording = useCallback(() => {
    const target = recordTarget.current;
    void bridge.recording?.start(target ?? undefined);
  }, [bridge]);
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
  const pauseRecording = useCallback(() => void bridge.recording?.pause(), [bridge]);
  const stopRecording = useCallback(() => void bridge.recording?.stop(), [bridge]);

  /** Back to live tracking: the files stay open. */
  const backToLive = useCallback(() => {
    void bridge.analysis?.close();
    setOpen((o) => ({ ...o, active: null }));
  }, [bridge]);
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

  // Close Data Streams: pause the window's active stream, its selection kept.
  const closeActive = useCallback(async () => {
    const id = await bridge.stream?.active();
    if (!id) return void bridge.status.add("No data stream to close");
    const r = await pauseStream(bridge.sump.request, id, true);
    void bridge.status.add(r.ok ? `Closed data stream ${id}; its selection is kept` : r.message);
    streamsChanged();
  }, [bridge, streamsChanged]);

  /**
   * A tree node's action (correlate-sidebar Phase 3, REQ-000070-sJpO9KMY): the
   * window goes to the node's Sump (asking first if a recording runs) and
   * stream, back to live for the chart's commands, then opens the dialog.
   */
  const runNode = useCallback(
    async (name: string, target: SidebarTarget) => {
      if (target.sump && !(await goToSump(target.sump))) return;
      if (target.stream) {
        const r = await bridge.stream?.setActive(target.stream);
        if (r && !r.ok && r.message) return void bridge.status.add(r.message);
        streamsChanged();
      }
      if (name === "capture-metrics" || name === "take-snapshot" || name === "use-stream")
        backToLive();
      if (name === "update-sump") {
        const listed = (await bridge.sump.list()).find((s) => s.id === target.sump);
        if (listed) setUpdating(listed);
      }
      if (name === "capture-metrics")
        setChartCommand((c) => ({ kind: "capture", seq: (c?.seq ?? 0) + 1 }));
      if (name === "take-snapshot")
        setChartCommand((c) => ({ kind: "snapshot", seq: (c?.seq ?? 0) + 1 }));
      if (name === "new-data-stream") setStreams("new");
      if (name === "edit-data-streams") setStreams("edit");
      if (name === "remove-data-stream") setRemoving(true);
      if (name === "promote-data-stream") setPromoting(true);
      if (name === "create-event" || name === "edit-events" || name === "edit-event")
        void bridge.stream?.active().then(setActiveStream);
      if (name === "create-event") setEventForm({ editing: null });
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
    [bridge, goToSump, streamsChanged, backToLive],
  );

  /**
   * The status bar's Uninstall Sump…, confirmed (REQ-000070-sJpO9KMY): the
   * store's Delete Log Sump…, which also uninstalls a Sump in no project.
   */
  const uninstall = useCallback(
    async (sump: { id: string; name: string }) => {
      if (!bridge.store?.deleteSump)
        return void bridge.status.add("Uninstalling a Sump is not available here.");
      void bridge.status.add(`Uninstalling ${sump.name}…`);
      const answer = await bridge.store.deleteSump(sump.id);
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
      if (name === "remove-data-stream") setRemoving(true);
      if (name === "new-sump") setNewSump(true);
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
      void bridge.menu.action(name);
    },
    [
      openExport,
      shipLogs,
      bridge,
      saveSelected,
      importCttc,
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

  if (!layout) return null;
  const sidebar = (
    <Sidebar
      layout={layout}
      detached={detached}
      onChange={change}
      projects={
        <ProjectsArea
          bridge={bridge}
          collapsed={!detached && layout.collapsed}
          onExpand={() => change({ collapsed: false })}
          say={say}
          // The main window runs these; the detached one asks it to.
          onUseSump={(sump) =>
            detached ? void bridge.sidebar.action("use-selected-sump") : void goToSump(sump)
          }
          onShowLive={() => (detached ? void bridge.sidebar.action("show-live") : backToLive())}
          onPreferences={() =>
            detached ? void bridge.sidebar.action("preferences") : openPreferences()
          }
          onNewSump={() => (detached ? void bridge.sidebar.action("new-sump") : setNewSump(true))}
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
      <MenuBar onAction={menuAction} />
      <div id="app-body" data-dock={layout.dock}>
        {sidebar}
        {/* biome-ignore lint/a11y/noStaticElementInteractions: cttc's splitter; the sidebar keeps its size without it. */}
        <div id="action-bar-splitter" title="Drag to resize the sidebar" onMouseDown={drag} />
        <div id="main-content">
          <ChartBlock
            key={analysis ? `file:${analysis.path}:${shown}` : "live"}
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
                />
              );
            }}
            recorded={recorded}
            onCapture={capture}
            onCaptureMode={setCaptureArmed}
            command={chartCommand}
            onLegendMenu={analysis ? (name, x, y) => setTrackMenu({ name, x, y }) : undefined}
            analysis={analysis}
            onBackToLive={backToLive}
            onExportMetrics={analysis ? openExport : undefined}
            initialView={analysis ? null : liveView.current}
            onViewState={analysis ? undefined : keepLiveView}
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
                  analysis
                    ? undefined
                    : bandsAt(recorded, shown.stream.id, shown.nowT ?? Date.now())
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
        mode={streams}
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
        open={removing}
        onClose={() => setRemoving(false)}
        onRemoved={streamsChanged}
      />
      <NewSumpDialog
        bridge={bridge}
        open={newSump}
        onClose={() => setNewSump(false)}
        onAdded={streamsChanged}
      />
      <UpdateSumpDialog
        bridge={bridge}
        sump={updating}
        onClose={() => setUpdating(null)}
        say={say}
        onChanged={streamsChanged}
      />
      <PromoteDialog
        bridge={bridge}
        open={promoting}
        onClose={() => setPromoting(false)}
        onPromoted={streamsChanged}
      />
      <Dialog
        id="dlg-uninstall-sump"
        open={uninstalling !== null}
        onClose={() => setUninstalling(null)}
        title={uninstalling ? `Uninstall ${uninstalling.name}?` : ""}
        actions={
          <>
            <Button autoFocus onClick={() => setUninstalling(null)}>
              Cancel
            </Button>
            <Button
              kind="danger"
              onClick={() => {
                const sump = uninstalling;
                setUninstalling(null);
                if (sump) void uninstall(sump);
              }}
            >
              {`Uninstall ${uninstalling?.name ?? ""}`}
            </Button>
          </>
        }
      >
        <ol className="dlg-intro pn-steps">
          <li>{`A recording on ${uninstalling?.name ?? ""} stops and is saved first.`}</li>
          <li>{`${uninstalling?.name ?? ""} is uninstalled from its host: its containers, image and data (users, keys, stored records) are removed.`}</li>
          <li>{`If a project holds ${uninstalling?.name ?? ""}, it leaves the project.`}</li>
        </ol>
      </Dialog>
      <StatusBar
        bridge={bridge}
        onSumpAction={(name, sump) => {
          if (name === "new-sump") setNewSump(true);
          else if (sump && name === "update-sump") void runNode("update-sump", { sump: sump.id });
          else if (sump) setUninstalling(sump);
        }}
        onStreamAction={(name) =>
          // Promote… is the pill's own (cttc's sidebar has no such entry).
          name === "promote-data-stream" ? setPromoting(true) : action(name)
        }
        streamsVersion={streamsVersion}
        persistent={captureArmed ? "capture mode ✂️" : liveStatus}
        blink={captureArmed}
        mode={analysis ? "analysis" : "live"}
        recording={recording}
        onBackToLive={backToLive}
      />
    </>
  );
}
