/**
 * The parts of `window.correlate` (preload.cjs) the shell uses: the theme and
 * the sidebar's layout and actions (REQ-000018-sJpO9KMY, REQ-000021-sJpO9KMY).
 * Types only; the main process checks every value.
 */

import type { CorrelateHost } from "./host.js";

/** Where the sidebar sits. */
export type Dock = "left" | "right" | "detached";
/** The sidebar's sections. */

/** The sidebar's layout, as `main/src/sidebar.ts` keeps it. */
export interface SidebarLayout {
  dock: Dock;
  lastDock: "left" | "right";
  width: number;
  collapsed: boolean;
}

/** A change of part of the layout. */
export type LayoutChange = Partial<SidebarLayout>;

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

/**
 * A promoted stream's sub-Sump, as its parent's `GET /streams` gives it
 * (REQ-000052-sJpO9KMY; FR-000324-sJpO9KMY: now with its child `id` and
 * `state`); the other fields come from Sumps older than sub-Sumps.
 */
export interface SecondaryInfo {
  host: string;
  id?: string;
  state?: string;
  ssh_port?: number;
  ssh_user?: string;
  sump_port?: number;
  owner?: string;
  parent_user?: string;
  promoted_at?: number;
}

/** A sub-Sump, as its parent answers `POST /children` (FR-000324-sJpO9KMY). */
export interface ChildInfo {
  id: string;
  stream: string;
  host: string;
  ssh_user: string;
  ssh_port: number;
  sump_port: number;
  folder?: string;
  state: string;
  error: string | null;
  version: string | null;
  /** The child's clock minus the parent's, in ms (phase 2; absent from an older parent). */
  clock_offset_ms?: number | null;
  /** When the parent last reached it (ms). */
  last_contact_at?: number | null;
  /** Per `<source>:<kind>`, the time (ms) of the last record copied. */
  replicated_until?: Record<string, number>;
  /** Ranges (ms) the child trimmed before the parent copied them. */
  gaps?: ChildGapView[];
  /** Whether its version is the parent's. */
  version_ok?: boolean;
  /** Records the parent's checks refused. */
  dropped?: number;
}

/** A range of a source's records a sub-Sump trimmed before its parent copied them (design 5.5). */
export interface ChildGapView {
  source: string;
  kind: string;
  /** From (ms). */
  from: number;
  /** To (ms). */
  to: number;
}

/**
 * How a sub-Sump's data reaches its parent (design sections 5.4 and 5.5),
 * each part null (or empty) when the parent does not report it.
 */
export interface ChildReplicationView {
  /** The child's clock minus the parent's, in ms. */
  clockOffsetMs: number | null;
  /** When the parent last reached it (ms). */
  lastContactAt: number | null;
  /** The time (ms) of the last record copied, the latest of its sources'. */
  replicatedUntil: number | null;
  /** Records lost: trimmed by the child before they were copied. */
  gaps: ChildGapView[];
  /** Records the parent's checks refused. */
  dropped: number;
}

/** What Create Sub-Sump answers: the sub-Sump, and whether it joined the catalog. */
export type PromoteResult =
  | {
      ok: true;
      child: ChildInfo;
      catalog: { ok: true; id: string; name: string } | { ok: false; message: string };
    }
  | { ok: false; message: string };

/** The server image a new Sump runs (REQ-000058-sJpO9KMY). */
export type ImageChoice =
  | { kind: "default" }
  | { kind: "registry"; ref: string }
  | { kind: "file"; path: string };

/** What Add Log Sump… sends to provision a Sump over SSH. */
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
  /** A template's id: its streams and events are set up on the new Sump (REQ-000114-sJpO9KMY). */
  template?: string;
  /** A private Sump, behind an access key, on its own ports (FR-000375-sJpO9KMY). */
  private?: boolean;
  /** A private Sump's log input port. */
  fluentPort?: number;
  /** Kept on its host until its deployer removes it (br-SUMP-000016-sJpO9KMY). */
  kept?: boolean;
}

/** What a data source follows, in a template. */
export interface TemplateFollowed {
  containers: string[];
  services: string[];
}

/** A template's data source (FEAT-000096-sJpO9KMY): its key never held. */
export type TemplateStream =
  | { kind: "ssh"; target: string; port: number; followed: TemplateFollowed }
  | {
      kind: "logsump";
      url: string;
      dockerHost: string;
      followed: TemplateFollowed;
    };

/** A template's event: its definition, as Create Event… sends it. */
export interface TemplateEvent {
  name: string;
  stream: string;
  [field: string]: unknown;
}

