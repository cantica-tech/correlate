/**
 * cttc's status bar (REQ-000022-sJpO9KMY Requirements 2 to 4), in cttc's
 * markup (`index.html:268-306`) so cttc's rules in `statusbar.css` style it:
 * the newest message (cleared after 5 s), the Sump pill with its switcher,
 * right-click menu and Current Status, and History. Everything it shows
 * comes from the main process: the lifecycle (br-SUMP-000011-sJpO9KMY) and
 * the one feed of notifications.
 */
import {
  type MouseEvent as ReactMouseEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { ContextMenu, type MenuEntry } from "../components/index.js";
import { Icon } from "../icons/Icon.js";
import type { IconName } from "../icons/icons.generated.js";
import { recordingText } from "../recording/Transport.js";
import type {
  ListedSump,
  Notice,
  RecordingState,
  ShellBridge,
  StateRecord,
} from "../shell/bridge.js";
import { NOT_YET } from "../shell/sections.js";
import { StreamPill } from "../streams/StreamPill.js";
import { appearance } from "../theme/appearance.js";
import { PILL_WORDS, pillState, statusRows, whereIs } from "./pill.js";

/** How long a message stays in the bar: cttc's default (5 s). */
export const MESSAGE_MS = 5_000;

/** A notice's time, as cttc's History shows it. */
const timeOf = (notice: Notice) => new Date(notice.at).toLocaleTimeString();

/** What is open: at most one thing at a time, as in cttc. */
type Open =
  | { kind: "none" }
  | { kind: "switcher"; sumps: ListedSump[] | null }
  | { kind: "menu"; x: number; y: number }
  | { kind: "status"; sump: ListedSump | null }
  | { kind: "history" };

/** The bar's props. */
export interface StatusBarProps {
  bridge: ShellBridge;
  /** Tells the shell this window's Sump changed. */
  onSwitched?: (id: string) => void;
  /**
   * Runs the Sump pill's Add Log Sump…, Sump Settings… and Uninstall Log Sump…
   * (correlate-sidebar Phase 3, REQ-000070-sJpO9KMY), the last two on this
   * window's Sump; without it they stay disabled, as before.
   */
  onSumpAction?: (
    name: "new-sump" | "edit-sump" | "uninstall-sump",
    sump: { id: string; name: string } | null,
  ) => void;
  /** Runs a data-stream action from the data-stream pill's menu (REQ-000027-sJpO9KMY). */
  onStreamAction?: (name: string) => void;
  /** Changes when the data sources changed elsewhere. */
  streamsVersion?: number;
  /**
   * Text held in the bar while it is set, over the passing messages and kept
   * out of History: a live view's pause countdown (REQ-000031-sJpO9KMY), as
   * cttc wrote it to the bar directly.
   */
  persistent?: string;
  /** The persistent text blinks, as cttc's "capture mode ✂️" (REQ-000041-sJpO9KMY). */
  blink?: boolean;
  /**
   * Which view the window shows (REQ-000033-sJpO9KMY): cttc's mode icon at
   * the bar's start, live or analysis; in analysis, a click goes back to live.
   */
  mode?: "live" | "analysis";
  onBackToLive?: () => void;
  /** The recording session's state: cttc's dot, pause glyph and text (REQ-000037-sJpO9KMY). */
  recording?: RecordingState["status"];
  /** A click on the recording's text goes to its tab (REQ-000079-sJpO9KMY). */
  onRecording?: () => void;
  /**
   * In a metric file's tab the Sump switcher does not open: this says the
   * file's project and why (REQ-000077-sJpO9KMY).
   */
  sumpLocked?: string | null;
  /**
   * Add the window's Sump, in no project, to the active tab's project
   * (REQ-000086-sJpO9KMY): the entry's label ("Add to Payments"), why it
   * cannot be done (or null), and the action.
   */
  adopt?: { label: string; disabled: string | null; run: () => void };
  /** A newer published release (FEAT-000102-sJpO9KMY): "Update to 0.1.10", opening Check for Updates…. */
  update?: { label: string; run: () => void };
}

/** The status bar. */
export function StatusBar({
  bridge,
  onSwitched,
  onSumpAction,
  onStreamAction,
  streamsVersion,
  persistent = "",
  blink = false,
  mode = "live",
  onBackToLive,
  recording = "idle",
  onRecording,
  sumpLocked = null,
  adopt,
  update,
}: StatusBarProps) {
  const [visible, setVisible] = useState(true);
  const [history, setHistory] = useState<Notice[]>([]);
  const [message, setMessage] = useState("");
  const [active, setActive] = useState<{ id: string; name: string } | null>(null);
  const [states, setStates] = useState<ReadonlyMap<string, StateRecord>>(new Map());
  const [open, setOpen] = useState<Open>({ kind: "none" });
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const pill = useRef<HTMLDivElement>(null);
  const historyRef = useRef<HTMLDivElement>(null);

  const show = useCallback((text: string) => {
    setMessage(text);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setMessage(""), appearance().statusClearSecs * 1000);
  }, []);

  const refreshActive = useCallback(async () => {
    const a = await bridge.sump.active();
    setActive(a ? { id: a.id, name: a.name } : null);
  }, [bridge]);

  useEffect(() => {
    void bridge.status.visible().then(setVisible);
    void bridge.status.history().then(setHistory);
    void refreshActive();
    void bridge.sump.states().then((all) => setStates(new Map(all.map((r) => [r.id, r]))));
    const stops = [
      bridge.status.onVisibility(setVisible),
      bridge.status.onNotice((event) => {
        if (event.type === "cleared") return setHistory([]);
        setHistory((h) => [...h, event.entry].slice(-500));
        show(event.entry.text);
      }),
      bridge.sump.onState((record) => setStates((m) => new Map(m).set(record.id, record))),
      // The window moved to another Sump (Add Log Sump…, Switch, an uninstall):
      // the pill follows it (BUG-000109-sJpO9KMY).
      bridge.sump.onActive?.((a) => setActive(a ? { id: a.id, name: a.name } : null)) ?? (() => {}),
    ];
    return () => {
      for (const stop of stops) stop();
      if (timer.current) clearTimeout(timer.current);
    };
  }, [bridge, refreshActive, show]);

  // Escape, or a click outside what is open, closes it (the menu closes itself).
  useEffect(() => {
    if (open.kind === "none" || open.kind === "menu") return;
    const inside = open.kind === "history" ? historyRef : pill;
    const outside = (e: MouseEvent) => {
      if (!inside.current?.contains(e.target as Node)) setOpen({ kind: "none" });
    };
    const onEscape = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen({ kind: "none" });
    };
    document.addEventListener("mousedown", outside);
    document.addEventListener("keydown", onEscape);
    return () => {
      document.removeEventListener("mousedown", outside);
      document.removeEventListener("keydown", onEscape);
    };
  }, [open.kind]);

  /**
   * Switch to `sump`. A recording is bound to the Sump it started on, so
   * nothing is asked (br-REC-000001 as narrowed 2026-12-15, REQ-000079-sJpO9KMY).
   */
  const switchTo = async (sump: ListedSump) => {
    setOpen({ kind: "none" });
    const result = await bridge.sump.switchTo({ id: sump.id });
    if (result.ok) {
      await refreshActive();
      onSwitched?.(sump.id);
      void bridge.status.add(`Switched to Sump ${sump.name}`);
    } else {
      void bridge.status.add(
        `Switch to Sump ${sump.name} refused: ${result.message}`.slice(0, 500),
      );
    }
  };

  const openSwitcher = async () => {
    if (sumpLocked) return void bridge.status.add(sumpLocked);
    if (open.kind === "switcher") return setOpen({ kind: "none" });
    setOpen({ kind: "switcher", sumps: null });
    const sumps = await bridge.sump.list();
    setOpen((o) => (o.kind === "switcher" ? { kind: "switcher", sumps } : o));
  };

  const openMenu = (event: ReactMouseEvent) => {
    event.preventDefault();
    setOpen({ kind: "menu", x: event.clientX, y: event.clientY });
  };

  const showStatus = async () => {
    setOpen({ kind: "status", sump: null });
    const sumps = await bridge.sump.list();
    const sump = sumps.find((s) => s.current) ?? null;
    setOpen((o) => (o.kind === "status" ? { kind: "status", sump } : o));
  };

  const state = pillState(active?.id, states);
  const label =
    sumpLocked ??
    (active ? `Sump ${active.name}: ${PILL_WORDS[state]}` : `No Sump: ${PILL_WORDS[state]}`);
  const notYet = (title: string) => `${title} (${NOT_YET})`;
  const sumpEntry = (
    label: string,
    icon: IconName,
    name: "new-sump" | "edit-sump" | "uninstall-sump",
    title: string,
  ): MenuEntry => {
    const needsSump = name !== "new-sump";
    const works = onSumpAction !== undefined && (!needsSump || active !== null);
    return {
      label,
      icon,
      disabled: !works,
      title: !onSumpAction ? notYet(title) : works ? title : `${title} (no Sump in this window)`,
      onSelect: () => onSumpAction?.(name, active),
    };
  };
  const menu: MenuEntry[] = [
    sumpEntry("Add Log Sump…", "new", "new-sump", "Provision a Sump"),
    sumpEntry("Sump Settings…", "edit", "edit-sump", "Rename a Sump or replace its key"),
    sumpEntry("Uninstall Log Sump…", "remove", "uninstall-sump", "Remove a Sump"),
    ...(adopt
      ? [
          {
            label: adopt.label,
            icon: "project" as const,
            disabled: adopt.disabled !== null,
            title:
              adopt.disabled ?? "Put this window's Sump in the shown project, as its selected Sump",
            onSelect: adopt.run,
          },
        ]
      : []),
    "separator",
    { label: "Current Status", icon: "current-status", onSelect: () => void showStatus() },
  ];

  return (
    <div id="app-status-bar" className="app-status-bar" hidden={!visible}>
      <span
        id="status-bar-mode-live"
        className="toolbar-mode-icon"
        title="Live tracking"
        hidden={mode !== "live"}
      >
        <Icon name="track" />
      </span>
      {/* biome-ignore lint/a11y/useSemanticElements: cttc's mode icon is a span; in analysis it is a button back to live. */}
      <span
        id="status-bar-mode-record"
        className="toolbar-mode-icon"
        title="Analysis mode -- click to show live data again"
        hidden={mode !== "analysis"}
        role="button"
        tabIndex={mode === "analysis" ? 0 : -1}
        onClick={() => onBackToLive?.()}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onBackToLive?.();
          }
        }}
      >
        <Icon name="analysis-mode-status-bar" />
      </span>
      <span className="toolbar-mode-divider" />
      <span
        id="status-bar-recording-dot"
        className="recording-dot"
        hidden={recording === "idle" || recording === "paused"}
        data-state={recording}
        title={recording === "stopped" ? "Recording stopped -- not yet saved" : "Recording"}
      />
      <span
        id="status-bar-recording-glyph"
        hidden={recording !== "paused"}
        title="Recording paused"
      >
        ⏸
      </span>
      {onRecording ? (
        <button
          type="button"
          id="status-bar-recording-text"
          className="status-bar-link"
          hidden={recording === "idle"}
          title="Go to the recording's tab"
          onClick={onRecording}
        >
          {recordingText(recording)}
        </button>
      ) : (
        <span id="status-bar-recording-text" hidden={recording === "idle"}>
          {recordingText(recording)}
        </span>
      )}
      {update ? (
        <button
          type="button"
          id="status-bar-update"
          className="status-bar-link"
          title="A newer release is published: see it in Check for Updates…"
          onClick={update.run}
        >
          {update.label}
        </button>
      ) : null}
      <span
        id="app-status-bar-text"
        className={blink && persistent ? "status-bar-blink" : undefined}
      >
        {persistent || message}
      </span>
      <span className="status-bar-divider" />
      <div
        id="server-status"
        className={open.kind === "switcher" ? "server-status open" : "server-status"}
        data-state={state}
        ref={pill}
      >
        <button
          id="server-status-btn"
          type="button"
          className="server-status-btn"
          aria-label={label}
          title={label}
          aria-haspopup="menu"
          aria-expanded={open.kind === "switcher"}
          onClick={() => void openSwitcher()}
          onContextMenu={openMenu}
        >
          <span className="server-status-dot" />
          <Icon name="sump" svgClassName="server-status-icon" />
        </button>
        {open.kind === "switcher" ? (
          <div
            id="gateway-dropdown"
            className="gateway-dropdown"
            role="menu"
            aria-label="Switch Sump"
          >
            {open.sumps === null ? null : open.sumps.length === 0 ? (
              <div className="gateway-empty">No Sumps yet — Add Log Sump… adds one.</div>
            ) : (
              open.sumps.flatMap((sump, i) => [
                i > 0 ? <div className="gateway-item-sep" key={`sep-${sump.id}`} /> : null,
                <button
                  type="button"
                  role="menuitem"
                  className="gateway-item"
                  key={sump.id}
                  data-active={String(sump.current)}
                  data-reachable={String(sump.state === "active")}
                  aria-current={sump.current ? "true" : undefined}
                  onClick={
                    sump.current
                      ? adopt && adopt.disabled === null
                        ? () => {
                            setOpen({ kind: "none" });
                            adopt.run();
                          }
                        : undefined
                      : () => void switchTo(sump)
                  }
                >
                  <span className="gateway-item-label">
                    {sump.name}
                    {sump.current && adopt && adopt.disabled === null
                      ? ` · ${adopt.label.replace(/^Add/, "add")}`
                      : ""}
                  </span>
                  <span className="gateway-item-loc">{whereIs(sump)}</span>
                </button>,
              ])
            )}
          </div>
        ) : null}
        {open.kind === "status" && open.sump ? (
          <div id="connection-info-popup" className="connection-info-popup" role="tooltip">
            {statusRows(open.sump).map((row, i) =>
              row === null ? (
                // biome-ignore lint/suspicious/noArrayIndexKey: separators have no identity but their place.
                <div className="cip-sep" key={`sep-${i}`} />
              ) : (
                <div className="cip-row" key={row[0]}>
                  <span className="cip-label">{row[0]}</span>
                  <span className="cip-val">{row[1]}</span>
                </div>
              ),
            )}
          </div>
        ) : null}
      </div>
      {onStreamAction ? (
        <StreamPill bridge={bridge} onAction={onStreamAction} version={streamsVersion} />
      ) : null}
      <span className="status-bar-divider status-bar-divider-double" />
      <div ref={historyRef} style={{ display: "contents" }}>
        <button
          type="button"
          id="status-bar-history-btn"
          className="status-bar-history-btn"
          title="History"
          aria-expanded={open.kind === "history"}
          onClick={() => setOpen(open.kind === "history" ? { kind: "none" } : { kind: "history" })}
        >
          <Icon name="history" />
          History
        </button>
        {open.kind === "history" ? (
          <div id="status-bar-history-popup" className="status-bar-history-popup">
            <div className="status-bar-history-head">
              <span>History</span>
              <button
                type="button"
                id="status-bar-history-clear"
                className="linklike"
                onClick={() => void bridge.status.clear()}
              >
                Clear
              </button>
            </div>
            <div id="status-bar-history-list" className="activity-log status-bar-history-list">
              {history.length === 0 ? (
                <div className="status-bar-history-empty">Nothing yet.</div>
              ) : (
                [...history].reverse().map((notice, i) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: two notices may share their time and text.
                  <div className="status-bar-history-row" key={`${notice.at}-${i}`}>
                    <span className="sbh-ts">{timeOf(notice)}</span>
                    <span>{notice.text}</span>
                  </div>
                ))
              )}
            </div>
          </div>
        ) : null}
      </div>
      {open.kind === "menu" ? (
        <ContextMenu
          x={open.x}
          y={open.y}
          label="Sump"
          entries={menu}
          onClose={() => setOpen((o) => (o.kind === "menu" ? { kind: "none" } : o))}
        />
      ) : null}
    </div>
  );
}
