/**
 * The calls between a floating dialog and the page that owns it
 * (REQ-000134-sJpO9KMY): in VS Code a dialog shows in a window of its own,
 * while its state and callbacks stay in the page that opened it. Its props
 * cross as JSON: a function becomes a mark the other side calls back, and a
 * part of the bridge a mark the dialog's page reads from its own bridge, so
 * the app answers it directly, as the owner's window.
 */

/** Marks in an encoded value: a single key, never a prop's name. */
const PROP = "\u0001p";
const HANDLE = "\u0001h";
const BRIDGE = "\u0001b";
const UNDEFINED = "\u0001u";

/** What a call is made on: a function of the owner's props, by path, or one handed over. */
export type Target = { path: string[] } | { handle: number };

/** A message between the two ends. */
export type RelayMessage =
  | { k: "call"; call: number; target: Target; args: unknown[] }
  | { k: "return"; call: number; ok: boolean; value?: unknown; error?: string };

/** How deep the bridge is searched for its parts. */
const BRIDGE_DEPTH = 4;

/** Every object and function of `bridge`, with its path in it. */
export function bridgeParts(bridge: object | undefined): Map<unknown, string[]> {
  const parts = new Map<unknown, string[]>();
  const walk = (value: unknown, path: string[]) => {
    if (value === null || (typeof value !== "object" && typeof value !== "function")) return;
    if (parts.has(value)) return;
    parts.set(value, path);
    if (path.length >= BRIDGE_DEPTH) return;
    for (const key of Object.keys(value))
      walk((value as Record<string, unknown>)[key], [...path, key]);
  };
  if (bridge) walk(bridge, []);
  return parts;
}

/** The value at `path` in `root`, and what holds it (a method's `this`). */
function at(root: unknown, path: string[]): { value: unknown; holder: unknown } {
  let holder: unknown;
  let value = root;
  for (const key of path) {
    holder = value;
    value = value == null ? undefined : (value as Record<string, unknown>)[key];
  }
  return { value, holder };
}

/** A value the relay cannot carry: the dialog stays in its page. */
export class NotCarried extends Error {}

/** Why a call still waiting ends when its dialog closes: nothing went wrong. */
class DialogClosed extends Error {}

/**
 * A promise that can also be called: what a relayed function returns, as the
 * caller may await it, or use it as the function it stands for (an
 * unsubscribe, say). A call that fails is said in the app's log, as an error
 * of the page is, whether or not its caller looks at the answer.
 */
function callableAnswer(answer: Promise<unknown>): (...args: unknown[]) => void {
  answer.catch((error) => {
    if (!(error instanceof DialogClosed)) globalThis.reportError?.(error);
  });
  const call = (...args: unknown[]) => {
    void answer.then((f) => (typeof f === "function" ? f(...args) : undefined));
  };
  return Object.assign(call, {
    // biome-ignore lint/suspicious/noThenProperty: it stands for a promise.
    then: answer.then.bind(answer),
    catch: answer.catch.bind(answer),
  });
}

/**
 * Whether `value` is a DOM event or React's: what `onClick={onClose}` passes.
 * It means nothing in the other page, whose callback takes no notice of it.
 */
function isEvent(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false;
  return "nativeEvent" in value || (typeof Event !== "undefined" && value instanceof Event);
}

/** One end of a dialog's relay. */
export class Relay {
  private handles = new Map<number, (...args: unknown[]) => unknown>();
  private handleOf = new Map<unknown, number>();
  private nextHandle = 1;
  private waiting = new Map<number, { resolve(v: unknown): void; reject(e: Error): void }>();
  private nextCall = 1;
  /** Stubs and bridge parts already made, so that each keeps its identity. */
  private made = new Map<string, unknown>();
  private readonly parts: Map<unknown, string[]>;

  constructor(
    private readonly send: (message: RelayMessage) => void,
    /** This page's bridge. */
    private readonly bridge: object | undefined,
    /** The owner's props, latest first: the owner's end only. */
    private readonly props?: () => unknown,
  ) {
    this.parts = bridgeParts(bridge);
  }

