/**
 * The workspace for the renderer (Phase 2 of the correlate-sidebar roadmap,
 * REQ-000064 to REQ-000066-sJpO9KMY), in place of the `.correlator`
 * project's channels (`../projects/ipc.ts`, removed with FEAT-000071's
 * cutover):
 *
 * - `store:get`; `store:create`, `store:load`, `store:close`, `store:select`,
 *   `store:rename`, `store:remove`, `store:save`, `store:refresh`,
 *   `store:resolve`: each answers `{ ok, message?, view }`, and every window
 *   hears the new view on `store:changed`, so the detached sidebar and the
 *   main window agree.
 * - `store:open` (a file's ID from the tree): read and shown in the main
 *   window's analysis view, whichever window asked; the main window hears
 *   its open list on `store:shown`.
 * - `store:addPaths` (captures, downloads, files the OS handed the app) and
 *   `store:importCttc`: shown, and joining the selected project.
 * - `store:tracks`, `store:setTrack`: the shown file's tracks in the
 *   selected project.
 * - `store:adopt` (`.correlator` files the OS handed the app): migrated
 *   once each (br-PROJ-000003-sJpO9KMY), and their panels shown.
 * - Phase 3 (REQ-000069 to REQ-000072-sJpO9KMY): `store:revalidate` (ask a
 *   Sump, or every Sump of the panels, for its lists now),
 *   `store:removeNamed` (a disabled stream or event out of its project),
 *   `store:removeMissing` (a file gone from disk out of its project),
 *   `store:deleteSump` (uninstalled, then out of its project); and
 *   `store:remove` uninstalls the project's Sumps first (br-PROJ-000005).
 * - Hierarchical Sumps, phase 3 (FR-000338 to FR-000341-sJpO9KMY):
 *   `store:upgradeChild` (Upgrade… a sub-Sump through its parent),
 *   `store:detachChild` (Remove Sub-Sump…); `store:deleteSump` and
 *   `store:remove` take what becomes of each sub-Sump (`children`, sub-Sump
 *   ID → `uninstall`, `detach`, or `takeOut` for one that does not answer),
 *   `store:deleteSump` `takeOut` for an unreachable parent, whose sub-Sumps
 *   stay orphaned, and `store:remove` `takeOut`, the top Sumps that do not
 *   answer (FR-000344-sJpO9KMY).
 * - The tree's menus (REQ-000127-sJpO9KMY): `store:upgradeSump` (Upgrade… a
 *   Sump on its host over SSH), `store:relabelSump` (Edit…'s name kept in
 *   the project), `store:reveal` (Show in Finder / Explorer / Files).
 * - Phase 4, the metric file explorer (REQ-000073-sJpO9KMY): `store:newFolder`,
 *   `store:renameEntry`, `store:moveEntries` (a name taken there answers
 *   `conflicts` and moves nothing, unless `keepBoth`), `store:duplicate`,
 *   `store:trash`, each answering the view and the new `row`;
 *   `store:describe` and `store:folders` only read. A file from outside
 *   (`store:addPaths`, `store:importCttc`, now Import Metrics File…) is
 *   copied into the orphaned area and shown, its `row` answered to select it.
 * - Phase 5, the tabs (REQ-000077, REQ-000080-sJpO9KMY): `store:openTab` (a
 *   project or file row, a project's on a given Sump and stream),
 *   `store:activateTab`, `store:closeTab`; a file shown opens its tab. The
 *   tabs are in the view (`tabs`, `activeTab`), kept in the session at once.
 *
 * Every value from the renderer is checked; a refusal says why.
 */
import { existsSync, rmSync } from "node:fs";
import path from "node:path";
import { type ImportResult, importSummary } from "../analysis/cttcImport.js";
import { type OpenFiles, type OpenList, openFiles } from "../analysis/ipc.js";
import { kindOf } from "../opened.js";
import { isSealed, SEALED_EXTENSION, WrongKeyError } from "../sealed/box.js";
import type { SealedExport, Surveyed } from "../sealed/export.js";
import type { ExportedKey } from "../sealed/hostkeys.js";
import { type ImportedSumps, importSealed } from "../sealed/imported.js";
import { ProjectKeyError } from "../sealed/key.js";
import type { SumpSetup } from "../sealed/sources.js";
import type { IpcEventLike, IpcMainLike } from "../sump/ipc.js";
import type { Applied } from "../templates/sump.js";
import {
  type DescribeSump,
  type ExportPlan,
  type ImportAnswer,
  importArchive,
  planExport,
  writeArchive,
} from "./archive.js";
import type { Entry, FileOps } from "./files.js";
import { type MigrationReport, reportLines } from "./migrate.js";
import type { Monitor } from "./monitor.js";
import type { Tracks } from "./schema.js";
import {
  type ChildChoice,
  type DetachedSump,
  deleteProject,
  deleteSump,
  detachChild,
  leaveSump,
  type Step,
  type UninstallDeps,
  upgradeChild,
  upgradeSump,
} from "./uninstall.js";
import type { Conflict, Workspace, WorkspaceView } from "./workspace.js";

export const STORE_CHANNELS = {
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
  openTab: "store:openTab",
  adoptSump: "store:adoptSump",
  reconnectSump: "store:reconnectSump",
  hideSump: "store:hideSump",
  showSumps: "store:showSumps",
  activateTab: "store:activateTab",
  closeTab: "store:closeTab",
  exportProject: "store:exportProject",
  importProject: "store:importProject",
  exportSealed: "store:exportSealed",
  exportedKeys: "store:exportedKeys",
  revokeKey: "store:revokeKey",
} as const;
/** Every window hears the workspace's view after a change. */
export const STORE_CHANGED_EVENT = "store:changed";
/** The main window hears its open list after a file is shown from the tree. */
export const STORE_SHOWN_EVENT = "store:shown";

