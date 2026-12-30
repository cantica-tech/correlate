/**
 * One of the app's two windows, as the extension carries it
 * (REQ-000133-sJpO9KMY): messages between its page, which VS Code may not
 * have opened yet or may have closed, and the backend, which may still be
 * starting. A page's requests wait for the backend. What the backend sends a
 * page that is not there is dropped, as the page reads the app's state when
 * it opens, save what only that page can do: that is kept until it listens.
 */
import type { FromPage, Invoke, Send, ToBackend, ToPage, ViewName } from "./protocol.js";

/** The channel of each page's own tasks: `sidebar:run` and `sidebar:ask` (`main/src/sidebar.ts`). */
const TASKS: Record<ViewName, string> = { main: "sidebar:run", sidebar: "sidebar:ask" };
/** Tasks that only follow the sidebar's selection: never a reason to open the editor tab. */
const FOLLOWING: readonly unknown[] = ["use-selected-sump", "show-live"];

export class Surface {
  /** The backend's window, once it asked for its page. */
  private id: number | undefined;
  private post: ((message: ToPage) => void) | undefined;
  private listening = new Set<string>();
  private requests: Invoke[] = [];
  private tasks: Send[] = [];

  constructor(
    readonly view: ViewName,
    private readonly toBackend: (message: ToBackend) => void,
    /** Bring the page forward, opening it if needed. */
    private readonly reveal: () => void,
  ) {}

  /** Whether this is the backend's window `id`. */
  is(id: number): boolean {
    return this.id === id;
  }

  /** The backend's window, once it asked for its page: its floating dialogs call as it. */
  get windowId(): number | undefined {
    return this.id;
  }

  /** The backend is ready for this window: the page's waiting requests go. */
  ready(id: number): void {
    this.id = id;
    for (const message of this.requests.splice(0)) this.toBackend({ t: "page", id, message });
  }

  /** The backend stopped: nothing kept for it, or from it. */
  stopped(): void {
    this.id = undefined;
    this.requests = [];
    this.tasks = [];
  }

  /** VS Code opened the page, or loads it again. */
  opened(post: (message: ToPage) => void): void {
    this.post = post;
    this.listening.clear();
    this.requests = [];
  }

  /** VS Code closed the page. */
  closed(): void {
    this.post = undefined;
    this.listening.clear();
    this.requests = [];
  }

  /** To the page, if it is there. */
  toPage(message: ToPage): void {
    if (message.t === "send" && message.channel === TASKS[this.view]) {
      const following = FOLLOWING.includes(message.value);
      if (!this.listening.has(message.channel)) {
        if (following) return;
        this.tasks.push(message);
      } else this.post?.(message);
      if (!following) this.reveal();
      return;
    }
    this.post?.(message);
  }

  /** From the page. */
  fromPage(message: FromPage): void {
    if (message.t === "invoke") {
      if (this.id === undefined) this.requests.push(message);
      else this.toBackend({ t: "page", id: this.id, message });
    } else if (message.t === "listening") {
      this.listening.add(message.channel);
      if (message.channel === TASKS[this.view])
        for (const task of this.tasks.splice(0)) this.post?.(task);
    } else if (message.t === "problem" && this.id !== undefined) {
      this.toBackend({ ...message, id: this.id });
    }
  }
}
