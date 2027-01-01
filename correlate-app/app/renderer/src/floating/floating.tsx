/**
 * Dialogs in windows of their own, in VS Code (REQ-000134-sJpO9KMY). In the
 * app a dialog is a modal over its window. In VS Code, where a page is a side
 * bar or an editor tab, a dialog opened by a page shows instead in a floating
 * window of its own, which can be moved anywhere: the page keeps the dialog's
 * state and callbacks and shows a shade until it closes. Closing the window
 * is the dialog's Escape. Anywhere else, and in that window itself, a dialog
 * is the app's own modal, unchanged.
 */
import {
  type ComponentType,
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { HelpContext } from "../help/helpContext.js";
import { AbandonContext, type ConfirmAbandon, needsAsking } from "../recording/abandonContext.js";
import type { ShellBridge } from "../shell/bridge.js";
import type { FloatSize, HostMessage } from "../shell/host.js";
import { type VaultGateApi, VaultGateContext } from "../shell/vaultGate.js";
import { dialogHeight, keepInSight, TITLE_BAR } from "./fit.js";
import { NotCarried, Relay, type RelayMessage } from "./relay.js";

/** How a floating dialog is opened and dismissed. */
export interface FloatingWays<P> {
  /** Whether the dialog shows, from its props. */
  open(props: P): boolean;
  /** What closing its window does: what its Escape does. */
  dismiss(props: P): void;
  /**
   * How big its window opens, in CSS pixels: `FLOAT_SIZE`'s width when not
   * given. A height only for a dialog that fills as it loads, or has steps or
   * panes; without one the window is as tall as the dialog (`fit.ts`).
   */
  size?: { width: number; height?: number };
}

/** The window of a dialog that gives no size of its own, its height only if it cannot be measured. */
export const FLOAT_SIZE: FloatSize = { width: 560, height: 340 };
/** What the screen keeps beside a floating window, in CSS pixels. */
const SCREEN_MARGIN = 40;

/** `size`, no bigger than the screen has room for; a dialog longer than that scrolls. */
export function fitScreen(
  size: FloatSize,
  room: { availWidth: number; availHeight: number },
): FloatSize {
  // A page without a screen (jsdom) says 0: the size stays as it is.
  const fit = (wanted: number, there: number) =>
    there > SCREEN_MARGIN ? Math.min(wanted, there - SCREEN_MARGIN) : wanted;
  return { width: fit(size.width, room.availWidth), height: fit(size.height, room.availHeight) };
}

/** Every floating dialog, by name: what the floating window renders. */
const registry = new Map<string, ComponentType<object>>();

/** True inside the floating window: its dialogs, and theirs, are its own modals. */
const InFloating = createContext(false);

/** The owner's contexts a dialog uses, carried with its props. */
const CONTEXTS = "\u0001contexts";

/** The host's messages, as the extension's page script gives them (`vscode/src/page.ts`). */
function host() {
  const h = typeof window === "undefined" ? undefined : window.correlateHost;
  return h?.post && h.onMessage ? (h as Required<typeof h>) : undefined;
}

/** The sessions of this page's floating dialogs, by id. */
const sessions = new Map<string, (message: HostMessage) => void>();
let listening = false;
let sessionCount = 0;

/** Hear the host's messages for this page's dialogs. */
function listen(): void {
  if (listening) return;
  listening = true;
  host()?.onMessage((message) => {
    if ("session" in message && typeof message.session === "string")
      sessions.get(message.session)?.(message);
  });
}

/**
 * `Component`, floating in its own window in VS Code; anywhere else, itself.
 * `name` is how the floating window finds it.
 */
export function floating<P extends object>(
  name: string,
  Component: ComponentType<P>,
  ways: FloatingWays<P>,
): ComponentType<P> {
  registry.set(name, Component as ComponentType<object>);
  function Floating(props: P) {
    const inside = useContext(InFloating);
    const h = host();
    if (!h || inside || window.correlateHost?.view === "dialog") return <Component {...props} />;
    return <FloatOut name={name} props={props} ways={ways} Component={Component} />;
  }
  Floating.displayName = `Floating(${name})`;
  return Floating;
}

/** The owner's side of a floating dialog: its window opened, kept up to date, closed. */
function FloatOut<P extends object>({
  name,
  props,
  ways,
  Component,
}: {
  name: string;
  props: P;
  ways: FloatingWays<P>;
  Component: ComponentType<P>;
}) {
  const open = ways.open(props);
  const confirmAbandon = useContext(AbandonContext);
  const vault = useContext(VaultGateContext);
  const help = useContext(HelpContext);
  // The dialog has its own window: it stays while its guide shows here (REQ-000145-sJpO9KMY).
  const showHelp = (topic: string) => help.show(topic);
  const latest = useRef<P & { [CONTEXTS]?: unknown }>(props);
  latest.current = { ...props, [CONTEXTS]: { confirmAbandon, ensure: vault.ensure, showHelp } };
  const session = useRef<{ id: string; relay: Relay; sent: string } | null>(null);
  const [inPage, setInPage] = useState(false);

  // Open its window when it opens, close it when it closes.
  useEffect(() => {
    const h = host();
    if (!open || !h) return;
    listen();
    const id = `${name}-${++sessionCount}`;
    const relay = new Relay(
      (message: RelayMessage) => h.post({ t: "relay", session: id, message }),
      window.correlate,
      () => latest.current,
    );
    let sent: string;
    try {
      sent = JSON.stringify(relay.encode(latest.current, []));
    } catch (error) {
      if (!(error instanceof NotCarried)) throw error;
      console.warn(`${name} stays in its page: its props hold ${error.message}`);
      setInPage(true);
      return;
    }
    session.current = { id, relay, sent };
    sessions.set(id, (message) => {
      if (message.t === "relay") void relay.receive(message.message);
      else if (message.t === "reset") relay.reset();
      else if (message.t === "dismissed") ways.dismiss(latest.current);
    });
    const width = ways.size?.width ?? FLOAT_SIZE.width;
    const content = ways.size?.height
      ? undefined
      : dialogHeight(<Component {...latest.current} />, width);
    const height = ways.size?.height ?? (content ? content + TITLE_BAR : FLOAT_SIZE.height);
    const size = fitScreen({ width, height }, window.screen);
    h.post({ t: "float", session: id, name, props: JSON.parse(sent), size });
    return () => {
      sessions.delete(id);
      session.current = null;
      relay.reset();
      h.post({ t: "unfloat", session: id });
    };
  }, [open, name, ways, Component]);

  // Each render: what changed goes to the window.
  useEffect(() => {
    const s = session.current;
    if (!s) return;
    let now: string;
    try {
      now = JSON.stringify(s.relay.encode(latest.current, []));
    } catch {
      return;
    }
    if (now === s.sent) return;
    s.sent = now;
    host()?.post({ t: "float", session: s.id, name, props: JSON.parse(now) });
  });

  useEffect(() => {
    if (!open) setInPage(false);
  }, [open]);

  if (inPage) return <Component {...props} />;
  if (!open) return null;
  return (
    <FloatShade
      onShow={() => session.current && host()?.post({ t: "raise", session: session.current.id })}
    />
  );
}

/**
 * Over the owner page while its dialog floats: the page waits for it, as under
 * a modal. It says nothing on screen; a click anywhere on it brings the
 * dialog's window forward.
 */
function FloatShade({ onShow }: { onShow: () => void }) {
  return (
    <button
      type="button"
      className="floating-shade"
      aria-label="Show the open dialog"
      onClick={onShow}
    />
  );
}

/** The dialog the floating window shows, as its owner last sent it. */
interface Shown {
  name: string;
  props: Record<string, unknown>;
}

/**
 * The floating window's page: the one dialog it was opened for, with the
 * owner's callbacks and contexts relayed, and its window titled as it is.
 */
export function FloatingHost({ bridge }: { bridge: ShellBridge | undefined }) {
  const [shown, setShown] = useState<Shown | null>(null);
  const relay = useRef<Relay | null>(null);

  useEffect(() => {
    const h = host();
    if (!h) return;
    const r = new Relay((message) => h.post({ t: "relay", message }), bridge);
    relay.current = r;
    const stop = h.onMessage((message) => {
      if (message.t === "dialog")
        setShown({ name: message.name, props: r.decode(message.props) as Record<string, unknown> });
      else if (message.t === "relay" && !("session" in message)) void r.receive(message.message);
    });
    h.post({ t: "floating" });
    return () => {
      stop();
      r.reset();
    };
  }, [bridge]);

  useEffect(() => keepInSight(), []);

  // The window's title is its dialog's.
  useEffect(() => {
    const title = document.querySelector("dialog[open] h2")?.textContent?.trim();
    if (title) host()?.post({ t: "title", title });
  });

  if (!shown) return null;
  const Component = registry.get(shown.name);
  if (!Component) return <p role="alert">This dialog is not known here: {shown.name}.</p>;
  const { [CONTEXTS]: contexts, ...props } = shown.props;
  const owner = (contexts ?? {}) as {
    confirmAbandon?: ConfirmAbandon;
    ensure?: VaultGateApi["ensure"];
    showHelp?: (topic: string) => void;
  };
  return (
    <OwnerContexts bridge={bridge} owner={owner}>
      <InFloating.Provider value={true}>
        <Component {...props} />
      </InFloating.Provider>
    </OwnerContexts>
  );
}

/**
 * The owner's questions, asked by the owner: whether to abandon a recording
 * (its condition decided here, where it was given) and to unlock the vault;
 * and a dialog's guide, which shows in the owner's main area.
 */
function OwnerContexts({
  bridge,
  owner,
  children,
}: {
  bridge: ShellBridge | undefined;
  owner: {
    confirmAbandon?: ConfirmAbandon;
    ensure?: VaultGateApi["ensure"];
    showHelp?: (topic: string) => void;
  };
  children: ReactNode;
}) {
  const confirmAbandon: ConfirmAbandon = async (action, when) => {
    const recording = await bridge?.recording?.get();
    if (!needsAsking(recording, when)) return true;
    return (await owner.confirmAbandon?.(action)) ?? true;
  };
  const ensure = async () => (await owner.ensure?.()) ?? true;
  const noHelp = useContext(HelpContext);
  return (
    <AbandonContext.Provider value={confirmAbandon}>
      <VaultGateContext.Provider value={{ ensure }}>
        <HelpContext.Provider value={{ ...noHelp, show: (topic) => owner.showHelp?.(topic) }}>
          {children}
        </HelpContext.Provider>
      </VaultGateContext.Provider>
    </AbandonContext.Provider>
  );
}
