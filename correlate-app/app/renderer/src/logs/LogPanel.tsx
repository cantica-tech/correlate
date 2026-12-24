/**
 * One log panel (REQ-000029-sJpO9KMY Requirement 2, br-LOGV-000001-sJpO9KMY),
 * in cttc's markup (`Panel`, `app.js:2360-2700`): the head (menu, name, row
 * count), the search bar, and `.panel-body` of 22 px `.log-row`s, only those
 * in view drawn (`logWindow`), their 200-row pages fetched on demand
 * (`PageCache`). Rows within the highlight window of the cursor are marked as
 * cttc's runs (`hl`, `hl-top`, `hl-bottom`).
 *
 * The cursor (REQ-000030-sJpO9KMY): when it moves, the panel scrolls its row
 * nearest the cursor to its middle and marks it (cttc's `jumpTo`); a click on
 * a row, or Enter on it, sets the cursor there and recentres the charts; a
 * search match sets it too. When only the view moves, the rows under the eye
 * stay put. The head drags onto another panel's, or a legend entry, to move it.
 *
 * A record of several lines (br-LOGV-000002-sJpO9KMY, REQ-000124-sJpO9KMY)
 * shows its first line and the mark "... ˇ"; the mark, a button of its own,
 * opens it in place ("^") and closes it again, without setting the cursor.
 * The Sump pages records for that (`layout.ts`); a Sump that pages lines
 * shows every line, as before. Escape codes are never shown raw
 * (br-LOGV-000003-sJpO9KMY): colours and styles are drawn, other codes
 * dropped (`ansi.ts`).
 */
import { type KeyboardEvent, useEffect, useMemo, useRef, useState } from "react";
import { DRAG_TYPE } from "../charts/arrange.js";
import { ContextMenu, type MenuEntry } from "../components/index.js";
import type { Viewport } from "../correlate/atoms.js";
import { visibleRange } from "../correlate/logWindow.js";
import { isHighlighted } from "../correlate/timeMapping.js";
import { Icon } from "../icons/Icon.js";
import type { SumpRequester } from "../shell/bridge.js";
import { useRemembered, useTabMemory } from "../shell/tabMemory.js";
import { ansiSpans, hasEscapes, stripEscapes } from "./ansi.js";
import { clock, findRow, levelOf, nearestRow, type Order, pageFetcher } from "./api.js";
import {
  lineAt,
  lineSlotCount,
  lineSlotOf,
  type Opened,
  recordAt,
  slotCount,
  slotOf,
  sortOpened,
} from "./layout.js";
import { type LogRow, PAGE, PageCache } from "./pages.js";

/** A row's height: cttc's `ROWH`. */
export const ROW_HEIGHT = 22;

/** A line's text, its escape codes drawn as styles and never shown (br-LOGV-000003-sJpO9KMY). */
export function AnsiText({ text }: { text: string }) {
  if (!hasEscapes(text)) return <>{text}</>;
  return (
    <>
      {ansiSpans(text).map((span, k) =>
        span.classes.length ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: a line's spans, in order, never moved.
          <span key={k} className={span.classes.join(" ")}>
            {span.text}
          </span>
        ) : (
          span.text
        ),
      )}
    </>
  );
}

/** The mark's label: what a click does (FEAT-000099-sJpO9KMY, the REQ's Accessibility). */
/** A panel's slots, and the record (or line) and its line in each, as last laid out. */
interface Layout {
  slots: number;
  slotOf(index: number, line?: number): number;
  at(slot: number): { index: number; line: number };
}

/** Paged by record: an open record takes a slot per further line (REQ-000124-sJpO9KMY). */
function recordLayout(records: number, opened: readonly Opened[]): Layout {
  return {
    slots: slotCount(records, opened),
    slotOf: (index, line = 0) => slotOf(index, opened, line),
    at: (slot) => recordAt(slot, opened),
  };
}

/** Paged by line under Open All Records: a record closed by hand hides its further lines (FR-000385-sJpO9KMY). */
function lineLayout(lines: number, hidden: readonly Opened[]): Layout {
  return {
    slots: lineSlotCount(lines, hidden),
    slotOf: (index) => lineSlotOf(index, hidden),
    at: (slot) => ({ index: lineAt(slot, hidden), line: 0 }),
  };
}

export function markLabel(open: boolean, lines: number): string {
  if (open) return "Hide lines";
  const more = lines - 1;
  return `Show ${more} more line${more === 1 ? "" : "s"}`;
}