/** What every change answers. */
export interface StoreAnswer {
  ok: boolean;
  message?: string;
  view: WorkspaceView;
  /** `store:create`: the new project's ID. */
  created?: string;
  /** `store:select`: the Sump the window should be on. */
  sump?: string | null;
  /** `store:remove`: where the project's metrics were kept. */
  orphan?: string;
  /** `store:refresh`: projects changed on disk while they had unsaved changes. */
  conflicts?: Conflict[];
  /** `store:remove`: each step of the deletion, when one failed. */
  steps?: Step[];
  /** The explorer's changes: the row made, renamed or moved to (the first, for several). */
  row?: string;
  /** `store:moveEntries`: names already in the target folder; nothing was moved. */
  taken?: string[];
  /** `store:exportProject`: files the project lists that are gone; nothing was written. */
  missing?: string[];
  /** `store:importProject`: the archive's name is taken or refused; nothing was written. */
  needsName?: { file: string; name: string; suggested: string; reason: string };
  /** `store:importProject`: the file is encrypted; its key is asked for, `reason` when one did not open it. */
  needsKey?: { file: string; reason?: string };
  /** `store:exportSealed`: the Sumps whose host did not answer; nothing was done. */
  unreached?: { id: string; label: string; reason: string }[];
  /** `store:exportSealed`: the file's key, given this once, and what the file does not hold. */
  sealed?: { file: string; key: string; notes: string[] };
  /** The user cancelled a dialog; nothing changed. */
  cancelled?: boolean;
  /** `store:importProject`: the project made. */
  imported?: string;
  /** `store:detachChild`: the sub-Sump detached, for the Reconnect… dialog that opens next (FR-000339-sJpO9KMY). */
  reconnect?: DetachedSump;
}

/** What showing files answers. */
export interface ShowAnswer {
  ok: boolean;
  cancelled?: boolean;
  message?: string;
  refused: string[];
  warnings: string[];
  open: OpenList;
  /** `store:importCttc`: what was imported. */
  imported?: ImportResult;
  /** The tree row of the last file shown, to select it. */
  row?: string | null;
}

/** What the channels need from the rest of the app. */
export interface StoreIpcDeps {
  /** The main window's ID, where files are shown; null when it is closed. */
  mainWindow: () => number | null;
  /** Send to every window. */
  broadcast: (channel: string, value: unknown) => void;
  /** Send to the main window. */
  toMain: (channel: string, value: unknown) => void;
  size?: (file: string) => Promise<number>;
  read?: (file: string) => Promise<Buffer>;
  /** The open dialog for importing cttc's files. */
  askImport?: (event: IpcEventLike) => Promise<string[]>;
  importCttc?: (chosen: string[]) => ImportResult;
  /** Migrate `.correlator` files into the store (`migrate.ts`). */
  migrate?: (files: string[]) => MigrationReport;
  /** The discrepancy monitor, for Refresh and Check Again. */
  monitor?: Monitor;
  /**
   * Who answers (br-PROJ-000008-sJpO9KMY): Check Again asks the Sump's
   * `/health` again; Review the Change… keeps the identity it answered with.
   */
  identity?: {
    recheck: (sump: string) => Promise<void>;
    accept: (sump: string) => { ok: true } | { ok: false; message: string };
  };
  /** Stopping recordings and uninstalling Sumps, for the deletions. */
  uninstall?: UninstallDeps;
  /** The metric file explorer (REQ-000073-sJpO9KMY). */
  fileOps?: FileOps;
  /**
   * Reconnecting an imported Sump (REQ-000087-sJpO9KMY): a Sump this machine
   * already knows at an address, this machine's local Sump, and the
   * reconnect over SSH itself.
   */
  reconnect?: {
    known: (remote: { target: string; sshPort: number; sumpPort: number }) => string | null;
    local: () => string | null;
    remote: (
      remote: { target: string; sshPort: number; sumpPort: number },
      /** `id`: the catalog ID to use, a Sump the other app set up (REQ-000137-sJpO9KMY). */
      options: {
        keyPem?: string;
        name: string;
        id?: string;
        /** The host key it must show, and a private Sump's access key (FR-000457-sJpO9KMY). */
        hostKey?: string;
        accessKey?: string;
      },
    ) => Promise<{ ok: true; id: string } | { ok: false; step: string; message: string }>;
    label: (id: string) => string | undefined;
    keyFile: (file: string) => string;
  };
  /** Show a file or folder in the system's file manager (FR-000396-sJpO9KMY). */
  reveal?: (file: string) => void;
  /** Bring the main window forward: a tab opened from the detached sidebar (REQ-000077-sJpO9KMY). */
  focusMain?: () => void;
  /** A deleted project's folder moved to its orphan folder: its open views follow (FEAT-000082). */
  moved?: (from: string, to: string) => void;
  /** Project archives (REQ-000074-sJpO9KMY): the save and open dialogs, and Sump addresses. */
  askExportPath?: (event: IpcEventLike, suggested: string) => Promise<string | null>;
  askImportArchive?: (event: IpcEventLike) => Promise<string | null>;
  describeSump?: DescribeSump;
  /** Encrypted project files, and the keys they carry (REQ-000149-sJpO9KMY, ADR-000013). */
  sealed?: {
    survey: (sumps: ExportPlan["project"]["sumps"]) => Promise<Surveyed[]>;
    write: (
      plan: ExportPlan,
      surveyed: readonly Surveyed[],
      target: string,
    ) => Promise<SealedExport>;
    imported: ImportedSumps;
    apply: (
      sump: string,
      setup: SumpSetup,
      apiKeys: Readonly<Record<string, string>>,
    ) => Promise<Applied>;
    keys: (sump: string) => Promise<ExportedKey[]>;
    revoke: (sump: string, key: string) => Promise<void>;
  };
}

const text = (value: unknown, what: string): string => {
  if (typeof value !== "string" || value.length === 0 || value.length > 1000)
    throw new Error(`${what} is missing`);
  return value;
};
const field = (message: unknown, key: string): unknown =>
  message && typeof message === "object" ? (message as Record<string, unknown>)[key] : undefined;

/**
 * What becomes of each sub-Sump of a parent being deleted (FR-000340-sJpO9KMY):
 * sub-Sump ID → `uninstall` or `detach`; anything else is refused.
 */
