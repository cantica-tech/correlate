/**
 * One active Sump per window (br-SUMP-000010-sJpO9KMY, REQ-000012-sJpO9KMY
 * Requirement 3, decision D2). Each window starts on the Sump the last window
 * made active, else the local Sump; changing one window's Sump changes no
 * other window's. Windows are known by their `webContents` id, which is what
 * an IPC call says it came from.
 */
import { type Catalog, LOCAL_ID } from "./catalog.js";

/** What the renderer learns about its window's Sump. */
export interface ActiveSump {
  id: string;
  name: string;
  kind: "local" | "remote";
  /**
   * The machine the Sump runs on: "localhost" for the local Sump, else its
   * SSH target's host (BUG-000110-sJpO9KMY), what its own-host stream is
   * titled with.
   */
  host: string;
}

/** The host part of an SSH target (`user@host`, `[v6]`, or `host`). */
export function sshHost(target: string | undefined): string {
  const t = target ?? "";
  return t.slice(t.lastIndexOf("@") + 1).replace(/^\[|\]$/g, "");
}

/** Hears a window's active Sump change: its new Sump id, or `null` for none. */
export type ActiveListener = (windowId: number, sumpId: string | null) => void;

export class ActiveSumps {
  /** Each window's Sump; `null` for a window on none (after an uninstall). */
  private readonly byWindow = new Map<number, string | null>();
  /** Who is told when a window's Sump changes (BUG-000109-sJpO9KMY). */
  private readonly listeners = new Set<ActiveListener>();

  constructor(private readonly catalog?: Catalog) {}

  /**
   * A window opened: it starts on the last active Sump, else the local one
   * (unless the local Sump was uninstalled: then on none).
   */
  open(windowId: number): string | null {
    const localRetired = this.catalog?.get(LOCAL_ID)?.retiredAt !== undefined;
    const last = this.catalog?.lastActive();
    const usable = last !== undefined && this.catalog?.get(last)?.kind !== "child";
    const id = (usable ? last : undefined) ?? (localRetired ? null : LOCAL_ID);
    this.byWindow.set(windowId, id);
    return id;
  }

  /** Put a window on no Sump (its Sump was uninstalled and none other answers). */
  clear(windowId: number): void {
    this.change(windowId, null);
  }

  /**
   * Hear every change of a window's active Sump made by `set` or `clear`
   * (provisioning, Switch, an uninstall moving the window), so the window
   * reads its Sump again (BUG-000109-sJpO9KMY). Returns the unsubscribe.
   */
  subscribe(listener: ActiveListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Put `windowId` on `sumpId`, telling the listeners if that changed it. */
  private change(windowId: number, sumpId: string | null): void {
    const before = this.byWindow.get(windowId);
    this.byWindow.set(windowId, sumpId);
    if (before === sumpId) return;
    for (const listener of this.listeners) listener(windowId, sumpId);
  }

  /** The windows whose active Sump is `sumpId`. */
  windowsOn(sumpId: string): number[] {
    return [...this.byWindow].filter(([, id]) => id === sumpId).map(([window]) => window);
  }

  /** Every Sump some window is on. */
  inUse(): Set<string> {
    return new Set(
      [...this.byWindow.values()].filter((id): id is string => typeof id === "string"),
    );
  }

  /** A window closed. */
  close(windowId: number): void {
    this.byWindow.delete(windowId);
  }

  /** The window's active Sump id, if the window is known. */
  get(windowId: number): string | undefined {
    return this.byWindow.get(windowId) ?? undefined;
  }

  /**
   * Make `sumpId` the window's active Sump. It must be in the catalog and not
   * retired (or be the local Sump); it becomes the one new windows start on.
   * A sub-Sump never is: its data is its parent's stream (br-SUMP-000010 as
   * narrowed for sub-Sumps, FR-000323-sJpO9KMY).
   */
  set(windowId: number, sumpId: string): void {
    const entry = this.catalog?.get(sumpId);
    const retired = entry?.retiredAt !== undefined;
    if ((sumpId !== LOCAL_ID && !entry) || (entry && retired)) {
      throw new Error(`no Sump ${sumpId} to make active`);
    }
    if (entry?.kind === "child") {
      throw new Error(`${entry.name} is a sub-Sump: its data is its parent's; choose the parent`);
    }
    this.change(windowId, sumpId);
    if (entry) this.catalog?.setLastActive(sumpId);
  }

  /** The window's active Sump as the renderer sees it, or `null`. */
  describe(windowId: number): ActiveSump | null {
    const id = this.byWindow.get(windowId);
    if (id === undefined || id === null) return null;
    const entry = this.catalog?.get(id);
    if (entry?.kind === "child") return null;
    if (entry) {
      const host = entry.kind === "local" ? "localhost" : sshHost(entry.sshTarget) || entry.name;
      return { id, name: entry.name, kind: entry.kind, host };
    }
    return id === LOCAL_ID ? { id, name: "This machine", kind: "local", host: "localhost" } : null;
  }
}