/** A Sump template (FEAT-000096-sJpO9KMY), as `templates.yaml` keeps it. */
export interface SumpTemplate {
  id: string;
  name: string;
  createdAt: string;
  image: ImageChoice;
  sumpPort: number;
  sshPort: number;
  selfFollowed: TemplateFollowed | null;
  streams: TemplateStream[];
  events: TemplateEvent[];
}

/** The fields Sump Templates… changes. */
export type TemplateChange = Partial<
  Pick<SumpTemplate, "name" | "image" | "sumpPort" | "sshPort" | "streams" | "events">
>;

/** A templates call's answer: done, or why not. */
export type TemplateAnswer<T> = { ok: true; value: T } | { ok: false; message: string };

/** Where a setup script's Sump comes from (REQ-000128-sJpO9KMY). */
export type SetupWhere = "local" | "remote" | "join";

/** A setup script's Sump, as `main/src/setup/script.ts` has it. */
export interface SetupSump {
  where: SetupWhere;
  name?: string;
  /** `host` or `user@host`. */
  target?: string;
  sshPort: number;
  sumpPort: number;
  /** The key's file; none: the app's own key. */
  keyFile?: string;
  image: ImageChoice;
  private: boolean;
  fluentPort?: number;
  template?: string;
}

/** A setup script (FEAT-000101-sJpO9KMY): no secret in it. */
export interface SetupScript {
  project: string;
  sump: SetupSump;
  selfFollowed: TemplateFollowed | null;
  streams: TemplateStream[];
  events: TemplateEvent[];
}

/** The secrets a run is given, never written anywhere. */
export interface SetupSecrets {
  accessKey?: string;
  apiKeys?: Record<number, string>;
}

/** A setup step, as the run reports it. */
export interface SetupStep {
  key: string;
  label: string;
  state: "waiting" | "running" | "done" | "failed";
  reason?: string;
}

/** What a run answers. */
export type SetupRunAnswer =
  | {
      ok: true;
      end: "done" | "failed" | "stopped";
      steps: SetupStep[];
      /** A new private Sump's access key, shown this once. */
      accessKey?: string;
    }
  | { ok: false; problems: string[] };

/** What Run Setup Script… answers. */
export type SetupOpenAnswer =
  | { ok: true; file: string; script: SetupScript; ask: string[]; notes: string[] }
  | { ok: false; cancelled?: true; problems: string[] };

/** A release newer than the app (FEAT-000102-sJpO9KMY), as `main/src/update/release.ts` reads it. */
export interface NewerRelease {
  version: string;
  notes: string;
  page: string;
  installer: { name: string; url: string; size: number; sha256: string } | null;
}

/** What the app knows of updates, as `main/src/update/updates.ts` keeps it. */
export type UpdateState =
  | { status: "idle" | "checking" | "current"; appVersion: string }
  | { status: "available"; appVersion: string; release: NewerRelease }
  | {
      status: "downloading";
      appVersion: string;
      release: NewerRelease;
      received: number;
      total: number;
    }
  | { status: "downloaded"; appVersion: string; release: NewerRelease; file: string }
  | { status: "failed"; appVersion: string; message: string; release?: NewerRelease };

/** Updates from published releases (FEAT-000102-sJpO9KMY, br-BUILD-000011-sJpO9KMY). */
export interface UpdateBridge {
  state(): Promise<UpdateState>;
  check(): Promise<UpdateState>;
  /** Download, check and open the installer: only after the user confirmed. */
  download(): Promise<UpdateState>;
  open(): Promise<UpdateState>;
  onChanged(listener: (state: UpdateState) => void): () => void;
}

/** A Sump's upgrade under way (FEAT-000102-sJpO9KMY). */
export interface UpgradeNotice {
  to: string;
  by: string;
  since: string;
}

/** The Sumps being upgraded, by Sump ID. */
export interface UpgradesBridge {
  get(): Promise<Record<string, UpgradeNotice>>;
  onChanged(listener: (upgrades: Record<string, UpgradeNotice>) => void): () => void;
}

/** The setup wizard's calls (REQ-000128-sJpO9KMY). */
export interface SetupBridge {
  open(): Promise<SetupOpenAnswer>;
  save(request: {
    script: SetupScript;
  }): Promise<{ ok: true; file: string } | { ok: false; cancelled?: true; message: string }>;
  run(request: { script: SetupScript; secrets: SetupSecrets }): Promise<SetupRunAnswer>;
  resume(request: { script: SetupScript; secrets: SetupSecrets }): Promise<SetupRunAnswer>;
  stop(): Promise<{ ok: boolean }>;
  onProgress(listener: (steps: SetupStep[]) => void): () => void;
}

