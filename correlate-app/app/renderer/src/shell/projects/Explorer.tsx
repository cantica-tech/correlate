/**
 * The metric file explorer in the tree (REQ-000073-sJpO9KMY; design
 * section 3; ADR-000003, ADR-000008): the menus of the Metrics node, its
 * folders and files, and of Orphaned metrics; New Folder… and Rename named
 * in place; Move to… and Move to Project… as a list to choose from (the
 * keyboard's way), drag and drop the pointer's; Keep both or Cancel when a
 * name is taken; Delete… confirmed, saying when a view shows the file, then
 * to the trash. The main process judges every name and does every change.
 */
import { type ReactNode, useState } from "react";
import { Button, Dialog, type MenuEntry } from "../../components/index.js";
import type { ShellBridge, StoreAnswer, WorkspaceView } from "../bridge.js";
import { NameEditor } from "./NameEditor.js";
import type { TreeItem } from "./Tree.js";

/** A name edited in place in the explorer. */
type EntryNaming = { kind: "new-folder"; parent: string } | { kind: "rename"; row: string } | null;

/** The rows of the explorer: a project's Metrics, its folders and files, and the orphaned area's. */
export function explorerRow(row: string): "root" | "folder" | "file" | null {
  if (/^p:[^/]+\/metrics$/.test(row) || row === "orphans") return "root";
  if (/^(f:[^:]+:|of:)./.test(row)) return "folder";
  if (/^(m:[^:]+:|o:)./.test(row)) return "file";
  return null;
}

/** Whether a row is in the orphaned area. */
const orphaned = (row: string) => row === "orphans" || /^o[f]?:/.test(row);

/** A row's last name. */
const nameOf = (row: string) => {
  const rest = row.replace(/^(f|m):[^:]+:|^o[f]?:/, "");
  return rest.slice(rest.lastIndexOf("/") + 1);
};

/** The tree that holds a row: its project's ID, or "orphans". */
export function treeOf(row: string): string | null {
  if (orphaned(row)) return "orphans";
  const m = /^(?:p:([^/]+)\/metrics|(?:f|m):([^:]+):)/.exec(row);
  return m ? (m[1] ?? m[2] ?? null) : null;
}

/** What the explorer needs from the projects area. */
export interface ExplorerOptions {
  store: ShellBridge["store"];
  view: WorkspaceView | null;
  writable: boolean;
  why: string;
  say: (text: string) => void;
  take: (answer: StoreAnswer | undefined) => StoreAnswer | undefined;
  focusRow: (row: string) => void;
  expand: (row: string) => void;
  open: (row: string) => void;
  /** Import Metrics File… (a copy into Orphaned metrics). */
  importFiles: () => void;
  /** A missing file's row is the projects area's (Remove from Project). */
  missing: (row: string) => boolean;
}

/** A move waiting for Keep both or Cancel. */
interface Taken {
  rows: string[];
  target: string;
  names: string[];
}

/** A Move to… or Move to Project… choice. */
interface Choosing {
  title: string;
  rows: string[];
  choices: { row: string; label: string }[];
}

