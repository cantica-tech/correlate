/**
 * The discrepancy monitor (Phase 3 of the correlate-sidebar roadmap,
 * REQ-000069 and REQ-000072-sJpO9KMY; br-PROJ-000008-sJpO9KMY): asks each
 * Sump of the loaded panels for its data streams and events, and hands the
 * answer to the workspace, which adds what is new and shows disabled what the
 * Sump no longer has. It never deletes anything.
 *
 * A pass runs at panel load, on Refresh, after a stream or event action, when
 * a Sump answers again, and every 60 s. A Sump that cannot be asked (not
 * answering, retired, being uninstalled) is skipped: it keeps its last known
 * lists, and nothing of it is disabled.
 */
import type { SumpLists, Workspace } from "./workspace.js";

/** What asking a Sump gave: its lists, or why it could not answer. */
export type ListsAnswer = { ok: true; value: SumpLists } | { ok: false; problem: string };

/** What the monitor needs from the rest of the app. */
export interface MonitorDeps {
  /** Ask a Sump for its data streams and events (logging in as needed). */
  ask(sump: string): Promise<ListsAnswer>;
  /** Whether a Sump can be asked now: not unreachable, retired or being uninstalled. */
  canAsk(sump: string): boolean;
  /** The view changed: tell the windows. */
  changed(): void;
  /** Between two timed passes; 60 s by default. */
  intervalMs?: number;
}

/** The monitor over a workspace. */
export class Monitor {
  /** A Sump being asked, so two passes share one request. */
  private readonly asking = new Map<string, Promise<void>>();
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly workspace: Workspace,
    private readonly deps: MonitorDeps,
  ) {}

  /** Ask the Sumps `only` names, or every Sump of the loaded panels; then tell the windows. */
  async pass(only?: readonly string[]): Promise<void> {
    const ids = (only ?? this.workspace.panelSumps()).filter((id) => this.deps.canAsk(id));
    if (ids.length === 0) return;
    await Promise.all(ids.map((id) => this.ask(id)));
    this.deps.changed();
  }

  private ask(id: string): Promise<void> {
    const running = this.asking.get(id);
    if (running) return running;
    const done = this.deps
      .ask(id)
      .then(
        (answer) => {
          if (answer.ok) this.workspace.applyLists(id, answer.value);
          else this.workspace.sumpProblem(id, answer.problem);
        },
        (error: unknown) =>
          this.workspace.sumpProblem(id, error instanceof Error ? error.message : String(error)),
      )
      .finally(() => this.asking.delete(id));
    this.asking.set(id, done);
    return done;
  }

  /** Pass every `intervalMs`, until `stop`. */
  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.pass(), this.deps.intervalMs ?? 60_000);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