/** The key vault as the window sees it (BUG-000104-sJpO9KMY). */
export interface VaultState {
  /** `none`: no vault yet (or none could be opened on this run). */
  state: "none" | "locked" | "unlocked";
  /**
   * Whether creating or unlocking it needs the user's passphrase; null when
   * none exists and `{ create: true }` was not asked (that asks the keychain).
   */
  needsPassphrase: boolean | null;
  /** The shortest passphrase accepted. */
  minLength: number;
}

/** What creating or unlocking the vault answers. */
export type VaultAnswer = { ok: true } | { ok: false; message: string };

/** The key vault's calls: its passphrase where safe storage cannot be used (BUG-000104-sJpO9KMY). */
export interface VaultBridge {
  state(request?: { create?: boolean }): Promise<VaultState>;
  create(request: { passphrase?: string; confirmation?: string }): Promise<VaultAnswer>;
  unlock(request: { passphrase: string }): Promise<VaultAnswer>;
}

/** The templates' calls (FEAT-000096-sJpO9KMY). */
export interface TemplatesBridge {
  list(): Promise<TemplateAnswer<SumpTemplate[]>>;
  save(request: { sump: string; name: string }): Promise<TemplateAnswer<SumpTemplate>>;
  update(request: { id: string; change: TemplateChange }): Promise<TemplateAnswer<SumpTemplate>>;
  remove(request: { id: string }): Promise<TemplateAnswer<undefined>>;
}

/** How many use a Sump, and whether this user is its only one (FR-000370-sJpO9KMY). */
export type SumpUsers =
  | {
      ok: true;
      users: number;
      alone: boolean;
      owner: string | null;
      /** A private Sump, behind an access key (br-SUMP-000014-sJpO9KMY). */
      private?: boolean;
      /** Whether this user owns it: only they replace its access key. */
      mine?: boolean;
      /** Who installed it, never passed on (br-SUMP-000016-sJpO9KMY); null for an older Sump. */
      deployer?: string | null;
      /** Kept on its host until its deployer removes it. */
      kept?: boolean;
      /** Whether this user deployed it: only they keep it or remove it. */
      deployedByYou?: boolean;
    }
  | { ok: false; message: string };

/** The host's running shared Sump, which Add Log Sump… offers to join (FR-000368-sJpO9KMY). */
export interface ProvisionJoin {
  sshTarget: string;
  sshPort: number;
  sumpPort: number;
}

/** What provisioning answers: done (the new Sump's id), or the step that failed and why. */
export type ProvisionAnswer =
  | {
      ok: true;
      id: string;
      switched?: boolean;
      /** A private Sump's access key, answered this once (FR-000376-sJpO9KMY). */
      accessKey?: string;
    }
  | {
      ok: false;
      step: string;
      message: string;
      /** The host's running shared Sump, offered to join (FR-000368-sJpO9KMY). */
      join?: ProvisionJoin;
      /** This machine's running Sump, offered to join (FR-000368-sJpO9KMY). */
      joinLocal?: { sumpPort: number };
    };

/** What joining a shared Sump answers: its id, and whether this machine's key was on it already. */
export type JoinAnswer =
  | { ok: true; id: string; already: boolean }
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
  /** Another Sump than the window's, by ID (the project panels' nodes, Phase 3). */
  sump?: string;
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
/** Where a Sump's log follow stands (REQ-000123-sJpO9KMY). */
export type SumpLogState = "starting" | "following" | "unreachable" | "not-installed" | "stopped";

/** One line of a Sump's own log. */
export interface SumpLogLine {
  at: string;
  level: "INFO" | "ERROR";
  text: string;
}

/** A Sump's log as "Show Sump Log"'s tab reads it. */
export interface SumpLogView {
  state: SumpLogState;
  detail: string | null;
  lines: SumpLogLine[];
}

/** A change to a Sump's log: a new line, or a new state. */
export type SumpLogChange =
  | { id: string; line: SumpLogLine }
  | { id: string; state: SumpLogState; detail: string | null };

/** Whether Docker is never used on this computer, and whether to ask it now (REQ-000122-sJpO9KMY). */
export interface DockerChoice {
  refused: boolean;
  ask: boolean;
  /** No Sump known yet (FR-000384-sJpO9KMY); absent from an older main process. */
  noSump?: boolean;
}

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

