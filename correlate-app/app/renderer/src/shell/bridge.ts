/**
 * The parts of `window.correlate` (preload.cjs) the shell uses: the theme and
 * the sidebar's layout and actions (REQ-000018-sJpO9KMY, REQ-000021-sJpO9KMY).
 * Types only; the main process checks every value.
 */

/** Where the sidebar sits. */
export type Dock = "left" | "right" | "detached";
/** The sidebar's sections. */
export type Section = "sump" | "projects" | "events";

/** The sidebar's layout, as `main/src/sidebar.ts` keeps it. */
export interface SidebarLayout {
  dock: Dock;
  lastDock: "left" | "right";
  width: number;
  collapsed: boolean;
  expanded: Record<Section, boolean>;
}

/** A change of part of the layout. */
export type LayoutChange = Partial<Omit<SidebarLayout, "expanded">> & {
  expanded?: Partial<Record<Section, boolean>>;
};

export type ThemeMode = "system" | "light" | "dark";

/** A Sump's lifecycle state (br-SUMP-000011-sJpO9KMY). */
export type SumpState = "provisioning" | "active" | "unreachable" | "retired";

/** One Sump's state, as the main process keeps it. */
export interface StateRecord {
  id: string;
  state: SumpState;
  since: string;
  reason: string;
}

/** One Sump of `sump.list()`. */
export interface ListedSump {
  id: string;
  name: string;
  kind: "local" | "remote";
  sshTarget?: string;
  sshPort?: number;
  sumpPort: number;
  forwardUrl?: string;
  state: SumpState;
  /** This window is on it. */
  current: boolean;
}

/** What a switch answers: done, refused, or a confirmation needed first. */
export type SwitchResult = { ok: true; id: string } | { ok: false; step: string; message: string };

/** A secondary Sump, as its parent keeps it (REQ-000052-sJpO9KMY). */
export interface SecondaryInfo {
  host: string;
  ssh_port: number;
  ssh_user: string;
  sump_port: number;
  owner: string;
  parent_user: string;
  promoted_at: number;
}

/** What Promote answers: the secondary, and whether it joined the catalog. */
export type PromoteResult =
  | {
      ok: true;
      secondary: SecondaryInfo;
      catalog: { ok: true; id: string; name: string } | { ok: false; message: string };
    }
  | { ok: false; message: string };

/** The server image a new Sump runs (REQ-000058-sJpO9KMY). */
export type ImageChoice =
  | { kind: "default" }
  | { kind: "registry"; ref: string }
  | { kind: "file"; path: string };

/** What New Sump sends to provision a Sump over SSH. */
export interface RemoteProvision {
  sshTarget: string;
  sshPort: number;
  sumpPort?: number;
  name?: string;
  /** A key file (read by the main process) or a pasted key; neither: the app's own key. */
  keyFile?: string;
  keyPem?: string;
  image: ImageChoice;
  switchTo?: boolean;
  confirmed?: boolean;
}

/** What provisioning answers: done (the new Sump's id), or the step that failed and why. */
export type ProvisionAnswer =
  | { ok: true; id: string; switched?: boolean }
  | { ok: false; step: string; message: string };

/** One notification. */
export interface Notice {
  at: string;
  text: string;
}

/** What windows hear of the feed. */
export type NoticeEvent = { type: "entry"; entry: Notice } | { type: "cleared" };

/** A failure of a call to a Sump, as the bridge gives it. */
export type SumpErrorInfo =
  | { kind: "timeout"; message: string; limit: "total" | "idle"; limitMs: number }
  | { kind: "http"; message: string; status: number; detail: unknown }
  | { kind: "login-needed"; message: string }
  | { kind: "refused" | "network"; message: string };

/** One call to the window's Sump: a method and a path, never a URL. */
export type SumpRequester = (message: {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  path: string;
  body?: unknown;
  query?: Record<string, string | number | boolean>;
  timeoutMs?: number;
}) => Promise<{ ok: true; value: unknown } | { ok: false; error: SumpErrorInfo }>;

/** An open file (REQ-000034-sJpO9KMY). */
export interface OpenInfo {
  path: string;
  label: string;
  from: number;
  to: number;
}

/** A window's open files and its active one: null shows live. */
export interface OpenList {
  files: OpenInfo[];
  active: string | null;
}

/** A range to capture: the view it is of, what it shows, from and to (ms) (REQ-000041-sJpO9KMY). */
export interface CaptureRequest {
  view: "live" | "file";
  stream: string;
  containers: string[];
  /** The host's block is shown. */
  host: boolean;
  from: number;
  to: number;
}

/** An event's firing, as the main process tells it (REQ-000046-sJpO9KMY). */
export interface Firing {
  sump: string;
  id: string;
  event: string;
  name: string;
  at: string;
  detail: string;
  artifact?: string;
  note?: string;
}

/** The Appearance pane's settings, as the main process keeps them (REQ-000050-sJpO9KMY). */
export interface Appearance {
  hlColor: string;
  nowColor: string;
  nowStyle: "dotted" | "dashed" | "solid";
  liveTrackColor: string;
  recordingColor: string;
  sprockets: boolean;
  statusClearSecs: number;
}

