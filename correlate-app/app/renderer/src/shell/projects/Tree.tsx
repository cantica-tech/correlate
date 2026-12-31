/**
 * A tree after the WAI-ARIA tree pattern (REQ-000067-sJpO9KMY; design
 * section 7): `tree`, `treeitem`, `group`, `aria-level`, `aria-expanded`,
 * `aria-selected`, one row tabbable at a time. Up and Down move between
 * visible rows; Right expands or goes to the first child, Left collapses or
 * goes to the parent; Home and End; Enter opens; F2 renames; Delete deletes;
 * Shift+F10 or the menu key opens the row's menu; a letter moves to the next
 * row starting with it. A row's state is part of its accessible name.
 * Rows marked `draggable` can be dropped on rows marked `dropTarget`, in this
 * tree or another (REQ-000073-sJpO9KMY); the keyboard's way is the caller's
 * Move to….
 *
 * It draws and reports; what each action does is its caller's.
 */
import {
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { Icon, type IconName } from "../../icons/Icon.js";

/** One row and its children. */
export interface TreeItem {
  /** Unique in the tree. */
  id: string;
  label: string;
  /** Said after the label, such as "unsaved" or "missing: the file is gone". */
  state?: string;
  /** A mark at the row's right end (⏺, ⚠, ⊘, •), its reason in `state`. */
  mark?: string;
  /** What the mark's tooltip says, when not all of `state` (REQ-000139-sJpO9KMY). */
  tip?: string;
  /** Children; a leaf has none. */
  children?: TreeItem[];
  /** The node's type, as an icon left of its label (decorative; FEAT-000091-sJpO9KMY). */
  icon?: IconName;
  /** Drawn in place of the label, such as the name editor. */
  editor?: ReactNode;
  /** Shown dimmed, as a row that cannot be opened. */
  dim?: boolean;
  /** Shown grey, not struck through: a state not known or not usable (a sub-Sump's, FR-000324-sJpO9KMY). */
  muted?: boolean;
  /** Said after the label, visibly, such as "via web1 (sub-Sump)" (FR-000324-sJpO9KMY). */
  detail?: string;
  /** It can be dragged onto a drop target (a metric file or folder). */
  draggable?: boolean;
  /** Rows can be dropped on it (a folder, a Metrics node, Retained metrics). */
  dropTarget?: boolean;
}

/** The drag's data type: a tree row's ID, from any tree of the window. */
export const ROW_MIME = "application/x-correlate-row";

/** The tree's props. */
export interface TreeProps {
  items: readonly TreeItem[];
  /** The tree's accessible name. */
  label: string;
  expanded: ReadonlySet<string>;
  onToggle: (id: string, open: boolean) => void;
  selected?: string | null;
  onSelect?: (id: string) => void;
  /** A row clicked with the pointer (after `onSelect`): a tab open for it is activated. */
  onClickRow?: (id: string) => void;
  onOpen?: (id: string) => void;
  onRename?: (id: string) => void;
  onDelete?: (id: string) => void;
  /** The row's menu, at a point in the window. */
  onMenu?: (id: string, x: number, y: number) => void;
  /** While a name is edited, the tree ignores input. */
  inert?: boolean;
  /** The row to give focus to, when it changes (after a deletion, a naming). */
  focusRequest?: { id: string; seq: number } | null;
  /** A row dropped on a drop target. */
  onDrop?: (source: string, target: string) => void;
}

interface Row {
  item: TreeItem;
  level: number;
  parent: string | null;
}

/** The visible rows, in order. */
function visibleRows(items: readonly TreeItem[], expanded: ReadonlySet<string>): Row[] {
  const rows: Row[] = [];
  const walk = (list: readonly TreeItem[], level: number, parent: string | null) => {
    for (const item of list) {
      rows.push({ item, level, parent });
      if (item.children && expanded.has(item.id)) walk(item.children, level + 1, item.id);
    }
  };
  walk(items, 1, null);
  return rows;
}

/**
 * A mark's tooltip (REQ-000139-sJpO9KMY): drawn at once under the mark, above
 * it when there is no room, and always inside the window, however narrow the
 * sidebar. The row's accessible name says the same, so it is for the eye only.
 */
function MarkTip({ text, at }: { text: string; at: DOMRect }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const { width, height } = el.getBoundingClientRect();
    const below = at.bottom + 4;
    el.style.left = `${Math.max(4, Math.min(at.right - width, window.innerWidth - width - 4))}px`;
    el.style.top = `${below + height > window.innerHeight ? Math.max(4, at.top - height - 4) : below}px`;
  }, [at]);
  return createPortal(
    <div ref={ref} className="pn-tip" role="tooltip">
      {text.charAt(0).toUpperCase() + text.slice(1)}
    </div>,
    document.body,
  );
}

