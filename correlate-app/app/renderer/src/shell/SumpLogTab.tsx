/**
 * "Show Sump Log"'s tab (FR-000381-sJpO9KMY, br-DIAG-000004-sJpO9KMY): an
 * installed Sump's own log, live: the lines kept since the app started, then
 * each new one as it comes, errors marked as the own log marks them. It
 * stays at the bottom while it is scrolled there; scrolled up, it stays put.
 */
import { useEffect, useRef, useState } from "react";
import { AnsiText } from "../logs/LogPanel.js";
import type { ShellBridge, SumpLogLine, SumpLogState } from "./bridge.js";

/** As many lines as the main process keeps for a Sump. */
const KEEP = 5_000;

/** The tab's props: the Sump and its label. */
export interface SumpLogTabProps {
  bridge: ShellBridge;
  sump: string;
  label: string;
}

/** What the state line says. */
export function sumpLogStateText(
  label: string,
  state: SumpLogState,
  detail: string | null,
): string {
  switch (state) {
    case "following":
      return `Following ${label}'s log.`;
    case "starting":
      return `Reaching ${label}…`;
    case "unreachable":
      return `${label}'s log is not followed now${detail ? ` (${detail})` : ""}; trying again.`;
    case "not-installed":
      return `${label} was not installed by you on its host: its log is not followed.`;
    default:
      return `${label}'s log is not followed.`;
  }
}

/** A line's time, as the log panels show it (local, to the second). */
function clock(at: string): string {
  const d = new Date(at);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleTimeString([], { hour12: false });
}

/** The tab. */
export function SumpLogTab({ bridge, sump, label }: SumpLogTabProps) {
  const [lines, setLines] = useState<SumpLogLine[]>([]);
  const [state, setState] = useState<{ state: SumpLogState; detail: string | null }>({
    state: "starting",
    detail: null,
  });
  const box = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);

  useEffect(() => {
    let live = true;
    const early: SumpLogLine[] = [];
    let loaded = false;
    const stop = bridge.sumpLog?.onChanged((change) => {
      if (change.id !== sump) return;
      if ("line" in change) {
        if (!loaded) early.push(change.line);
        else setLines((all) => [...all, change.line].slice(-KEEP));
      } else setState({ state: change.state, detail: change.detail });
    });
    void bridge.sumpLog?.get(sump).then((view) => {
      if (!live) return;
      loaded = true;
      // Lines told while the kept ones came: those not already among them.
      const last = view.lines[view.lines.length - 1]?.at ?? "";
      setLines([...view.lines, ...early.filter((l) => l.at > last)].slice(-KEEP));
      setState({ state: view.state, detail: view.detail });
    });
    return () => {
      live = false;
      stop?.();
    };
  }, [bridge, sump]);

  // Keep to the bottom while the reader is there.
  useEffect(() => {
    const el = box.current;
    if (el && atBottom.current) el.scrollTop = el.scrollHeight;
  });

  return (
    <div className="sump-log-tab" id="tab-view" role="tabpanel" aria-label={`Sump Log — ${label}`}>
      <p className="sump-log-state muted" id="sump-log-state">
        {sumpLogStateText(label, state.state, state.detail)}
      </p>
      <div
        className="sump-log-lines"
        id="sump-log-lines"
        ref={box}
        role="log"
        aria-live="off"
        aria-label={`${label}'s log`}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: the log scrolls by keyboard too.
        tabIndex={0}
        onScroll={(e) => {
          const el = e.currentTarget;
          atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 8;
        }}
      >
        {lines.length === 0 ? (
          <p className="muted">No line yet since the app started.</p>
        ) : (
          lines.map((l, i) => (
            <div
              // biome-ignore lint/suspicious/noArrayIndexKey: lines are only appended, the oldest dropped.
              key={`${l.at}-${i}`}
              className={l.level === "ERROR" ? "sump-log-line lvl-error" : "sump-log-line"}
            >
              <span className="ts">{clock(l.at)}</span>
              <AnsiText text={l.text} />
            </div>
          ))
        )}
      </div>
    </div>
  );
}