/** A metric file in a project's or the orphaned area's tree (correlate-sidebar Phase 2). */
export interface TreeFileView {
  kind: "file";
  /** The ID the main process gives it back by; never a path. */
  id: string;
  name: string;
  /** Why it cannot be opened. */
  missing?: string;
  /** A file outside the store a migrated project referenced. */
  external?: boolean;
}

/** A folder of a tree. */
export interface TreeFolderView {
  kind: "folder";
  path: string;
  name: string;
  children: TreeNodeView[];
}

export type TreeNodeView = TreeFileView | TreeFolderView;

/** A key an export made on a Sump's host (FR-000458-sJpO9KMY). */
export interface ExportedKeyView {
  id: string;
  /** The day it was made, `YYYY-MM-DD`. */
  made: string;
  /** The project exported. */
  project: string;
  /** This app itself connects with it. */
  own: boolean;
}

/** A Sump in a project's panel. */
export interface PanelSumpView {
  id: string;
  label: string;
  /** `orphaned` (FR-000341-sJpO9KMY): a sub-Sump whose parent left the project; no parent any more. */
  state: "active" | "uninstalling" | "needs-reconnect" | "orphaned";
  selected: boolean;
  /** The lifecycle's state (`active`, `unreachable`, …), if known (Phase 3). */
  live: string | null;
  /** Why it is not usable now: not answering, or its login failed. */
  problem: string | null;
  /** A recording runs, or waits to be saved, on it. */
  recording: boolean;
  /** Its lists are the last known ones: it has not answered this run. */
  stale: boolean;
  streams: PanelNamedView[];
  events: PanelNamedView[];
  /** An imported Sump's address, from its archive, to reconnect to (REQ-000087-sJpO9KMY). */
  remote?: { target: string; sshPort: number; sumpPort: number };
  /**
   * It came with an SSH key in an encrypted project file (FR-000457-sJpO9KMY):
   * whether its access key is needed too, and the log-sump servers whose API
   * key is.
   */
  imported?: { key: boolean; private: boolean; servers: string[] };
  /**
   * Set up by the other app sharing the projects, not reconnected here yet
   * (REQ-000137-sJpO9KMY); shown as `needs-reconnect`.
   */
  elsewhere?: true;
  /**
   * It answers as another Sump (br-PROJ-000008-sJpO9KMY): disabled, with
   * Check Again and Review the Change…; `problem` says why.
   */
  mismatch?: true;
  /**
   * A sub-Sump's parent (FR-000324-sJpO9KMY): drawn on the row of the data
   * source it collects (FR-000438-sJpO9KMY); `live` is then the parent's report (`provisioning`,
   * `active`, `unreachable`, `uninstalling`) or `unknown`.
   */
  parent?: string;
  /** The parent's data source it collects, once its parent has said so (FR-000438-sJpO9KMY). */
  stream?: string;
  /** Why a sub-Sump is in its state, as its parent says. */
  reason?: string;
  /** A sub-Sump's version, as its parent reports it. */
  version?: string | null;
  /** Why Upgrade… cannot act on a top Sump, beyond its state (FR-000391-sJpO9KMY). */
  cannotUpgrade?: string;
  /** A sub-Sump of another version than its parent's: "needs upgrading" (design section 6). */
  needsUpgrade?: boolean;
  /** How a sub-Sump's data reaches its parent; absent when the parent does not report it. */
  replication?: ChildReplicationView;
  /** A sub-Sump its parent is upgrading, detaching or uninstalling: "being upgraded" (FR-000338, FR-000339-sJpO9KMY). */
  busy?: string;
  /** The host a sub-Sump runs on (FR-000339-sJpO9KMY). */
  host?: string;
  /** A sub-Sump just detached, in no project, offered to Reconnect… (FR-000339-sJpO9KMY). */
  detached?: boolean;
}

/**
 * What becomes of a sub-Sump when its parent is deleted (FR-000340-sJpO9KMY);
 * `takeOut` for one that does not answer (FR-000344-sJpO9KMY).
 */
export type ChildChoice = "uninstall" | "detach" | "takeOut";

/** A Sump's data source or event (Phase 3, REQ-000069-sJpO9KMY). */
export interface PanelNamedView {
  id: string;
  name: string;
  /** Why it is disabled: its Sump answered without it (br-PROJ-000008). */
  disabled?: string;
  /** A stream a sub-Sump collects: "via <host> (sub-Sump)" (FR-000324-sJpO9KMY). */
  via?: string;
  /** Its sub-Sump is unreachable: the time (ms) of the last record copied, null if not known (design 6). */
  viaSilent?: { dataUntil: number | null };
  /** An event its Sump has turned off (FR-000395-sJpO9KMY). */
  off?: true;
  /** What a data source collects, as its Sump last answered (FR-000437-sJpO9KMY); absent when not known. */
  collected?: CollectedView;
}

