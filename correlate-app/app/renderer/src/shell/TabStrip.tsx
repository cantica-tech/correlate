/**
 * The tabs above the view (correlate-sidebar Phase 5, REQ-000077-sJpO9KMY;
 * design section 5): one per opened project or metric file, in the order
 * opened, exactly one active. A WAI-ARIA `tablist`: Left and Right move and
 * activate, Home and End go to the ends, Delete closes the focused tab; each
 * × is a button named "Close <label>". A project tab shows • while its
 * project has unsaved changes and ⏺ while one of its Sumps records. The
 * strip scrolls sideways, keeping the active tab in view.
 */
import { type KeyboardEvent, useEffect, useRef } from "react";
import { Icon } from "../icons/Icon.js";
import type { TabView } from "./bridge.js";
import { fileIcon } from "./projects/nodeIcons.js";

/** The strip's props. */
export interface TabStripProps {
  tabs: readonly TabView[];
  active: string | null;
  /** Projects with unsaved changes. */
  dirty?: ReadonlySet<string>;
  /** The key of the tab whose project records, if any. */
  recording?: string | null;
  onActivate: (key: string) => void;
  onClose: (key: string) => void;
}

/** A tab's marks, for its text and its accessible name. */
function marks(tab: TabView, dirty: ReadonlySet<string>, recording: string | null) {
  const unsaved = tab.kind === "project" && tab.project !== null && dirty.has(tab.project);
  return { unsaved, recording: tab.key === recording };
}

/** The tab strip. */
export function TabStrip({
  tabs,
  active,
  dirty = new Set(),
  recording = null,
  onActivate,
  onClose,
}: TabStripProps) {
  const strip = useRef<HTMLDivElement>(null);
  const refs = useRef(new Map<string, HTMLDivElement>());

  // The active tab kept in view.
  useEffect(() => {
    if (!active) return;
    refs.current.get(active)?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [active]);

  const keys = (event: KeyboardEvent<HTMLDivElement>, key: string) => {
    const at = tabs.findIndex((t) => t.key === key);
    const go = (i: number) => {
      const next = tabs[(i + tabs.length) % tabs.length];
      if (!next) return;
      event.preventDefault();
      onActivate(next.key);
      refs.current.get(next.key)?.focus();
    };
    if (event.key === "ArrowRight") go(at + 1);
    else if (event.key === "ArrowLeft") go(at - 1);
    else if (event.key === "Home") go(0);
    else if (event.key === "End") go(tabs.length - 1);
    else if (event.key === "Delete") {
      event.preventDefault();
      onClose(key);
    }
  };

  if (tabs.length === 0) return null;
  return (
    <div
      className="tab-strip"
      role="tablist"
      aria-label="Open projects and metric files"
      ref={strip}
    >
      <span id="tab-strip-hint" hidden>
        Delete or Ctrl+W closes it.
      </span>
      {tabs.map((tab) => {
        const isActive = tab.key === active;
        const m = marks(tab, dirty, recording);
        const states = [m.unsaved ? "unsaved" : null, m.recording ? "recording" : null].filter(
          Boolean,
        );
        const name = `${tab.label}${states.length > 0 ? `, ${states.join(", ")}` : ""}`;
        // The × is for the pointer only: beside the tab, hidden from assistive
        // technology and out of the tab order; Delete and Ctrl+W close a tab
        // from the keyboard, as each tab's description says (FEAT-000083
        // decision 6 as revised 2026-12-15, REQ-000083-sJpO9KMY).
        return (
          <div
            key={tab.key}
            role="presentation"
            className="tab"
            data-key={tab.key}
            data-kind={tab.kind}
            data-active={isActive ? "true" : undefined}
            title={tab.title}
            onAuxClick={(event) => {
              // A middle click closes, as in a browser.
              if (event.button === 1) onClose(tab.key);
            }}
          >
            <div
              ref={(el) => {
                if (el) refs.current.set(tab.key, el);
                else refs.current.delete(tab.key);
              }}
              role="tab"
              id={`tab-${tab.key}`}
              className="tab-main"
              aria-selected={isActive}
              aria-label={tab.kind === "metric" ? `${name} (${tab.title})` : name}
              aria-describedby="tab-strip-hint"
              tabIndex={isActive ? 0 : -1}
              onClick={() => onActivate(tab.key)}
              onKeyDown={(event) => keys(event, tab.key)}
            >
              <Icon
                name={
                  tab.kind === "project"
                    ? "project"
                    : tab.kind === "sumplog"
                      ? "sump"
                      : fileIcon(tab.label)
                }
                className="tab-icon"
              />
              <span className="tab-label">{tab.label}</span>
              {m.unsaved ? (
                <span className="tab-mark" aria-hidden="true">
                  •
                </span>
              ) : null}
              {m.recording ? (
                <span className="tab-mark tab-rec" aria-hidden="true">
                  ⏺
                </span>
              ) : null}
            </div>
            <button
              type="button"
              className="tab-close"
              aria-hidden="true"
              title={`Close ${tab.label}`}
              tabIndex={-1}
              onClick={(event) => {
                event.stopPropagation();
                onClose(tab.key);
              }}
            >
              ×
            </button>
          </div>
        );
      })}
    </div>
  );
}

/** The view with no tab (design section 5): what to do. */
export function EmptyView() {
  return (
    <div className="tab-empty" id="tab-view" role="tabpanel" aria-label="No tab open">
      <p className="tab-empty-title">Open a project or a metric file</p>
      <p className="tab-empty-how">
        Press Enter or double-click a project or a metric file in the sidebar, or use Load Project….
      </p>
    </div>
  );
}