/** The own log's state (REQ-000050-sJpO9KMY). */
export interface OwnLogState {
  enabled: boolean;
  dir: string | null;
  current: string | null;
}

/** An export not written: cancelled, or why it failed (REQ-000041-sJpO9KMY). */
export interface SaveFailure {
  ok: false;
  cancelled?: true;
  message?: string;
}

/** The recording session, as the main process tells it (REQ-000037-sJpO9KMY). */
export interface RecordingState {
  status: "idle" | "recording" | "paused" | "stopped";
  target: { sump: string; stream: string; containers: string[]; host: boolean } | null;
  segments: { from: number; to: number }[];
  segmentStart: number | null;
  /** A recording interrupted by a crash, offered to resume (REQ-000038-sJpO9KMY). */
  interrupted?: { segmentStart: number; pieceStart: number; restartAt: number } | null;
  /** The recording's Sump has left the catalog. */
  sumpGone?: boolean;
}

/** The window's project, as the main process answers (REQ-000035-sJpO9KMY). */
export interface ProjectState {
  ok: boolean;
  cancelled?: boolean;
  message?: string;
  refused?: string[];
  warnings?: string[];
  session: {
    file: string | null;
    name: string;
    dirty: boolean;
    isDefault: boolean;
    missing: string[];
    project: {
      name: string;
      folders: { id: string; name: string; parent: string | null }[];
      items: { id: string; path: string; folder: string | null }[];
      sump: { id: string; stream: string } | null;
      tracks: Record<string, Record<string, { delaySecs: number; hidden: boolean }>>;
    };
  };
  open: OpenList;
  recent: string[];
}

/** The live view's settings, as the main process keeps them (REQ-000031-sJpO9KMY). */
export interface LiveSettings {
  /** Rows this close to the cursor are highlighted, in s. */
  windowSecs: number;
  /** Live tracking: the cursor follows now while live. */
  liveTrack: boolean;
  /** Where live tracking puts the cursor, relative to now, in s; never positive. */
  liveTrackSecs: number;
  /** After a double-click pause, live again after this many s; 0 stays paused. */
  resumeSecs: number;
}