/** A panel's props. */
export interface LogPanelProps {
  request: SumpRequester;
  /** The Sump's source: `stream/container`. */
  source: string;
  /** The container's name, the panel's title. */
  name: string;
  /** The charts' time range; a new one reads the rows again. */
  view: Viewport;
  order: Order;
  onOrder: (order: Order) => void;
  /** The window's cursor, or null. */
  cursorT?: number | null;
  /** How far from the cursor a row is highlighted, in ms: cttc's 5 s. */
  windowMs?: number;
  /** Live tracking put the cursor there: its rows are marked as cttc's `hl-live`. */
  cursorLive?: boolean;
  /** A search match sets the cursor. */
  onCursor?: (t: number) => void;
  /** A row's click sets the cursor and recentres the charts. */
  onRowClick?: (t: number) => void;
  /** Another container dropped on this panel's head moves there. */
  onReorder?: (dragged: string) => void;
  /** Export .log: the main process asks for the file first. */
  onExport: () => void;
  /** cttc's ✕: hide the container, as its legend entry does. */
  onHide?: () => void;
}

/** A log panel. */
export function LogPanel({
  request,
  source,
  name,
  view,
  order,
  onOrder,
  cursorT = null,
  windowMs = 5_000,
  cursorLive = false,
  onExport,
  onHide,
  onCursor,
  onRowClick,
  onReorder,
}: LogPanelProps) {
  const [, setTick] = useState(0);
  const [scrollTop, setScrollTop] = useState(0);
  const [height, setHeight] = useState(0);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  // The search and the scroll, kept for the tab while it is in the background (REQ-000078-sJpO9KMY).
  const [searching, setSearching] = useTabMemory(`log:${name}:searching`, false);
  const [query, setQuery] = useTabMemory(`log:${name}:query`, "");
  const scrollKept = useRemembered<number>(`log:${name}:scroll`);
  const restoreTop = useRef(scrollKept.get() ?? 0);
  const [status, setStatus] = useState("");
  /** The records opened (br-LOGV-000002-sJpO9KMY), by id: open while the panel is. */
  const [openIds, setOpenIds] = useState<ReadonlySet<string>>(() => new Set());
  /**
   * Open All Records (FR-000385-sJpO9KMY): every record open, those read or
   * arriving later too, the Sump paging lines; `closedIds`, the records
   * closed by hand meanwhile. Close All Records ends it.
   */
  const [allOpen, setAllOpen] = useState(false);
  const [closedIds, setClosedIds] = useState<ReadonlySet<string>>(() => new Set());
  const by = allOpen ? "line" : "record";
  /** The slots as last laid out, for the cursor's and search's scrolling. */
  const layoutRef = useRef<Layout>(recordLayout(0, []));
  const [cursorIdx, setCursorIdxState] = useState<number | null>(null);
  const cursorIdxRef = useRef<number | null>(null);
  const setCursorIdx = (index: number | null) => {
    cursorIdxRef.current = index;
    setCursorIdxState(index);
  };
  /** The cursor this panel set itself (a row's click, a match): its row is already marked. */
  const own = useRef<number | null>(null);
  /** The cursor and view last followed. */
  const followed = useRef<{ t: number | null; view: Viewport | null }>({ t: null, view: null });
  const bodyRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const cache = useMemo(
    () =>
      new PageCache(async () => ({ rows: [], total: 0 }), {
        onChange: () => setTick((t) => t + 1),
      }),
    [],
  );
  useEffect(() => () => cache.dispose(), [cache]);

  // Another source or order: everything again, from the top.
  // Open All or Close All pages otherwise (by line, by record): again too.
  const shown = useRef({ source: "", order: "", by: "" });
  useEffect(() => {
    const fetch = pageFetcher(request, source, view, order, by);
    const was = shown.current;
    if (was.source !== source || was.order !== order || was.by !== by) {
      if (was.source !== source) {
        setOpenIds(new Set());
        setClosedIds(new Set());
        setAllOpen(false);
      }
      shown.current = { source, order, by };
      cache.clear(fetch);
      cursorIdxRef.current = null;
      setCursorIdxState(null);
      if (bodyRef.current) bodyRef.current.scrollTop = 0;
      setScrollTop(0);
    } else {
      cache.reset(fetch);
    }
    setTick((t) => t + 1);
  }, [cache, request, source, order, view, by]);

  useEffect(() => {
    const el = bodyRef.current;
    if (!el) return;
    setHeight(el.clientHeight);
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => setHeight(el.clientHeight));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Before the first page comes, page 0 is wanted so the total is known.
  const total = cache.total ?? 0;
  // The head counts records: a traceback is one entry, however many lines.
  const recordCount = cache.records ?? 0;
  // By record, each record a slot and an open one a slot per further line;
  // under Open All, by line, each line a slot but those of a record closed by hand.
  const byLine = allOpen;
  const located = byLine
    ? cache.locate(closedIds)
    : cache.byRecord
      ? cache.locate(openIds)
      : new Map<string, { index: number; row: LogRow }>();
  const runs = sortOpened(
    [...located.values()].map(({ index, row }) => ({ index, extra: (row.lines ?? 1) - 1 })),
  );
  const layout = byLine ? lineLayout(total, runs) : recordLayout(total, runs);
  layoutRef.current = layout;
  const slots = layout.slots;
  const { i0, i1 } =
    cache.total === null
      ? { i0: 0, i1: 0 }
      : visibleRange(scrollTop, height || ROW_HEIGHT * 10, ROW_HEIGHT, slots);
  const r0 = layout.at(i0).index;
  const r1 = layout.at(Math.max(i0, i1)).index;
  useEffect(() => {
    cache.want(r0, Math.max(r0, r1));
  });
  // Back on its tab, the panel scrolled where it was, once its rows are counted.
  useEffect(() => {
    const body = bodyRef.current;
    const top = restoreTop.current;
    if (!body || top <= 0 || slots * ROW_HEIGHT <= top) return;
    restoreTop.current = 0;
    body.scrollTop = top;
    setScrollTop(top);
  }, [slots]);

  /** Mark row (record) `index` as the cursor's and scroll its line `line` to the middle. */
  function centre(index: number, line = 0, placed: Layout = layoutRef.current) {
    setCursorIdx(index);
    const body = bodyRef.current;
    if (!body) return;
    const slot = placed.slotOf(index, line);
    const top = Math.max(0, slot * ROW_HEIGHT - body.clientHeight / 2 + ROW_HEIGHT / 2);
    body.scrollTop = top;
    setScrollTop(top);
  }

  // Follow the cursor (cttc's jumpTo): a cursor set elsewhere is centred; a
  // new view (5 s on, a recentre) finds the cursor's row again and moves
  // the scroll by as many rows as it moved, so the rows in sight stay put.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `centre` and the refs change with every render.
  useEffect(() => {
    if (cursorT === null) {
      followed.current = { t: null, view };
      setCursorIdx(null);
      return;
    }
    const previous = followed.current;
    followed.current = { t: cursorT, view };
    const moved = previous.t !== cursorT;
    if (moved && own.current === cursorT && previous.view === view) return;
    let live = true;
    void nearestRow(request, source, view, order, cursorT, by).then((r) => {
      if (!live) return;
      if (!r.ok) {
        console.warn(`the row nearest the cursor in ${source}: ${r.message}`);
        return setStatus(r.message);
      }
      if (r.index === null) return setCursorIdx(null);
      const before = cursorIdxRef.current;
      const body = bodyRef.current;
      if ((moved && own.current !== cursorT) || before === null || !body) return centre(r.index);
      if (r.index === before) return;
      const placed = layoutRef.current;
      const shift = placed.slotOf(r.index) - placed.slotOf(before);
      const top = Math.max(0, body.scrollTop + shift * ROW_HEIGHT);
      setCursorIdx(r.index);
      body.scrollTop = top;
      setScrollTop(top);
    });
    return () => {
      live = false;
    };
  }, [cursorT, view, order, source, request, by]);

  /** A row's click: the cursor at its time, the charts recentred. */
  const pick = (index: number, ts: number) => {
    own.current = ts;
    setCursorIdx(index);
    onRowClick?.(ts);
  };

  /** Open or close record `id` (its mark): nothing is fetched, the cursor stays. */
  const toggle = (id: string) =>
    (allOpen ? setClosedIds : setOpenIds)((before) => {
      const next = new Set(before);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  /** The first line of row `i`'s record, as far back as it is loaded (lines from a Sump paging lines). */
  const leadOf = (i: number, row: LogRow): LogRow => {
    let lead = row;
    for (let k = i - 1; lead.cont && k >= 0; k--) {
      const before = cache.row(k);
      if (!before) break;
      lead = before;
    }
    return lead;
  };

  const needle = query.toLowerCase();
  const matches = (text: string) => stripEscapes(text).toLowerCase().includes(needle);
  const rows = [];
  let previousHl = false;
  for (let slot = i0; slot <= i1 && cache.total !== null; slot++) {
    const { index: i, line } = layout.at(slot);
    const row = cache.row(i);
    if (!row) {
      previousHl = false;
      continue;
    }
    const ts = Date.parse(row.ts);
    const texts = row.text.split("\n");
    // By line (Open All), a record's first line says how many lines it has.
    const markLines = byLine ? (row.cont ? 1 : (row.lines ?? 1)) : texts.length;
    const many = byLine
      ? markLines > 1 && row.id !== undefined
      : cache.byRecord && texts.length > 1;
    const open =
      many && row.id !== undefined && (byLine ? !closedIds.has(row.id) : located.has(row.id));
    const text = texts[line] ?? "";
    const cont = line > 0 || row.cont === true;
    const hl = isHighlighted(ts, cursorT, windowMs);
    const after = hl && slot < i1 ? layout.at(slot + 1) : undefined;
    const next = after ? cache.row(after.index) : undefined;
    const nextHl = next ? isHighlighted(Date.parse(next.ts), cursorT, windowMs) : false;
    // A record's further line is of its first line's level.
    const level = levelOf(stripEscapes(cache.byRecord ? (texts[0] ?? "") : leadOf(i, row).text));
    // A closed record is a hit when any of its lines is.
    const hit = needle && (many && !open ? texts.some(matches) : matches(text));
    const classes = [
      "log-row",
      hl ? (cursorLive ? "hl-live" : "hl") : "",
      hl && !previousHl ? "hl-top" : "",
      hl && !nextHl ? "hl-bottom" : "",
      i === cursorIdx && line === 0 ? "cursor-row" : "",
      level ? `lvl-${level}` : "",
      hit ? "search-hit" : "",
      many && line === 0 ? "has-more" : "",
    ].filter(Boolean);
    previousHl = hl;
    const id = row.id;
    rows.push(
      // biome-ignore lint/a11y/useSemanticElements: cttc's rows are divs placed absolutely; a list item to assistive technology.
      <div
        key={`${i}:${line}`}
        className={classes.join(" ")}
        role="listitem"
        // biome-ignore lint/a11y/noNoninteractiveTabindex: a row is clicked, or Enter pressed on it, to set the cursor.
        tabIndex={0}
        onClick={() => pick(i, ts)}
        onKeyDown={(e) => {
          if (e.key === "Enter") pick(i, ts);
        }}
        ref={(el) => {
          // cttc's rows are placed by script; the page's CSP forbids style attributes.
          if (el) el.style.top = `${slot * ROW_HEIGHT}px`;
        }}
        title={`${new Date(ts).toISOString()}\n${stripEscapes(row.text)}\n(click to set the cursor here)`}
      >
        <span className={cont ? "ts ts-cont" : "ts"}>{clock(ts)}</span>
        {many && line === 0 ? (
          // A long first line ends in its ellipsis before the mark: the mark is never cut off.
          <span className="log-text">
            <AnsiText text={text} />
          </span>
        ) : (
          <AnsiText text={text} />
        )}
        {many && line === 0 && id !== undefined ? (
          <button
            type="button"
            className="log-more"
            aria-expanded={open}
            aria-label={markLabel(open, markLines)}
            title={markLabel(open, markLines)}
            // The mark opens or closes; it neither sets the cursor nor selects on a chart.
            onClick={(e) => {
              e.stopPropagation();
              toggle(id);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") e.stopPropagation();
            }}
          >
            {open ? "^" : "... ˇ"}
          </button>
        ) : null}
      </div>,
    );
  }

  const find = async (forward: boolean) => {
    if (!query) {
      setStatus("");
      return;
    }
    const from = cursorIdx ?? (forward ? -1 : total);
    const r = await findRow(
      request,
      source,
      view,
      order,
      query,
      from,
      forward ? "next" : "previous",
      by,
    );
    inputRef.current?.focus();
    if (!r.ok) return setStatus(r.message);
    if (r.index === null) return setStatus("no matches");
    setStatus("");
    const index = r.index;
    const row =
      cache.row(index) ??
      (
        await pageFetcher(
          request,
          source,
          view,
          order,
          by,
        )(Math.floor(index / PAGE)).catch(() => null)
      )?.rows[index % PAGE];
    // A match on a closed record's hidden line opens it (FEAT-000099-sJpO9KMY decision 4).
    // Under Open All, a match on a line of a record closed by hand opens it again.
    let placed = layoutRef.current;
    if (byLine) {
      for (const [id, run] of located) {
        const extra = (run.row.lines ?? 1) - 1;
        if (index <= run.index || index > run.index + extra) continue;
        setClosedIds((before) => {
          const next = new Set(before);
          next.delete(id);
          return next;
        });
        placed = lineLayout(
          total,
          runs.filter((h) => h.index !== run.index),
        );
      }
    } else if (r.line > 0 && row?.id !== undefined && !openIds.has(row.id)) {
      const id = row.id;
      setOpenIds((before) => new Set(before).add(id));
      placed = recordLayout(total, sortOpened([...runs, { index, extra: (row.lines ?? 1) - 1 }]));
    }
    centre(index, r.line, placed);
    // The match sets the cursor, as cttc's jumpToIndex, for the charts and the other panels.
    if (row) {
      own.current = Date.parse(row.ts);
      onCursor?.(own.current);
    }
  };

  const onSearchKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      void find(!e.shiftKey);
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      void find(true);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      void find(false);
    } else if (e.key === "Escape") setSearching(false);
  };

  const entries: MenuEntry[] = [
    {
      label: "Search",
      icon: "search",
      onSelect: () => {
        setSearching((s) => !s);
        setTimeout(() => inputRef.current?.focus());
      },
    },
    {
      label: "Sort up",
      icon: "sort-up",
      active: order === "oldest",
      onSelect: () => onOrder("oldest"),
    },
    {
      label: "Sort down",
      icon: "sort-down",
      active: order === "newest",
      onSelect: () => onOrder("newest"),
    },
    // Every record open, also those read or arriving later, until Close All (FR-000385-sJpO9KMY).
    {
      label: "Open All Records",
      active: allOpen,
      onSelect: () => {
        setClosedIds(new Set());
        setAllOpen(true);
      },
    },
    {
      label: "Close All Records",
      onSelect: () => {
        setAllOpen(false);
        setOpenIds(new Set());
        setClosedIds(new Set());
      },
    },
    { label: "Export", icon: "export", onSelect: onExport },
  ];

  return (
    <section className="panel" aria-label={`Logs of ${name}`}>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: cttc's head drags to reorder; the legend's Alt+arrows do it from the keyboard. */}
      <div
        className="panel-head"
        draggable
        onDragStart={(e) => {
          e.dataTransfer.setData(DRAG_TYPE, name);
          e.dataTransfer.effectAllowed = "move";
        }}
        onDragOver={(e) => {
          if (!e.dataTransfer.types.includes(DRAG_TYPE)) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = "move";
        }}
        onDrop={(e) => {
          const dragged = e.dataTransfer.getData(DRAG_TYPE);
          if (!dragged || dragged === name) return;
          e.preventDefault();
          onReorder?.(dragged);
        }}
      >
        <div className="panel-head-top">
          <button
            type="button"
            className="icon-btn panel-menu-btn"
            title="Menu"
            aria-label="Menu"
            aria-haspopup="true"
            aria-expanded={menu !== null}
            onClick={(e) => setMenu({ x: e.clientX, y: e.clientY })}
          >
            <Icon name="menu" />
          </button>
          <div className="panel-head-center">
            <span className="name" title={source}>
              {name}
            </span>
          </div>
          <div className="panel-head-right">
            <button
              type="button"
              className="close"
              title="Hide this container's logs and charts; collection goes on"
              aria-label={`Hide ${name}`}
              onClick={onHide}
            >
              ✕
            </button>
          </div>
        </div>
        <div className="panel-head-controls">
          <span className="muted">{`${recordCount.toLocaleString()} entries`}</span>
        </div>
      </div>
      <div className="panel-search" hidden={!searching}>
        <input
          ref={inputRef}
          type="text"
          placeholder="search…"
          aria-label={`Search the logs of ${name}`}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={onSearchKey}
        />
        <button type="button" title="Previous match" onClick={() => void find(false)}>
          ▲
        </button>
        <button type="button" title="Next match" onClick={() => void find(true)}>
          ▼
        </button>
        <span className="muted search-status" role="status">
          {status}
        </span>
        <button type="button" title="Close search" onClick={() => setSearching(false)}>
          ✕
        </button>
      </div>
      {/* biome-ignore lint/a11y/useSemanticElements: cttc's scrolling body; a list to assistive technology. */}
      <div
        className="panel-body"
        ref={bodyRef}
        role="list"
        aria-label={`${name}: ${recordCount} entries`}
        onScroll={(e) => {
          setScrollTop(e.currentTarget.scrollTop);
          scrollKept.set(e.currentTarget.scrollTop);
        }}
      >
        <div
          className="panel-spacer"
          ref={(el) => {
            if (el) el.style.height = `${slots * ROW_HEIGHT}px`;
          }}
        />
        {rows}
      </div>
      {menu ? (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          entries={entries}
          label={`${name}'s log`}
          onClose={() => setMenu(null)}
        />
      ) : null}
    </section>
  );
}
