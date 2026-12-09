/**
 * The sidebar's projects (Phase 2 of the correlate-sidebar roadmap,
 * REQ-000064 to REQ-000067-sJpO9KMY; design sections 1 to 4, 7 and 8): the
 * toolbar (New, Load, Import, Export, Refresh, Preferences), one panel per
 * loaded project with its tree, then the orphaned-metrics panel; inline
 * naming, the project menu, the delete and conflict dialogs; on the rail,
 * the toolbar and one initial per panel.
 *
 * Everything it shows is the main process's (`store:changed`), so the main
 * window and the detached sidebar agree; every change goes through
 * `window.correlate.store`, and a refusal is said in the status bar with
 * what is unchanged.
 */
import { type KeyboardEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button, ContextMenu, Dialog, type MenuEntry } from "../../components/index.js";
import { Icon } from "../../icons/Icon.js";
import type {
  PanelView,
  ShellBridge,
  StoreAnswer,
  TreeNodeView,
  WorkspaceView,
} from "../bridge.js";
import { NameEditor } from "./NameEditor.js";
import { Tree, type TreeItem } from "./Tree.js";

/** The area's props. */
export interface ProjectsAreaProps {
  bridge: ShellBridge;
  /** The sidebar is a rail: the toolbar and the projects' initials only. */
  collapsed: boolean;
  /** Open the sidebar (a rail's initial was clicked). */
  onExpand: () => void;
  /** Tell the user, in the status bar's live region. */
  say: (text: string) => void;
  /** The selected project's Sump should be the window's. */
  onUseSump: (sump: string) => void;
  /** Show the live view (a project was opened). */
  onShowLive: () => void;
  onPreferences: () => void;
  /** New Log Sump…: the New Sump dialog, for the selected project. */
  onNewSump: () => void;
}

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
const ARCHIVES_LATER = "comes with project archives (not built yet)";

/** What is being named: a new project, or a project renamed. */
type Naming = { kind: "new" } | { kind: "rename"; id: string } | null;

/** The project a row is in (`p:<id>`, `p:<id>/…`, `s:<id>:…`, `f:<id>:…`, `m:<id>:…`, `x:<id>:…`). */
export function projectOfRow(row: string): string | null {
  const m = /^(?:p:([^/]+)|[sfmx]:([^:]+):)/.exec(row);
  return m ? (m[1] ?? m[2] ?? null) : null;
}