/** The bridge, as far as the shell goes. */
export interface ShellBridge {
  menu: {
    action(name: string): Promise<{ ok: boolean; message?: string }>;
  };
  /** This window's active data stream (REQ-000027-sJpO9KMY). */
  stream?: {
    active(): Promise<string | null>;
    setActive(
      stream: string,
      confirmed?: boolean,
    ): Promise<{ ok: boolean; step?: string; message?: string }>;
    /** Promote an SSH stream to a secondary Sump on its host (REQ-000052-sJpO9KMY). */
    promote?(stream: string): Promise<PromoteResult>;
  };
  /** The analysis view's open files (REQ-000033-sJpO9KMY, REQ-000034-sJpO9KMY). */
  analysis?: {
    list(): Promise<OpenList>;
    request: SumpRequester;
    close(): Promise<{ ok: boolean }>;
  };
  /** The window's project (REQ-000035-sJpO9KMY). */
  project?: {
    get(): Promise<ProjectState>;
    newProject(): Promise<ProjectState>;
    open(): Promise<ProjectState>;
    openFile(file: string): Promise<ProjectState>;
    save(): Promise<ProjectState>;
    saveAs(): Promise<ProjectState>;
    addFiles(): Promise<ProjectState>;
    addPaths(paths: string[]): Promise<ProjectState>;
    /** Import cttc's files as correlate-app's, then add and show them (REQ-000055-sJpO9KMY). */
    importCttc?(): Promise<ProjectState>;
    show(id: string): Promise<ProjectState>;
    change(change: Record<string, unknown> & { op: string }): Promise<ProjectState>;
    tracks(): Promise<{
      item: string | null;
      tracks: Record<string, { delaySecs: number; hidden: boolean }>;
    }>;
  };
  /** Captures and snapshots, saved where the user chooses (REQ-000041-sJpO9KMY). */
  exports?: {
    capture(
      request: CaptureRequest,
    ): Promise<{ ok: true; file: string; empty: boolean } | SaveFailure>;
    saveSnapshot(snapshot: {
      name: string;
      content: string;
      kind: "txt" | "json";
    }): Promise<{ ok: true; file: string } | SaveFailure>;
    /** Export the shown file (REQ-000042-sJpO9KMY). */
    metrics(request: {
      stats: boolean;
      logs: boolean;
      format: "text" | "json";
      detail: "summary" | "full";
    }): Promise<{ ok: true; file: string } | SaveFailure>;
  };
  /** Event artifacts' downloads and firings (REQ-000046-sJpO9KMY). */
  events?: {
    download(artifact: {
      artifact: string;
      name: string;
      size: number | null;
    }): Promise<{ ok: true; file: string } | SaveFailure>;
    onFired(callback: (firing: Firing) => void): () => void;
  };
  /** The recording session (REQ-000037-sJpO9KMY). */
  recording?: {
    get(): Promise<RecordingState>;
    start(target?: {
      stream: string;
      containers: string[];
      host: boolean;
    }): Promise<RecordingState>;
    pause(): Promise<RecordingState>;
    stop(): Promise<RecordingState>;
    resume(from: "interruption" | "now"): Promise<RecordingState>;
    /** Abandon the recording, once the user confirmed (REQ-000039-sJpO9KMY). */
    discard?(): Promise<RecordingState>;
    onChanged(listener: (state: RecordingState) => void): () => void;
  };
  /** Files the OS handed the app (REQ-000036-sJpO9KMY). */
  opened?: {
    take(): Promise<{ files: string[]; ignored: string[] }>;
    onFiles(listener: (arrived: { files: string[]; ignored: string[] }) => void): () => void;
  };
  /** The live view's settings (REQ-000031-sJpO9KMY). */
  live?: {
    get(): Promise<LiveSettings>;
    set(
      change: Partial<LiveSettings>,
    ): Promise<{ ok: boolean; settings?: LiveSettings; message?: string }>;
    onChanged(listener: (settings: LiveSettings) => void): () => void;
  };
  /** The Appearance pane's settings (REQ-000050-sJpO9KMY). */
  appearance?: {
    get(): Promise<Appearance>;
    set(
      change: Partial<Appearance>,
    ): Promise<{ ok: boolean; appearance?: Appearance; message?: string }>;
    onChanged(listener: (appearance: Appearance) => void): () => void;
  };
  /** The Settings pane's own log and Hard Reset (REQ-000050-sJpO9KMY). */
  preferences?: {
    ownLog(): Promise<OwnLogState>;
    setOwnLog(on: boolean): Promise<OwnLogState>;
    hardReset(): Promise<{ ok: boolean }>;
  };
  /** Each stream's containers' order and hidden set (REQ-000030-sJpO9KMY). */
  series?: {
    get(stream: string): Promise<{ order: string[]; hidden: string[] }>;
    set(arrangement: { stream: string; order: string[]; hidden: string[] }): Promise<{
      ok: boolean;
    }>;
  };
  /** The log panels' choices and Export .log (REQ-000029-sJpO9KMY). */
  logs?: {
    prefs(): Promise<{ order: "newest" | "oldest"; lanesOpen: boolean; hostOpen?: boolean }>;
    setPrefs(change: {
      order?: "newest" | "oldest";
      lanesOpen?: boolean;
      hostOpen?: boolean;
    }): Promise<{ ok: boolean }>;
    exportLog(request: {
      source: string;
      name: string;
      from: string;
      to: string;
      order: "newest" | "oldest";
      file?: boolean;
    }): Promise<
      { ok: true; path: string; rows: number } | { ok: false; cancelled?: true; message?: string }
    >;
    /** Ship Logs (REQ-000049-sJpO9KMY): asked where first; the local files erased on a yes. */
    ship?(): Promise<
      | { ok: true; file: string; local: number; erased: number }
      | { ok: false; cancelled?: true; message?: string }
    >;
  };
  /** The data-stream picker's last stream per Sump (REQ-000026-sJpO9KMY). */
  picker?: {
    lastStream(sump: string): Promise<string | null>;
    setLastStream(choice: { sump: string; stream: string }): Promise<{ ok: boolean }>;
  };
  sump: {
    active(): Promise<{ id: string; name: string; kind: string } | null>;
    states(): Promise<StateRecord[]>;
    onState(listener: (record: StateRecord) => void): () => void;
    list(): Promise<ListedSump[]>;
    switchTo(target: { id: string; confirmed?: boolean }): Promise<SwitchResult>;
    /** Provision a Sump on a host over SSH (REQ-000058-sJpO9KMY). */
    provisionRemote?(details: RemoteProvision): Promise<ProvisionAnswer>;
    /** The app's own public key, for a host's authorized_keys. */
    identityKey?(): Promise<{ ok: true; publicKey: string } | { ok: false; message: string }>;
    /** A file chosen with the system's dialog; null when cancelled. */
    chooseFile?(kind: "key" | "image"): Promise<string | null>;
    request: SumpRequester;
  };
  status: {
    history(): Promise<Notice[]>;
    add(text: string): Promise<{ ok: boolean; message?: string }>;
    clear(): Promise<{ ok: boolean }>;
    visible(): Promise<boolean>;
    setVisible(visible: boolean): Promise<{ ok: boolean }>;
    onNotice(listener: (event: NoticeEvent) => void): () => void;
    onVisibility(listener: (visible: boolean) => void): () => void;
  };
  theme: {
    get(): Promise<ThemeMode>;
    set(mode: ThemeMode): Promise<{ ok: boolean }>;
  };
  sidebar: {
    get(): Promise<SidebarLayout>;
    set(change: LayoutChange): Promise<{ ok: boolean; layout?: SidebarLayout; message?: string }>;
    action(name: string): Promise<{ ok: boolean; message?: string }>;
    onLayout(listener: (layout: SidebarLayout) => void): () => void;
    onRun(listener: (name: string) => void): () => void;
  };
}

declare global {
  interface Window {
    correlate?: ShellBridge;
  }
}