export function childChoices(value: unknown): Record<string, ChildChoice> {
  if (value === undefined || value === null) return {};
  if (typeof value !== "object" || Array.isArray(value))
    throw new Error("What becomes of the sub-Sumps is not understood.");
  const out: Record<string, ChildChoice> = {};
  for (const [id, choice] of Object.entries(value as Record<string, unknown>)) {
    if (choice !== "uninstall" && choice !== "detach" && choice !== "takeOut")
      throw new Error(
        "A sub-Sump is either uninstalled, kept running on its own, or taken out of the project.",
      );
    out[text(id, "A sub-Sump")] = choice;
  }
  return out;
}

/**
 * The top Sumps Delete Project… takes out, as they do not answer
 * (FR-000344-sJpO9KMY): a list of Sump IDs, none when not given.
 */
export function sumpIds(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new Error("The Sumps to take out are not understood.");
  return value.map((id) => text(id, "A Sump"));
}

/** The log-sump servers' API keys given for an imported Sump, by address; anything else left out. */
function apiKeysOf(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object") return {};
  return Object.fromEntries(
    Object.entries(value).filter(
      (pair): pair is [string, string] => typeof pair[1] === "string" && pair[1].length <= 4096,
    ),
  );
}

/** Answer the channels. */
export function registerStoreIpc(
  ipcMain: IpcMainLike,
  workspace: Workspace,
  files: OpenFiles,
  deps: StoreIpcDeps,
): void {
  const changed = (extra: Partial<StoreAnswer> = {}): StoreAnswer => {
    // The keys of imported Sumps connected or taken out since are forgotten.
    deps.sealed?.imported.sweep(workspace.store);
    const view = workspace.view();
    deps.broadcast(STORE_CHANGED_EVENT, view);
    return { ok: true, ...extra, view };
  };
  /** Run a change; a refusal or failure answered with its reason, nothing else changed. */
  const change =
    (run: (message: unknown) => Partial<StoreAnswer> | undefined) =>
    (_event: IpcEventLike, message: unknown): StoreAnswer => {
      try {
        return changed(run(message) ?? {});
      } catch (error) {
        return { ok: false, message: (error as Error).message, view: workspace.view() };
      }
    };
  /** The same, for a change that waits (asking Sumps, uninstalling). */
  const changeLater =
    (run: (message: unknown) => Promise<Partial<StoreAnswer> | undefined>) =>
    async (_event: IpcEventLike, message: unknown): Promise<StoreAnswer> => {
      try {
        const extra = (await run(message)) ?? {};
        return { ...changed(extra), ...(extra.ok === false ? { ok: false } : {}) };
      } catch (error) {
        return { ok: false, message: (error as Error).message, view: workspace.view() };
      }
    };
  const mainId = () => deps.mainWindow() ?? -1;
  const mainEvent = (): IpcEventLike => ({ sender: { id: mainId() } });
  /**
   * Read and show `paths` in the main window; it hears its open list. Each
   * file shown gets its tab, the last one active (REQ-000077-sJpO9KMY);
   * `rows` names their tree rows when known (an external file's).
   */
  const show = async (paths: string[], rows?: string[], tabs = true): Promise<ShowAnswer> => {
    const window = mainId();
    const opened = await openFiles(mainEvent(), files, {
      ask: async () => paths,
      size: deps.size,
      read: deps.read,
    });
    let tabbed = false;
    paths.forEach((file, i) => {
      if (!tabs) return;
      const row = rows?.[i] ?? workspace.rowOfFile(file);
      if (!row || !files.has(window, file)) return;
      try {
        workspace.openTab(row);
        tabbed = true;
      } catch {
        // A file the tree does not hold keeps no tab.
      }
    });
    if (tabbed) deps.broadcast(STORE_CHANGED_EVENT, workspace.view());
    const open = files.list(window);
    if (opened.ok) deps.toMain(STORE_SHOWN_EVENT, open);
    return {
      ok: opened.ok,
      cancelled: !opened.ok && opened.cancelled ? true : undefined,
      refused: opened.refused ?? [],
      warnings: opened.ok ? opened.warnings : [],
      open,
    };
  };
  /**
   * Show `paths`, those from outside the store first copied into the
   * orphaned area (ADR-000003, REQ-000073-sJpO9KMY); the last one's row is
   * answered to select it, and the status bar suggests Move to Project….
   */
  /**
   * Show files, those from outside copied into the store: into `into` (a
   * resolved folder of the explorer, FR-000387-sJpO9KMY) or the orphaned area.
   */
  const addPaths = async (paths: string[], into?: Entry): Promise<ShowAnswer> => {
    const shown: string[] = [];
    const copies: string[] = [];
    const failed: string[] = [];
    for (const file of paths) {
      try {
        const at = workspace.importFile(file, into?.abs);
        if (at !== path.resolve(file)) copies.push(at);
        shown.push(at);
      } catch (error) {
        failed.push(`${path.basename(file)}: ${(error as Error).message}`);
      }
    }
    const answer = shown.length > 0 ? await show(shown) : { ...(await show([])), ok: false };
    // A copy that could not be read is not kept.
    const window = mainId();
    for (const copy of copies.filter((c) => !files.has(window, c))) rmSync(copy, { force: true });
    const copied = copies.filter((c) => files.has(window, c)).length;
    if (copies.length > 0) changed();
    const last = shown.filter((f) => files.has(window, f)).at(-1);
    const project = workspace.selectedProject();
    return {
      ...answer,
      refused: [...answer.refused, ...failed],
      row: last ? workspace.rowOfFile(last) : null,
      message:
        copied === 0
          ? answer.message
          : into && into.place.project !== null
            ? `Copied ${copied === 1 ? "it" : `${copied} files`} into ${workspace.store.get(into.place.project)?.name ?? "the project"}'s ${into.root ? "Metrics" : into.name}.`
            : into && !into.root
              ? `Copied ${copied === 1 ? "it" : `${copied} files`} into Kept Files / ${into.name}.`
              : `Copied ${copied === 1 ? "it" : `${copied} files`} into Kept Files; Move to Project… gives ${copied === 1 ? "it" : "them"} to ${project ? project.name : "a project"}.`,
    };
  };

  ipcMain.handle(STORE_CHANNELS.get, () => workspace.view());
  ipcMain.handle(
    STORE_CHANNELS.create,
    change((m) => ({ created: workspace.create(text(field(m, "name"), "A name")).id })),
  );
  ipcMain.handle(
    STORE_CHANNELS.load,
    change((m) => {
      workspace.load(text(field(m, "id"), "A project"));
    }),
  );
  ipcMain.handle(
    STORE_CHANNELS.close,
    change((m) => {
      workspace.close(text(field(m, "id"), "A project"));
    }),
  );
  ipcMain.handle(
    STORE_CHANNELS.select,
    change((m) => {
      const sump = field(m, "sump");
      return {
        sump: workspace.select(
          text(field(m, "id"), "A project"),
          sump === undefined ? undefined : text(sump, "A Sump"),
        ),
      };
    }),
  );
  ipcMain.handle(
    STORE_CHANNELS.rename,
    change((m) => {
      workspace.rename(text(field(m, "id"), "A project"), text(field(m, "name"), "A name"));
    }),
  );
  ipcMain.handle(
    STORE_CHANNELS.remove,
    changeLater(async (m) => {
      const id = text(field(m, "id"), "A project");
      const name = workspace.store.get(id)?.name ?? "the project";
      const from = workspace.store.metrics.projectDir(name);
      if (!deps.uninstall) {
        const orphan = workspace.remove(id);
        deps.moved?.(from, orphan);
        return { orphan };
      }
      const r = await deleteProject(workspace, id, deps.uninstall, {
        children: childChoices(field(m, "children")),
        takeOut: sumpIds(field(m, "takeOut")),
      });
      if (r.ok && r.orphan) deps.moved?.(from, r.orphan);
      if (r.ok) return { orphan: r.orphan };
      const failed = r.steps.find((s) => !s.ok);
      return {
        ok: false,
        steps: r.steps,
        message: `${name} was not deleted: ${failed?.message ?? "a step failed"}`,
      };
    }),
  );
  ipcMain.handle(
    STORE_CHANNELS.deleteSump,
    changeLater(async (m) => {
      if (!deps.uninstall) throw new Error("uninstalling is not available here");
      const r = await deleteSump(workspace, text(field(m, "sump"), "A Sump"), deps.uninstall, {
        children: childChoices(field(m, "children")),
        takeOut: field(m, "takeOut") === true,
        leaveRunning: field(m, "leaveRunning") === true,
        // Its deployer's Remove Log Sump… of a kept Sump (FR-000414-sJpO9KMY).
        removeKept: field(m, "removeKept") === true,
      });
      return { ok: r.ok, message: r.message, ...(r.steps ? { steps: r.steps } : {}) };
    }),
  );
  // Remove Log Sump… (FR-000369-sJpO9KMY): out of the project once the Sump removed this user.
  ipcMain.handle(
    STORE_CHANNELS.leaveSump,
    changeLater(async (m) => {
      if (!deps.uninstall) throw new Error("Leaving a Sump is not available here.");
      const r = await leaveSump(workspace, text(field(m, "sump"), "A Sump"), deps.uninstall);
      return { ok: r.ok, message: r.message };
    }),
  );
  // Who use a Sump, for its menu (FR-000370-sJpO9KMY); changes nothing.
  ipcMain.handle(STORE_CHANNELS.sumpUsers, async (_event, m) => {
    try {
      const id = text(field(m, "sump"), "A Sump");
      if (!deps.uninstall?.users) return { ok: false, message: "not available here" };
      return await deps.uninstall.users(id);
    } catch (error) {
      return { ok: false, message: (error as Error).message };
    }
  });
  // Keep on Host, its deployer's (FR-000414-sJpO9KMY): the Sump decides who may.
  ipcMain.handle(STORE_CHANNELS.keepSump, async (_event, m) => {
    try {
      const id = text(field(m, "sump"), "A Sump");
      if (!deps.uninstall?.keep) return { ok: false, message: "not available here" };
      const r = await deps.uninstall.keep(id, field(m, "kept") === true);
      deps.uninstall.changed();
      return r.ok ? { ok: true } : { ok: false, message: r.message };
    } catch (error) {
      return { ok: false, message: (error as Error).message };
    }
  });
  // Upgrade… a sub-Sump through its parent (FR-000338-sJpO9KMY).
  ipcMain.handle(
    STORE_CHANNELS.upgradeChild,
    changeLater(async (m) => {
      if (!deps.uninstall) throw new Error("Upgrading a sub-Sump is not available here.");
      const r = await upgradeChild(workspace, text(field(m, "sump"), "A sub-Sump"), deps.uninstall);
      return { ok: r.ok, message: r.message };
    }),
  );
  // Upgrade… a Sump of a project, on its host over SSH (FR-000391-sJpO9KMY).
  ipcMain.handle(
    STORE_CHANNELS.upgradeSump,
    changeLater(async (m) => {
      if (!deps.uninstall) throw new Error("Upgrading a Sump is not available here.");
      // An image file chosen in the confirmation (REQ-000130-sJpO9KMY), or the registry's.
      const file = field(m, "imageFile");
      const r = await upgradeSump(
        workspace,
        text(field(m, "sump"), "A Sump"),
        deps.uninstall,
        typeof file === "string" && file !== "" ? { imageFile: file } : {},
      );
      return { ok: r.ok, message: r.message };
    }),
  );
  // Remove Sub-Sump… (FR-000339-sJpO9KMY): then its parent's lists
  // read again, so its stream shows the parent collecting it.
  ipcMain.handle(
    STORE_CHANNELS.detachChild,
    changeLater(async (m) => {
      if (!deps.uninstall) throw new Error("Detaching a sub-Sump is not available here.");
      const id = text(field(m, "sump"), "A sub-Sump");
      const parent = workspace.store.ownerOfSump(id)?.sumps.find((s) => s.id === id)?.parent;
      const r = await detachChild(workspace, id, deps.uninstall);
      if (r.ok && parent) await deps.monitor?.pass([parent]);
      return { ok: r.ok, message: r.message, ...(r.reconnect ? { reconnect: r.reconnect } : {}) };
    }),
  );
  ipcMain.handle(
    STORE_CHANNELS.revalidate,
    changeLater(async (m) => {
      const sump = field(m, "sump");
      const id = sump === undefined ? undefined : text(sump, "A Sump");
      if (id !== undefined) await deps.identity?.recheck(id);
      await deps.monitor?.pass(id === undefined ? undefined : [id]);
      return undefined;
    }),
  );
  // Edit…'s name for a Sump or sub-Sump, in its project (FR-000392-sJpO9KMY).
  ipcMain.handle(
    STORE_CHANNELS.relabelSump,
    change((m) => {
      workspace.relabelSump(text(field(m, "sump"), "A Sump"), field(m, "label"));
      return undefined;
    }),
  );
  ipcMain.handle(
    STORE_CHANNELS.acceptSump,
    changeLater(async (m) => {
      const id = text(field(m, "sump"), "A Sump");
      if (!deps.identity) throw new Error("Sumps are not checked for who answers.");
      const r = deps.identity.accept(id);
      if (!r.ok) return { ok: false, message: r.message };
      await deps.monitor?.pass([id]);
      return undefined;
    }),
  );
  ipcMain.handle(
    STORE_CHANNELS.removeNamed,
    change((m) => {
      const kind = field(m, "kind");
      if (kind !== "stream" && kind !== "event") throw new Error("A stream or an event");
      workspace.removeNamed(text(field(m, "sump"), "A Sump"), kind, text(field(m, "id"), "An ID"));
    }),
  );
  ipcMain.handle(
    STORE_CHANNELS.removeMissing,
    change((m) => {
      workspace.removeMissing(text(field(m, "id"), "A file"));
    }),
  );
  ipcMain.handle(
    STORE_CHANNELS.save,
    change((m) => {
      const id = field(m, "id");
      workspace.save(id === undefined ? undefined : text(id, "A project"));
    }),
  );
  ipcMain.handle(
    STORE_CHANNELS.refresh,
    change(() => {
      const { problems, conflicts } = workspace.refresh();
      // Refresh also asks the Sumps again (REQ-000072-sJpO9KMY); they answer later.
      void deps.monitor?.pass();
      return {
        conflicts,
        message: problems.length > 0 ? problems.map((p) => p.text).join(" ") : undefined,
      };
    }),
  );
  ipcMain.handle(
    STORE_CHANNELS.resolve,
    change((m) => {
      const choice = field(m, "choice");
      if (choice !== "mine" && choice !== "disk") throw new Error("Keep mine or take the disk's");
      workspace.resolve(text(field(m, "id"), "A project"), choice);
    }),
  );
  ipcMain.handle(STORE_CHANNELS.open, async (event, message) => {
    if (event?.sender?.id !== mainId()) deps.focusMain?.();
    const id = typeof field(message, "id") === "string" ? (field(message, "id") as string) : "";
    const file = workspace.fileOf(id);
    if (!file) {
      return {
        ok: false,
        message: "That file is not in the tree any more; Refresh shows what is.",
        refused: [],
        warnings: [],
        open: files.list(mainId()),
      } satisfies ShowAnswer;
    }
    // The window showing its active tab's file changes no tab: a tab closed
    // meanwhile stays closed (REQ-000080-sJpO9KMY).
    return show([file], [id], field(message, "tab") !== false);
  });
  // The tabs (REQ-000077, REQ-000080-sJpO9KMY): opened from a tree row,
  // activated, closed; a closed file's tab lets its data go.
  const fromAside =
    <T>(handler: (event: IpcEventLike, message: unknown) => T) =>
    (event: IpcEventLike, message: unknown): T => {
      const answer = handler(event, message);
      if (event?.sender?.id !== mainId()) deps.focusMain?.();
      return answer;
    };
  ipcMain.handle(
    STORE_CHANNELS.openTab,
    fromAside(
      change((m) => {
        const sump = field(m, "sump");
        const stream = field(m, "stream");
        return {
          row: workspace.openTab(text(field(m, "row"), "A row"), {
            ...(typeof sump === "string" && sump ? { sump } : {}),
            ...(typeof stream === "string" && stream ? { stream } : {}),
          }),
        };
      }),
    ),
  );
  // An imported Sump reconnected (REQ-000087-sJpO9KMY), or an orphaned
  // sub-Sump (FR-000341-sJpO9KMY): linked to a Sump this machine knows, or
  // reached over SSH and let in; then its lists read again.
  ipcMain.handle(
    STORE_CHANNELS.reconnectSump,
    changeLater(async (m) => {
      const id = text(field(m, "sump"), "A Sump");
      const found = workspace.importedSump(id);
      if (!found) throw new Error("That Sump does not need reconnecting.");
      const r = deps.reconnect;
      if (!r) throw new Error("Reconnecting is not available here.");
      const { project, sump } = found;
      // Set up by the other app sharing the store (REQ-000137-sJpO9KMY): taken
      // on here under its own ID, the store left as it is, as the other app
      // still uses it.
      const here = sump.state === "active";
      let catalogId: string | null;
      // An orphaned sub-Sump is reached as an ordinary remote Sump (FR-000341-sJpO9KMY).
      if (sump.state === "orphaned" && !sump.remote)
        throw new Error(`Where ${sump.label} runs is not known here, so it cannot be reconnected.`);
      const target = field(m, "target");
      const sshPort = field(m, "sshPort");
      const sumpPort = field(m, "sumpPort");
      // An address the other app has not recorded is the dialog's (REQ-000139-sJpO9KMY).
      if (here && !sump.remote && target === undefined)
        throw new Error(
          `Where ${sump.label} runs is not in the projects yet: give its SSH target to reconnect it.`,
        );
      // What it came with in an encrypted project file; its key and the host
      // key pinned in it only when asked for (FR-000457-sJpO9KMY).
      const came = deps.sealed?.imported.get(sump.id) ?? {};
      const withItsKey = field(m, "imported") === true;
      const accessKey = field(m, "accessKey");
      if (withItsKey && came.private && !(typeof accessKey === "string" && accessKey.trim()))
        throw new Error(`${sump.label} is a private Sump: give its access key.`);
      const address = sump.remote ?? (here ? { target: "", sshPort: 22, sumpPort: 8765 } : null);
      if (!address) {
        catalogId = r.local();
        if (!catalogId)
          throw new Error(
            `${sump.label} was local on the machine it came from, and this machine has no local Sump: Add Log Sump… installs one.`,
          );
      } else {
        // The archive's user@host and SSH port, unless the dialog changed them.
        if (
          target !== undefined &&
          (typeof target !== "string" || !/^[^\s@]+@[^\s@]+$/.test(target))
        )
          throw new Error("The SSH target is user@host.");
        if (
          sshPort !== undefined &&
          (typeof sshPort !== "number" ||
            !Number.isInteger(sshPort) ||
            sshPort < 1 ||
            sshPort > 65535)
        )
          throw new Error("The SSH port is a whole number from 1 to 65535.");
        if (
          sumpPort !== undefined &&
          (typeof sumpPort !== "number" ||
            !Number.isInteger(sumpPort) ||
            sumpPort < 1 ||
            sumpPort > 65535)
        )
          throw new Error("The Sump's port is a whole number from 1 to 65535.");
        const remote = {
          ...address,
          ...(typeof target === "string" ? { target } : {}),
          ...(typeof sshPort === "number" ? { sshPort } : {}),
          // Only where the projects do not say it: a recorded Sump's port is known.
          ...(typeof sumpPort === "number" && !sump.remote ? { sumpPort } : {}),
        };
        catalogId = r.known(remote);
        if (here && catalogId && catalogId !== sump.id)
          throw new Error(
            `This app already has the Sump at ${remote.target} as another entry: remove that one from its project first, then Reconnect… ${sump.label}.`,
          );
        if (here) catalogId = null;
        if (!catalogId) {
          const keyFile = field(m, "keyFile");
          const keyPem = field(m, "keyPem");
          const answer = await r.remote(remote, {
            name: sump.label,
            ...(here ? { id: sump.id } : {}),
            ...(withItsKey && came.hostKey ? { hostKey: came.hostKey } : {}),
            ...(withItsKey && came.private ? { accessKey: String(accessKey).trim() } : {}),
            keyPem: withItsKey
              ? deps.sealed?.imported.key(sump.id)
              : typeof keyFile === "string" && keyFile
                ? r.keyFile(keyFile)
                : typeof keyPem === "string" && keyPem.trim()
                  ? keyPem
                  : undefined,
          });
          if (!answer.ok)
            return { ok: false, message: `Could not ${answer.step}: ${answer.message}` };
          catalogId = answer.id;
        }
      }
      const label = r.label(catalogId) ?? sump.label;
      if (here) {
        workspace.adoptedHere(project.id, sump.id);
        await deps.monitor?.pass([sump.id]);
        return { message: `${label} is reconnected in ${project.name}.` };
      }
      workspace.relinkSump(project.id, sump.id, catalogId, label);
      // An orphan reconnected is an ordinary Sump now: its old child entry
      // is retired, unless something still holds it (FR-000341-sJpO9KMY).
      if (
        sump.state === "orphaned" &&
        sump.id !== catalogId &&
        !workspace.store.ownerOfSump(sump.id)
      )
        deps.uninstall?.retireChild?.(sump.id);
      const done =
        came.setup && deps.sealed
          ? await deps.sealed.apply(catalogId, came.setup, apiKeysOf(field(m, "apiKeys")))
          : { applied: [], failed: [] };
      await deps.monitor?.pass([catalogId]);
      const not = done.failed.length > 0 ? ` Not set up: ${done.failed.join("; ")}.` : "";
      return { message: `${label} is reconnected in ${project.name}.${not}` };
    }),
  );
  // A Sump the other app set up, removed from this app only, and shown again
  // (REQ-000139-sJpO9KMY): this app's own file, so read-only projects too.
  ipcMain.handle(
    STORE_CHANNELS.hideSump,
    change((m) => {
      const label = workspace.hideSump(text(field(m, "sump"), "A Sump"));
      return {
        message: `${label} is removed from this app only; the other correlate app keeps it.`,
      };
    }),
  );
  ipcMain.handle(
    STORE_CHANNELS.showSumps,
    change((m) => {
      workspace.showSumps(text(field(m, "project"), "A project"));
      return undefined;
    }),
  );
  // The main window's Sump, in no project, joins the active tab's (REQ-000086-sJpO9KMY).
  ipcMain.handle(
    STORE_CHANNELS.adoptSump,
    change(() => ({ message: workspace.adoptWindowSump() })),
  );
  ipcMain.handle(
    STORE_CHANNELS.activateTab,
    fromAside(
      change((m) => {
        workspace.activateTab(text(field(m, "key"), "A tab"));
      }),
    ),
  );
  ipcMain.handle(
    STORE_CHANNELS.closeTab,
    change((m) => {
      const key = text(field(m, "key"), "A tab");
      const file = workspace.view().tabs.find((t) => t.key === key)?.path;
      workspace.closeTab(key);
      if (file) {
        files.remove(mainId(), file);
        deps.toMain(STORE_SHOWN_EVENT, files.list(mainId()));
      }
    }),
  );
  // Files the OS handed the app, captures, downloads: shown, and joining the selected project.
  ipcMain.handle(STORE_CHANNELS.addPaths, (_event, paths) =>
    addPaths(
      Array.isArray(paths)
        ? paths.filter((p): p is string => typeof p === "string" && kindOf(p) === "capture")
        : [],
    ),
  );
  // Import Metrics File… (REQ-000073-sJpO9KMY, br-ANLYS-000007 to
  // -000009-sJpO9KMY): cttc's files converted beside the originals as
  // before, the app's own taken as they are; then copied into the orphaned
  // area and shown.
  // `into`: the explorer row it was chosen on (a project's Metrics, a folder,
  // the orphaned area), which takes the copies (FR-000387-sJpO9KMY).
  ipcMain.handle(STORE_CHANNELS.importCttc, async (event, into): Promise<ShowAnswer> => {
    const open = () => files.list(mainId());
    const target = typeof into === "string" ? ops().resolve(into) : null;
    if (typeof into === "string" && !target?.folder)
      return {
        ok: false,
        message: "That folder is not in the tree any more; Refresh shows what is.",
        refused: [],
        warnings: [],
        open: open(),
      };
    if (!deps.askImport || !deps.importCttc)
      return {
        ok: false,
        message: "importing is not available here",
        refused: [],
        warnings: [],
        open: open(),
      };
    const chosen = await deps.askImport(event);
    if (chosen.length === 0)
      return { ok: false, cancelled: true, refused: [], warnings: [], open: open() };
    const isCttc = (f: string) => /\.cttc-(record|metric)$/i.test(f) || kindOf(f) === null;
    const own = chosen.filter((f) => !isCttc(f));
    const cttc = chosen.filter(isCttc);
    const dest = target ?? undefined;
    if (cttc.length === 0) return addPaths(own, dest);
    const result = deps.importCttc(cttc);
    const summary = importSummary(result);
    if (result.imported.length === 0 && own.length === 0)
      return {
        ok: false,
        message: summary,
        imported: result,
        refused: [],
        warnings: [],
        open: open(),
      };
    const added = await addPaths([...own, ...result.imported.map((i) => i.to)], dest);
    return {
      ...added,
      message: [summary, added.message].filter(Boolean).join(". "),
      imported: result,
    };
  });
  ipcMain.handle(
    STORE_CHANNELS.adopt,
    change((paths) => {
      const chosen = Array.isArray(paths)
        ? paths.filter((p): p is string => typeof p === "string" && kindOf(p) === "project")
        : [];
      if (!deps.migrate) throw new Error("migrating is not available here");
      const report = deps.migrate(chosen);
      for (const { project } of [...report.migrated, ...report.known])
        if (workspace.store.get(project)) workspace.load(project);
      const lines = reportLines(report);
      return lines.length > 0 ? { message: lines.join(" ") } : undefined;
    }),
  );
  // The metric file explorer (REQ-000073-sJpO9KMY).
  const ops = (): FileOps => {
    if (!deps.fileOps) throw new Error("the file explorer is not available here");
    return deps.fileOps;
  };
  ipcMain.handle(
    STORE_CHANNELS.newFolder,
    change((m) => ({
      row: ops().newFolder(text(field(m, "row"), "A folder"), String(field(m, "name") ?? "")),
    })),
  );
  ipcMain.handle(
    STORE_CHANNELS.renameEntry,
    change((m) => ({
      row: ops().rename(text(field(m, "row"), "A file or folder"), String(field(m, "name") ?? "")),
    })),
  );
  ipcMain.handle(
    STORE_CHANNELS.moveEntries,
    change((m) => {
      const rows = field(m, "rows");
      if (!Array.isArray(rows) || rows.length === 0 || rows.length > 1000)
        throw new Error("Files or folders to move are missing");
      const answer = ops().move(
        rows.map((r) => text(r, "A file or folder")),
        text(field(m, "target"), "A folder"),
        field(m, "keepBoth") === true,
      );
      return "conflicts" in answer
        ? { ok: false, taken: answer.conflicts }
        : { row: answer.done[0] };
    }),
  );
  ipcMain.handle(
    STORE_CHANNELS.duplicate,
    change((m) => ({ row: ops().duplicate(text(field(m, "row"), "A file or folder")) })),
  );
  ipcMain.handle(
    STORE_CHANNELS.trash,
    changeLater(async (m) => {
      await ops().trash(text(field(m, "row"), "A file or folder"));
      return undefined;
    }),
  );
  ipcMain.handle(STORE_CHANNELS.describe, (_event, m) => {
    try {
      return { ok: true, ...ops().describe(text(field(m, "row"), "A file or folder")) };
    } catch (error) {
      return { ok: false, message: (error as Error).message };
    }
  });
  ipcMain.handle(STORE_CHANNELS.folders, (_event, m) => {
    try {
      return { ok: true, folders: ops().folders(text(field(m, "row"), "A file or folder")) };
    } catch (error) {
      return { ok: false, message: (error as Error).message, folders: [] };
    }
  });
  // Show in Finder / Explorer / Files (FR-000396-sJpO9KMY): a metric file or
  // folder of the tree, or an external file; one gone from disk is said.
  ipcMain.handle(STORE_CHANNELS.reveal, (_event, m) => {
    try {
      const row = text(field(m, "row"), "A file or folder");
      if (!deps.reveal) throw new Error("Showing a file is not available here.");
      const file = ops().resolve(row)?.abs ?? workspace.rowPath(row);
      if (!file) throw new Error("That is not in the tree any more; Refresh shows what is.");
      if (!existsSync(file)) throw new Error(`${path.basename(file)} is not on disk any more.`);
      deps.reveal(file);
      return { ok: true };
    } catch (error) {
      return { ok: false, message: (error as Error).message };
    }
  });
  // Project archives (REQ-000074-sJpO9KMY).
  ipcMain.handle(
    STORE_CHANNELS.exportProject,
    async (event: IpcEventLike, m: unknown): Promise<StoreAnswer> => {
      try {
        const id = text(field(m, "id"), "A project");
        const plan = planExport(workspace.store, id);
        if (plan.missing.length > 0 && field(m, "goOn") !== true)
          return { ok: false, missing: plan.missing, view: workspace.view() };
        if (!deps.askExportPath) throw new Error("exporting is not available here");
        const target = await deps.askExportPath(event, `${plan.project.name}.zip`);
        if (!target) return { ok: false, cancelled: true, view: workspace.view() };
        writeArchive(plan, target, deps.describeSump ?? (() => undefined));
        const unsaved = workspace.store.isDirty(id) ? ", unsaved changes included" : "";
        const missing =
          plan.missing.length > 0 ? `; ${plan.missing.length} missing file(s) listed in it` : "";
        return {
          ok: true,
          message: `Exported ${plan.project.name} to ${path.basename(target)}${unsaved}${missing}.`,
          view: workspace.view(),
        };
      } catch (error) {
        return { ok: false, message: (error as Error).message, view: workspace.view() };
      }
    },
  );
  // An encrypted project file (FR-000454, FR-000455-sJpO9KMY): every Sump
  // and host asked first, the file's place next, and only then the keys made.
  ipcMain.handle(
    STORE_CHANNELS.exportSealed,
    async (event: IpcEventLike, m: unknown): Promise<StoreAnswer> => {
      try {
        const sealed = deps.sealed;
        if (!sealed || !deps.askExportPath) throw new Error("exporting is not available here");
        const whole = planExport(workspace.store, text(field(m, "id"), "A project"));
        const plan =
          field(m, "metrics") === true ? whole : { ...whole, files: [], metrics: [], missing: [] };
        const surveyed = await sealed.survey(plan.project.sumps);
        const accepted = new Set(sumpIds(field(m, "without")));
        const unreached = surveyed
          .filter((s) => s.unreached !== undefined)
          .map((s) => ({ id: s.sump.id, label: s.sump.label, reason: s.unreached as string }));
        if (
          unreached.some((s) => !accepted.has(s.id)) ||
          (plan.missing.length > 0 && field(m, "goOn") !== true)
        )
          return { ok: false, unreached, missing: plan.missing, view: workspace.view() };
        const target = await deps.askExportPath(event, `${plan.project.name}.${SEALED_EXTENSION}`);
        if (!target) return { ok: false, cancelled: true, view: workspace.view() };
        const { key, notes } = await sealed.write(plan, surveyed, target);
        if (workspace.store.isDirty(plan.project.id)) notes.push("Unsaved changes are included.");
        // The key is only in `sealed`, never in what the status bar keeps.
        return {
          ok: true,
          message: `Exported ${plan.project.name}, encrypted, to ${path.basename(target)}.`,
          sealed: { file: path.basename(target), key, notes },
          view: workspace.view(),
        };
      } catch (error) {
        return { ok: false, message: (error as Error).message, view: workspace.view() };
      }
    },
  );
  // The keys exports made on a Sump's host (FR-000458-sJpO9KMY): listed, and revoked.
  ipcMain.handle(STORE_CHANNELS.exportedKeys, async (_event, m) => {
    try {
      if (!deps.sealed) throw new Error("Exported keys are not available here.");
      return { ok: true, keys: await deps.sealed.keys(text(field(m, "sump"), "A Sump")) };
    } catch (error) {
      return { ok: false, message: (error as Error).message };
    }
  });
  ipcMain.handle(STORE_CHANNELS.revokeKey, async (_event, m) => {
    try {
      if (!deps.sealed) throw new Error("Exported keys are not available here.");
      await deps.sealed.revoke(text(field(m, "sump"), "A Sump"), text(field(m, "key"), "A key"));
      return { ok: true };
    } catch (error) {
      return { ok: false, message: (error as Error).message };
    }
  });
  ipcMain.handle(
    STORE_CHANNELS.importProject,
    async (event: IpcEventLike, m: unknown): Promise<StoreAnswer> => {
      try {
        const given = field(m, "file");
        let file = typeof given === "string" && given ? given : null;
        if (!file) {
          if (!deps.askImportArchive) throw new Error("importing is not available here");
          file = await deps.askImportArchive(event);
          if (!file) return { ok: false, cancelled: true, view: workspace.view() };
        }
        const asName = field(m, "name");
        const name = typeof asName === "string" ? asName : undefined;
        let answer: ImportAnswer;
        if (isSealed(file)) {
          // An encrypted project file (FR-000456-sJpO9KMY): its key first.
          if (!deps.sealed) throw new Error("Encrypted project files are not read here.");
          const key = field(m, "key");
          const asked = { ok: false as const, view: workspace.view() };
          if (typeof key !== "string" || !key.trim()) return { ...asked, needsKey: { file } };
          try {
            answer = await importSealed(workspace.store, deps.sealed.imported, file, key, name);
          } catch (error) {
            if (error instanceof ProjectKeyError)
              return { ...asked, needsKey: { file, reason: error.message } };
            if (error instanceof WrongKeyError)
              return { ...asked, needsKey: { file, reason: "That key does not open this file." } };
            throw error;
          }
        } else answer = importArchive(workspace.store, file, name);
        if (!answer.ok)
          return {
            ok: false,
            needsName: {
              file,
              name: answer.name,
              suggested: answer.suggested,
              reason: answer.reason,
            },
            view: workspace.view(),
          };
        workspace.load(answer.project.id);
        const sumps = answer.project.sumps.length;
        const lines = [
          `Imported ${answer.project.name}.`,
          sumps > 0
            ? `Its ${sumps === 1 ? "Sump needs" : `${sumps} Sumps need`} reconnecting on this machine.`
            : "",
          answer.missing.length > 0
            ? `${answer.missing.length} file(s) were missing when it was exported.`
            : "",
        ];
        return changed({ imported: answer.project.id, message: lines.filter(Boolean).join(" ") });
      } catch (error) {
        return { ok: false, message: (error as Error).message, view: workspace.view() };
      }
    },
  );
  ipcMain.handle(STORE_CHANNELS.tracks, () => shownTracks(workspace, files, mainId()));
  ipcMain.handle(
    STORE_CHANNELS.setTrack,
    change((m) => {
      const shown = files.get(mainId());
      if (!shown) throw new Error("No file is shown.");
      if (!workspace.hasFile(shown.path))
        throw new Error("The shown file is not in the selected project: its tracks are not kept.");
      const delaySecs = field(m, "delaySecs");
      const hidden = field(m, "hidden");
      if (delaySecs !== undefined && (typeof delaySecs !== "number" || !Number.isFinite(delaySecs)))
        throw new Error("A delay is a number of seconds");
      if (hidden !== undefined && typeof hidden !== "boolean")
        throw new Error("Hidden is yes or no");
      workspace.setTrack(shown.path, text(field(m, "container"), "A track"), {
        delaySecs: delaySecs as number | undefined,
        hidden: hidden as boolean | undefined,
      });
    }),
  );
}

/** The shown file's tracks in the selected project: its path, and its tracks. */
export function shownTracks(
  workspace: Workspace,
  files: OpenFiles,
  window: number,
): { file: string | null; kept: boolean; tracks: Tracks } {
  const shown = files.get(window);
  if (!shown) return { file: null, kept: false, tracks: {} };
  return {
    file: shown.path,
    kept: workspace.hasFile(shown.path),
    tracks: workspace.tracksOf(shown.path),
  };
}