/** A tree. */
export function Tree({
  items,
  label,
  expanded,
  onToggle,
  selected = null,
  onSelect,
  onClickRow,
  onOpen,
  onRename,
  onDelete,
  onMenu,
  inert = false,
  focusRequest = null,
  onDrop,
}: TreeProps) {
  const rows = useMemo(() => visibleRows(items, expanded), [items, expanded]);
  const [focusId, setFocusId] = useState<string | null>(null);
  const refs = useRef(new Map<string, HTMLDivElement>());
  /** The row whose mark the pointer is on, and where the mark is. */
  const [tip, setTip] = useState<{ id: string; at: DOMRect } | null>(null);
  const tipRow = tip ? rows.find((r) => r.item.id === tip.id)?.item : undefined;
  const tipText = tipRow?.mark ? (tipRow.tip ?? tipRow.state) : undefined;
  // Escape, a scroll or a press takes the tooltip away.
  useEffect(() => {
    if (!tip) return;
    const close = () => setTip(null);
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") close();
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("scroll", close, true);
    document.addEventListener("mousedown", close);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("scroll", close, true);
      document.removeEventListener("mousedown", close);
    };
  }, [tip]);
  // The tabbable row: the focused one if still shown, else the selected one, else the first.
  const tabbable =
    rows.find((r) => r.item.id === focusId)?.item.id ??
    rows.find((r) => r.item.id === selected)?.item.id ??
    rows[0]?.item.id ??
    null;

  const focus = useCallback((id: string) => {
    setFocusId(id);
    refs.current.get(id)?.focus();
  }, []);
  useEffect(() => {
    if (focusRequest) focus(focusRequest.id);
  }, [focusRequest, focus]);

  const menuAt = (id: string) => {
    const box = refs.current.get(id)?.getBoundingClientRect();
    onMenu?.(id, box ? box.left + 16 : 0, box ? box.bottom : 0);
  };

  const keys = (event: KeyboardEvent) => {
    if (inert) return;
    // Keys typed in an editor inside a row are the editor's.
    if ((event.target as HTMLElement).tagName === "INPUT") return;
    const at = rows.findIndex((r) => r.item.id === tabbable);
    const row = rows[at];
    if (!row) return;
    const { item } = row;
    const hasChildren = Boolean(item.children && item.children.length > 0);
    const open = expanded.has(item.id);
    let handled = true;
    switch (event.key) {
      case "ArrowDown": {
        const next = rows[at + 1];
        if (next) focus(next.item.id);
        break;
      }
      case "ArrowUp": {
        const prev = rows[at - 1];
        if (prev) focus(prev.item.id);
        break;
      }
      case "ArrowRight":
        if (hasChildren && !open) onToggle(item.id, true);
        else if (hasChildren && open) {
          const first = rows[at + 1];
          if (first) focus(first.item.id);
        }
        break;
      case "ArrowLeft":
        if (hasChildren && open) onToggle(item.id, false);
        else if (row.parent) focus(row.parent);
        break;
      case "Home": {
        const first = rows[0];
        if (first) focus(first.item.id);
        break;
      }
      case "End": {
        const last = rows[rows.length - 1];
        if (last) focus(last.item.id);
        break;
      }
      case "Enter":
        onSelect?.(item.id);
        onOpen?.(item.id);
        break;
      case " ":
        onSelect?.(item.id);
        break;
      case "F2":
        if (onRename) onRename(item.id);
        else handled = false;
        break;
      case "Delete":
        if (onDelete) onDelete(item.id);
        else handled = false;
        break;
      case "ContextMenu":
        menuAt(item.id);
        break;
      case "F10":
        if (event.shiftKey) menuAt(item.id);
        else handled = false;
        break;
      default:
        handled = false;
        // Type-ahead: the next row whose label starts with the letter.
        if (event.key.length === 1 && /\S/.test(event.key) && !event.ctrlKey && !event.metaKey) {
          const letter = event.key.toLocaleLowerCase();
          for (let i = 1; i <= rows.length; i++) {
            const candidate = rows[(at + i) % rows.length];
            if (candidate?.item.label.toLocaleLowerCase().startsWith(letter)) {
              focus(candidate.item.id);
              handled = true;
              break;
            }
          }
        }
    }
    if (handled) {
      event.preventDefault();
      event.stopPropagation();
    }
  };

  const draw = (list: readonly TreeItem[], level: number): ReactNode =>
    list.map((item) => {
      const hasChildren = item.children !== undefined;
      const open = expanded.has(item.id);
      const click = (event: MouseEvent) => {
        event.stopPropagation();
        if (inert) return;
        focus(item.id);
        onSelect?.(item.id);
        onClickRow?.(item.id);
      };
      return (
        <div
          key={item.id}
          ref={(el) => {
            if (el) refs.current.set(item.id, el);
            else refs.current.delete(item.id);
          }}
          role="treeitem"
          aria-level={level}
          aria-expanded={hasChildren ? open : undefined}
          aria-selected={item.id === selected}
          aria-label={`${item.detail ? `${item.label} ${item.detail}` : item.label}${item.state ? `, ${item.state}` : ""}`}
          tabIndex={item.id === tabbable && !inert ? 0 : -1}
          data-id={item.id}
          className="pn-item"
          onFocus={(event) => {
            if (event.target === event.currentTarget) setFocusId(item.id);
          }}
        >
          {/* biome-ignore lint/a11y/noStaticElementInteractions: the row's pointer side; its keys are the tree's. */}
          {/* biome-ignore lint/a11y/useKeyWithClickEvents: the tree handles every key. */}
          <div
            className="pn-row"
            data-selected={item.id === selected ? "true" : undefined}
            data-dim={item.dim ? "true" : undefined}
            data-muted={item.muted ? "true" : undefined}
            style={{ paddingInlineStart: `${4 + (level - 1) * 12}px` }}
            title={`${item.detail ? `${item.label} ${item.detail}` : item.label}${item.state ? `: ${item.state}` : ""}`}
            onClick={click}
            onDoubleClick={(event) => {
              event.stopPropagation();
              if (!inert) onOpen?.(item.id);
            }}
            onContextMenu={(event) => {
              event.preventDefault();
              event.stopPropagation();
              if (inert) return;
              focus(item.id);
              onSelect?.(item.id);
              onMenu?.(item.id, event.clientX, event.clientY);
            }}
            draggable={item.draggable && !inert ? true : undefined}
            onDragStart={(event) => {
              if (!item.draggable || inert) return;
              event.dataTransfer.setData(ROW_MIME, item.id);
              event.dataTransfer.effectAllowed = "move";
            }}
            onDragOver={(event) => {
              if (!item.dropTarget || inert || !event.dataTransfer.types.includes(ROW_MIME)) return;
              event.preventDefault();
              event.dataTransfer.dropEffect = "move";
              event.currentTarget.dataset.dropOver = "true";
            }}
            onDragLeave={(event) => {
              delete event.currentTarget.dataset.dropOver;
            }}
            onDrop={(event) => {
              delete event.currentTarget.dataset.dropOver;
              const source = event.dataTransfer.getData(ROW_MIME);
              if (!item.dropTarget || inert || !source || source === item.id) return;
              event.preventDefault();
              onDrop?.(source, item.id);
            }}
          >
            <span
              className="pn-twisty"
              aria-hidden={true}
              onClick={(event) => {
                event.stopPropagation();
                if (!inert && hasChildren) onToggle(item.id, !open);
              }}
            >
              {hasChildren ? (open ? "▾" : "▸") : ""}
            </span>
            {item.icon ? <Icon name={item.icon} className="pn-icon" /> : null}
            {item.editor ?? <span className="pn-label">{item.label}</span>}
            {item.detail && !item.editor ? (
              <span className="pn-detail" aria-hidden={true}>
                {item.detail}
              </span>
            ) : null}
            {item.mark ? (
              <span
                className="pn-mark"
                aria-hidden={true}
                // Empty: the row's own title does not show over the tooltip.
                title={(item.tip ?? item.state) ? "" : undefined}
                onMouseEnter={(event) =>
                  setTip({ id: item.id, at: event.currentTarget.getBoundingClientRect() })
                }
                onMouseLeave={() => setTip(null)}
              >
                {item.mark}
              </span>
            ) : null}
          </div>
          {hasChildren && open && item.children && item.children.length > 0 ? (
            // biome-ignore lint/a11y/useSemanticElements: the WAI-ARIA tree pattern's group, not a form's.
            <div role="group">{draw(item.children, level + 1)}</div>
          ) : null}
        </div>
      );
    });

  return (
    <div role="tree" aria-label={label} className="pn-tree" onKeyDown={keys}>
      {draw(items, 1)}
      {tip && tipText ? <MarkTip text={tipText} at={tip.at} /> : null}
    </div>
  );
}
