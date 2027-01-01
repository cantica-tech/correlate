/**
 * The health probe (br-SUMP-000011-sJpO9KMY, REQ-000013-sJpO9KMY
 * Requirement 3, REQ-000022-sJpO9KMY Requirement 1): each Sump that is
 * `active` or `unreachable` is asked for `/health`, within 5 seconds, every
 * 5 seconds while a window is on it and every 30 seconds otherwise; an
 * answer makes it `active`, silence `unreachable`. Probes of one Sump never
 * overlap.
 *
 * A sub-Sump is never probed (br-SUMP-000011 as narrowed for sub-Sumps): when
 * the probe reads a Sump, it also reads its `GET /children`, and hands the
 * answer (or the silence) to `children` (FR-000324-sJpO9KMY, `children.ts`).
 *
 * Each `/health` answer goes to `identity`, which checks that the Sump
 * answers as the one kept (br-PROJ-000008-sJpO9KMY, `identity.ts`).
 */
import { request } from "../sump/client.js";
import { SumpHttpError } from "../sump/errors.js";
import type { SumpResolver } from "../sump/ipc.js";
import { type Child, childrenOf } from "./children.js";
import type { Lifecycle } from "./lifecycle.js";

/** Where the probe hands each parent's `GET /children` (FR-000324-sJpO9KMY). */
export interface ChildrenSink {
  /** Whether `id` is a sub-Sump: never probed. */
  isChild(id: string): boolean;
  /** The parent's children, or `null` when it did not answer. */
  report(parentId: string, children: readonly Child[] | null): void;
  /**
   * Read a parent's `GET /children` through its session (logging in as any
   * call does); without it, the probe asks with the token it has.
   */
  read?(parentId: string): Promise<Child[] | null>;
}

/** How often a live Sump no window is on is probed. */
export const PROBE_INTERVAL_MS = 30_000;

/** How often a Sump a window is on is probed (decided in FEAT-000023-sJpO9KMY). */
export const IN_USE_INTERVAL_MS = 5_000;

/** How long a probe waits for `/health`. */
export const PROBE_TIMEOUT_MS = 5_000;

export class HealthProbe {
  private timer: ReturnType<typeof setInterval> | undefined;
  private readonly running = new Set<string>();
  private readonly lastProbed = new Map<string, number>();

  constructor(
    private readonly lifecycle: Lifecycle,
    private readonly resolve: SumpResolver,
    private readonly options: {
      intervalMs?: number;
      inUseIntervalMs?: number;
      timeoutMs?: number;
      /** The Sumps some window is on (ActiveSumps.inUse). */
      inUse?: () => ReadonlySet<string>;
      now?: () => number;
      /** Sub-Sumps: skipped, their parents' `GET /children` read and reported. */
      children?: ChildrenSink;
      /** Each `/health` answer, to check who answers (FR-000367-sJpO9KMY). */
      identity?: (id: string, health: unknown) => void;
    } = {},
  ) {}

  /**
   * One tick: probe each live Sump in use, and each other one whose last
   * probe is at least the long interval old.
   */
  async tick(): Promise<void> {
    const now = (this.options.now ?? Date.now)();
    const inUse = this.options.inUse?.() ?? new Set<string>();
    const every = this.options.intervalMs ?? PROBE_INTERVAL_MS;
    const due = this.live().filter(
      (id) => inUse.has(id) || now - (this.lastProbed.get(id) ?? Number.NEGATIVE_INFINITY) >= every,
    );
    await Promise.all(due.map((id) => this.probe(id)));
  }

  private live(): string[] {
    return this.lifecycle
      .states()
      .filter((r) => r.state === "active" || r.state === "unreachable")
      .map((r) => r.id)
      .filter((id) => !this.options.children?.isChild(id));
  }

  /** Probe every live Sump once; resolves when all have answered or timed out. */
  async probeOnce(): Promise<void> {
    await Promise.all(this.live().map((id) => this.probe(id)));
  }

  /** Probe every live Sump now, then tick every short interval, until `stop`. */
  start(): void {
    if (this.timer) return;
    void this.probeOnce();
    this.timer = setInterval(
      () => void this.tick(),
      this.options.inUseIntervalMs ?? IN_USE_INTERVAL_MS,
    );
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  /** Probe the Sump `id` now (Check Again); resolves once it answered or timed out. */
  async recheck(id: string): Promise<void> {
    await this.probe(id);
  }

  private async probe(id: string): Promise<void> {
    if (this.running.has(id)) return;
    const children = this.options.children;
    if (children?.isChild(id)) return; // Its state comes from its parent.
    const sump = this.resolve(id);
    if (!sump) {
      // Not reachable yet: a remote Sump waits for its SSH forward (Item 17).
      children?.report(id, null);
      return;
    }
    this.running.add(id);
    this.lastProbed.set(id, (this.options.now ?? Date.now)());
    const timeoutMs = this.options.timeoutMs ?? PROBE_TIMEOUT_MS;
    let answered = false;
    try {
      const health = await request(sump, "GET", "/health", {
        timeoutMs,
        logger: { warn: () => {} },
      });
      answered = true;
      this.lifecycle.reachable(id, "answered /health");
      this.options.identity?.(id, health);
    } catch (error) {
      if (error instanceof SumpHttpError) {
        // Any answer, even an error status, means the Sump is there.
        this.lifecycle.reachable(id, `answered /health with ${error.status}`);
      } else {
        this.lifecycle.unreachable(id, `no /health: ${(error as Error).message}`);
      }
    }
    try {
      if (children) {
        const got = !answered
          ? null
          : children.read
            ? await children.read(id).catch(() => null)
            : await this.children(sump, timeoutMs);
        children.report(id, got);
      }
    } finally {
      this.running.delete(id);
    }
  }

  /** A Sump's `GET /children`: none when it has no such route, `null` when it does not answer. */
  private async children(
    sump: NonNullable<ReturnType<SumpResolver>>,
    timeoutMs: number,
  ): Promise<Child[] | null> {
    try {
      const answer = await request(sump, "GET", "/children", {
        timeoutMs,
        logger: { warn: () => {} },
      });
      return childrenOf(answer);
    } catch (error) {
      // A Sump older than sub-Sumps has no route: it has no children.
      if (error instanceof SumpHttpError && error.status === 404) return [];
      return null;
    }
  }
}