  /**
   * `value` as JSON. A function in the owner's props (`path` given) is marked
   * by its path, so that the latest one is called; any other is kept as a
   * handle. Throws `NotCarried` for what JSON cannot say.
   */
  encode(value: unknown, path?: string[], seen = new Set<unknown>()): unknown {
    if (value === undefined) return { [UNDEFINED]: 1 };
    if (value === null || typeof value === "string" || typeof value === "boolean") return value;
    if (typeof value === "number") {
      if (!Number.isFinite(value)) throw new NotCarried("a number JSON cannot say");
      return value;
    }
    const part = this.parts.get(value);
    if (part) return { [BRIDGE]: part };
    if (typeof value === "function") {
      if (path) return { [PROP]: path };
      let handle = this.handleOf.get(value);
      if (handle === undefined) {
        handle = this.nextHandle++;
        this.handles.set(handle, value as (...args: unknown[]) => unknown);
        this.handleOf.set(value, handle);
      }
      return { [HANDLE]: handle };
    }
    if (typeof value !== "object") throw new NotCarried(`a ${typeof value}`);
    if (seen.has(value)) throw new NotCarried("a value that holds itself");
    if ("$$typeof" in value) throw new NotCarried("a React element");
    const proto = Object.getPrototypeOf(value);
    if (!Array.isArray(value) && proto !== Object.prototype && proto !== null)
      throw new NotCarried(`a ${proto?.constructor?.name ?? "class instance"}`);
    seen.add(value);
    const sub = (key: string) => (path ? [...path, key] : undefined);
    const out = Array.isArray(value)
      ? value.map((v, i) => this.encode(v, sub(String(i)), seen))
      : Object.fromEntries(
          Object.entries(value).map(([k, v]) => [k, this.encode(v, sub(k), seen)]),
        );
    seen.delete(value);
    return out;
  }

  /** What the other end encoded, with its marks made into functions to call. */
  decode(value: unknown): unknown {
    if (value === null || typeof value !== "object") return value;
    if (Array.isArray(value)) return value.map((v) => this.decode(v));
    const entries = Object.entries(value);
    if (entries.length === 1) {
      const [mark, what] = entries[0];
      if (mark === UNDEFINED) return undefined;
      if (mark === PROP) return this.stub(`p:${JSON.stringify(what)}`, { path: what as string[] });
      if (mark === HANDLE) return this.stub(`h:${what}`, { handle: what as number });
      if (mark === BRIDGE) return this.bridgePart(what as string[]);
    }
    return Object.fromEntries(entries.map(([k, v]) => [k, this.decode(v)]));
  }

  /** This page's own part of the bridge at `path`; a method keeps its object. */
  private bridgePart(path: string[]): unknown {
    const key = `b:${JSON.stringify(path)}`;
    if (!this.made.has(key)) {
      const { value, holder } = at(this.bridge, path);
      this.made.set(key, typeof value === "function" ? value.bind(holder) : value);
    }
    return this.made.get(key);
  }

  /** A function that calls `target` at the other end, the same one each time. */
  private stub(key: string, target: Target): unknown {
    if (!this.made.has(key))
      this.made.set(key, (...args: unknown[]) => callableAnswer(this.call(target, args)));
    return this.made.get(key);
  }

  /** Call `target` at the other end; its answer, once there. An event among `args` crosses as undefined. */
  call(target: Target, args: unknown[]): Promise<unknown> {
    const call = this.nextCall++;
    return new Promise((resolve, reject) => {
      this.waiting.set(call, { resolve, reject });
      try {
        this.send({
          k: "call",
          call,
          target,
          args: args.map((a) => this.encode(isEvent(a) ? undefined : a)),
        });
      } catch (error) {
        this.waiting.delete(call);
        reject(error);
      }
    });
  }

  /** A message from the other end. */
  async receive(message: RelayMessage): Promise<void> {
    if (message.k === "return") {
      const waiting = this.waiting.get(message.call);
      this.waiting.delete(message.call);
      if (message.ok) waiting?.resolve(this.decode(message.value));
      else waiting?.reject(new Error(message.error));
      return;
    }
    const { call, target, args } = message;
    try {
      const value = await this.run(
        target,
        args.map((a) => this.decode(a)),
      );
      this.send({ k: "return", call, ok: true, value: this.encode(value) });
    } catch (error) {
      this.send({ k: "return", call, ok: false, error: (error as Error).message });
    }
  }

  private run(target: Target, args: unknown[]): unknown {
    if ("handle" in target) {
      const f = this.handles.get(target.handle);
      if (!f) throw new Error("this function is gone");
      return f(...args);
    }
    const { value, holder } = at(this.props?.(), target.path);
    if (typeof value !== "function") throw new Error(`no function at ${target.path.join(".")}`);
    return value.apply(holder, args);
  }

  /** The other end is gone, or starts again: nothing it was handed is kept, and nothing waits. */
  reset(): void {
    this.handles.clear();
    this.handleOf.clear();
    for (const { reject } of this.waiting.values()) reject(new DialogClosed("the dialog closed"));
    this.waiting.clear();
    this.made.clear();
  }
}