/** What a data source collects on its host: names, and whether it is paused (FR-000437-sJpO9KMY). */
export interface CollectedView {
  /** How its Sump reaches it: `self` is its own host, `logsump` a log-sump server's. */
  kind: string;
  containers: string[];
  services: string[];
  paused: boolean;
}

/** What the project panels ask of the window that shows the live view (Phase 3). */
export interface SidebarTarget {
  sump?: string;
  stream?: string;
  event?: string;
  /** A container's name, of the stream (FR-000439-sJpO9KMY). */
  container?: string;
  /** A Swarm service's name, of the stream (FR-000439-sJpO9KMY). */
  service?: string;
  /** A dialog, for its help (`help/topics.ts`, REQ-000145-sJpO9KMY). */
  topic?: string;
}

/** A loaded project's panel. */
export interface PanelView {
  id: string;
  name: string;
  dirty: boolean;
  sumps: PanelSumpView[];
  /** The names of its Sumps removed from this app only (REQ-000139-sJpO9KMY); absent when none. */
  hiddenSumps?: string[];
  metrics: TreeNodeView[];
}

/** An open tab (REQ-000077-sJpO9KMY), keyed by its tree row. */
export interface TabView {
  key: string;
  /** `sumplog`: a Sump's own log, live (REQ-000123-sJpO9KMY), key `l:<project>:<sump>`. */
  kind: "project" | "metric" | "sumplog";
  label: string;
  title: string;
  project: string | null;
  path: string | null;
  stream: string | null;
}

/** What the sidebar's projects draw, as the main process keeps it. */
export interface WorkspaceView {
  mode: "writable" | "read-only" | "unavailable";
  why: string | null;
  projects: { id: string; name: string }[];
  panels: PanelView[];
  selected: string | null;
  orphans: TreeNodeView[];
  /** The main window's tabs, in the order opened. */
  tabs?: TabView[];
  activeTab?: string | null;
  /** The main window's Sump and the project holding it, if any (REQ-000086-sJpO9KMY). */
  windowSump?: { id: string; label: string; project: string | null } | null;
}

/** What a change of the store answers. */
export interface StoreAnswer {
  ok: boolean;
  message?: string;
  view: WorkspaceView;
  created?: string;
  sump?: string | null;
  orphan?: string;
  conflicts?: { id: string; name: string }[];
  /** `store.remove`, `store.deleteSump` of a parent: each step of a deletion that failed part-way. */
  steps?: { what: string; ok: boolean; message?: string }[];
  /** The explorer's changes: the row made, renamed or moved to. */
  row?: string;
  /** `store.moveEntries`: names already in the target folder; nothing was moved. */
  taken?: string[];
  /** `store.exportProject`: files the project lists that are gone; nothing was written. */
  missing?: string[];
  /** `store.importProject`: the archive's name is taken or refused; nothing was written. */
  needsName?: { file: string; name: string; suggested: string; reason: string };
  /** `store.importProject`: the file is encrypted; its key is asked for, `reason` when one did not open it. */
  needsKey?: { file: string; reason?: string };
  /** `store.exportSealed`: the Sumps whose host did not answer; nothing was done. */
  unreached?: { id: string; label: string; reason: string }[];
  /** `store.exportSealed`: the file's key, given this once, and what the file does not hold. */
  sealed?: { file: string; key: string; notes: string[] };
  /** The user cancelled a dialog; nothing changed. */
  cancelled?: boolean;
  /** `store.importProject`: the project made. */
  imported?: string;
  /** `store.detachChild`: the sub-Sump detached, for the Reconnect… dialog that opens next (FR-000339-sJpO9KMY). */
  reconnect?: {
    id: string;
    label: string;
    remote: { target: string; sshPort: number; sumpPort: number };
  };
}

/** What the window showing the sidebar is asked to do (the File menu's project items). */
export type SidebarAsk =
  | "new-project"
  | "load-project"
  | "import-project"
  | "export-project"
  /** The first start's Add Log Sump…, when the sidebar is not in this window (BUG-000122-sJpO9KMY). */
  | "first-sump";

