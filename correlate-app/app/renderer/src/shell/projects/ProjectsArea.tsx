/**
 * The sidebar's projects (Phase 2 of the correlate-sidebar roadmap,
 * REQ-000064 to REQ-000067-sJpO9KMY; design sections 1 to 4, 7 and 8): the
 * toolbar (New, Load, Import, Export, Refresh, Preferences), one panel per
 * loaded project with its tree, then the kept-files panel; inline
 * naming, the project menu, the delete and conflict dialogs; on the rail,
 * the toolbar and one initial per panel.
 *
 * Everything it shows is the main process's (`store:changed`), so the main
 * window and the detached sidebar agree; every change goes through
 * `window.correlate.store`, and a refusal is said in the status bar with
 * what is unchanged.
 *
 * Phase 3 (REQ-000069 to REQ-000072-sJpO9KMY): each Sump's Data Sources and
 * Events under its row, with their states (⏺ recording, ⏳ uninstalling, ⚠
 * not answering, ⊘ disabled); the Sump, stream and event menus; Delete Log
 * Sump… and Delete Project… uninstalling after a confirmation that lists
 * each step. Actions that open a dialog run in the window showing the live
 * view, on the node's Sump (`onNode`); Pause Collecting and Delete Event…
 * are asked of the Sump from here.
 *
 * Data sources (REQ-000144-sJpO9KMY): a row per host, the containers and
 * services its Sump collects under it, each with a menu of its own; the
 * sub-Sump collecting a host is said on that host's row, its items on that
 * host's menu, and only one with no host listed has a row of its own.
 *
 * Hierarchical Sumps, phase 3 (FR-000338 to FR-000341-sJpO9KMY): a
 * sub-Sump's Upgrade… (enabled only while it needs upgrading and its parent answers)
 * and Remove Sub-Sump…; Remove Log Sump… and Delete Project… on a
 * parent list each sub-Sump with "Uninstall it too" (chosen) or "Keep it
 * running on its own"; an unreachable parent is only taken out, its
 * sub-Sumps then shown in an Orphaned Sub-Sumps group with Reconnect… and
 * Remove from Project…, confirmed (FR-000388-sJpO9KMY).
 *
 * A shared Sump (FEAT-000097, FR-000369 and FR-000370-sJpO9KMY): its menu
 * asks the Sump who use it; while others do, Remove Log Sump… is offered and
 * Remove Log Sump… disabled, saying how many. Edit… changes
 * only this app: the Sump's name and its SSH key.
 *
 * A kept Sump (br-SUMP-000016-sJpO9KMY, FR-000413 and FR-000414-sJpO9KMY):
 * Remove Log Sump… and Delete Project… only take it out of the project; its
 * deployer has Keep on Host / Don't Keep on Host and Remove Log Sump…, the
 * latter once no one else uses it.
 */
import { type KeyboardEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ContextMenu, copyText, type MenuEntry } from "../../components/index.js";
import { deleteEvent, type SumpEvent, updateEvent } from "../../events/api.js";
import type { ConfirmTopic } from "../../help/topics.js";
import { Icon, type IconName } from "../../icons/Icon.js";
import { clock } from "../../logs/api.js";
import { listStreams, pauseStream } from "../../streams/api.js";
import type {
  ChildChoice,
  PanelNamedView,
  PanelSumpView,
  PanelView,
  ShellBridge,
  SidebarTarget,
  StoreAnswer,
  SumpLogState,
  SumpRequester,
  SumpUsers,
  TreeNodeView,
  WorkspaceView,
} from "../bridge.js";
import { AccessKeyDialog } from "./AccessKeyDialog.js";
import { type EditedSump, EditSumpDialog, type SumpSetting } from "./EditSumpDialog.js";
import { explorerRow, treeOf, useExplorer } from "./Explorer.js";
import { ExportedKeysDialog } from "./ExportedKeysDialog.js";
import { ExportProjectDialog } from "./ExportProjectDialog.js";
import { ConnectImportedDialog, ImportKeyDialog } from "./ImportedDialogs.js";
import { NameEditor } from "./NameEditor.js";
import { fileIcon } from "./nodeIcons.js";
import {
  ConfirmDeleteDialog,
  DeleteStepsDialog,
  ExportMissingDialog,
  type FailedSteps,
  StoreConflictDialog,
  UseSumpDialog,
} from "./ProjectDialogs.js";
import { ReconnectDialog } from "./ReconnectDialog.js";
import { SaveTemplateDialog } from "./SaveTemplateDialog.js";
import { Tree, type TreeItem } from "./Tree.js";

/**
 * Why Upgrade… cannot act on a Sump of a project (FR-000391-sJpO9KMY), or
 * null when it can: being uninstalled or upgraded, imported and not
 * reconnected, this computer's, not answering, not installed by this user
 * (as the Sump answered who owns it), or already at the app's version.
 */
export function upgradeWhyNot(sump: PanelSumpView, shared: SumpUsers | undefined): string | null {
  if (sump.state === "uninstalling") return `${sump.label} is being uninstalled`;
  if (sump.busy) return `${sump.label} is ${sump.busy}`;
  if (sump.state === "needs-reconnect") return `Reconnect ${sump.label} first`;
  if (sump.cannotUpgrade) return sump.cannotUpgrade;
  if (sump.problem || sump.live !== "active") return `${sump.label} does not answer`;
  if (shared === undefined) return `Asking ${sump.label} who installed it`;
  if (shared.ok && shared.mine === false)
    return `Only ${shared.owner ?? "the user who installed it"} upgrades ${sump.label}`;
  if (!sump.needsUpgrade)
    return sump.version
      ? `${sump.label} already runs this app's version (${sump.version})`
      : `${sump.label} has not said its version yet`;
  return null;
}

/**
 * A kept Sump's line for its menu and confirmations (br-SUMP-000016-sJpO9KMY):
 * who keeps it on its host, or null when it is not kept.
 */
export function keptBy(shared: SumpUsers | undefined): string | null {
  if (!shared?.ok || !shared.kept) return null;
  return shared.deployedByYou ? "you" : (shared.deployer ?? "its deployer");
}

/** The area's props. */
export interface ProjectsAreaProps {
  bridge: ShellBridge;
  /** The sidebar is a rail: the toolbar and the projects' initials only. */
  collapsed: boolean;
  /** Open the sidebar (a rail's initial was clicked). */
  onExpand: () => void;
  /** Tell the user, in the status bar's live region. */
  say: (text: string) => void;
  onPreferences: () => void;
  /** Add Log Sump…: the Add Log Sump dialog, for the selected project. */
  onNewSump: () => void;
  /** A Sump was renamed or given another key from its settings. */
  onSumpChanged?: () => void;
  /** A node's action that opens a dialog, run on its Sump by the window showing the live view. */
  onNode?: (action: NodeAction, target: SidebarTarget) => void;
  /**
   * The first start's Add Log Sump… (FR-000384-sJpO9KMY), asked each time
   * this number grows: with no project selected a new one is named first, as
   * "Create a new project" does, so that the Sump has a project to join;
   * then Add Log Sump… opens. Cancelling the name opens nothing.
   */
  firstSump?: number;
}

/** The node actions run by the window showing the live view. */
export type NodeAction =
  | "capture-metrics"
  | "take-snapshot"
  | "create-event"
  | "edit-events"
  | "edit-event"
  | "new-data-stream"
  | "edit-data-streams"
  | "remove-data-stream"
  | "promote-data-stream"
  | "use-stream"
  | "show-logs"
  | "stop-collecting";

/** The toolbar's buttons, in the design's order. */
const TOOLS = [
  { id: "new", glyph: "＋", label: "Create a new project" },
  { id: "load", glyph: "⇩", label: "Load a project from the project store" },
  { id: "import", glyph: "⤓", label: "Import a project from an archive" },
  { id: "export", glyph: "⤒", label: "Export the selected project as an archive" },
  { id: "refresh", glyph: "⟳", label: "Refresh: read the projects and their files again" },
  { id: "preferences", glyph: "⚙", label: "Open the preferences" },
] as const;
type Tool = (typeof TOOLS)[number]["id"];

/** Why Import and Export are not there yet. */

/** What is being named: a new project, or a project renamed. */
type Naming =
  /** `andSump`: Add Log Sump… opens once the project is created (FR-000384-sJpO9KMY). */
  | { kind: "new"; andSump?: boolean }
  | { kind: "rename"; id: string }
  /** An archive whose name is taken or refused: named again before anything is written. */
  | { kind: "import"; file: string; suggested: string; reason: string; key?: string }
  | null;

/** A destructive action waiting for its confirmation: what will happen, in order. */
interface Confirming {
  title: string;
  steps: string[];
  button: string;
  /**
   * Run once confirmed, with what was chosen for each sub-Sump listed
   * (FR-000340-sJpO9KMY) and Upgrade…'s image file, if one was chosen
   * (REQ-000130-sJpO9KMY).
   */
  run: (choices: Record<string, ChildChoice>, imageFile?: string) => Promise<void>;
  /** What its question mark explains (`help/topics.ts`); removing a Log Sump when left out. */
  help?: ConfirmTopic;
  /** The icon left of its title; a Log Sump's when left out. */
  icon?: IconName;
  /** The row the focus goes back to on Cancel. */
  back: string;
  /**
   * Sub-Sumps of a parent being deleted, each with "Uninstall it too"
   * (chosen) or "Keep it running on its own" (FR-000340-sJpO9KMY).
   */
  children?: { id: string; label: string; parent: string }[];
  /** The confirming button's look: red for what removes, blue otherwise (Upgrade…). */
  kind?: "danger" | "primary";
  /** Upgrade…'s image choice: the registry's, or a local image file (REQ-000130-sJpO9KMY). */
  image?: boolean;
  /**
   * The ways it can be done, the least destructive first and chosen
   * (FR-000444-sJpO9KMY); the steps, button and `run` are then the chosen way's.
   */
  ways?: Way[];
}

/** One way to remove a Sump: what it is called, and its own confirmation. */
interface Way {
  label: string;
  plan: Confirming;
}

/**
 * The project a row is in: `p:<id>`, `p:<id>/…`, and `<kind>:<id>:…` for a
 * Sump (`s`), its Data Sources (`ds`) and Events (`es`) nodes, a sub-Sump
 * with no data source listed (`cs`), an orphaned sub-Sump (`os`,
 * FR-000341-sJpO9KMY), a data source (`st`), what it collects (`ct`), an event (`ev`), a folder (`f`) or a file (`m`, `x`).
 */
export function projectOfRow(row: string): string | null {
  const m = /^(?:p:([^/]+)|(?:s|ds|es|cs|os|st|ct|ev|f|m|x):([^:]+):)/.exec(row);
  return m ? (m[1] ?? m[2] ?? null) : null;
}

/**
 * A Sump node's kind: the Sump, its groups, a data source, what it collects
 * (FR-000437-sJpO9KMY), an event, a sub-Sump (FR-000438-sJpO9KMY), an orphaned sub-Sump (FR-000341-sJpO9KMY).
 */
export type SumpRowKind = "s" | "ds" | "es" | "cs" | "os" | "st" | "ct" | "ev";

/**
 * A Sump node's parts: its kind, project, Sump, and stream or event ID
 * (`collectedOf` reads a collected row's). For a sub-Sump's own row (`cs`)
 * the Sump is the sub-Sump itself.
 */
export function sumpRow(
  row: string,
): { kind: SumpRowKind; project: string; sump: string; item?: string } | null {
  const m = /^(s|ds|es|cs|os|st|ct|ev):([^:]+):([^:]+)(?::(.+))?$/.exec(row);
  if (!m) return null;
  const [, kind, project, sump, item] = m;
  return {
    kind: kind as SumpRowKind,
    project: project as string,
    sump: sump as string,
    ...(item === undefined ? {} : { item }),
  };
}

/** How many files outside the store a project's tree lists (they stay where they are on delete). */
function countExternal(nodes: TreeNodeView[]): number {
  return nodes.reduce(
    (n, node) =>
      n + (node.kind === "folder" ? countExternal(node.children) : node.external ? 1 : 0),
    0,
  );
}

/** A Sump's mark and state, most telling first; `tip` is what its mark means. */
function sumpMark(s: PanelSumpView): { mark?: string; state?: string; tip?: string } {
  if (s.state === "uninstalling") return { mark: "⏳", state: "uninstalling" };
  // Being upgraded on its host (FR-000391-sJpO9KMY).
  if (s.busy) return { mark: "⏳", state: s.busy };
  const parts = [
    s.recording ? "recording" : null,
    s.problem,
    s.elsewhere
      ? "set up in the other correlate app: Reconnect… to use it here, or Remove Log Sump… to hide it"
      : s.state === "needs-reconnect"
        ? "needs reconnecting"
        : null,
    // Another version than the app's (FR-000391-sJpO9KMY).
    s.needsUpgrade && !s.problem ? "needs upgrading" : null,
  ].filter((x): x is string => Boolean(x));
  const tip = parts.join("; ");
  if (s.selected) parts.push("selected");
  const mark = s.recording
    ? "⏺"
    : s.problem || s.state === "needs-reconnect" || s.needsUpgrade
      ? "⚠"
      : undefined;
  return {
    mark,
    state: parts.length > 0 ? parts.join("; ") : undefined,
    ...(tip ? { tip } : {}),
  };
}

/**
 * A sub-Sump's mark and state (FR-000324-sJpO9KMY), with the sidebar's marks:
 * none when active; ⚠ grey with the parent's reason when unreachable; the
 * spinner while provisioning, uninstalling, or being upgraded or detached
 * (FR-000338, FR-000339-sJpO9KMY); grey "unknown" while its parent does not
 * answer.
 */
export function childMark(s: PanelSumpView): { mark?: string; state?: string; muted?: boolean } {
  if (s.state === "uninstalling") return { mark: "⏳", state: "uninstalling" };
  if (s.busy) return { mark: "⏳", state: s.busy };
  if (s.state === "needs-reconnect")
    return { mark: "⚠", state: "needs reconnecting, through its parent", muted: true };
  if (s.live === "provisioning") return { mark: "⏳", state: "provisioning" };
  if (s.live === "uninstalling") return { mark: "⏳", state: "uninstalling" };
  if (s.live === "unreachable")
    return { mark: "⚠", state: `unreachable: ${s.reason ?? s.problem ?? ""}`, muted: true };
  if (s.live === "active" && s.needsUpgrade)
    return {
      mark: "⚠",
      state: s.reason?.startsWith("needs upgrading") ? s.reason : "needs upgrading",
      muted: true,
    };
  if (s.live === "active") return {};
  return { state: s.reason ? `unknown: ${s.reason}` : "unknown", muted: true };
}

/** A time as the tree says it: local `HH:MM`. */
const hhmm = (ms: number): string => clock(ms).slice(0, 5);

/** A clock offset over which it is shown on the sub-Sump node itself (design section 5.4). */
export const CLOCK_SHOWN_MS = 2_000;

/** How many gaps a sub-Sump's tooltip lists before "and N more". */
const GAPS_LISTED = 3;

/** An offset's size: `140 ms` below a second, `3.2 s` from one. */
function offsetSize(ms: number): string {
  const abs = Math.abs(ms);
  return abs < 1_000 ? `${Math.round(abs)} ms` : `${(abs / 1_000).toFixed(1)} s`;
}

