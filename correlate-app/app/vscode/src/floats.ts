/**
 * The app's dialogs in floating windows of their own (REQ-000134-sJpO9KMY).
 * A page that opens a dialog keeps it, its state and callbacks; the dialog
 * shows in a VS Code editor window of its own, which the extension opens and
 * closes as the page says. That window's page asks the app as its owner's
 * window, with call numbers of its own so that the replies find it, hears
 * what the app tells its owner, and calls its owner's callbacks through here.
 * Closing the window is the dialog's Escape: the owner is told.
 */
import type { FromOwner, FromPage, Reply, Send, ThemeMode, ToBackend, ToPage } from "./protocol.js";
import type { Surface } from "./surface.js";

/** The first call number of the floating pages: far above any of a window's own. */
export const FLOAT_CALLS = 1_000_000_000_000;
/** How many call numbers each floating page has. */
export const CALLS_EACH = 1_000_000;

/** The channels of a page's own tasks, never a floating dialog's (`surface.ts`). */
const TASKS: readonly string[] = ["sidebar:run", "sidebar:ask"];

/** A floating dialog's window, as VS Code gives it. */
export interface FloatWindow {
  post(message: ToPage): void;
  /** Bring it forward. */
  reveal(): void;
  setTitle(title: string): void;
  /** Close it; `closed` is not called for this. */
  close(): void;
}

/** What a floating dialog's window tells. */
export interface FloatEvents {
  message(message: FromPage): void;
  /** The user closed it. */
  closed(): void;
}

/** One floating dialog. */
interface Float {
  session: string;
  owner: Surface;
  name: string;
  props: unknown;
  base: number;
  window: FloatWindow;
  /** Its page has said it is ready, this many times. */
  loads: number;
  closing: boolean;
}

/** The floating dialogs of the app's pages. */
export class Floats {
  private floats = new Map<string, Float>();
  private count = 0;

  constructor(
    /** Open a window for a floating dialog whose calls start at `calls`. */
    private readonly open: (calls: number, events: FloatEvents) => FloatWindow,
    private readonly toBackend: (message: ToBackend) => void,
  ) {}

  /** A page's message about the dialogs it floats: true if it was one, handled here. */
  fromOwner(owner: Surface, message: FromPage): boolean {
    if (!isFromOwner(message)) return false;
    const f = this.floats.get(message.session);
    switch (message.t) {
      case "float":
        if (!f) this.start(owner, message.session, message.name, message.props);
        else if (f.owner === owner) {
          f.name = message.name;
          f.props = message.props;
          if (f.loads > 0) f.window.post({ t: "dialog", name: f.name, props: f.props });
        }
        break;
      case "unfloat":
        if (f?.owner === owner) this.close(f);
        break;
      case "raise":
        if (f?.owner === owner) f.window.reveal();
        break;
      case "relay":
        if (f?.owner === owner) f.window.post({ t: "relay", message: message.message });
        break;
    }
    return true;
  }

  private start(owner: Surface, session: string, name: string, props: unknown): void {
    const base = FLOAT_CALLS + ++this.count * CALLS_EACH;
    const f = { session, owner, name, props, base, loads: 0, closing: false } as Float;
    this.floats.set(session, f);
    f.window = this.open(base, {
      message: (message) => this.fromFloating(f, message),
      closed: () => {
        if (f.closing || this.floats.get(session) !== f) return;
        this.floats.delete(session);
        f.owner.toPage({ t: "dismissed", session });
      },
    });
  }

  /** From a floating dialog's page. */
  private fromFloating(f: Float, message: FromPage): void {
    if (f.closing) return;
    const id = f.owner.windowId;
    switch (message.t) {
      case "floating":
        // Loaded again (moved to its window, say): the owner forgets what it handed the last page.
        if (f.loads++ > 0) f.owner.toPage({ t: "reset", session: f.session });
        f.window.post({ t: "dialog", name: f.name, props: f.props });
        break;
      case "title":
        f.window.setTitle(message.title);
        break;
      case "relay":
        f.owner.toPage({ t: "relay", session: f.session, message: message.message });
        break;
      case "invoke":
        if (id === undefined)
          f.window.post({
            t: "reply",
            call: message.call,
            ok: false,
            error: "correlate is not running",
          });
        else this.toBackend({ t: "page", id, message });
        break;
      case "problem":
        if (id !== undefined) this.toBackend({ ...message, id });
        break;
    }
  }

  /**
   * What the app sends window `id`: a reply to a floating page's call goes to
   * that page alone (true); an event goes to the window's floating pages too.
   */
  toFloats(id: number, message: Reply | Send): boolean {
    const owned = [...this.floats.values()].filter((f) => f.owner.is(id));
    if (message.t === "reply") {
      if (message.call < FLOAT_CALLS) return false;
      const f = owned.find((x) => message.call >= x.base && message.call < x.base + CALLS_EACH);
      f?.window.post(message);
      return true;
    }
    if (!TASKS.includes(message.channel)) for (const f of owned) f.window.post(message);
    return false;
  }

  /** The theme changed: every floating page shows it. */
  theme(mode: ThemeMode): void {
    for (const f of this.floats.values()) f.window.post({ t: "theme", mode });
  }

  /** The page `owner` is gone or loads again: its dialogs close with it. */
  closeOwned(owner: Surface): void {
    for (const f of [...this.floats.values()]) if (f.owner === owner) this.close(f);
  }

  /** The app stopped: every dialog closes. */
  closeAll(): void {
    for (const f of [...this.floats.values()]) this.close(f);
  }

  private close(f: Float): void {
    f.closing = true;
    this.floats.delete(f.session);
    f.window.close();
  }
}

/** Whether `message` is a page's about its floating dialogs. */
function isFromOwner(message: FromPage): message is FromOwner {
  return (
    (message.t === "float" ||
      message.t === "unfloat" ||
      message.t === "raise" ||
      message.t === "relay") &&
    "session" in message
  );
}