/** What showing files answers. */
export interface ShowAnswer {
  ok: boolean;
  cancelled?: boolean;
  message?: string;
  refused: string[];
  warnings: string[];
  open: OpenList;
  /** The tree row of the last file shown, to select it. */
  row?: string | null;
}

/** A track's settings in the analysis view. */
export interface TrackSettings {
  delaySecs: number;
  hidden: boolean;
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
  /** Sump templates (FEAT-000096-sJpO9KMY). */
  templates?: TemplatesBridge;
  /** The setup wizard and its scripts (REQ-000128-sJpO9KMY). */
  setup?: SetupBridge;
  /** Updates from published releases (FEAT-000102-sJpO9KMY). */
  update?: UpdateBridge;
  /** Sumps being upgraded, their views paused (FEAT-000102-sJpO9KMY). */
  upgrades?: UpgradesBridge;
  /** The key vault's passphrase (BUG-000104-sJpO9KMY). */
  vault?: VaultBridge;
  menu: {
    action(name: string): Promise<{ ok: boolean; message?: string }>;
  };
  /** This window's active data source (REQ-000027-sJpO9KMY). */
  stream?: {
    active(): Promise<string | null>;
    setActive(stream: string): Promise<{ ok: boolean; step?: string; message?: string }>;
    /** Create a sub-Sump on an SSH stream's host, after the user's consent (FR-000324-sJpO9KMY). */
    promote?(stream: string): Promise<PromoteResult>;
  };
  /** The analysis view's open files (REQ-000033-sJpO9KMY, REQ-000034-sJpO9KMY). */
  analysis?: {
    list(): Promise<OpenList>;
    request: SumpRequester;
    close(): Promise<{ ok: boolean }>;
  };
  /** The projects the sidebar shows (correlate-sidebar Phase 2). */
  store?: {
    get(): Promise<WorkspaceView>;
    create(name: string): Promise<StoreAnswer>;
    load(id: string): Promise<StoreAnswer>;
    close(id: string): Promise<StoreAnswer>;
    select(id: string, sump?: string): Promise<StoreAnswer>;
    rename(id: string, name: string): Promise<StoreAnswer>;
    /**
     * Delete a project; `children`: what becomes of each sub-Sump
     * (FR-000340-sJpO9KMY); `takeOut`: its top Sumps that do not answer, only
     * taken out (FR-000344-sJpO9KMY).
     */
    remove(
      id: string,
      options?: { children?: Record<string, ChildChoice>; takeOut?: string[] },
    ): Promise<StoreAnswer>;
    save(id?: string): Promise<StoreAnswer>;
    refresh(): Promise<StoreAnswer>;
    resolve(id: string, choice: "mine" | "disk"): Promise<StoreAnswer>;
    /** Show a file of the tree in the main window. */
    /** Show a tree file in the main window, opening its tab unless `tab` is false. */
    open(id: string, options?: { tab?: boolean }): Promise<ShowAnswer>;
    /** Show captures, downloads or files the OS handed the app; they join the selected project. */
    addPaths(paths: string[]): Promise<ShowAnswer>;
    /** Import Metrics File…; `into`, the explorer row chosen on, takes the copies (FR-000387-sJpO9KMY). */
    importCttc(into?: string): Promise<ShowAnswer>;
    /** Migrate `.correlator` files into the store and show their panels. */
    adopt(paths: string[]): Promise<StoreAnswer>;
    /** Ask a Sump (or every Sump of the panels) for its streams and events now. */
    revalidate?(sump?: string): Promise<StoreAnswer>;
    /** Review the Change… (br-PROJ-000008-sJpO9KMY): keep the identity a Sump answered with. */
    acceptSump?(sump: string): Promise<StoreAnswer>;
    /** Edit…'s name for a Sump or sub-Sump, in its project (FR-000392-sJpO9KMY). */
    relabelSump?(sump: string, label: string): Promise<StoreAnswer>;
    /** Take a disabled stream or event out of its project. */
    removeNamed?(sump: string, kind: "stream" | "event", id: string): Promise<StoreAnswer>;
    /** Take a file gone from disk out of its project. */
    removeMissing?(id: string): Promise<StoreAnswer>;
    /**
     * Uninstall a Sump, then take it out of its project (REQ-000071); a
     * parent's sub-Sumps first, as `children` says (FR-000340-sJpO9KMY);
     * `takeOut` only takes an unreachable Sump out (FR-000341-sJpO9KMY).
     */
    deleteSump?(
      sump: string,
      options?: {
        children?: Record<string, ChildChoice>;
        takeOut?: boolean;
        /** Take it out of its project and leave it running (FR-000444-sJpO9KMY). */
        leaveRunning?: boolean;
        /** Its deployer's Remove Log Sump… of a kept Sump (FR-000414-sJpO9KMY). */
        removeKept?: boolean;
      },
    ): Promise<StoreAnswer>;
    /** Remove Log Sump… (FR-000369-sJpO9KMY): the Sump removes this user, then it leaves its project. */
    leaveSump?(sump: string): Promise<StoreAnswer>;
    /** Who use a Sump, for its menu (FR-000370-sJpO9KMY). */
    sumpUsers?(sump: string): Promise<SumpUsers>;
    /** Keep on Host (FR-000414-sJpO9KMY): its deployer keeps the Sump on its host, or not. */
    keepSump?(sump: string, kept: boolean): Promise<StoreAnswer>;
    /** Upgrade… a sub-Sump through its parent (FR-000338-sJpO9KMY). */
    upgradeChild?(sump: string): Promise<StoreAnswer>;
    /**
     * Upgrade… a Sump on its host over SSH, to the app's version
     * (FR-000391-sJpO9KMY); its image from `imageFile`, a local `.tar` or
     * `.tar.gz` file, when given (REQ-000130-sJpO9KMY).
     */
    upgradeSump?(sump: string, imageFile?: string): Promise<StoreAnswer>;
    /** Remove Sub-Sump…: detach a sub-Sump through its parent (FR-000339-sJpO9KMY). */
    detachChild?(sump: string): Promise<StoreAnswer>;
    /** The metric file explorer (REQ-000073-sJpO9KMY). */
    newFolder?(row: string, name: string): Promise<StoreAnswer>;
    renameEntry?(row: string, name: string): Promise<StoreAnswer>;
    moveEntries?(rows: string[], target: string, keepBoth?: boolean): Promise<StoreAnswer>;
    duplicate?(row: string): Promise<StoreAnswer>;
    trash?(row: string): Promise<StoreAnswer>;
    /** Write a project as an archive (.zip); `missing` answered unless `goOn`. */
    exportProject?(id: string, goOn?: boolean): Promise<StoreAnswer>;
    /** Bring an archive in as a new project; asks for the file unless given, an encrypted one's key. */
    importProject?(file?: string, name?: string, key?: string): Promise<StoreAnswer>;
    /**
     * Write a project as an encrypted file (FR-000454-sJpO9KMY); the hosts not
     * reached and the files gone are answered first, until `without` and `goOn`.
     */
    exportSealed?(
      id: string,
      options?: { metrics?: boolean; goOn?: boolean; without?: string[] },
    ): Promise<StoreAnswer>;
    /** The keys exports made on a Sump's host, and taking one off it (FR-000458-sJpO9KMY). */
    exportedKeys?(
      sump: string,
    ): Promise<{ ok: true; keys: ExportedKeyView[] } | { ok: false; message: string }>;
    revokeKey?(sump: string, key: string): Promise<{ ok: boolean; message?: string }>;
    /** The tabs (REQ-000077-sJpO9KMY): open a row's tab, activate or close one. */
    openTab?(row: string, sump?: string, stream?: string): Promise<StoreAnswer>;
    activateTab?(key: string): Promise<StoreAnswer>;
    /** Add the main window's Sump, in no project, to the active tab's project (REQ-000086-sJpO9KMY). */
    adoptSump?(): Promise<StoreAnswer>;
    /** Reconnect an imported Sump (REQ-000087-sJpO9KMY), with a key file or the identity key. */
    reconnectSump?(
      sump: string,
      options?: {
        target?: string;
        sshPort?: number;
        sumpPort?: number;
        keyFile?: string;
        /** With the key it came with, and what that needs (FR-000457-sJpO9KMY). */
        imported?: boolean;
        accessKey?: string;
        apiKeys?: Record<string, string>;
      },
    ): Promise<StoreAnswer>;
    /** Remove a Sump the other app set up from this app only (REQ-000139-sJpO9KMY). */
    hideSump?(sump: string): Promise<StoreAnswer>;
    /** Show a project's Sumps removed from this app only again (REQ-000139-sJpO9KMY). */
    showSumps?(project: string): Promise<StoreAnswer>;
    closeTab?(key: string): Promise<StoreAnswer>;
    describe?(
      row: string,
    ): Promise<{ ok: boolean; message?: string; name?: string; folder?: boolean; open?: boolean }>;
    folders?(
      row: string,
    ): Promise<{ ok: boolean; message?: string; folders: { row: string; path: string }[] }>;
    /** Show a metric file or folder in the system's file manager (FR-000396-sJpO9KMY). */
    reveal?(row: string): Promise<{ ok: boolean; message?: string }>;
    tracks(): Promise<{
      file: string | null;
      kept: boolean;
      tracks: Record<string, TrackSettings>;
    }>;
    setTrack(change: {
      container: string;
      delaySecs?: number;
      hidden?: boolean;
    }): Promise<StoreAnswer>;
    onChanged(listener: (view: WorkspaceView) => void): () => void;
    onShown(listener: (open: OpenList) => void): () => void;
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
  /** Each installed Sump's own log, followed live (REQ-000123-sJpO9KMY). */
  sumpLog?: {
    get(id: string): Promise<SumpLogView>;
    onChanged(listener: (change: SumpLogChange) => void): () => void;
  };
  /** The Settings pane's own log and Hard Reset (REQ-000050-sJpO9KMY). */
  preferences?: {
    ownLog(): Promise<OwnLogState>;
    setOwnLog(on: boolean): Promise<OwnLogState>;
    hardReset(): Promise<{ ok: boolean }>;
    /** "Never use Docker on this computer" (REQ-000122-sJpO9KMY); `ask` on a first start. */
    docker?(): Promise<DockerChoice>;
    setDocker?(refused: boolean): Promise<DockerChoice & { ok: boolean; message?: string }>;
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
    active(): Promise<{ id: string; name: string; kind: string; host?: string } | null>;
    states(): Promise<StateRecord[]>;
    onState(listener: (record: StateRecord) => void): () => void;
    /** Hear this window's active Sump change (BUG-000109-sJpO9KMY); returns the stop. */
    onActive?(
      listener: (sump: { id: string; name: string; kind: string; host?: string } | null) => void,
    ): () => void;
    list(): Promise<ListedSump[]>;
    switchTo(target: { id: string }): Promise<SwitchResult>;
    /** Whether Docker answers on this computer; never asked while refused (br-CONN-000006-sJpO9KMY). */
    plan?(): Promise<{ docker: boolean }>;
    /** Install a Sump on this computer, in its Docker (REQ-000148-sJpO9KMY). */
    provisionLocal?(options: { switchTo: boolean; template?: string }): Promise<ProvisionAnswer>;
    /** Provision a Sump on a host over SSH (REQ-000058-sJpO9KMY). */
    provisionRemote?(details: RemoteProvision): Promise<ProvisionAnswer>;
    /** Join the host's running shared Sump a provisioning offered (FR-000368-sJpO9KMY). */
    join?(
      details:
        | (Omit<RemoteProvision, "image" | "template"> & { sumpPort: number; accessKey?: string })
        | { local: true; sumpPort: number; switchTo?: boolean },
    ): Promise<JoinAnswer>;
    /** The next free ports on a host, for a private Sump (FR-000375-sJpO9KMY). */
    freePorts?(details: {
      sshTarget: string;
      sshPort: number;
      keyPem?: string;
      keyFile?: string;
    }): Promise<
      | { ok: true; sumpPort: number; fluentPort: number }
      | { ok: false; step: string; message: string }
    >;
    /** The app's own public key, for a host's authorized_keys. */
    identityKey?(): Promise<{ ok: true; publicKey: string } | { ok: false; message: string }>;
    /** A file chosen with the system's dialog; null when cancelled. */
    chooseFile?(kind: "key" | "image"): Promise<string | null>;
    /** Rename a Sump in the catalog (Edit…, REQ-000070-sJpO9KMY). */
    rename?(change: { id: string; name: string }): Promise<{ ok: boolean; message?: string }>;
    /** Give a remote Sump another SSH key; it must log in first. */
    replaceKey?(change: { id: string; keyPem: string }): Promise<{ ok: boolean; message?: string }>;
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
    action(name: string, target?: SidebarTarget): Promise<{ ok: boolean; message?: string }>;
    onLayout(listener: (layout: SidebarLayout) => void): () => void;
    onRun(listener: (name: string, target?: SidebarTarget) => void): () => void;
    /** What the window showing the sidebar is asked to do (correlate-sidebar Phase 2). */
    onAsk?(listener: (name: SidebarAsk) => void): () => void;
  };
}

declare global {
  interface Window {
    correlate?: ShellBridge;
    /** Set by the VS Code extension only (REQ-000133-sJpO9KMY). */
    correlateHost?: CorrelateHost;
  }
}