/** A tree's folders and files as rows. */
function nodeItems(
  nodes: readonly TreeNodeView[],
  folderRow: (path: string) => string,
): TreeItem[] {
  return nodes.map((n) =>
    n.kind === "folder"
      ? { id: folderRow(n.path), label: n.name, children: nodeItems(n.children, folderRow) }
      : {
          id: n.id,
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

/** A project's tree. */
function panelItems(panel: PanelView, editor: React.ReactNode | null): TreeItem[] {
  return [
    {
      id: `p:${panel.id}`,
      label: panel.name,
      mark: panel.dirty ? "•" : undefined,
      state: panel.dirty ? "unsaved" : undefined,
      editor: editor ?? undefined,
      children: [
        {
          id: `p:${panel.id}/sumps`,
          label: "Log Sumps",
          children: panel.sumps.map((s) => ({
            id: `s:${panel.id}:${s.id}`,
            label: s.label,
            mark: s.state === "needs-reconnect" ? "⚠" : undefined,
            state:
              s.state === "needs-reconnect"
                ? "needs reconnect"
                : s.state === "uninstalling"
                  ? "uninstalling"
                  : s.selected
                    ? "selected"
                    : undefined,
          })),
        },
        {
          id: `p:${panel.id}/metrics`,
          label: "Metrics",
          children: nodeItems(panel.metrics, (path) => `f:${panel.id}:${path}`),
        },
      ],
    },
  ];
}

/** Every expandable row of a panel, to open new panels fully. */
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
  onUseSump,
  onShowLive,
  onPreferences,
  onNewSump,
}: ProjectsAreaProps) {
  const store = bridge.store;
  const [view, setView] = useState<WorkspaceView | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const seen = useRef(new Set<string>());
  const [selectedRow, setSelectedRow] = useState<string | null>(null);
  const [naming, setNaming] = useState<Naming>(null);
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const [deleting, setDeleting] = useState<PanelView | null>(null);
  const [conflicts, setConflicts] = useState<{ id: string; name: string }[]>([]);
  const [loading, setLoading] = useState(false);
  const [focusRequest, setFocusRequest] = useState<{ id: string; seq: number } | null>(null);
  const toolbar = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLElement | null>(null);

  const focusRow = useCallback((id: string) => {
    setFocusRequest((r) => ({ id, seq: (r?.seq ?? 0) + 1 }));
  }, []);
  const focusTool = (tool: Tool) =>
    toolbar.current?.querySelector<HTMLButtonElement>(`[data-tool="${tool}"]`)?.focus();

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

  // New panels open fully, once; what the user folds stays folded.
  useEffect(() => {
    if (!view) return;
    const fresh: string[] = [];
    for (const panel of view.panels) {
      if (seen.current.has(panel.id)) continue;
      seen.current.add(panel.id);
      fresh.push(...expandableRows(panelItems(panel, null)).filter((r) => !r.startsWith("f:")));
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

  // The File menu's New Project and Load Project…, asked of the window showing the sidebar.
  const asks = useRef({ startNew, openLoad });
  asks.current = { startNew, openLoad };
  useEffect(
    () =>
      bridge.sidebar.onAsk?.((name) => {
        if (name === "new-project") asks.current.startNew();
        if (name === "load-project") asks.current.openLoad();
      }),
    [bridge],
  );

  /** Select a row: its project becomes the selected one, a Sump row its Sump. */
  const select = useCallback(
    async (row: string) => {
      setSelectedRow(row);
      const project = projectOfRow(row);
      if (!store || !project) return;
      const sumpMatch = /^s:[^:]+:(.+)$/.exec(row);
      const sump = sumpMatch?.[1];
      const before = view?.panels
        .find((p) => p.id === view.selected)
        ?.sumps.find((s) => s.selected);
      if (project === view?.selected && sump === undefined) return;
      const answer = take(await store.select(project, sump));
      if (answer?.ok && answer.sump && answer.sump !== before?.id) onUseSump(answer.sump);
    },
    [store, view, take, onUseSump],
  );

  const open = useCallback(
    async (row: string) => {
      if (!store) return;
      if (row.startsWith("p:") && !row.includes("/")) return onShowLive();
      if (row.startsWith("s:")) return onShowLive();
      if (/^[mxo]:/.test(row)) {
        const answer = await store.open(row);
        if (!answer.ok && answer.message) say(answer.message);
        for (const why of answer.refused) say(why);
        for (const warning of answer.warnings) say(warning);
      }
    },
    [store, say, onShowLive],
  );

  const commitNew = async (name: string): Promise<string | null> => {
    if (!store) return "The project store is not available.";
    const answer = take(await store.create(name));
    if (!answer?.ok) return answer?.message ?? "Not created.";
    setNaming(null);
    if (answer.created) {
      setSelectedRow(`p:${answer.created}`);
      focusRow(`p:${answer.created}`);
    }
    say(`Created the project ${name.trim().normalize("NFC")}.`);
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
    else setTimeout(() => focusTool("new"), 0);
  };

  const startRename = (id: string) => {
    if (!writable) return say(why);
    setNaming({ kind: "rename", id });
  };
  const askDelete = (id: string) => {
    if (!writable) return say(why);
    const panel = view?.panels.find((p) => p.id === id);
    if (panel) setDeleting(panel);
  };
  const save = async (id: string) => {
    if (!store) return;
    if (!writable) return say(why);
    const answer = take(await store.save(id));
    const name = view?.panels.find((p) => p.id === id)?.name ?? "the project";
    if (answer?.ok) say(`Saved ${name}.`);
    else if (answer?.message) say(`${name} was not saved, its changes are kept: ${answer.message}`);
  };
  const remove = async (panel: PanelView) => {
    if (!store) return;
    setDeleting(null);
    const panels = view?.panels ?? [];
    const at = panels.findIndex((p) => p.id === panel.id);
    const answer = take(await store.remove(panel.id));
    if (!answer?.ok) {
      focusRow(`p:${panel.id}`);
      return;
    }
    say(
      `Deleted ${panel.name}; its metrics are kept in ${answer.orphan ?? "the orphaned metrics"}.`,
    );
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
      const sump = answer.view.panels.find((p) => p.id === id)?.sumps.find((s) => s.selected);
      if (sump) onUseSump(sump.id);
    }
  };

  const tool = (id: Tool) => {
    if (id === "new") startNew();
    if (id === "load") openLoad();
    if (id === "refresh") void refresh();
    if (id === "preferences") onPreferences();
  };
  const toolDisabled = (id: Tool): string | null => {
    if (id === "import" || id === "export") return ARCHIVES_LATER;
    if (id === "new" && !writable) return why;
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
        label: "Rename",
        acc: "F2",
        disabled: !writable,
        title: cannot ?? "Rename the project and its metrics folder",
        onSelect: () => startRename(id),
      },
      {
        label: "Delete Project…",
        acc: "Delete",
        danger: true,
        disabled: !writable,
        title: cannot ?? "Delete the project; its metrics are kept in Orphaned metrics",
        onSelect: () => askDelete(id),
      },
      "separator",
      {
        label: "New Log Sump…",
        disabled: !writable,
        title: cannot ?? "Install a Sump on a host over SSH; it joins this project",
        onSelect: () => {
          void select(`p:${id}`).then(onNewSump);
        },
      },
      "separator",
      {
        label: "Import Metrics File…",
        disabled: true,
        title: "Not available yet: comes with metric files' import",
        onSelect: () => {},
      },
      "separator",
      {
        label: "Close Panel",
        title: "Take the panel away; the project stays in the store, and Load brings it back",
        onSelect: () => void closePanel(id),
      },
    ];
  };

  const names = useMemo(() => {
    const m = new Map<string, string>();
    for (const p of view?.panels ?? []) m.set(p.id, p.name);
    return m;
  }, [view]);

  if (!store) return null;
  const toggle = (id: string, isOpen: boolean) =>
    setExpanded((e) => {
      const next = new Set(e);
      if (isOpen) next.add(id);
      else next.delete(id);
      return next;
    });
  const rootOf = (row: string) =>
    row.startsWith("p:") && !row.includes("/") ? row.slice(2) : null;
  const inert = naming !== null;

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
        const editing = naming?.kind === "rename" && naming.id === panel.id;
        const items = panelItems(
          panel,
          editing ? (
            <NameEditor
              initial={panel.name}
              label={`New name for ${panel.name}`}
              onCommit={(name) => commitRename(panel.id, name)}
              onCancel={cancelNaming}
            />
          ) : null,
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
              onOpen={(row) => void open(row)}
              onRename={(row) => {
                const id = rootOf(row);
                if (id) startRename(id);
              }}
              onDelete={(row) => {
                const id = rootOf(row);
                if (id) askDelete(id);
              }}
              onMenu={(row, x, y) => {
                const id = rootOf(row);
                if (id) setMenu({ id, x, y });
              }}
              inert={inert && !editing}
              focusRequest={
                focusRequest && projectOfRow(focusRequest.id) === panel.id ? focusRequest : null
              }
            />
          </section>
        );
      })}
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
      <section className="pn-panel pn-orphans" aria-label="Orphaned metrics">
        <Tree
          items={[
            {
              id: "orphans",
              label: "Orphaned metrics",
              children: nodeItems(view?.orphans ?? [], (path) => `of:${path}`),
            },
          ]}
          label="Orphaned metrics"
          expanded={expanded}
          onToggle={toggle}
          selected={selectedRow}
          onSelect={setSelectedRow}
          onOpen={(row) => void open(row)}
          inert={inert}
        />
      </section>
      {menu ? (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          label={`Project ${names.get(menu.id) ?? ""}`}
          onClose={() => setMenu(null)}
          entries={menuEntries(menu.id)}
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
      <Dialog
        id="dlg-delete-project"
        open={deleting !== null}
        onClose={() => {
          const was = deleting;
          setDeleting(null);
          if (was) focusRow(`p:${was.id}`);
        }}
        title={`Delete ${deleting?.name ?? "the project"}?`}
        actions={
          <>
            <Button
              autoFocus
              onClick={() => {
                const was = deleting;
                setDeleting(null);
                if (was) focusRow(`p:${was.id}`);
              }}
            >
              Cancel
            </Button>
            <Button kind="danger" onClick={() => deleting && void remove(deleting)}>
              Delete {deleting?.name}
            </Button>
          </>
        }
      >
        <ol className="dlg-intro pn-steps">
          {(deleting?.sumps ?? []).map((s) => (
            <li key={s.id}>
              {s.label} leaves the project; it stays installed on its host and in the Sump list.
            </li>
          ))}
          <li>
            Its metrics are kept, with its definition, in Orphaned metrics, in a folder named “
            {deleting?.name} (deleted …)”.
          </li>
          <li>The project leaves the project store.</li>
        </ol>
      </Dialog>
      <Dialog
        id="dlg-store-conflict"
        open={conflicts.length > 0}
        onClose={() => setConflicts([])}
        title={`${conflicts[0]?.name ?? "A project"} changed on disk`}
        actions={
          <>
            <Button autoFocus onClick={() => setConflicts((c) => c.slice(1))}>
              Cancel
            </Button>
            <Button kind="danger" onClick={() => void resolve("disk")}>
              Take the disk's
            </Button>
            <Button kind="primary" onClick={() => void resolve("mine")}>
              Keep mine
            </Button>
          </>
        }
      >
        <p className="dlg-intro">
          {conflicts[0]?.name} changed on disk while it has unsaved changes here. Keep mine saves
          your changes over the disk's; Take the disk's drops your unsaved changes. Cancel leaves
          both as they are.
        </p>
      </Dialog>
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