/** The explorer: its naming, menus, drops and dialogs. */
export function useExplorer(o: ExplorerOptions) {
  const { store, writable, why, say, take, focusRow } = o;
  const [naming, setNaming] = useState<EntryNaming>(null);
  const [taken, setTaken] = useState<Taken | null>(null);
  const [choosing, setChoosing] = useState<Choosing | null>(null);
  const [choice, setChoice] = useState<string>("");
  const [deleting, setDeleting] = useState<{ row: string; name: string; open: boolean } | null>(
    null,
  );

  const can = (): boolean => {
    if (!writable) say(why);
    return writable && Boolean(store);
  };

  const startNewFolder = (parent: string) => {
    if (!can()) return;
    o.expand(parent);
    setNaming({ kind: "new-folder", parent });
  };
  const startRename = (row: string) => {
    if (!can() || explorerRow(row) === "root") return;
    setNaming({ kind: "rename", row });
  };
  const commit = async (name: string): Promise<string | null> => {
    if (!store || !naming) return "The project store is not available.";
    const answer =
      naming.kind === "new-folder"
        ? await store.newFolder?.(naming.parent, name)
        : await store.renameEntry?.(naming.row, name);
    take(answer);
    if (!answer?.ok) return answer?.message ?? "Not named.";
    setNaming(null);
    if (answer.row) focusRow(answer.row);
    return null;
  };
  const cancel = () => {
    const was = naming;
    setNaming(null);
    if (was) focusRow(was.kind === "new-folder" ? was.parent : was.row);
  };

  /** Move rows into a folder; a name taken there asks Keep both or Cancel. */
  const move = async (rows: string[], target: string, keepBoth = false) => {
    if (!can() || !store?.moveEntries) return;
    const answer = await store.moveEntries(rows, target, keepBoth);
    if (!answer.ok && answer.taken?.length) {
      setTaken({ rows, target, names: answer.taken });
      return;
    }
    take(answer);
    if (answer.ok && answer.row) {
      o.expand(target);
      focusRow(answer.row);
      say(`Moved ${rows.length === 1 ? nameOf(rows[0] ?? "") : `${rows.length} items`}.`);
    }
  };

  const askMoveTo = async (row: string) => {
    if (!can() || !store?.folders) return;
    const answer = await store.folders(row);
    if (!answer.ok) return say(answer.message ?? "No folder to move to.");
    const root = orphaned(row) ? "Orphaned metrics" : "Metrics";
    const choices = answer.folders.map((f) => ({
      row: f.row,
      label: f.path ? `${root} / ${f.path.split("/").join(" / ")}` : root,
    }));
    setChoice(choices[0]?.row ?? "");
    setChoosing({ title: `Move ${nameOf(row)} to…`, rows: [row], choices });
  };

  const askMoveToProject = (row: string) => {
    if (!can()) return;
    const loaded = new Set(o.view?.panels.map((p) => p.id) ?? []);
    const projects = [...(o.view?.projects ?? [])].sort(
      (a, b) => Number(loaded.has(b.id)) - Number(loaded.has(a.id)),
    );
    if (projects.length === 0)
      return say("There is no project to move it to; New Project makes one.");
    const choices = projects.map((p) => ({ row: `p:${p.id}/metrics`, label: p.name }));
    setChoice(choices[0]?.row ?? "");
    setChoosing({ title: `Move ${nameOf(row)} to a project`, rows: [row], choices });
  };

  const duplicate = async (row: string) => {
    if (!can() || !store?.duplicate) return;
    const answer = take(await store.duplicate(row));
    if (answer?.ok && answer.row) focusRow(answer.row);
  };

  const askDelete = async (row: string) => {
    if (!can() || !store?.describe || explorerRow(row) === "root") return;
    const d = await store.describe(row);
    if (!d.ok) return say(d.message ?? "That is not in the tree any more.");
    setDeleting({ row, name: d.name ?? nameOf(row), open: Boolean(d.open) });
  };
  const doDelete = async (row: string, name: string) => {
    if (!store?.trash) return;
    const answer = take(await store.trash(row));
    if (answer?.ok) say(`${name} is in the trash; the trash can give it back.`);
  };

  /** The menu of an explorer row, or null for another row. */
  const menuFor = (row: string): { label: string; entries: MenuEntry[] } | null => {
    const kind = explorerRow(row);
    if (!kind || o.missing(row)) return null;
    const off = !writable;
    const title = off ? why : undefined;
    const name = kind === "root" ? (orphaned(row) ? "Orphaned metrics" : "Metrics") : nameOf(row);
    const newFolder: MenuEntry = {
      label: "New Folder…",
      disabled: off,
      title,
      onSelect: () => startNewFolder(row),
    };
    const importFile: MenuEntry = {
      label: "Import Metrics File…",
      disabled: off,
      title: title ?? "Copy a file into Orphaned metrics and open it",
      onSelect: o.importFiles,
    };
    if (kind === "root") return { label: name, entries: [newFolder, "separator", importFile] };
    const rename: MenuEntry = {
      label: "Rename",
      acc: "F2",
      disabled: off,
      title,
      onSelect: () => startRename(row),
    };
    const moveTo: MenuEntry = {
      label: "Move to…",
      disabled: off,
      title,
      onSelect: () => void askMoveTo(row),
    };
    const moveToProject: MenuEntry = {
      label: "Move to Project…",
      disabled: off,
      title: title ?? "Give it to a project",
      onSelect: () => askMoveToProject(row),
    };
    const dup: MenuEntry = {
      label: "Duplicate",
      disabled: off,
      title,
      onSelect: () => void duplicate(row),
    };
    const del: MenuEntry = {
      label: "Delete…",
      acc: "Delete",
      danger: true,
      disabled: off,
      title: title ?? "Move it to the trash",
      onSelect: () => void askDelete(row),
    };
    const moves = orphaned(row) ? [moveToProject, moveTo] : [moveTo];
    if (kind === "folder")
      return {
        label: name,
        entries: [newFolder, importFile, "separator", rename, ...moves, dup, "separator", del],
      };
    return {
      label: name,
      entries: [
        { label: "Open", onSelect: () => o.open(row) },
        "separator",
        rename,
        ...moves,
        dup,
        "separator",
        del,
      ],
    };
  };

  /** The tree's items with the editor in place, and what can be dragged where. */
  const decorate = (items: readonly TreeItem[]): TreeItem[] =>
    items.map((item) => {
      const kind = explorerRow(item.id);
      let next: TreeItem = item;
      if (kind && !o.missing(item.id))
        next = { ...next, draggable: kind !== "root", dropTarget: kind !== "file" };
      if (naming?.kind === "rename" && naming.row === item.id)
        next = {
          ...next,
          editor: (
            <NameEditor
              initial={item.label}
              label={`New name for ${item.label}`}
              onCommit={commit}
              onCancel={cancel}
            />
          ),
        };
      const children = next.children ? decorate(next.children) : undefined;
      if (naming?.kind === "new-folder" && naming.parent === item.id)
        return {
          ...next,
          children: [
            {
              id: `new-folder:${item.id}`,
              label: "",
              editor: (
                <NameEditor
                  initial=""
                  label="New folder name"
                  onCommit={commit}
                  onCancel={cancel}
                />
              ),
            },
            ...(children ?? []),
          ],
        };
      return children ? { ...next, children } : next;
    });

  /** Whether the explorer edits a name in the tree `tree` (a project's ID, or "orphans"). */
  const editingIn = (tree: string): boolean =>
    naming !== null && treeOf(naming.kind === "new-folder" ? naming.parent : naming.row) === tree;

  const dialogs: ReactNode = (
    <>
      <Dialog
        id="dlg-keep-both"
        open={taken !== null}
        onClose={() => setTaken(null)}
        title={
          taken
            ? `${taken.names.length === 1 ? taken.names[0] : `${taken.names.length} names`} already ${taken.names.length === 1 ? "is" : "are"} there`
            : ""
        }
        actions={
          <>
            <Button autoFocus onClick={() => setTaken(null)}>
              Cancel
            </Button>
            <Button
              kind="primary"
              onClick={() => {
                const was = taken;
                setTaken(null);
                if (was) void move(was.rows, was.target, true);
              }}
            >
              Keep both
            </Button>
          </>
        }
      >
        <p className="dlg-intro">
          Keep both moves it in with a number added, such as “run (2)”. Nothing is replaced.
        </p>
      </Dialog>
      <Dialog
        id="dlg-move-to"
        open={choosing !== null}
        onClose={() => setChoosing(null)}
        title={choosing?.title ?? ""}
        actions={
          <>
            <Button onClick={() => setChoosing(null)}>Cancel</Button>
            <Button
              kind="primary"
              disabled={!choice}
              onClick={() => {
                const was = choosing;
                setChoosing(null);
                if (was && choice) void move(was.rows, choice);
              }}
            >
              Move
            </Button>
          </>
        }
      >
        <select
          className="pn-choices"
          aria-label={choosing?.title ?? "Where to"}
          size={Math.min(8, Math.max(3, choosing?.choices.length ?? 3))}
          value={choice}
          // biome-ignore lint/a11y/noAutofocus: the dialog's one choice gets the focus, as a list box.
          autoFocus
          onChange={(event) => setChoice(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || !choice || !choosing) return;
            event.preventDefault();
            const was = choosing;
            setChoosing(null);
            void move(was.rows, choice);
          }}
        >
          {(choosing?.choices ?? []).map((c) => (
            <option key={c.row} value={c.row}>
              {c.label}
            </option>
          ))}
        </select>
      </Dialog>
      <Dialog
        id="dlg-delete-entry"
        open={deleting !== null}
        onClose={() => {
          const was = deleting;
          setDeleting(null);
          if (was) focusRow(was.row);
        }}
        title={deleting ? `Delete ${deleting.name}?` : ""}
        actions={
          <>
            <Button
              autoFocus
              onClick={() => {
                const was = deleting;
                setDeleting(null);
                if (was) focusRow(was.row);
              }}
            >
              Cancel
            </Button>
            <Button
              kind="danger"
              onClick={() => {
                const was = deleting;
                setDeleting(null);
                if (was) void doDelete(was.row, was.name);
              }}
            >
              {`Delete ${deleting?.name ?? ""}`}
            </Button>
          </>
        }
      >
        <ol className="dlg-intro pn-steps">
          {deleting?.open ? <li>{`Its view closes: ${deleting.name} is open.`}</li> : null}
          <li>{`${deleting?.name ?? ""} goes to the system trash, where it can be restored.`}</li>
        </ol>
      </Dialog>
    </>
  );

  return {
    naming: naming !== null,
    editingIn,
    decorate,
    menuFor,
    onDrop: (source: string, target: string) => {
      if (explorerRow(source) && explorerRow(source) !== "root" && explorerRow(target) !== "file")
        void move([source], target);
    },
    rename: (row: string) => {
      if (explorerRow(row) && explorerRow(row) !== "root" && !o.missing(row)) startRename(row);
    },
    remove: (row: string) => {
      if (explorerRow(row) && explorerRow(row) !== "root" && !o.missing(row)) void askDelete(row);
    },
    dialogs,
  };
}