/**
 * What a sub-Sump's tooltip says besides its state (design sections 2, 5.4
 * and 5.5): its version, clock offset, last contact, the records lost (at
 * most three ranges, then how many more) and refused. Nothing for what its
 * parent does not report.
 */
export function childFacts(s: PanelSumpView): string[] {
  const facts: string[] = [];
  if (s.version) facts.push(`version ${s.version}`);
  const r = s.replication;
  if (!r) return facts;
  if (r.clockOffsetMs !== null)
    facts.push(
      r.clockOffsetMs === 0
        ? "clock in step"
        : `clock ${offsetSize(r.clockOffsetMs)} ${r.clockOffsetMs > 0 ? "ahead" : "behind"}`,
    );
  if (r.lastContactAt !== null) facts.push(`last contact ${hhmm(r.lastContactAt)}`);
  for (const g of r.gaps.slice(0, GAPS_LISTED))
    facts.push(
      `records lost between ${hhmm(g.from)} and ${hhmm(g.to)}${g.source ? ` (${g.source})` : ""}`,
    );
  if (r.gaps.length > GAPS_LISTED) facts.push(`and ${r.gaps.length - GAPS_LISTED} more`);
  if (r.dropped > 0)
    facts.push(`${r.dropped} record${r.dropped === 1 ? "" : "s"} refused by its parent`);
  return facts;
}

/**
 * What a sub-Sump node says visibly after its label: "needs upgrading", a
 * clock offset over 2 s ("clock +3.2 s"), "records lost"; none when all is
 * well (design sections 5.4, 5.5 and 6).
 */
export function childDetail(s: PanelSumpView): string | undefined {
  const parts: string[] = [];
  if (s.live === "active" && s.needsUpgrade) parts.push("needs upgrading");
  const offset = s.replication?.clockOffsetMs ?? null;
  if (offset !== null && Math.abs(offset) > CLOCK_SHOWN_MS)
    parts.push(`clock ${offset > 0 ? "+" : "-"}${offsetSize(offset)}`);
  if ((s.replication?.gaps.length ?? 0) > 0) parts.push("records lost");
  return parts.length > 0 ? parts.join(", ") : undefined;
}

/** A sub-Sump node's mark, state and tooltip facts, and what it says visibly. */
function childItem(s: PanelSumpView): Partial<TreeItem> {
  const { mark, state, muted } = childMark(s);
  const said = [state, ...childFacts(s)].filter((x): x is string => Boolean(x));
  const detail = childDetail(s);
  return {
    ...(mark ? { mark } : {}),
    ...(said.length > 0 ? { state: said.join("; ") } : {}),
    ...(muted ? { muted } : {}),
    ...(detail ? { detail } : {}),
  };
}

/** A Sump's events as rows. */
function namedItems(
  list: readonly PanelNamedView[],
  row: (id: string) => string,
  stale: boolean,
  icon: IconName,
): TreeItem[] {
  return list.map((n) => ({
    id: row(n.id),
    icon,
    label: n.name,
    ...(n.off ? { detail: "off" } : {}),
    mark: n.disabled ? "⊘" : undefined,
    state: n.disabled ? `disabled: ${n.disabled}` : stale ? "last known" : undefined,
    dim: Boolean(n.disabled) || stale,
  }));
}

/** A deleted project's folder in Kept Files: `<name> (deleted <date> <time>)`, maybe ` (2)`. */
const DELETED_PROJECT = / \(deleted \d{4}-\d{2}-\d{2} \d{2}-\d{2}\)( \(\d+\))?$/;

/** A tree's folders and files as rows; `orphans` marks the top of Kept Files. */
function nodeItems(
  nodes: readonly TreeNodeView[],
  folderRow: (path: string) => string,
  orphans = false,
): TreeItem[] {
  return nodes.map((n) =>
    n.kind === "folder"
      ? {
          id: folderRow(n.path),
          icon:
            orphans && DELETED_PROJECT.test(n.name) ? ("project" as const) : ("load-data" as const),
          label: n.name,
          children: nodeItems(n.children, folderRow),
        }
      : {
          id: n.id,
          icon: fileIcon(n.name),
          label: n.name,
          mark: n.missing ? "⊘" : undefined,
          state: n.missing
            ? `missing: ${n.missing}`
            : n.external
              ? "kept outside the store"
              : undefined,
          dim: Boolean(n.missing),
        },
  );
}

/** The host in a data source's ID over SSH (`ssh:<user>@<host>:<port>`), if it is one. */
function sshHost(stream: string): string | undefined {
  return /^ssh:(?:.*@)?(.+):\d+$/.exec(stream)?.[1]?.replace(/^\[|\]$/g, "");
}

/**
 * A Sump's sub-Sumps by the data source each collects (FR-000438-sJpO9KMY):
 * as its parent reports it, else by the host it runs on; those whose data
 * source is not listed (being created, imported) are left in `rest`.
 */
export function collectorsOf(
  panel: PanelView,
  parent: PanelSumpView,
): { by: Map<string, PanelSumpView>; rest: PanelSumpView[] } {
  const by = new Map<string, PanelSumpView>();
  const rest: PanelSumpView[] = [];
  for (const child of panel.sumps.filter((c) => c.parent === parent.id)) {
    const source =
      parent.streams.find((n) => n.id === child.stream) ??
      (child.stream === undefined && child.host
        ? parent.streams.find((n) => sshHost(n.id) === child.host)
        : undefined);
    if (source && !by.has(source.id)) by.set(source.id, child);
    else rest.push(child);
  }
  return { by, rest };
}

/** The row of what a data source collects: a container (`c`) or a Swarm service (`s`), by name. */
const collectedRow = (at: string, kind: "c" | "s", stream: string, name: string): string =>
  `ct:${at}:${kind}:${encodeURIComponent(stream)}:${name}`;

/** A collected row's parts, from its `sumpRow` item: what it is, its data source and its name. */
export function collectedOf(
  item: string | undefined,
): { service: boolean; stream: string; name: string } | null {
  const m = /^([cs]):([^:]*):(.+)$/.exec(item ?? "");
  if (!m) return null;
  return {
    service: m[1] === "s",
    stream: decodeURIComponent(m[2] as string),
    name: m[3] as string,
  };
}

/**
 * A data source's row (FR-000437, FR-000438-sJpO9KMY): its host, what it
 * collects under it, and the sub-Sump collecting it said on it: "via
 * sub-Sump", since when it has no data, and the sub-Sump's own state.
 */
function sourceItem(
  panel: PanelView,
  sump: PanelSumpView,
  n: PanelNamedView,
  child: PanelSumpView | undefined,
): TreeItem {
  const at = `${panel.id}:${sump.id}`;
  const own = child ? childItem(child) : {};
  const c = n.collected;
  const until = n.viaSilent?.dataUntil ?? null;
  const detail = [
    child || n.via
      ? `via sub-Sump${n.viaSilent ? `: ${until === null ? "not answering" : `no data since ${hhmm(until)}`}` : ""}`
      : undefined,
    own.detail,
    c?.paused ? "paused" : undefined,
    c && c.containers.length + c.services.length === 0 ? "no containers" : undefined,
  ].filter((x): x is string => Boolean(x));
  const state = [
    n.disabled ? `disabled: ${n.disabled}` : sump.stale ? "last known" : undefined,
    child && own.state ? `${child.label}: ${own.state}` : undefined,
  ].filter((x): x is string => Boolean(x));
  const mark = n.disabled ? "⊘" : own.mark;
  const collected: TreeItem[] = [
    ...(c?.services ?? []).map((name) => ({
      id: collectedRow(at, "s", n.id, name),
      icon: "service" as const,
      label: name,
      dim: sump.stale,
    })),
    ...(c?.containers ?? []).map((name) => ({
      id: collectedRow(at, "c", n.id, name),
      icon: "container" as const,
      label: name,
      dim: sump.stale,
    })),
  ];
  return {
    id: `st:${at}:${n.id}`,
    icon: "host",
    label: n.name,
    ...(detail.length > 0 ? { detail: detail.join(", ") } : {}),
    ...(mark ? { mark } : {}),
    ...(state.length > 0 ? { state: state.join("; ") } : {}),
    dim: Boolean(n.disabled) || sump.stale,
    ...(own.muted || c?.paused ? { muted: true } : {}),
    ...(collected.length > 0 ? { children: collected } : {}),
  };
}

/**
 * A Sump's Data Sources group (FR-000437-sJpO9KMY): a row per host, then the
 * sub-Sumps whose host is not listed, such as one being created.
 */
function sourcesGroup(panel: PanelView, sump: PanelSumpView): TreeItem {
  const { by, rest } = collectorsOf(panel, sump);
  return {
    id: `ds:${panel.id}:${sump.id}`,
    icon: "data-stream",
    label: "Data Sources",
    children: [
      ...sump.streams.map((n) => sourceItem(panel, sump, n, by.get(n.id))),
      ...rest.map((c) => ({
        id: `cs:${panel.id}:${c.id}`,
        icon: "sump" as const,
        label: c.label,
        ...childItem(c),
      })),
    ],
  };
}

/** The row a sub-Sump is shown on: its data source's, or its own when that is not listed. */
function childRow(panel: PanelView, child: PanelSumpView): string {
  const parent = panel.sumps.find((s) => s.id === child.parent);
  if (parent)
    for (const [stream, c] of collectorsOf(panel, parent).by)
      if (c.id === child.id) return `st:${panel.id}:${parent.id}:${stream}`;
  return `cs:${panel.id}:${child.id}`;
}

/** What an orphaned sub-Sump's node says (FR-000341-sJpO9KMY). */
export const ORPHANED_STATE =
  "orphaned: its parent left the project; it keeps running on its host, and Reconnect… adds it back as an ordinary Sump";

/**
 * A project's Orphaned Sub-Sumps group (FR-000341-sJpO9KMY): the sub-Sumps
 * of a parent taken out while unreachable; none when it has none.
 */
function orphansGroup(panel: PanelView): TreeItem[] {
  const orphans = panel.sumps.filter((s) => s.state === "orphaned");
  if (orphans.length === 0) return [];
  return [
    {
      id: `p:${panel.id}/orphans`,
      icon: "sumps",
      label: "Orphaned Sub-Sumps",
      children: orphans.map((s) => ({
        id: `os:${panel.id}:${s.id}`,
        icon: "sump" as const,
        label: s.label,
        mark: "⚠",
        state: ORPHANED_STATE,
        muted: true,
      })),
    },
  ];
}

/** The data source that is a Sump's own host: its ID, and its kind. */
const SELF = "self";

/** A project's tree. */
function panelItems(panel: PanelView, editor: React.ReactNode | null): TreeItem[] {
  return [
    {
      id: `p:${panel.id}`,
      icon: "project",
      label: panel.name,
      mark: panel.dirty ? "•" : undefined,
      state: panel.dirty ? "unsaved" : undefined,
      editor: editor ?? undefined,
      children: [
        {
          id: `p:${panel.id}/sumps`,
          icon: "sumps",
          label: "Log Sumps",
          children: panel.sumps
            .filter((s) => s.parent === undefined && s.state !== "orphaned")
            .map((s) => ({
              id: `s:${panel.id}:${s.id}`,
              icon: "sump" as const,
              label: s.label,
              ...sumpMark(s),
              dim: s.state === "uninstalling" || s.problem !== null,
              children: [
                sourcesGroup(panel, s),
                {
                  id: `es:${panel.id}:${s.id}`,
                  icon: "events" as const,
                  label: "Events",
                  children: namedItems(
                    s.events,
                    (id) => `ev:${panel.id}:${s.id}:${id}`,
                    s.stale,
                    "create-event",
                  ),
                },
              ],
            })),
        },
        ...orphansGroup(panel),
        {
          id: `p:${panel.id}/metrics`,
          icon: "sidebar-metrics",
          label: "Metrics",
          children: nodeItems(panel.metrics, (path) => `f:${panel.id}:${path}`),
        },
      ],
    },
  ];
}

/** Every expandable row of a panel, to open new panels fully. */
/** The rows above `id` in a tree, outermost first; empty when it is not there. */
export function ancestorsOf(items: readonly TreeItem[], id: string): string[] {
  for (const item of items) {
    if (item.id === id) return [];
    if (item.children) {
      const below = ancestorsOf(item.children, id);
      if (below.length > 0 || item.children.some((c) => c.id === id)) return [item.id, ...below];
    }
  }
  return [];
}

function expandableRows(items: readonly TreeItem[], into: string[] = []): string[] {
  for (const item of items) {
    if (item.children) {
      into.push(item.id);
      expandableRows(item.children, into);
    }
  }
  return into;
}

