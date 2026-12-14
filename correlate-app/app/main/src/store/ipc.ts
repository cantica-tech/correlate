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
 *
 * Every value from the renderer is checked; a refusal says why.
 */
import { type ImportResult, importSummary } from "../analysis/cttcImport.js";
import { type OpenFiles, type OpenList, openFiles } from "../analysis/ipc.js";
import { kindOf } from "../opened.js";
import type { IpcEventLike, IpcMainLike } from "../sump/ipc.js";
import { type MigrationReport, reportLines } from "./migrate.js";
import type { Monitor } from "./monitor.js";
import type { Tracks } from "./schema.js";
import { deleteProject, deleteSump, type Step, type UninstallDeps } from "./uninstall.js";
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
  removeNamed: "store:removeNamed",
  removeMissing: "store:removeMissing",
  deleteSump: "store:deleteSump",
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
  /** The discrepancy monitor, for Refresh and Revalidate. */
  monitor?: Monitor;
  /** Stopping recordings and uninstalling Sumps, for the deletions. */
  uninstall?: UninstallDeps;
}

const text = (value: unknown, what: string): string => {
  if (typeof value !== "string" || value.length === 0 || value.length > 1000)
    throw new Error(`${what} is missing`);
  return value;
};
const field = (message: unknown, key: string): unknown =>
  message && typeof message === "object" ? (message as Record<string, unknown>)[key] : undefined;

/** Answer the channels. */
export function registerStoreIpc(
  ipcMain: IpcMainLike,
  workspace: Workspace,
  files: OpenFiles,
  deps: StoreIpcDeps,
): void {
  const changed = (extra: Partial<StoreAnswer> = {}): StoreAnswer => {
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
  /** Read and show `paths` in the main window; it hears its open list. */
  const show = async (paths: string[]): Promise<ShowAnswer> => {
    const window = mainId();
    const opened = await openFiles(mainEvent(), files, {
      ask: async () => paths,
      size: deps.size,
      read: deps.read,
    });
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
  /** Show `paths`; those read join the selected project. */
  const addPaths = async (paths: string[]): Promise<ShowAnswer> => {
    const answer = await show(paths);
    const window = mainId();
    let joined = false;
    for (const file of paths)
      if (files.has(window, file) && !workspace.hasFile(file)) {
        workspace.addFile(file);
        joined = true;
      }
    if (joined) changed();
    return answer;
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
      if (!deps.uninstall) return { orphan: workspace.remove(id) };
      const name = workspace.store.get(id)?.name ?? "the project";
      const r = await deleteProject(workspace, id, deps.uninstall);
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
      const r = await deleteSump(workspace, text(field(m, "sump"), "A Sump"), deps.uninstall);
      return { ok: r.ok, message: r.message };
    }),
  );
  ipcMain.handle(
    STORE_CHANNELS.revalidate,
    changeLater(async (m) => {
      const sump = field(m, "sump");
      await deps.monitor?.pass(sump === undefined ? undefined : [text(sump, "A Sump")]);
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
  ipcMain.handle(STORE_CHANNELS.open, async (_event, message) => {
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
    return show([file]);
  });
  // Files the OS handed the app, captures, downloads: shown, and joining the selected project.
  ipcMain.handle(STORE_CHANNELS.addPaths, (_event, paths) =>
    addPaths(
      Array.isArray(paths)
        ? paths.filter((p): p is string => typeof p === "string" && kindOf(p) === "capture")
        : [],
    ),
  );
  // Importing cttc's files (br-ANLYS-000007 to -000009-sJpO9KMY): written
  // beside the originals, then shown and joining the selected project.
  ipcMain.handle(STORE_CHANNELS.importCttc, async (event): Promise<ShowAnswer> => {
    const open = () => files.list(mainId());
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
    const result = deps.importCttc(chosen);
    const summary = importSummary(result);
    if (result.imported.length === 0)
      return {
        ok: false,
        message: summary,
        imported: result,
        refused: [],
        warnings: [],
        open: open(),
      };
    const added = await addPaths(result.imported.map((i) => i.to));
    return { ...added, message: summary, imported: result };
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
