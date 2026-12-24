/**
 * A Sump being upgraded (FEAT-000102-sJpO9KMY): known from its `/health`
 * answer's `upgrading` (announced by the app upgrading it, for every user
 * of the Sump) or from this app's own Upgrade…. While a Sump is being
 * upgraded, the views on it are paused: their requests wait here instead
 * of failing, and the recording on it pauses; when the Sump answers again
 * without the notice, they resume.
 *
 * The notice is kept while the Sump does not answer (its container being
 * recreated) and forgotten when it answers without one, when this app's
 * upgrade ends, or after `UPGRADE_NOTICE_MS` in any case.
 */

/** An upgrade under way, as shown to the user. */
export interface UpgradeNotice {
  /** The version the Sump is upgraded to. */
  to: string;
  /** Who upgrades it. */
  by: string;
  /** When the upgrade started (ISO 8601). */
  since: string;
}

/** How long a notice holds at most: the upgrade's own limit (`TOP_UPGRADE_TIMEOUT_MS`). */
export const UPGRADE_NOTICE_MS = 20 * 60_000;

/** A notice from a `/health` answer, or null when it has none. */
export function noticeOf(health: unknown): UpgradeNotice | null {
  const u = (health as { upgrading?: unknown } | null)?.upgrading as
    | Record<string, unknown>
    | undefined;
  if (!u || typeof u !== "object") return null;
  const { to, by, since } = u;
  if (typeof to !== "string" || !to || typeof by !== "string" || !by) return null;
  return { to, by, since: typeof since === "string" ? since : new Date().toISOString() };
}

/** How a notice is said: "being upgraded to 0.1.10 by alice". */
export function noticeText(notice: UpgradeNotice): string {
  return `being upgraded to ${notice.to} by ${notice.by}`;
}

/** The Sumps being upgraded, by Sump ID. */
export class SumpUpgrades {
  private readonly notices = new Map<string, { notice: UpgradeNotice; at: number }>();
  private readonly waiting = new Map<string, (() => void)[]>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(
    private readonly options: {
      /** Told when a Sump's notice comes or goes (null: resumed). */
      changed?: (id: string, notice: UpgradeNotice | null) => void;
      now?: () => number;
      limitMs?: number;
    } = {},
  ) {}

  private now(): number {
    return (this.options.now ?? Date.now)();
  }

  /** `id`'s notice, if an upgrade is under way. */
  get(id: string): UpgradeNotice | null {
    const held = this.notices.get(id);
    if (!held) return null;
    if (this.now() - held.at > (this.options.limitMs ?? UPGRADE_NOTICE_MS)) {
      this.clear(id);
      return null;
    }
    return held.notice;
  }

  /** Every notice under way, by Sump ID. */
  all(): Record<string, UpgradeNotice> {
    const out: Record<string, UpgradeNotice> = {};
    for (const id of [...this.notices.keys()]) {
      const notice = this.get(id);
      if (notice) out[id] = notice;
    }
    return out;
  }

  /** A notice for `id`: from its `/health`, or this app's own upgrade starting. */
  set(id: string, notice: UpgradeNotice): void {
    const was = this.notices.get(id)?.notice;
    this.notices.set(id, {
      notice,
      at: was ? (this.notices.get(id)?.at ?? this.now()) : this.now(),
    });
    if (!was) {
      // Forgotten at the limit even if nothing else ends it.
      const timer = setTimeout(() => this.get(id), (this.options.limitMs ?? UPGRADE_NOTICE_MS) + 1);
      timer.unref?.();
      this.timers.set(id, timer);
    }
    if (!was || was.to !== notice.to || was.by !== notice.by) this.options.changed?.(id, notice);
  }

  /** A `/health` answer of `id`: its notice taken, or, without one, the upgrade over. */
  seen(id: string, health: unknown): void {
    const notice = noticeOf(health);
    if (notice) this.set(id, notice);
    else this.clear(id);
  }

  /** `id`'s upgrade over: the views waiting on it resume. */
  clear(id: string): void {
    if (!this.notices.delete(id)) return;
    clearTimeout(this.timers.get(id));
    this.timers.delete(id);
    for (const resume of this.waiting.get(id) ?? []) resume();
    this.waiting.delete(id);
    this.options.changed?.(id, null);
  }

  /** Resolves at once when `id` is not being upgraded, else when its upgrade is over. */
  wait(id: string): Promise<void> {
    if (!this.get(id)) return Promise.resolve();
    return new Promise((resume) => {
      const list = this.waiting.get(id) ?? [];
      list.push(resume);
      this.waiting.set(id, list);
    });
  }
}

/** The notices under way, `{ [sumpId]: UpgradeNotice }`, asked by a window. */
export const SUMP_UPGRADES_CHANNEL = "sump:upgrades";
/** The same, sent to every window when one comes or goes. */
export const SUMP_UPGRADES_EVENT = "sump:upgradesChanged";