/** The sidebar's projects. */
export function ProjectsArea({
  bridge,
  collapsed,
  onExpand,
  say,
  onPreferences,
  onNewSump,
  onSumpChanged,
  onNode,
  firstSump = 0,
}: ProjectsAreaProps) {
  const store = bridge.store;
  const [view, setView] = useState<WorkspaceView | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const seen = useRef(new Set<string>());
  const [selectedRow, setSelectedRow] = useState<string | null>(null);
  const [naming, setNaming] = useState<Naming>(null);
  const [menu, setMenu] = useState<{ row: string; x: number; y: number } | null>(null);
  /** Who use each Sump, as its Sump answered when its menu last opened (FR-000370-sJpO9KMY). */
  const [sharing, setSharing] = useState<Record<string, SumpUsers>>({});
  /** Each Sump's log follow, as asked when its menu opens (FR-000381-sJpO9KMY). */
  const [logStates, setLogStates] = useState<Record<string, SumpLogState>>({});
  /**
   * Whether each data source is closed, as its Sump answered when the
   * stream's menu last opened (FR-000374-sJpO9KMY); keyed `<sump> <stream>`.
   */
  const [closed, setClosed] = useState<Record<string, boolean>>({});
  const [confirming, setConfirming] = useState<Confirming | null>(null);
  /** Upgrade…'s image file: null for the registry's, "" until one is chosen (REQ-000130-sJpO9KMY). */
  const [imageFile, setImageFile] = useState<string | null>(null);
  /** A private Sump's new access key, shown once (FR-000376-sJpO9KMY). */
  const [newKey, setNewKey] = useState<{ label: string; key: string; back: string } | null>(null);
  const [failedSteps, setFailedSteps] = useState<FailedSteps | null>(null);
  /** What the open confirmation has chosen for each sub-Sump it lists (FR-000340-sJpO9KMY). */
  const [choices, setChoices] = useState<Record<string, ChildChoice>>({});
  /** Which of the confirmation's ways is chosen (FR-000444-sJpO9KMY). */
  const [way, setWay] = useState(0);
  /** What the confirmation shows and runs: the chosen way's, or its own. */
  const asked = confirming?.ways?.[way]?.plan ?? confirming;
  /** The Sump or sub-Sump whose settings are open (FR-000445-sJpO9KMY). */
  const [settings, setSettings] = useState<{ project: string; edited: EditedSump } | null>(null);
  const [conflicts, setConflicts] = useState<{ id: string; name: string }[]>([]);
  /** Reconnect…'s imported Sump (REQ-000087-sJpO9KMY). */
  const [reconnecting, setReconnecting] = useState<PanelSumpView | null>(null);
  /** Save as Template…'s Sump (REQ-000113-sJpO9KMY). */
  const [templating, setTemplating] = useState<{ id: string; label: string } | null>(null);
  /** Review the Change…'s Sump, answering as another one (br-PROJ-000008-sJpO9KMY). */
  const [using, setUsing] = useState<{ id: string; label: string } | null>(null);
  /** Export Project…: the files the project lists that are gone, before going on. */
  const [exportMissing, setExportMissing] = useState<{
    id: string;
    name: string;
    missing: string[];
  } | null>(null);
  /** Export Project…'s project (FR-000454-sJpO9KMY). */
  const [exporting, setExporting] = useState<{ id: string; name: string } | null>(null);
  /** The encrypted file whose key Import Project… asks for (FR-000456-sJpO9KMY). */
  const [importKey, setImportKey] = useState<{ file: string; reason?: string } | null>(null);
  /** The imported Sumps to connect with the keys they came with (FR-000457-sJpO9KMY). */
  const [connecting, setConnecting] = useState<PanelSumpView[] | null>(null);
  /** Exported Keys…'s Sump (FR-000458-sJpO9KMY). */
  const [exportedOn, setExportedOn] = useState<{ id: string; label: string } | null>(null);
  const [loading, setLoading] = useState(false);
  const [focusRequest, setFocusRequest] = useState<{ id: string; seq: number } | null>(null);
  const toolbar = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLElement | null>(null);

  const focusRow = useCallback((id: string) => {
    setFocusRequest((r) => ({ id, seq: (r?.seq ?? 0) + 1 }));
  }, []);
  const focusTool = (tool: Tool) =>
    toolbar.current?.querySelector<HTMLButtonElement>(`[data-tool="${tool}"]`)?.focus();

  // An encrypted file whose name is taken: the editor could not take the focus
  // while the key's dialog was still over it (FR-000456-sJpO9KMY).
  const namingImport = naming?.kind === "import" && importKey === null;
  useEffect(() => {
    if (!namingImport) return;
    const input = document.querySelector<HTMLInputElement>(".pn-pending .pn-input");
    input?.focus();
    input?.select();
  }, [namingImport]);

  useEffect(() => {
    if (!store) return;
    let live = true;
    void store.get().then((v) => {
      if (live) setView(v);
    });
    const stop = store.onChanged(setView);
    return () => {
      live = false;
      stop();
    };
  }, [store]);

  // The active tab's row selected and revealed, its folders unfolded (REQ-000077-sJpO9KMY).
  const shownTab = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    const key = view?.activeTab ?? null;
    if (!view || key === shownTab.current) return;
    shownTab.current = key;
    if (!key) return;
    setSelectedRow(key);
    const items = [
      ...view.panels.flatMap((p) => panelItems(p, null)),
      { id: "orphans", label: "", children: nodeItems(view.orphans, (p) => `of:${p}`, true) },
    ];
    const above = ancestorsOf(items, key);
    if (above.length > 0) setExpanded((e) => new Set([...e, ...above]));
  }, [view]);

  // New panels open fully, once; what the user folds stays folded.
  useEffect(() => {
    if (!view) return;
    const fresh: string[] = [];
    for (const panel of view.panels) {
      const first = !seen.current.has(panel.id);
      seen.current.add(panel.id);
      for (const row of expandableRows(panelItems(panel, null))) {
        if (row.startsWith("f:")) continue;
        // A host's containers come with its Sump's answer: unfolded once, then.
        const late = row.startsWith("st:") && !seen.current.has(row);
        if (row.startsWith("st:")) seen.current.add(row);
        if (first || late) fresh.push(row);
      }
    }
    if (fresh.length > 0) setExpanded((e) => new Set([...e, ...fresh]));
  }, [view]);

  /** Take an answer: the view, and a refusal said. */
  const take = useCallback(
    (answer: StoreAnswer | undefined): StoreAnswer | undefined => {
      if (!answer) return answer;
      setView(answer.view);
      if (!answer.ok && answer.message) say(answer.message);
      return answer;
    },
    [say],
  );

  /** Requests to a node's Sump, whichever Sump the window is on. */
  const onSump =
    (sump: string): SumpRequester =>
    (m) =>
      bridge.sump.request({ ...m, sump });
  const writable = view?.mode === "writable";
  const why = view?.why ?? "The project store cannot be changed.";
  const shown = new Set(view?.panels.map((p) => p.id) ?? []);
  const loadable = (view?.projects ?? []).filter((p) => !shown.has(p.id));

  const startNew = useCallback(() => {
    if (!writable) return say(why);
    opener.current = null;
    setNaming({ kind: "new" });
  }, [writable, why, say]);
  const openLoad = useCallback(() => {
    if (loadable.length === 0) return say("Every stored project is already shown.");
    setLoading(true);
  }, [loadable.length, say]);

  /** Import Project… (REQ-000074): an archive in as a new project, named again if taken. */
  const importProject = async (
    file?: string,
    name?: string,
    key?: string,
  ): Promise<string | null> => {
    if (!store?.importProject) return "Importing a project is not available here.";
    if (!writable) {
      say(why);
      return why;
    }
    const answer = await (key === undefined
      ? store.importProject(file, name)
      : store.importProject(file, name, key));
    setView(answer.view);
    if (answer.cancelled) return null;
    if (answer.needsKey) {
      setImportKey(answer.needsKey);
      return answer.needsKey.reason ?? null;
    }
    if (answer.needsName) {
      const { file: from, suggested, reason } = answer.needsName;
      setImportKey(null);
      if (naming?.kind === "import") return reason;
      say(reason);
      setNaming({ kind: "import", file: from, suggested, reason, key });
      return null;
    }
    if (!answer.ok) {
      if (answer.message) say(answer.message);
      return answer.message ?? "Not imported.";
    }
    setImportKey(null);
    setNaming(null);
    if (answer.imported) {
      setSelectedRow(`p:${answer.imported}`);
      focusRow(`p:${answer.imported}`);
      const came = answer.view.panels
        .find((p) => p.id === answer.imported)
        ?.sumps.filter((s) => s.imported);
      if (came && came.length > 0) setConnecting(came);
    }
    if (answer.message) say(answer.message);
    return null;
  };
  /**
   * Export Project…: the selected project, or `which` (its own menu's,
   * FR-000393-sJpO9KMY); its dialog asks for the encrypted file or the `.zip`.
   */
  const askExport = (which?: string) => {
    if (!store?.exportProject) return say("Exporting a project is not available here.");
    const panel = view?.panels.find((p) => p.id === (which ?? view.selected));
    if (!panel) return say("Select a project to export.");
    setExporting({ id: panel.id, name: panel.name });
  };
  /** Export a project as a `.zip` (REQ-000074); missing files asked about. */
  const exportProject = async (goOn = false, which?: string) => {
    if (!store?.exportProject) return say("Exporting a project is not available here.");
    const id = which ?? view?.selected ?? null;
    const panel = view?.panels.find((p) => p.id === id);
    if (!id || !panel) return say("Select a project to export.");
    const answer = await store.exportProject(id, goOn);
    setView(answer.view);
    if (answer.missing && answer.missing.length > 0)
      return setExportMissing({ id, name: panel.name, missing: answer.missing });
    if (answer.cancelled) return;
    if (answer.message) say(answer.message);
  };

  // The File menu's project items, asked of the window showing the sidebar.
  const asks = useRef({ startNew, openLoad, importProject, askExport });
  asks.current = { startNew, openLoad, importProject, askExport };
  useEffect(
    () =>
      bridge.sidebar.onAsk?.((name) => {
        if (name === "new-project") asks.current.startNew();
        if (name === "load-project") asks.current.openLoad();
        if (name === "import-project") void asks.current.importProject();
        if (name === "export-project") asks.current.askExport();
        if (name === "first-sump") setAskedSump((n) => n + 1);
      }),
    [bridge],
  );

  /** Select a row: its project becomes the selected one, a Sump row its Sump. */
  /** A project's tab opened (or activated), so what follows acts in it (Add Log Sump…). */
  const openProjectTab = useCallback(
    async (id: string) => {
      setSelectedRow(`p:${id}`);
      if (store?.openTab) take(await store.openTab(`p:${id}`));
    },
    [store, take],
  );
  /** The first start's requests: this window's (`firstSump`), and those asked from another. */
  const [askedSump, setAskedSump] = useState(0);
  const firstSumps = firstSump + askedSump;
  /** The first start's request last answered, once the view is read. */
  const firstSumpDone = useRef(0);
  useEffect(() => {
    if (firstSumps <= firstSumpDone.current || !view) return;
    firstSumpDone.current = firstSumps;
    if (view.selected) {
      const selected = view.selected;
      void openProjectTab(selected).then(() => onNewSump());
      return;
    }
    if (!writable) return say(why);
    opener.current = null;
    setNaming({ kind: "new", andSump: true });
    say("Name a project for the new Log Sump.");
  }, [firstSumps, view, writable, why, say, onNewSump, openProjectTab]);

  /** "Show Sump Log": the Sump's log tab, opened or brought forward (FR-000381-sJpO9KMY). */
  const openSumpLog = async (panel: PanelView, sump: PanelSumpView) => {
    if (!store?.openTab) return say("Not available here.");
    take(await store.openTab(`l:${panel.id}:${sump.id}`));
  };

  /** Select a row (by pointer or keys): its project becomes the tree's selected one; no tab changes. */
  const select = useCallback(
    async (row: string) => {
      setSelectedRow(row);
      const project = projectOfRow(row);
      if (!store || !project || project === view?.selected) return;
      take(await store.select(project));
    },
    [store, view, take],
  );

  /**
   * A row clicked (REQ-000077-sJpO9KMY): a tab open for its item is
   * activated: a project's, on the Sump or stream clicked; a file's. A row
   * with no tab is only selected, and a Sump row becomes its project's
   * selected Sump.
   */
  const clickRow = useCallback(
    async (row: string) => {
      if (!store) return;
      const tabs = view?.tabs ?? [];
      const parts = sumpRow(row);
      const project =
        parts?.project ?? (row.startsWith("p:") ? (row.slice(2).split("/")[0] ?? null) : null);
      const projectTab = project ? tabs.some((t) => t.key === `p:${project}`) : false;
      if (row.startsWith("p:") && !row.includes("/") && projectTab)
        return void take(await store.activateTab?.(row));
      if (parts && (parts.kind === "s" || parts.kind === "st" || parts.kind === "ct")) {
        const stream =
          parts.kind === "st"
            ? parts.item
            : parts.kind === "ct"
              ? collectedOf(parts.item)?.stream
              : undefined;
        if (projectTab)
          return void take(await store.openTab?.(`p:${parts.project}`, parts.sump, stream));
        return void take(await store.select(parts.project, parts.sump));
      }
      if (/^[mxo]:/.test(row) && tabs.some((t) => t.key === row))
        take(await store.activateTab?.(row));
    },
    [store, view, take],
  );

  const open = useCallback(
    async (row: string) => {
      if (!store) return;
      // A project, Sump or stream row opens the project's tab (REQ-000077-sJpO9KMY).
      if (row.startsWith("p:") && !row.includes("/")) return void take(await store.openTab?.(row));
      const parts = sumpRow(row);
      const collected = parts?.kind === "ct" ? collectedOf(parts.item) : null;
      // A container's row shows its logs (FR-000439-sJpO9KMY).
      if (parts && collected && !collected.service && onNode)
        return onNode("show-logs", {
          sump: parts.sump,
          stream: collected.stream,
          container: collected.name,
        });
      if (parts && (parts.kind === "s" || parts.kind === "st" || collected))
        return void take(
          await store.openTab?.(
            `p:${parts.project}`,
            parts.sump,
            parts.kind === "st" ? parts.item : collected?.stream,
          ),
        );
      if (parts?.kind === "ev" && parts.item)
        return onNode?.("edit-event", { sump: parts.sump, event: parts.item });
      if (/^[mxo]:/.test(row)) {
        const answer = await store.open(row);
        if (!answer.ok && answer.message) say(answer.message);
        for (const why of answer.refused) say(why);
        for (const warning of answer.warnings) say(warning);
      }
    },
    [store, say, take, onNode],
  );

  /**
   * Import Metrics File… (REQ-000073 and REQ-000075-sJpO9KMY): a copy into
   * the folder it was chosen on, `into` (a project's Metrics, a folder, or
   * Kept Files, FR-000387-sJpO9KMY), opened and selected; the status
   * bar says where it went.
   */
  const importFiles = async (into = "orphans") => {
    if (!store) return;
    if (store && view?.mode !== "writable")
      return say(view?.why ?? "The project store is not available.");
    const answer = await store.importCttc(into);
    if (answer.cancelled) return;
    if (answer.message) say(answer.message);
    for (const refused of answer.refused) say(refused);
    for (const warning of answer.warnings) say(warning);
    if (answer.row) {
      const project = /^p:([^/]+)\/metrics$/.exec(into)?.[1];
      setExpanded((e) => new Set([...e, into, ...(project ? [`p:${project}`] : [])]));
      setSelectedRow(answer.row);
      focusRow(answer.row);
    }
  };

  // The metric file explorer (REQ-000073-sJpO9KMY).
  const explorer = useExplorer({
    store,
    view,
    writable: view?.mode === "writable",
    why: view?.why ?? "The project store is not available.",
    say,
    take,
    focusRow,
    expand: (row) => setExpanded((e) => new Set([...e, row])),
    open: (row) => void open(row),
    importFiles: (row: string) => void importFiles(row),
    missing: (row) => missingRows.has(row),
  });

  const commitNew = async (name: string): Promise<string | null> => {
    if (!store) return "The project store is not available.";
    const answer = take(await store.create(name));
    if (!answer?.ok) return answer?.message ?? "Not created.";
    const andSump = naming?.kind === "new" && naming.andSump === true;
    setNaming(null);
    if (answer.created) {
      setSelectedRow(`p:${answer.created}`);
      focusRow(`p:${answer.created}`);
    }
    say(`Created the project ${name.trim().normalize("NFC")}.`);
    if (andSump) onNewSump();
    return null;
  };
  const commitRename = async (id: string, name: string): Promise<string | null> => {
    if (!store) return "The project store is not available.";
    const answer = take(await store.rename(id, name));
    if (!answer?.ok) return answer?.message ?? "Not renamed.";
    setNaming(null);
    focusRow(`p:${id}`);
    return null;
  };
  const cancelNaming = () => {
    const was = naming;
    setNaming(null);
    if (was?.kind === "rename") focusRow(`p:${was.id}`);
    else if (was?.kind === "import") {
      say("Nothing was imported.");
      setTimeout(() => focusTool("import"), 0);
    } else setTimeout(() => focusTool("new"), 0);
  };

  const startRename = (id: string) => {
    if (!writable) return say(why);
    setNaming({ kind: "rename", id });
  };
  /** Open a confirmation; its sub-Sumps start with "Uninstall it too" chosen (FR-000340-sJpO9KMY). */
  const confirm = (c: Confirming) => {
    const children = [c, ...(c.ways ?? []).map((w) => w.plan)].flatMap((p) => p.children ?? []);
    setChoices(Object.fromEntries(children.map((x) => [x.id, "uninstall" as const])));
    setWay(0);
    setImageFile(null);
    setConfirming(c);
  };
  /** A parent's sub-Sumps, as a confirmation lists them (FR-000340-sJpO9KMY). */
  const childrenOf = (panel: PanelView, parent: PanelSumpView) =>
    panel.sumps
      .filter((c) => c.parent === parent.id)
      .map((c) => ({ id: c.id, label: c.label, parent: parent.label }));
  /**
   * A Sump that does not answer, so a delete only takes it out
   * (FR-000341, FR-000344-sJpO9KMY); not one imported and never connected,
   * nor an orphan, which only leave anyway.
   */
  const lost = (s: PanelSumpView) =>
    s.live === "unreachable" && s.state !== "needs-reconnect" && s.state !== "orphaned";
  /**
   * A parent's sub-Sumps as its delete handles them (FR-000344-sJpO9KMY):
   * those that answer, offered the choice; those that do not, only taken out.
   */
  const splitChildren = (panel: PanelView, parent: PanelSumpView) => {
    const gone = new Set(panel.sumps.filter(lost).map((c) => c.id));
    const all = childrenOf(panel, parent);
    return {
      choosable: all.filter((c) => !gone.has(c.id)),
      out: all.filter((c) => gone.has(c.id)),
    };
  };
  /** The choices sent: those chosen, and `takeOut` for each sub-Sump that does not answer. */
  const withOut = (
    chosen: Record<string, ChildChoice>,
    out: readonly { id: string }[],
  ): Record<string, ChildChoice> => ({
    ...chosen,
    ...Object.fromEntries(out.map((c) => [c.id, "takeOut" as const])),
  });
  /**
   * A confirmation's line for a recording on a Sump being removed: abandoned,
   * not saved, and only on a yes (br-REC-000001-sJpO9KMY, REQ-000107-sJpO9KMY).
   */
  const abandonLine = (label: string) =>
    `The recording on ${label} is abandoned: what it captured is not saved.`;
  /** A confirmation's line for a sub-Sump that does not answer (FR-000344-sJpO9KMY). */
  const outLine = (c: { label: string }, where: string) =>
    `${c.label} does not answer, so it only leaves ${where}: nothing is uninstalled on its host.`;
  /**
   * Delete Project…: its recording, its Sumps' uninstalls (each parent's
   * sub-Sumps first, as chosen, FR-000340-sJpO9KMY) and its metrics, in
   * order (ADR-000004).
   */
  const askDelete = async (id: string) => {
    if (!writable) return say(why);
    const panel = view?.panels.find((p) => p.id === id);
    if (!panel) return;
    const externals = countExternal(panel.metrics);
    const tops = panel.sumps.filter((s) => s.parent === undefined);
    // Any Sump that does not answer is only taken out (FR-000344-sJpO9KMY);
    // an unreachable parent's sub-Sumps leave with the project.
    const outTops = tops.filter(lost);
    const answering = tops.filter((s) => !lost(s));
    // Which of them are kept on their host, asked now (FR-000413-sJpO9KMY).
    const known: Record<string, SumpUsers> = { ...sharing };
    if (store?.sumpUsers) {
      const ask = store.sumpUsers;
      const asked = await Promise.all(
        answering
          .filter((s) => s.state !== "needs-reconnect" && known[s.id] === undefined)
          .map(async (s) => [s.id, await ask(s.id)] as const),
      );
      for (const [sid, users] of asked) known[sid] = users;
      if (asked.length > 0) setSharing((all) => ({ ...all, ...Object.fromEntries(asked) }));
    }
    // A kept Sump's sub-Sumps only leave with it: nothing to choose for them.
    const removed = answering.filter((s) => !keptBy(known[s.id]));
    const children = removed.flatMap((s) => splitChildren(panel, s).choosable);
    const outChildren = removed.flatMap((s) => splitChildren(panel, s).out);
    confirm({
      title: `Delete ${panel.name}?`,
      help: "project",
      icon: "project",
      steps: [
        ...panel.sumps.filter((s) => s.recording).map((s) => abandonLine(s.label)),
        ...tops.flatMap((s) => {
          if (lost(s)) {
            const kids = childrenOf(panel, s);
            return [
              outLine(s, "the project"),
              ...(kids.length > 0
                ? [
                    `Its sub-Sumps leave with the project, each still running on its host: ${kids.map((c) => c.label).join(", ")}.`,
                  ]
                : []),
            ];
          }
          const kept = keptBy(known[s.id]);
          if (kept) {
            const kids = childrenOf(panel, s);
            return [
              `${s.label} is kept on its host by ${kept}: it leaves the project and keeps running; nothing is uninstalled${kids.length > 0 ? ", and its sub-Sumps leave with it" : ""}.`,
            ];
          }
          const { choosable, out } = splitChildren(panel, s);
          return [
            ...(choosable.length > 0
              ? [
                  `${s.label}'s sub-Sumps are handled first, in turn, through ${s.label}, as chosen below; if one fails, nothing after it runs and the project stays.`,
                ]
              : []),
            ...out.map((c) => outLine(c, "the project")),
            s.state === "orphaned"
              ? `${s.label} leaves the project; it keeps running on its host.`
              : s.state === "needs-reconnect"
                ? `${s.label} is not connected here: it leaves the project${s.elsewhere ? ", in the other correlate app too" : ""}, and nothing is uninstalled.`
                : `${s.label} is uninstalled from its host: its containers, image and data are removed.`,
          ];
        }),
        // Not shown here, but in the project all the same (REQ-000139-sJpO9KMY).
        ...(panel.hiddenSumps ?? []).map(
          (label) =>
            `${label}, removed from this app only, leaves the project in the other correlate app too; nothing is uninstalled.`,
        ),
        `Its metrics are kept, with its definition, in Kept Files, in a folder named “${panel.name} (deleted …)”.`,
        ...(externals > 0
          ? [
              `${externals === 1 ? "1 file outside the project store stays" : `${externals} files outside the project store stay`} where ${externals === 1 ? "it is" : "they are"}, listed in that folder's project.yaml.`,
            ]
          : []),
        "The project leaves the project store.",
      ],
      button: `Delete ${panel.name}`,
      run: (chosen) =>
        remove(
          panel,
          withOut(children.length > 0 ? chosen : {}, outChildren),
          outTops.map((s) => s.id),
        ),
      back: `p:${panel.id}`,
      ...(children.length > 0 ? { children } : {}),
    });
  };
  /**
   * Stop using a Sump others use (FR-000369-sJpO9KMY): the Sump removes this
   * user and the data sources they made, then it leaves the project; it keeps
   * running for its other users.
   */
  const leavePlan = (
    panel: PanelView,
    sump: PanelSumpView,
    shared: SumpUsers | undefined,
  ): Confirming => {
    const back = `s:${panel.id}:${sump.id}`;
    const others = shared?.ok ? Math.max(shared.users - 1, 1) : undefined;
    return {
      title: `Remove ${sump.label}?`,
      steps: [
        ...(sump.recording ? [abandonLine(sump.label)] : []),
        `The data sources you added to ${sump.label} are removed, with your keys on it; you can no longer log in to it.`,
        `${sump.label} keeps running for ${others === undefined ? "its other users" : `its ${others} other user${others === 1 ? "" : "s"}`}: their data sources and records stay.${shared?.ok && shared.owner ? ` If you own it, the user who joined earliest owns it next.` : ""}`,
        `${sump.label} leaves ${panel.name}.`,
      ],
      button: `Stop Using ${sump.label}`,
      run: async () => {
        if (!store?.leaveSump) return say("Leaving a Sump is not available here.");
        say(`Leaving ${sump.label}…`);
        const answer = await store.leaveSump(sump.id);
        setView(answer.view);
        if (answer.message) say(answer.message);
        focusRow(answer.ok ? `p:${panel.id}/sumps` : back);
      },
      back,
    };
  };
  /**
   * Replace Access Key… (FR-000376-sJpO9KMY): its owner, after a
   * confirmation, gets a new key, shown once; the old one joins no one from
   * then on, and users already in stay.
   */
  const askReplaceKey = (panel: PanelView, sump: PanelSumpView) => {
    const back = `s:${panel.id}:${sump.id}`;
    confirm({
      title: `Replace ${sump.label}'s access key?`,
      help: "access-key",
      steps: [
        `${sump.label} makes a new access key, shown to you once.`,
        "The current key joins no one from then on; the users already in stay.",
      ],
      button: "Replace Access Key",
      kind: "primary",
      run: async () => {
        const r = await onSump(sump.id)({ method: "POST", path: "/access-key" });
        const key = r.ok ? (r.value as { access_key?: unknown }).access_key : undefined;
        if (typeof key !== "string") {
          say(
            `Could not replace the access key: ${r.ok ? "the Sump answered no key" : r.error.message}`,
          );
          return focusRow(back);
        }
        say(`${sump.label} has a new access key; the old one joins no one any more`);
        setNewKey({ label: sump.label, key, back });
      },
      back,
    });
  };
  /**
   * Take a Sump out of the project and leave it running (FR-000413,
   * FR-000444-sJpO9KMY): a kept one, or one only this user uses. Its
   * sub-Sumps leave with it; it stays among the Sumps in no project.
   */
  const takeOutPlan = (
    panel: PanelView,
    sump: PanelSumpView,
    kept: string | null,
    others: number,
  ): Confirming => {
    const back = `s:${panel.id}:${sump.id}`;
    const children = childrenOf(panel, sump);
    return {
      title: `Remove ${sump.label}?`,
      steps: [
        ...(sump.recording ? [abandonLine(sump.label)] : []),
        kept
          ? `${sump.label} is kept on its host by ${kept}: it keeps running there, and nothing is uninstalled.`
          : `${sump.label} keeps running and collecting on its host: nothing is uninstalled, and you stay its user.`,
        ...(children.length > 0
          ? [
              `Its sub-Sumps leave with it, and keep running: ${children.map((c) => c.label).join(", ")}.`,
            ]
          : []),
        `${sump.label} leaves ${panel.name}; the status bar's Sump switcher still lists it, to add it to a project again.`,
        ...(kept === "you" && others > 0
          ? [
              `${others === 1 ? "1 other user still uses" : `${others} other users still use`} it: you can uninstall it once no one else does.`,
            ]
          : []),
      ],
      button: `Take ${sump.label} Out`,
      kind: "primary",
      run: async () => {
        if (!store?.deleteSump) return say("Removing a Sump is not available here.");
        const answer = await store.deleteSump(sump.id, { leaveRunning: true });
        setView(answer.view);
        if (answer.message) say(answer.message);
        focusRow(answer.ok ? `p:${panel.id}/sumps` : back);
      },
      back,
    };
  };

  /**
   * Keep on Host / Don't Keep on Host (FR-000414-sJpO9KMY): its deployer
   * keeps the Sump on its host until they remove it, or not; asked again after.
   */
  const toggleKept = async (sump: PanelSumpView, kept: boolean) => {
    if (!store?.keepSump) return say("Keeping a Sump on its host is not available here.");
    const answer = await store.keepSump(sump.id, kept);
    if (!answer.ok) return say(`Could not change ${sump.label}: ${answer.message ?? "it failed"}`);
    say(
      kept
        ? `${sump.label} is kept on its host until you uninstall it with Remove Log Sump…`
        : `${sump.label} is no longer kept on its host: its last user may uninstall it`,
    );
    if (store.sumpUsers)
      void store
        .sumpUsers(sump.id)
        .then((users) => setSharing((all) => ({ ...all, [sump.id]: users })));
  };

  /**
   * Hide it in this app only (REQ-000139-sJpO9KMY): a Sump the other app set up
   * is no longer shown here, the shared projects left as they are, so it
   * works while the other app has them.
   */
  const hidePlan = (panel: PanelView, sump: PanelSumpView): Confirming => ({
    title: `Remove ${sump.label}?`,
    steps: [
      `${sump.label} is no longer shown in ${panel.name} here. The other correlate app keeps it, and nothing is uninstalled from its host.`,
      "Show Removed Log Sumps, in the menu of Log Sumps, brings it back.",
    ],
    button: `Hide ${sump.label}`,
    kind: "primary",
    run: async () => {
      if (!store?.hideSump) return say("Removing a Sump is not available here.");
      const answer = await store.hideSump(sump.id);
      setView(answer.view);
      if (answer.message) say(answer.message);
      focusRow(answer.ok ? `p:${panel.id}/sumps` : `s:${panel.id}:${sump.id}`);
    },
    back: `s:${panel.id}:${sump.id}`,
  });
  /** Show Removed Log Sumps (REQ-000139-sJpO9KMY): a project's, back in its tree. */
  const showSumps = async (id: string) => {
    if (!store?.showSumps) return say("Showing removed Sumps is not available here.");
    const answer = await store.showSumps(id);
    setView(answer.view);
    if (answer.message) say(answer.message);
    focusRow(`p:${id}/sumps`);
  };

  /**
   * Remove Log Sump… (FR-000444-sJpO9KMY): what can be done with it now, the
   * least destructive first and chosen; asked of the user when there are
   * several ways, confirmed alone otherwise.
   */
  const askRemoveSump = async (panel: PanelView, sump: PanelSumpView) => {
    if (!writable && !sump.elsewhere) return say(why);
    if (sump.state === "uninstalling") return say(`${sump.label} is already being uninstalled.`);
    const connected = sump.state === "active" && !lost(sump);
    // Who use it, asked now when its menu has not yet (FR-000370-sJpO9KMY).
    let shared = sharing[sump.id];
    if (connected && shared === undefined && store?.sumpUsers) {
      const users = await store.sumpUsers(sump.id);
      shared = users;
      setSharing((all) => ({ ...all, [sump.id]: users }));
    }
    const kept = keptBy(shared);
    const others = shared?.ok && !shared.alone ? Math.max(shared.users - 1, 1) : 0;
    const ways: Way[] = [];
    if (sump.elsewhere)
      ways.push({ label: "Hide it in this app only", plan: hidePlan(panel, sump) });
    if (!connected) {
      if (writable)
        ways.push({
          label: `Take it out of ${panel.name}, in the other correlate app too`,
          plan: uninstallPlan(panel, sump),
        });
    } else {
      if (kept || others === 0)
        ways.push({
          label: `Take it out of ${panel.name} and leave it running`,
          plan: takeOutPlan(panel, sump, kept, others),
        });
      // Its deployer does not leave a kept Sump (br-SUMP-000016-sJpO9KMY).
      if (others > 0 && kept !== "you")
        ways.push({
          label: "Stop using it; it keeps running for its other users",
          plan: leavePlan(panel, sump, shared),
        });
      if (others === 0 && (!kept || kept === "you"))
        ways.push({
          label: "Uninstall it from its host, with everything it collected",
          plan: uninstallPlan(panel, sump, kept === "you"),
        });
    }
    const [only] = ways;
    if (!only) return say(why);
    confirm(ways.length === 1 ? only.plan : { ...only.plan, ways });
  };

  /**
   * A Sump uninstalled, then out of the project: a parent's sub-Sumps first,
   * each uninstalled or kept running on its own, as chosen
   * (FR-000340-sJpO9KMY). One that does not answer only leaves, a parent's
   * sub-Sumps staying as orphaned (FR-000341-sJpO9KMY); so does one never
   * connected here. `removeKept`: a kept one, by its deployer.
   */
  const uninstallPlan = (panel: PanelView, sump: PanelSumpView, removeKept = false): Confirming => {
    const imported = sump.state === "needs-reconnect";
    const children = childrenOf(panel, sump);
    const back = `s:${panel.id}:${sump.id}`;
    // Any Sump that does not answer is only taken out (FR-000341-sJpO9KMY).
    if (!imported && sump.live === "unreachable") {
      const names = children.map((c) => c.label).join(", ");
      return {
        title: `Remove ${sump.label} from ${panel.name}?`,
        steps: [
          ...(sump.recording ? [abandonLine(sump.label)] : []),
          `${sump.label} does not answer, so it only leaves ${panel.name}: nothing is uninstalled on its host.`,
          ...(children.length > 0
            ? [
                `Its sub-Sumps stay in ${panel.name} as orphaned sub-Sumps: ${names}. Each keeps running on its host; Reconnect… adds it back as an ordinary Sump, and Remove Sub-Sump… takes it out.`,
              ]
            : []),
        ],
        button: `Remove ${sump.label}`,
        run: async () => {
          if (!store?.deleteSump) return say("Removing a Sump is not available here.");
          const answer = await store.deleteSump(sump.id, { takeOut: true });
          setView(answer.view);
          if (answer.message) say(answer.message);
          focusRow(answer.ok ? `p:${panel.id}/sumps` : back);
        },
        back,
      };
    }
    const { choosable, out } = imported
      ? { choosable: children, out: [] }
      : splitChildren(panel, sump);
    const only = imported || sump.elsewhere;
    return {
      title: `Remove ${sump.label}?`,
      steps: sump.elsewhere
        ? [
            `${sump.label} was set up in the other correlate app, which shares these projects, and is not connected here, so nothing is uninstalled from its host.`,
            `${sump.label} leaves ${panel.name}, in the other correlate app too.`,
          ]
        : imported
          ? [
              `${sump.label} came in with an imported project and was never connected here, so nothing is uninstalled from its host.`,
              ...(children.length > 0
                ? [`Its sub-Sumps, never connected here either, leave with it.`]
                : []),
              `${sump.label} leaves ${panel.name}.`,
            ]
          : [
              ...(sump.recording ? [abandonLine(sump.label)] : []),
              ...(choosable.length > 0
                ? [
                    `Each sub-Sump below is handled first, in turn, through ${sump.label}: uninstalled, or kept running on its own, as chosen.`,
                  ]
                : []),
              ...out.map((c) => outLine(c, panel.name)),
              `${sump.label} is uninstalled from its host: its containers, image and data (users, keys, stored records) are removed${children.length > 0 ? ", only once every sub-Sump is done" : ""}.`,
              `${sump.label} leaves ${panel.name}.`,
            ],
      button: `${only ? "Remove" : "Uninstall"} ${sump.label}`,
      run: async (chosen) => {
        if (!store?.deleteSump) return say("Removing a Sump is not available here.");
        if (!imported) say(`Uninstalling ${sump.label}…`);
        // A kept Sump, uninstalled by its deployer (FR-000414-sJpO9KMY).
        const how = removeKept ? { removeKept: true } : {};
        const answer =
          !imported && children.length > 0
            ? await store.deleteSump(sump.id, {
                children: withOut(choosable.length > 0 ? chosen : {}, out),
                ...how,
              })
            : removeKept
              ? await store.deleteSump(sump.id, how)
              : await store.deleteSump(sump.id);
        setView(answer.view);
        if (answer.message) say(answer.message);
        if (!answer.ok && answer.steps)
          setFailedSteps({
            name: sump.label,
            icon: "sump",
            steps: answer.steps,
            note: `${sump.label} stays in ${panel.name}; the sub-Sumps already handled have left it.`,
          });
        focusRow(answer.ok ? `p:${panel.id}/sumps` : back);
      },
      back,
      ...(!imported && choosable.length > 0 ? { children: choosable } : {}),
    };
  };
  /**
   * Upgrade… a sub-Sump (FR-000338, FR-000386-sJpO9KMY): after a confirmation, its parent
   * recreates it at the parent's version; the node is busy meanwhile, then
   * the result, or the parent's reason, is said.
   */
  /**
   * Upgrade… a Sump of a project (FR-000391-sJpO9KMY): a confirmation
   * saying it stops a moment and its records are kept; then recreated on its
   * host over SSH, the outcome said.
   */
  const askUpgradeSump = (panel: PanelView, sump: PanelSumpView) =>
    confirm({
      title: `Upgrade ${sump.label}?`,
      help: "upgrade",
      steps: [
        `${sump.label} is recreated on its host with this app's version${sump.version ? `, from ${sump.version}` : ""}; it stops for a moment.`,
        `Its records, data sources, events and settings are kept.`,
        `Its sub-Sumps then show "needs upgrading", each upgraded by its own Upgrade….`,
        `If the new ${sump.label} does not start, it is put back as it was.`,
      ],
      button: `Upgrade ${sump.label}`,
      kind: "primary",
      image: true,
      run: async (_choices, file) => {
        if (!store?.upgradeSump) return say("Upgrading a Sump is not available here.");
        say(
          file
            ? `Upgrading ${sump.label} on its host from ${file}…`
            : `Upgrading ${sump.label} on its host…`,
        );
        const answer = file
          ? await store.upgradeSump(sump.id, file)
          : await store.upgradeSump(sump.id);
        setView(answer.view);
        if (answer.message) say(answer.message);
        focusRow(`s:${panel.id}:${sump.id}`);
      },
      back: `s:${panel.id}:${sump.id}`,
    });
  const askUpgradeChild = (panel: PanelView, child: PanelSumpView) => {
    const parent = panel.sumps.find((s) => s.id === child.parent)?.label ?? "its parent";
    const host = child.host ?? "its host";
    confirm({
      title: `Upgrade ${child.label}?`,
      help: "upgrade",
      steps: [
        `${parent} pulls its own image on ${host} and recreates ${child.label} with it, at ${parent}'s version.`,
        `${child.label}'s data is kept; ${parent} copies its records again once it is healthy.`,
      ],
      button: `Upgrade ${child.label}`,
      kind: "primary",
      run: async () => {
        if (!store?.upgradeChild) return say("Upgrading a sub-Sump is not available here.");
        say(`Asking ${parent} to upgrade ${child.label}…`);
        const answer = await store.upgradeChild(child.id);
        setView(answer.view);
        if (answer.message) say(answer.message);
        focusRow(childRow(panel, child));
      },
      back: childRow(panel, child),
    });
  };
  /**
   * A sub-Sump left running on its own (FR-000339-sJpO9KMY): a confirmation naming the
   * sub-Sump, its host and what follows; then its parent detaches it, and it
   * leaves the project, or stays with the parent's reason. Once detached,
   * the Reconnect… dialog opens on where it runs, to add it back as an
   * ordinary Sump; cancelled, it is no longer in the app.
   */
  const detachPlan = (panel: PanelView, child: PanelSumpView): Confirming => {
    const parent = panel.sumps.find((s) => s.id === child.parent)?.label ?? "its parent";
    const host = child.host ?? "its host";
    return {
      title: `Remove ${child.label}?`,
      help: "sub-sump",
      steps: [
        `${child.label} keeps running on ${host}, owned by you.`,
        `It is no longer fed into ${parent}: ${parent} collects that host itself again.`,
        `${child.label} leaves ${panel.name}.`,
        `Then the Reconnect… dialog opens, to add it back to ${panel.name} as an ordinary Sump; if you cancel it, ${child.label} is no longer in the app.`,
      ],
      button: `Leave ${child.label} Running`,
      kind: "primary",
      run: async () => {
        if (!store?.detachChild) return say("Detaching a sub-Sump is not available here.");
        say(`Asking ${parent} to let ${child.label} run on its own…`);
        const answer = await store.detachChild(child.id);
        setView(answer.view);
        if (answer.message) say(answer.message);
        focusRow(answer.ok ? `s:${panel.id}:${child.parent ?? ""}` : childRow(panel, child));
        // Reconnect… next, on where it runs, as an ordinary Sump (FR-000339-sJpO9KMY).
        const back = answer.ok ? answer.reconnect : undefined;
        if (back)
          setReconnecting({
            id: back.id,
            label: back.label,
            state: "orphaned",
            selected: false,
            live: null,
            problem: null,
            recording: false,
            stale: false,
            streams: [],
            events: [],
            remote: back.remote,
            detached: true,
          });
      },
      back: childRow(panel, child),
    };
  };
  /**
   * Remove Sub-Sump… on an orphaned sub-Sump (FR-000341-sJpO9KMY): it only
   * leaves; it keeps running on its host. Confirmed first (FR-000388-sJpO9KMY).
   */
  const removeOrphan = (panel: PanelView, orphan: PanelSumpView) => {
    if (!writable) return say(why);
    confirm({
      title: `Remove ${orphan.label} from ${panel.name}?`,
      steps: [
        `${orphan.label} leaves ${panel.name}.`,
        `It keeps running on its host: nothing is uninstalled.`,
      ],
      button: `Remove ${orphan.label}`,
      back: `os:${panel.id}:${orphan.id}`,
      run: async () => {
        if (!store?.deleteSump) return say("Removing a Sump is not available here.");
        const answer = await store.deleteSump(orphan.id);
        setView(answer.view);
        if (answer.message) say(answer.message);
        focusRow(answer.ok ? `p:${panel.id}` : `os:${panel.id}:${orphan.id}`);
      },
    });
  };
  /** Remove from Project… a file gone from disk, once confirmed (FR-000388-sJpO9KMY). */
  const removeMissing = (row: string) => {
    if (!writable) return say(why);
    const project = view?.panels.find((p) => row.split(":")[1] === p.id);
    const name = row.split(":").slice(2).join(":").split("/").pop() || "The file";
    confirm({
      title: `Remove ${name} from ${project?.name ?? "the project"}?`,
      help: "file",
      icon: fileIcon(name),
      steps: [
        `${name} is no longer on disk.`,
        `It leaves ${project?.name ?? "the project"}; nothing else changes.`,
      ],
      button: `Remove ${name}`,
      back: row,
      run: async () => {
        const answer = await store?.removeMissing?.(row);
        if (answer && take(answer)?.ok) say("The missing file left the project.");
      },
    });
  };
  /**
   * A sub-Sump uninstalled (FR-000322-sJpO9KMY): after a confirmation, the node is
   * marked uninstalling and its parent asked to uninstall it; it leaves the
   * project once the parent says it is gone, and stays, with the step and
   * whether its container remains, otherwise.
   */
  const uninstallChildPlan = (panel: PanelView, child: PanelSumpView): Confirming => {
    const parent = panel.sumps.find((s) => s.id === child.parent)?.label ?? "its parent";
    const imported = child.state === "needs-reconnect";
    return {
      title: `Remove ${child.label}?`,
      help: "sub-sump",
      steps: imported
        ? [
            `${child.label} came in with an imported project and was never connected here, so nothing is uninstalled from its host.`,
            `${child.label} leaves ${panel.name}.`,
          ]
        : [
            `${parent} uninstalls ${child.label} from its host: its container, image and data are removed, and its folder deleted.`,
            `${parent} collects that host itself again.`,
            `${child.label} leaves ${panel.name}.`,
          ],
      button: `${imported ? "Remove" : "Uninstall"} ${child.label}`,
      run: async () => {
        if (!store?.deleteSump) return say("Removing a sub-Sump is not available here.");
        if (!imported) say(`Asking ${parent} to uninstall ${child.label}…`);
        const answer = await store.deleteSump(child.id);
        setView(answer.view);
        if (answer.message) say(answer.message);
        focusRow(answer.ok ? `s:${panel.id}:${child.parent ?? ""}` : childRow(panel, child));
      },
      back: childRow(panel, child),
    };
  };
  /**
   * Remove Sub-Sump… (FR-000444-sJpO9KMY): left running on its own, chosen
   * first, or uninstalled; only taken out when it was never connected here,
   * and only uninstalled when its parent, which lets it go, does not answer.
   */
  const askRemoveChild = (panel: PanelView, child: PanelSumpView) => {
    if (!writable) return say(why);
    if (child.state === "uninstalling") return say(`${child.label} is already being uninstalled.`);
    const uninstalled = uninstallChildPlan(panel, child);
    const parent = panel.sumps.find((s) => s.id === child.parent);
    const answers = parent?.live === "active" && !parent.problem;
    if (child.state === "needs-reconnect" || !answers) return confirm(uninstalled);
    const detached = detachPlan(panel, child);
    confirm({
      ...detached,
      ways: [
        { label: "Leave it running on its own", plan: detached },
        { label: "Uninstall it from its host", plan: uninstalled },
      ],
    });
  };
  /** Delete Event…: asked of its Sump from here, then the Sump asked again. */
  const askDeleteEvent = (panel: PanelView, sump: PanelSumpView, event: PanelNamedView) =>
    setConfirming({
      title: `Delete ${event.name}?`,
      help: "event",
      icon: "create-event",
      steps: [
        `${sump.label} stops evaluating ${event.name}; what it fired and kept stays.`,
        `${event.name} leaves ${panel.name}.`,
      ],
      button: `Delete ${event.name}`,
      run: async () => {
        const request = onSump(sump.id);
        const got = await request({
          method: "GET",
          path: `/events/${encodeURIComponent(event.id)}`,
        });
        const r = got.ok
          ? await deleteEvent(request, got.value as SumpEvent)
          : { ok: false as const, message: got.error.message };
        say(
          r.ok
            ? `Deleted the event ${event.name}.`
            : `Could not delete ${event.name}: ${r.message}`,
        );
        if (store?.revalidate) take(await store.revalidate(sump.id));
      },
      back: `ev:${panel.id}:${sump.id}:${event.id}`,
    });
  /** Delete… on a disabled stream or event: out of the project only (its Sump has it no more). */
  const askForget = (
    sump: PanelSumpView,
    kind: "stream" | "event",
    item: PanelNamedView,
    back: string,
  ) =>
    setConfirming({
      title: `Delete ${item.name}?`,
      icon: kind === "event" ? "create-event" : "host",
      steps: [
        `${sump.label} no longer has ${item.name}; it leaves the project. Nothing is asked of the Sump.`,
      ],
      button: `Delete ${item.name}`,
      run: async () => {
        if (!store?.removeNamed) return;
        const answer = take(await store.removeNamed(sump.id, kind, item.id));
        if (answer?.ok) say(`${item.name} left the project.`);
      },
      back,
    });
  /**
   * Turn On Event or Turn Off Event (FR-000395-sJpO9KMY): asked of its Sump
   * at its current version, the tree then asking the Sump again.
   */
  const switchEvent = async (sump: PanelSumpView, event: PanelNamedView, on: boolean) => {
    const request = onSump(sump.id);
    const got = await request({ method: "GET", path: `/events/${encodeURIComponent(event.id)}` });
    const r = got.ok
      ? await updateEvent(request, got.value as SumpEvent, { enabled: on })
      : { ok: false as const, message: got.error.message };
    say(
      r.ok
        ? `Turned ${on ? "on" : "off"} the event ${event.name}.`
        : `Could not turn ${on ? "on" : "off"} ${event.name}: ${r.message}`,
    );
    if (store?.revalidate) take(await store.revalidate(sump.id));
  };
  /**
   * Pause Collecting or Resume Collecting (FR-000439, FR-000387-sJpO9KMY): paused on
   * its Sump, or collected again, its selection kept either way.
   */
  const closeStream = async (sump: PanelSumpView, stream: PanelNamedView, close = true) => {
    const r = await pauseStream(onSump(sump.id), stream.id, close);
    if (r.ok) setClosed((all) => ({ ...all, [`${sump.id} ${stream.id}`]: close }));
    say(
      r.ok
        ? close
          ? `Paused collecting ${stream.name}; its containers are kept chosen`
          : `Collecting ${stream.name} again`
        : `Could not ${close ? "pause" : "resume"} ${stream.name}: ${r.message}`,
    );
    if (r.ok && store?.revalidate) take(await store.revalidate(sump.id));
  };
  /**
   * Check Again on a Sump that does not answer (FR-000390-sJpO9KMY): probed
   * now, not at the next pass; the tree shows the answer and the status bar
   * says it.
   */
  const checkAgain = async (panel: PanelView, sump: PanelSumpView) => {
    if (!store?.revalidate) return say("Checking a Sump again is not available here.");
    say(`Asking ${sump.label} again…`);
    const answer = take(await store.revalidate(sump.id));
    if (!answer?.ok) return;
    const now = answer.view?.panels
      .find((p) => p.id === panel.id)
      ?.sumps.find((s) => s.id === sump.id);
    say(
      now?.live === "active"
        ? `${sump.label} answers again.`
        : `${sump.label} still does not answer${now?.problem ? `: ${now.problem}` : now?.reason ? `: ${now.reason}` : ""}.`,
    );
  };
  const revalidate = async (sump: PanelSumpView) => {
    if (!store?.revalidate) return;
    const answer = take(await store.revalidate(sump.id));
    if (answer?.ok) say(`Asked ${sump.label} again for its data sources and events.`);
  };
  /** Review the Change…, confirmed: the identity it answered with is kept. */
  const acceptSump = async (sump: { id: string; label: string }) => {
    if (!store?.acceptSump) return;
    const answer = take(await store.acceptSump(sump.id));
    if (answer?.ok) say(`${sump.label} is now the Sump answering at its address.`);
    else if (answer?.message) say(`${sump.label} was not changed: ${answer.message}`);
  };
  const save = async (id: string) => {
    if (!store) return;
    if (!writable) return say(why);
    const answer = take(await store.save(id));
    const name = view?.panels.find((p) => p.id === id)?.name ?? "the project";
    if (answer?.ok) say(`Saved ${name}.`);
    else if (answer?.message) say(`${name} was not saved, its changes are kept: ${answer.message}`);
  };
  /**
   * Delete a project, as confirmed: `children`, what becomes of each
   * sub-Sump; `takeOut`, its top Sumps that do not answer, only taken out
   * (FR-000344-sJpO9KMY). A failure shows the steps; the project stays.
   */
  const remove = async (
    panel: PanelView,
    children: Record<string, ChildChoice> = {},
    takeOut: string[] = [],
  ) => {
    if (!store) return;
    const panels = view?.panels ?? [];
    const at = panels.findIndex((p) => p.id === panel.id);
    if (panel.sumps.length > 0) say(`Deleting ${panel.name}: uninstalling its Sumps…`);
    const options = {
      ...(Object.keys(children).length > 0 ? { children } : {}),
      ...(takeOut.length > 0 ? { takeOut } : {}),
    };
    const answer = take(
      await (Object.keys(options).length > 0
        ? store.remove(panel.id, options)
        : store.remove(panel.id)),
    );
    if (!answer?.ok) {
      if (answer?.steps)
        setFailedSteps({
          name: panel.name,
          icon: "project",
          steps: answer.steps,
          note: "The project stays; the Sumps already uninstalled have left it.",
        });
      focusRow(`p:${panel.id}`);
      return;
    }
    say(`Deleted ${panel.name}; its metrics are kept in ${answer.orphan ?? "Kept Files"}.`);
    const next = answer.view.panels[at] ?? answer.view.panels[at - 1];
    if (next) {
      setSelectedRow(`p:${next.id}`);
      focusRow(`p:${next.id}`);
    } else focusTool("new");
  };
  const refresh = async () => {
    if (!store) return;
    const answer = take(await store.refresh());
    if (!answer) return;
    if (answer.ok && answer.message) say(answer.message);
    if (answer.conflicts && answer.conflicts.length > 0) setConflicts(answer.conflicts);
    else if (answer.ok) say("Refreshed: the projects and their files are as on disk.");
  };
  const resolve = async (choice: "mine" | "disk") => {
    const [first, ...rest] = conflicts;
    setConflicts(rest);
    if (!store || !first) return;
    const answer = take(await store.resolve(first.id, choice));
    if (answer?.ok)
      say(
        choice === "mine"
          ? `Kept your changes to ${first.name}, saved over the disk's.`
          : `Took the disk's version of ${first.name}; your unsaved changes are gone.`,
      );
  };
  const closePanel = async (id: string) => {
    if (!store) return;
    take(await store.close(id));
    setTimeout(() => focusTool("load"), 0);
  };
  const load = async (id: string) => {
    if (!store) return;
    setLoading(false);
    const answer = take(await store.load(id));
    if (answer?.ok) {
      setSelectedRow(`p:${id}`);
      focusRow(`p:${id}`);
    }
  };

  const tool = (id: Tool) => {
    if (id === "new") startNew();
    if (id === "load") openLoad();
    if (id === "refresh") void refresh();
    if (id === "preferences") onPreferences();
    if (id === "import") void importProject();
    if (id === "export") askExport();
  };
  const toolDisabled = (id: Tool): string | null => {
    if ((id === "new" || id === "import") && !writable) return why;
    if (id === "export" && !view?.panels.some((p) => p.id === view.selected))
      return "select a project to export";
    if (id === "load" && view && loadable.length === 0) return "every stored project is shown";
    return null;
  };
  /** The toolbar's arrow keys (a WAI-ARIA toolbar). */
  const toolKeys = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(event.key))
      return;
    const buttons = [...(toolbar.current?.querySelectorAll<HTMLButtonElement>("button") ?? [])];
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const step = event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 1;
    const next =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? buttons.length - 1
          : (at + step + buttons.length) % buttons.length;
    event.preventDefault();
    buttons[next]?.focus();
  };
  const [toolFocus, setToolFocus] = useState<Tool>("new");

  /** Revert to Saved (FR-000393-sJpO9KMY): its unsaved changes dropped, once confirmed. */
  const askRevert = (id: string) => {
    const panel = view?.panels.find((p) => p.id === id);
    if (!panel || !writable) return;
    confirm({
      title: `Revert ${panel.name} to Saved?`,
      help: "project",
      icon: "project",
      steps: [
        `Every change to ${panel.name} since it was last saved is dropped.`,
        `${panel.name} is shown as it was last saved; nothing is uninstalled and no file is deleted.`,
      ],
      button: `Revert ${panel.name}`,
      back: `p:${id}`,
      run: async () => {
        if (!store) return;
        const answer = take(await store.resolve(id, "disk"));
        if (answer?.ok) say(`${panel.name} is as it was last saved.`);
      },
    });
  };

  const menuEntries = (id: string): MenuEntry[] => {
    const panel = view?.panels.find((p) => p.id === id);
    const cannot = writable ? undefined : why;
    return [
      {
        label: "Save",
        acc: "Ctrl+S",
        disabled: !writable || !panel?.dirty,
        title: cannot ?? (panel?.dirty ? `Save ${panel.name}` : "Nothing to save"),
        onSelect: () => void save(id),
      },
      {
        label: "Revert to Saved…",
        disabled: !writable || !panel?.dirty,
        title:
          cannot ?? (panel?.dirty ? `Drop ${panel.name}'s unsaved changes` : "Nothing to revert"),
        onSelect: () => askRevert(id),
      },
      {
        label: "Rename",
        acc: "F2",
        disabled: !writable,
        title: cannot ?? "Rename the project and its metrics folder",
        onSelect: () => startRename(id),
      },
      "separator",
      {
        label: "Add Log Sump…",
        disabled: !writable,
        title:
          cannot ??
          "Install a Sump on a host over SSH, or join one that runs already; it joins this project",
        onSelect: () => {
          void openProjectTab(id).then(() => onNewSump());
        },
      },
      "separator",
      {
        label: "Import Metrics File…",
        disabled: !writable,
        title: writable
          ? `Copy a file into ${panel?.name ?? "the project"}'s Metrics and open it`
          : why,
        onSelect: () => void importFiles(`p:${id}/metrics`),
      },
      {
        label: "Export Project…",
        disabled: !store?.exportProject,
        title: `Write ${panel?.name ?? "the project"} to a file: encrypted, with access to its Log Sumps, or a .zip without keys`,
        onSelect: () => askExport(id),
      },
      "separator",
      {
        label: "Close Project",
        title:
          "Take the project out of the sidebar; it stays in the store, and Load Project… brings it back",
        onSelect: () => void closePanel(id),
      },
      {
        label: "Delete Project…",
        acc: "Delete",
        danger: true,
        disabled: !writable,
        title: cannot ?? "Delete the project; its metrics are kept in Kept Files",
        onSelect: () => void askDelete(id),
      },
    ];
  };

  /** A Sump node's panel, Sump and stream or event, from its row. */
  const nodeOf = (row: string) => {
    const parts = sumpRow(row);
    const panel = parts ? view?.panels.find((p) => p.id === parts.project) : undefined;
    const sump = parts ? panel?.sumps.find((x) => x.id === parts.sump) : undefined;
    if (!parts || !panel || !sump) return null;
    const list = parts.kind === "ev" ? sump.events : sump.streams;
    const collected = parts.kind === "ct" ? collectedOf(parts.item) : null;
    const id = collected ? collected.stream : parts.item;
    return { parts, panel, sump, collected, item: list.find((n) => n.id === id) };
  };
  /** Run a node's dialog on its Sump, in the window showing the live view. */
  const node = (action: NodeAction, target: SidebarTarget) => {
    if (!onNode) return say("Not available here.");
    onNode(action, target);
  };

  /** Open Sump Settings… or Sub-Sump Settings… (FR-000445-sJpO9KMY), named as the tree shows it. */
  const openSettings = async (panel: PanelView, sump: PanelSumpView) => {
    const listed = (await bridge.sump.list()).find((s) => s.id === sump.id);
    setSettings({
      project: panel.id,
      edited: {
        id: sump.id,
        name: sump.label,
        kind: sump.parent ? "child" : (listed?.kind ?? "child"),
        sshTarget: listed?.sshTarget,
      },
    });
  };
  /** Why nothing can be asked of a Sump now: uninstalled, upgraded… */
  const busyOf = (sump: PanelSumpView): string | undefined =>
    sump.state === "uninstalling"
      ? `${sump.label} is being uninstalled`
      : sump.busy
        ? `${sump.label} is ${sump.busy}`
        : undefined;
  /** Why a sub-Sump cannot be upgraded now, or null (FR-000386-sJpO9KMY). */
  const childUpgradeWhyNot = (panel: PanelView, child: PanelSumpView): string | null => {
    const parentView = panel.sumps.find((s) => s.id === child.parent);
    const parent = parentView?.label ?? "its parent";
    const busy = busyOf(child);
    if (busy) return busy;
    if (child.state === "needs-reconnect")
      return `${child.label} was never connected here: reconnect ${parent} first`;
    if (parentView?.live !== "active" || parentView.problem) return `${parent} does not answer`;
    return child.needsUpgrade ? null : `${child.label} already runs ${parent}'s version`;
  };
  /**
   * What the open settings offer beyond the name and the SSH key
   * (FR-000445-sJpO9KMY): upgrading, the access key, staying on its host, a
   * template. Each closes the settings when it asks something more.
   */
  const settingsOf = (): SumpSetting[] => {
    const panel = view?.panels.find((p) => p.id === settings?.project);
    const sump = panel?.sumps.find((s) => s.id === settings?.edited.id);
    if (!panel || !sump) return [];
    const then = (ask: () => void) => () => {
      setSettings(null);
      ask();
    };
    if (sump.parent) {
      const not = childUpgradeWhyNot(panel, sump);
      return [
        {
          id: "upgrade",
          button: "Upgrade…",
          about: not ?? "Recreates it at its parent's version. Its data is kept.",
          disabled: not !== null,
          onSelect: then(() => askUpgradeChild(panel, sump)),
        },
      ];
    }
    const busy = busyOf(sump);
    const imported = sump.state === "needs-reconnect";
    const shared = imported ? undefined : sharing[sump.id];
    const kept = keptBy(shared);
    // Who may keep it (br-SUMP-000016-sJpO9KMY): its deployer, or the owner of
    // an older Sump with none recorded.
    const keeper =
      shared?.ok && (shared.deployedByYou || (!shared.deployer && shared.mine === true));
    const not = upgradeWhyNot(sump, shared);
    return [
      {
        id: "upgrade",
        button: "Upgrade…",
        about: not ?? "Recreates it on its host at this app's version. Its records are kept.",
        disabled: not !== null,
        onSelect: then(() => askUpgradeSump(panel, sump)),
      },
      // A private Sump's key, replaced by its owner only (FR-000376-sJpO9KMY).
      ...(shared?.ok && shared.private
        ? [
            {
              id: "access-key",
              button: "Replace Access Key…",
              about:
                busy ??
                (shared.mine
                  ? "Makes a new access key. The current one joins no one from then on."
                  : `Only ${shared.owner ?? "its owner"} replaces the access key.`),
              disabled: Boolean(busy) || !shared.mine,
              onSelect: then(() => askReplaceKey(panel, sump)),
            },
          ]
        : []),
      ...(keeper && !lost(sump)
        ? [
            {
              id: "keep",
              button: kept ? "Don't Keep on Host" : "Keep on Host",
              about:
                busy ??
                (kept
                  ? "You keep it on its host. Turned off, its last user may uninstall it."
                  : "Keeps it on its host until you uninstall it, whoever removes it from a project."),
              disabled: Boolean(busy),
              onSelect: () => void toggleKept(sump, !kept),
            },
          ]
        : []),
      // The keys exports made on its host (FR-000458-sJpO9KMY).
      ...(settings?.edited.kind === "remote" && store?.exportedKeys
        ? [
            {
              id: "exported-keys",
              button: "Exported Keys…",
              about:
                busy ??
                "Lists the SSH keys that exported projects gave to its host, to revoke them.",
              disabled: Boolean(busy),
              onSelect: then(() => setExportedOn({ id: sump.id, label: sump.label })),
            },
          ]
        : []),
      {
        id: "template",
        button: "Save as Template…",
        about:
          busy ??
          (imported
            ? `Reconnect ${sump.label} first.`
            : "Keeps its ports, data sources and events to start another Log Sump from; no host, user or key."),
        disabled: Boolean(busy) || imported || !bridge.templates,
        onSelect: then(() => setTemplating({ id: sump.id, label: sump.label })),
      },
    ];
  };

  /**
   * The Sump node's menu (FR-000443-sJpO9KMY): what is wrong with it first and
   * only then, then adding to it, saving from it, and itself; Remove last.
   */
  const sumpEntries = (panel: PanelView, sump: PanelSumpView): MenuEntry[] => {
    const busy = busyOf(sump);
    const target = { sump: sump.id };
    const imported = sump.state === "needs-reconnect";
    const connect = imported ? `Reconnect ${sump.label} first` : undefined;
    const problems: MenuEntry[] = [
      // It answers as another Sump (br-PROJ-000008-sJpO9KMY): ask again, or take it.
      ...(sump.mismatch
        ? [
            {
              label: "Check Again",
              title: `Ask ${sump.label}'s address again which Sump answers`,
              onSelect: () => void revalidate(sump),
            },
            {
              label: "Review the Change…",
              disabled: !store?.acceptSump,
              title: `Another Sump answers at ${sump.label}'s address: see it, and keep it as ${sump.label} if it is the right one`,
              onSelect: () => setUsing({ id: sump.id, label: sump.label }),
            },
          ]
        : []),
      // A Sump that does not answer: asked again now (FR-000390-sJpO9KMY).
      ...(lost(sump)
        ? [
            {
              label: "Check Again",
              title: `Ask ${sump.label} now whether it answers, instead of at the next check`,
              onSelect: () => void checkAgain(panel, sump),
            },
          ]
        : []),
      ...(imported
        ? [
            {
              label: "Reconnect…",
              // Set up by the other app: only this app's own catalog is
              // written, so read-only projects do not stop it (REQ-000139-sJpO9KMY).
              disabled: !writable && !sump.elsewhere,
              title: sump.elsewhere
                ? `Connect this app to ${sump.label}, which the other correlate app set up`
                : writable
                  ? `Connect this machine to ${sump.label}, which came with an imported project`
                  : why,
              // With the key it came with, if it did (FR-000457-sJpO9KMY).
              onSelect: () => (sump.imported ? setConnecting([sump]) : setReconnecting(sump)),
            },
          ]
        : []),
      // Older than the app, and this user's to upgrade (FR-000391-sJpO9KMY).
      ...(upgradeWhyNot(sump, sharing[sump.id]) === null
        ? [
            {
              label: "Upgrade…",
              title: `Recreate ${sump.label} on its host at this app's version; its records are kept`,
              onSelect: () => askUpgradeSump(panel, sump),
            },
          ]
        : []),
    ];
    return [
      ...problems,
      ...(problems.length > 0 ? (["separator"] as const) : []),
      {
        label: "Add Data Source…",
        disabled: Boolean(busy ?? connect),
        title:
          busy ?? connect ?? `A host whose containers ${sump.label} collects; it is yours alone`,
        onSelect: () => node("new-data-stream", target),
      },
      {
        label: "New Event…",
        disabled: Boolean(busy ?? connect),
        title: busy ?? connect ?? `An event ${sump.label} evaluates`,
        onSelect: () => node("create-event", target),
      },
      "separator",
      {
        label: "Capture Time Range",
        disabled: Boolean(busy ?? connect),
        title:
          busy ??
          connect ??
          `Drag a range on ${sump.label}'s charts; saved into ${panel.name}'s Metrics`,
        onSelect: () => node("capture-metrics", target),
      },
      {
        label: "Save Snapshot…",
        disabled: Boolean(busy ?? connect),
        title: busy ?? connect ?? `A snapshot of ${sump.label} now, saved where you choose`,
        onSelect: () => node("take-snapshot", target),
      },
      "separator",
      // Its own log, live (FR-000381-sJpO9KMY): a Sump this user installed;
      // a sub-Sump has no SSH of the app's own, an imported one is not connected.
      ...(imported || sump.parent || !bridge.sumpLog
        ? []
        : [
            {
              label: "Show Sump Log",
              disabled: logStates[sump.id] === "not-installed",
              title:
                logStates[sump.id] === "not-installed"
                  ? `${sump.label} was not installed by you on its host: its log is not followed`
                  : `${sump.label}'s own log, live, in a tab`,
              onSelect: () => void openSumpLog(panel, sump),
            },
          ]),
      {
        label: "Sump Settings…",
        disabled: Boolean(busy),
        title: busy ?? `${sump.label}'s name, SSH key, version, and staying on its host`,
        onSelect: () => void openSettings(panel, sump),
      },
      "separator",
      {
        label: "Remove Log Sump…",
        danger: true,
        disabled: Boolean(busy) || (!writable && !sump.elsewhere),
        title:
          busy ??
          (!writable && !sump.elsewhere
            ? why
            : `Take ${sump.label} out of ${panel.name}; you choose what becomes of it`),
        onSelect: () => void askRemoveSump(panel, sump),
      },
    ];
  };

  /**
   * A sub-Sump's items (FR-000443-sJpO9KMY), on its host's menu
   * (FR-000438-sJpO9KMY): Upgrade only while it needs it, its settings, and
   * Remove, red and last. Nothing is offered while it is busy.
   */
  const childEntries = (panel: PanelView, child: PanelSumpView): MenuEntry[] => {
    const busy = busyOf(child);
    return [
      ...(childUpgradeWhyNot(panel, child) === null
        ? [
            {
              label: "Upgrade Sub-Sump…",
              title: `Recreate ${child.label} at its parent's version; its data is kept`,
              onSelect: () => askUpgradeChild(panel, child),
            },
          ]
        : []),
      {
        label: "Sub-Sump Settings…",
        disabled: Boolean(busy) || !writable,
        title: busy ?? (writable ? `${child.label}'s name and version` : why),
        onSelect: () => void openSettings(panel, child),
      },
      "separator",
      {
        label: "Remove Sub-Sump…",
        danger: true,
        disabled: Boolean(busy) || !writable,
        title:
          busy ??
          (writable
            ? `Take ${child.label} out of ${panel.name}; you choose whether it keeps running`
            : why),
        onSelect: () => askRemoveChild(panel, child),
      },
    ];
  };

  /**
   * A data source's menu (FR-000439-sJpO9KMY): what its host shows and
   * collects. The Sump's own host has no sub-Sump and is never removed; a
   * log-sump server's host has no SSH for a sub-Sump.
   */
  const sourceEntries = (
    sump: PanelSumpView,
    item: PanelNamedView,
    child: PanelSumpView | undefined,
  ): MenuEntry[] => {
    const target = { sump: sump.id, stream: item.id };
    const kind = item.collected?.kind || (item.id === SELF ? SELF : "");
    const paused = closed[`${sump.id} ${item.id}`];
    return [
      {
        label: "Show in Tab",
        title: `${item.name}'s charts and logs in the project's tab, in place of the host shown now; what is collected does not change`,
        onSelect: () => node("use-stream", target),
      },
      {
        label: "Choose Containers…",
        title: `The containers and services ${sump.label} collects on ${item.name}`,
        onSelect: () => node("edit-data-streams", target),
      },
      {
        label: "New Event…",
        title: `An event ${sump.label} evaluates on ${item.name}`,
        onSelect: () => node("create-event", target),
      },
      "separator",
      // Paused or collected, as its Sump answers when the menu opens (FR-000387-sJpO9KMY).
      paused === undefined
        ? {
            label: "Checking…",
            disabled: true,
            title: `Asking ${sump.label} whether ${item.name} is paused`,
            onSelect: () => {},
          }
        : paused
          ? {
              label: "Resume Collecting",
              title: `Collect ${item.name} again, its containers as they were chosen`,
              onSelect: () => void closeStream(sump, item, false),
            }
          : {
              label: "Pause Collecting",
              title: `Collect nothing from ${item.name} until resumed; its chosen containers are kept`,
              onSelect: () => void closeStream(sump, item),
            },
      ...(kind === SELF || kind === "logsump" || child
        ? []
        : [
            {
              label: "Add Sub-Sump…",
              disabled: Boolean(item.via),
              title: item.via
                ? `${item.name} already has a sub-Sump: it is collected ${item.via}`
                : `Install a Sump on ${item.name}, under ${sump.label}: it goes on collecting while the two are disconnected; you are asked first`,
              onSelect: () => node("promote-data-stream", target),
            },
          ]),
      ...(kind === SELF
        ? []
        : ([
            "separator",
            {
              label: "Remove Data Source…",
              danger: true,
              title: `Stop collecting ${item.name} and forget it; its records stay`,
              onSelect: () => node("remove-data-stream", target),
            },
          ] satisfies MenuEntry[])),
    ];
  };

  /**
   * A container's or service's menu (FR-000439-sJpO9KMY). A service's logs
   * have no panel in the live view, and events watch containers, so neither
   * is offered on one.
   */
  const collectedEntries = (
    sump: PanelSumpView,
    source: PanelNamedView,
    what: { service: boolean; name: string },
    reason: string | undefined,
  ): MenuEntry[] => {
    const target = {
      sump: sump.id,
      stream: source.id,
      ...(what.service ? { service: what.name } : { container: what.name }),
    };
    const off = reason ? { disabled: true, title: reason } : {};
    return [
      ...(what.service
        ? []
        : [
            {
              label: "Show Logs",
              title: `${what.name}'s logs in the project's tab, shown again if hidden there`,
              onSelect: () => node("show-logs", target),
              ...off,
            },
            {
              label: "New Event on This…",
              title: `An event ${sump.label} evaluates on ${what.name} alone`,
              onSelect: () => node("create-event", target),
              ...off,
            },
          ]),
      {
        label: "Copy Name",
        title: `Copy ${what.name} to the clipboard`,
        onSelect: () =>
          void copyText(what.name).then((done) =>
            say(done ? "Copied to clipboard" : "Could not copy"),
          ),
      },
      "separator",
      {
        label: "Stop Collecting",
        title: `${sump.label} no longer collects ${what.name}; its records stay, and Choose Containers… on ${source.name} brings it back`,
        onSelect: () => node("stop-collecting", target),
        ...off,
      },
    ];
  };

  /**
   * An orphaned sub-Sump's menu (FR-000341-sJpO9KMY): Reconnect… (as an
   * ordinary Sump; the user owns it) and Remove Sub-Sump…; nothing that
   * needs its parent.
   */
  const orphanEntries = (panel: PanelView, orphan: PanelSumpView): MenuEntry[] => [
    {
      label: "Reconnect…",
      disabled: !writable,
      title: writable
        ? `Connect this machine to ${orphan.label} directly, as an ordinary Sump; you own it`
        : why,
      onSelect: () => setReconnecting(orphan),
    },
    {
      label: "Remove Sub-Sump…",
      danger: true,
      disabled: !writable,
      title: writable ? `${orphan.label} leaves ${panel.name}; it keeps running on its host` : why,
      onSelect: () => removeOrphan(panel, orphan),
    },
  ];

  /** The menu of a row, and what it is called; null for rows without one. */
  /**
   * Open a row's menu; a connected Sump's asks the Sump who use it, and its
   * Leave and Delete entries follow the answer (FR-000370-sJpO9KMY).
   */
  const openMenu = (row: string, x: number, y: number) => {
    if (!menuFor(row)) return;
    setMenu({ row, x, y });
    const n = nodeOf(row);
    if (n?.parts.kind === "st" && n.item && !n.item.disabled) {
      const key = `${n.sump.id} ${n.item.id}`;
      const id = n.item.id;
      // Asked each time: "Checking…" until the Sump answers; not listed or no
      // answer reads as collected, as before (FR-000387-sJpO9KMY).
      setClosed((all) => {
        const { [key]: _asked, ...rest } = all;
        return rest;
      });
      void listStreams(onSump(n.sump.id)).then((r) => {
        const listed = r.ok && Array.isArray(r.value) ? r.value : [];
        const paused = listed.find((x) => x.id === id)?.paused === true;
        setClosed((all) => ({ ...all, [key]: paused }));
      });
      return;
    }
    if (n?.parts.kind === "s" && bridge.sumpLog) {
      const sid = n.sump.id;
      void bridge.sumpLog.get(sid).then((v) => setLogStates((all) => ({ ...all, [sid]: v.state })));
    }
    if (n?.parts.kind !== "s" || n.sump.state !== "active" || !store?.sumpUsers) return;
    const id = n.sump.id;
    void store.sumpUsers(id).then((users) => setSharing((all) => ({ ...all, [id]: users })));
  };
  const menuFor = (row: string): { label: string; entries: MenuEntry[] } | null => {
    const files = explorer.menuFor(row);
    if (files) return files;
    const project = rootOf(row);
    if (project)
      return { label: `Project ${names.get(project) ?? ""}`, entries: menuEntries(project) };
    const group = /^p:([^/]+)\/sumps$/.exec(row)?.[1];
    if (group) {
      const name = names.get(group) ?? "";
      const removed = view?.panels.find((p) => p.id === group)?.hiddenSumps ?? [];
      return {
        label: `Log Sumps of ${name}`,
        entries: [
          {
            label: "Add Log Sump…",
            disabled: !writable,
            title: writable
              ? `Install a Sump on a host over SSH, or join one that runs already; it joins ${name}`
              : why,
            onSelect: () => {
              void openProjectTab(group).then(() => onNewSump());
            },
          },
          ...(removed.length > 0
            ? [
                {
                  label: "Show Removed Log Sumps",
                  title: `Show again what was removed from this app only: ${removed.join(", ")}`,
                  onSelect: () => void showSumps(group),
                },
              ]
            : []),
        ],
      };
    }
    const n = nodeOf(row);
    if (n) {
      const { parts, panel, sump, collected, item } = n;
      const target = { sump: sump.id };
      // What the Sump's own menu would disable these for (FR-000389-sJpO9KMY):
      // being uninstalled, everything; imported and not reconnected, streams.
      const gone = sump.state === "uninstalling" ? `${sump.label} is being uninstalled` : undefined;
      const unconnected =
        sump.state === "needs-reconnect" ? `Reconnect ${sump.label} first` : undefined;
      const held = (entries: MenuEntry[], reason: string | undefined): MenuEntry[] =>
        reason
          ? entries.map((e) => (e === "separator" ? e : { ...e, disabled: true, title: reason }))
          : entries;
      if (parts.kind === "s")
        return { label: `Sump ${sump.label}`, entries: sumpEntries(panel, sump) };
      if (parts.kind === "cs")
        return { label: `Sub-Sump ${sump.label}`, entries: childEntries(panel, sump) };
      if (parts.kind === "os")
        return { label: `Orphaned sub-Sump ${sump.label}`, entries: orphanEntries(panel, sump) };
      if (parts.kind === "ds")
        return {
          label: `Data Sources of ${sump.label}`,
          entries: held(
            [
              {
                label: "Add Data Source…",
                title: `A host whose containers ${sump.label} collects; it is yours alone`,
                onSelect: () => node("new-data-stream", target),
              },
            ],
            gone ?? unconnected,
          ),
        };
      if (parts.kind === "es")
        return {
          label: `Events of ${sump.label}`,
          entries: held(
            [
              { label: "New Event…", onSelect: () => node("create-event", target) },
              { label: "Edit Events…", onSelect: () => node("edit-events", target) },
            ],
            gone,
          ),
        };
      if (!item) return null;
      if (item.disabled)
        return {
          label: item.name,
          entries: [
            {
              label: "Check Again",
              title: `Ask ${sump.label} again whether it has ${item.name}`,
              onSelect: () => void revalidate(sump),
            },
            {
              // One wording per action (FR-000387-sJpO9KMY).
              label: parts.kind === "ev" ? "Delete Event…" : "Remove Data Source…",
              danger: true,
              disabled: !writable,
              title: writable
                ? `${item.name} leaves the project; nothing is asked of the Sump`
                : why,
              onSelect: () => askForget(sump, parts.kind === "st" ? "stream" : "event", item, row),
            },
          ],
        };
      if (parts.kind === "ct")
        return collected
          ? {
              label: collected.name,
              entries: collectedEntries(sump, item, collected, gone ?? unconnected),
            }
          : null;
      if (parts.kind === "st") {
        const child = collectorsOf(panel, sump).by.get(item.id);
        return {
          label: `Data source ${item.name}`,
          entries: [
            ...held(sourceEntries(sump, item, child), gone ?? unconnected),
            ...(child ? (["separator", ...childEntries(panel, child)] satisfies MenuEntry[]) : []),
          ],
        };
      }
      return {
        label: `Event ${item.name}`,
        entries: held(
          [
            {
              label: "Edit Event…",
              onSelect: () => node("edit-event", { sump: sump.id, event: item.id }),
            },
            item.off
              ? {
                  label: "Turn On Event",
                  title: `${sump.label} evaluates ${item.name} again`,
                  onSelect: () => void switchEvent(sump, item, true),
                }
              : {
                  label: "Turn Off Event",
                  title: `${sump.label} stops evaluating ${item.name}; it is kept, to turn on again`,
                  onSelect: () => void switchEvent(sump, item, false),
                },
            {
              label: "Delete Event…",
              danger: true,
              onSelect: () => askDeleteEvent(panel, sump, item),
            },
          ],
          gone,
        ),
      };
    }
    // A file gone from disk: taken out of its project.
    if (/^[mx]:/.test(row) && missingRows.has(row))
      return {
        label: "Missing file",
        entries: [
          {
            label: "Remove from Project…",
            danger: true,
            disabled: !writable,
            title: writable ? "The file is gone; take it out of the project" : why,
            onSelect: () => removeMissing(row),
          },
        ],
      };
    return null;
  };

  /** Delete on a row: a project, a Sump, a stream, an event, a disabled one, a metric file or folder. */
  const deleteRow = (row: string) => {
    if (explorerRow(row) && !missingRows.has(row)) return explorer.remove(row);
    if (missingRows.has(row)) return removeMissing(row);
    const project = rootOf(row);
    if (project) return void askDelete(project);
    const n = nodeOf(row);
    if (!n) return;
    const { parts, panel, sump, item } = n;
    if (parts.kind === "s") return void askRemoveSump(panel, sump);
    if (parts.kind === "cs") return askRemoveChild(panel, sump);
    if (parts.kind === "os") return removeOrphan(panel, sump);
    if (!item) return;
    if (item.disabled) return askForget(sump, parts.kind === "st" ? "stream" : "event", item, row);
    if (parts.kind === "st" && item.id === SELF)
      return say(`${item.name} is ${sump.label}'s own host: pause it instead of removing it.`);
    if (parts.kind === "st") return node("remove-data-stream", { sump: sump.id, stream: item.id });
    if (parts.kind === "ev") return askDeleteEvent(panel, sump, item);
  };

  const missingRows = useMemo(() => {
    const out = new Set<string>();
    const walk = (nodes: readonly TreeNodeView[]) => {
      for (const n of nodes)
        if (n.kind === "folder") walk(n.children);
        else if (n.missing) out.add(n.id);
    };
    for (const p of view?.panels ?? []) walk(p.metrics);
    return out;
  }, [view]);

  function rootOf(row: string) {
    return row.startsWith("p:") && !row.includes("/") ? row.slice(2) : null;
  }
  const names = useMemo(() => {
    const m = new Map<string, string>();
    for (const p of view?.panels ?? []) m.set(p.id, p.name);
    return m;
  }, [view]);

  const toggle = (id: string, isOpen: boolean) =>
    setExpanded((e) => {
      const next = new Set(e);
      if (isOpen) next.add(id);
      else next.delete(id);
      return next;
    });
  const inert = naming !== null || explorer.naming;
  if (!store) return null;

  const toolbarEl = (
    <div
      ref={toolbar}
      className="pn-toolbar"
      role="toolbar"
      aria-label="Projects"
      aria-orientation={collapsed ? "vertical" : "horizontal"}
      onKeyDown={toolKeys}
    >
      {TOOLS.map((t) => {
        const off = toolDisabled(t.id);
        return (
          <button
            type="button"
            key={t.id}
            data-tool={t.id}
            className="pn-tool"
            aria-label={t.label}
            title={off ? `${t.label}: ${off}` : t.label}
            aria-disabled={off ? true : undefined}
            tabIndex={t.id === toolFocus ? 0 : -1}
            onFocus={() => setToolFocus(t.id)}
            onClick={() => {
              if (off) return say(`${t.label}: ${off}.`);
              tool(t.id);
            }}
          >
            <span aria-hidden={true}>{t.glyph}</span>
          </button>
        );
      })}
    </div>
  );

  if (collapsed) {
    return (
      <div className="pn-area pn-rail">
        {toolbarEl}
        <div className="pn-initials">
          {(view?.panels ?? []).map((p) => (
            <button
              type="button"
              key={p.id}
              className="pn-initial"
              aria-label={`Open the sidebar on ${p.name}`}
              title={p.name}
              data-selected={p.id === view?.selected ? "true" : undefined}
              onClick={() => {
                onExpand();
                void select(`p:${p.id}`);
                focusRow(`p:${p.id}`);
              }}
            >
              {[...p.name][0]?.toLocaleUpperCase() ?? "?"}
            </button>
          ))}
        </div>
      </div>
    );
  }

  const selectedRowShown = selectedRow ?? (view?.selected ? `p:${view.selected}` : null);

  return (
    <div className="pn-area">
      {toolbarEl}
      {view?.mode !== "writable" && view ? (
        <div className="pn-readonly" role="note">
          {why}
        </div>
      ) : null}
      {inert ? <div className="pn-shield" aria-hidden={true} /> : null}
      {(view?.panels ?? []).map((panel) => {
        const renaming = naming?.kind === "rename" && naming.id === panel.id;
        const editing = renaming || explorer.editingIn(panel.id);
        const items = explorer.decorate(
          panelItems(
            panel,
            renaming ? (
              <NameEditor
                initial={panel.name}
                label={`New name for ${panel.name}`}
                onCommit={(name) => commitRename(panel.id, name)}
                onCancel={cancelNaming}
              />
            ) : null,
          ),
        );
        return (
          <section
            className="pn-panel"
            key={panel.id}
            data-selected={panel.id === view?.selected ? "true" : undefined}
            aria-label={`Project ${panel.name}`}
          >
            <Tree
              items={items}
              label={`Project ${panel.name}`}
              expanded={expanded}
              onToggle={toggle}
              selected={selectedRowShown}
              onSelect={(row) => void select(row)}
              onClickRow={(row) => void clickRow(row)}
              onOpen={(row) => void open(row)}
              onRename={(row) => {
                const id = rootOf(row);
                if (id) startRename(id);
                else explorer.rename(row);
              }}
              onDelete={deleteRow}
              onMenu={(row, x, y) => {
                openMenu(row, x, y);
              }}
              onDrop={explorer.onDrop}
              inert={inert && !editing}
              focusRequest={
                focusRequest && projectOfRow(focusRequest.id) === panel.id ? focusRequest : null
              }
            />
          </section>
        );
      })}
      {naming?.kind === "import" ? (
        <section className="pn-panel pn-pending" aria-label="Imported project">
          <div className="pn-row pn-row-editing">
            <NameEditor
              initial={naming.suggested}
              initialError={naming.reason}
              label="Imported project name"
              onCommit={(name) => importProject(naming.file, name, naming.key)}
              onCancel={cancelNaming}
            />
          </div>
        </section>
      ) : null}
      {naming?.kind === "new" ? (
        <section className="pn-panel pn-pending" aria-label="New project">
          <div className="pn-row pn-row-editing">
            <NameEditor
              initial=""
              label="New project name"
              onCommit={commitNew}
              onCancel={cancelNaming}
            />
          </div>
        </section>
      ) : null}
      <section className="pn-panel pn-orphans" aria-label="Kept Files">
        <Tree
          items={explorer.decorate([
            {
              id: "orphans",
              icon: "opened-data",
              label: "Kept Files",
              children: nodeItems(view?.orphans ?? [], (path) => `of:${path}`, true),
            },
          ])}
          label="Kept Files"
          expanded={expanded}
          onToggle={toggle}
          selected={selectedRow}
          onSelect={setSelectedRow}
          onClickRow={(row) => void clickRow(row)}
          onOpen={(row) => void open(row)}
          onRename={explorer.rename}
          onDelete={explorer.remove}
          onMenu={(row, x, y) => {
            openMenu(row, x, y);
          }}
          onDrop={explorer.onDrop}
          inert={inert && !explorer.editingIn("orphans")}
          focusRequest={focusRequest && treeOf(focusRequest.id) === "orphans" ? focusRequest : null}
        />
      </section>
      {menu && menuFor(menu.row) ? (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          label={menuFor(menu.row)?.label ?? ""}
          onClose={() => setMenu(null)}
          entries={menuFor(menu.row)?.entries ?? []}
        />
      ) : null}
      {loading ? (
        <LoadMenu
          projects={loadable}
          onLoad={(id) => void load(id)}
          onClose={() => {
            setLoading(false);
            setTimeout(() => focusTool("load"), 0);
          }}
        />
      ) : null}
      <AccessKeyDialog
        shown={newKey}
        onClose={() => {
          const was = newKey;
          setNewKey(null);
          if (was) focusRow(was.back);
        }}
      />
      <ConfirmDeleteDialog
        asked={asked && confirming ? { ...asked, title: confirming.title } : null}
        ways={confirming?.ways?.map((w) => w.label)}
        way={way}
        onWay={setWay}
        choices={choices}
        onChoose={(child, choice) => setChoices((x) => ({ ...x, [child]: choice }))}
        imageFile={imageFile}
        onImageFile={setImageFile}
        onBrowseImage={() =>
          void bridge.sump.chooseFile?.("image").then((file) => {
            if (file) setImageFile(file);
          })
        }
        onCancel={() => {
          const was = confirming;
          setConfirming(null);
          if (was) focusRow(was.back);
        }}
        onConfirm={() => {
          const was = asked;
          setConfirming(null);
          if (was) void was.run(choices, was.image && imageFile ? imageFile : undefined);
        }}
      />
      <EditSumpDialog
        bridge={bridge}
        sump={settings?.edited ?? null}
        settings={settingsOf()}
        onClose={() => setSettings(null)}
        say={say}
        onChanged={onSumpChanged}
      />
      <UseSumpDialog
        name={using?.label ?? null}
        onCancel={() => setUsing(null)}
        onUse={() => {
          const was = using;
          setUsing(null);
          if (was) void acceptSump(was);
        }}
      />
      <SaveTemplateDialog
        bridge={bridge}
        sump={templating}
        onClose={() => setTemplating(null)}
        say={say}
      />
      <ReconnectDialog
        bridge={bridge}
        sump={reconnecting}
        onClose={() => setReconnecting(null)}
        say={say}
      />
      <ExportProjectDialog
        bridge={bridge}
        project={exporting}
        onZip={(id) => {
          setExporting(null);
          void exportProject(false, id);
        }}
        onClose={() => {
          // Told again once it has closed: the focus may be elsewhere by then.
          if (!exporting) return;
          setExporting(null);
          setTimeout(() => focusTool("export"), 0);
        }}
        say={say}
      />
      <ImportKeyDialog
        asked={importKey}
        onKey={async (key) => {
          const problem = await importProject(importKey?.file, undefined, key);
          // A refusal that is not the key's is said there too.
          if (problem) setImportKey((asked) => asked && { ...asked, reason: problem });
        }}
        onCancel={() => {
          // Told too when it closes because the file was opened.
          if (!importKey) return;
          setImportKey(null);
          say("Nothing was imported.");
          setTimeout(() => focusTool("import"), 0);
        }}
      />
      <ConnectImportedDialog
        bridge={bridge}
        sumps={connecting}
        onClose={() => setConnecting(null)}
        onOtherKey={(sump) => {
          setConnecting(null);
          setReconnecting(sump);
        }}
        say={say}
      />
      <ExportedKeysDialog
        bridge={bridge}
        sump={exportedOn}
        onClose={() => setExportedOn(null)}
        say={say}
      />
      {explorer.dialogs}
      <ExportMissingDialog
        missing={exportMissing}
        onCancel={() => {
          setExportMissing(null);
          setTimeout(() => focusTool("export"), 0);
        }}
        onExport={() => {
          const which = exportMissing?.id;
          setExportMissing(null);
          void exportProject(true, which);
        }}
      />
      <DeleteStepsDialog failed={failedSteps} onClose={() => setFailedSteps(null)} />
      <StoreConflictDialog
        name={conflicts[0]?.name ?? null}
        onCancel={() => setConflicts((c) => c.slice(1))}
        onDisk={() => void resolve("disk")}
        onMine={() => void resolve("mine")}
      />
    </div>
  );
}

/** Load's menu: the stored projects not shown, filtered as you type. */
function LoadMenu({
  projects,
  onLoad,
  onClose,
}: {
  projects: { id: string; name: string }[];
  onLoad: (id: string) => void;
  onClose: () => void;
}) {
  const [filter, setFilter] = useState("");
  const ref = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const shown = projects.filter((p) =>
    p.name.toLocaleLowerCase().includes(filter.trim().toLocaleLowerCase()),
  );
  useEffect(() => {
    input.current?.focus();
    const outside = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    document.addEventListener("mousedown", outside);
    return () => document.removeEventListener("mousedown", outside);
  }, [onClose]);
  const keys = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    const items = [
      input.current,
      ...(ref.current?.querySelectorAll<HTMLButtonElement>(".pn-load-item") ?? []),
    ].filter((x): x is HTMLInputElement | HTMLButtonElement => x !== null);
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    const next =
      event.key === "ArrowDown" ? Math.min(at + 1, items.length - 1) : Math.max(at - 1, 0);
    items[next]?.focus();
  };
  return (
    <div ref={ref} className="pn-load" role="dialog" aria-label="Load a project" onKeyDown={keys}>
      <input
        ref={input}
        className="pn-input"
        aria-label="Filter the projects"
        placeholder="Filter"
        value={filter}
        onChange={(e) => setFilter(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && shown[0]) onLoad(shown[0].id);
        }}
      />
      <div className="pn-load-list">
        {shown.length === 0 ? (
          <p className="pn-load-none">No project matches.</p>
        ) : (
          shown.map((p) => (
            <button type="button" key={p.id} className="pn-load-item" onClick={() => onLoad(p.id)}>
              <Icon name="project" className="pn-load-icon" />
              {p.name}
            </button>
          ))
        )}
      </div>
    </div>
  );
}
