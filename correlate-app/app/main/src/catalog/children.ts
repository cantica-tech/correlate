/**
 * Sub-Sumps' states, as their parent reports them (FR-000324-sJpO9KMY,
 * br-SUMP-000011 and br-FED-000004-sJpO9KMY as narrowed for sub-Sumps;
 * design `docs/design/hierarchical-sumps.md` section 4.3).
 *
 * The app never probes a sub-Sump: when the health probe reads a parent, it
 * also reads the parent's `GET /children`, and each child it lists is mapped
 * onto the lifecycle (`lifecycle.ts`), unchanged:
 *
 *     parent reports   app state       shown
 *     provisioning     provisioning    spinner
 *     active           active          normal
 *     unreachable      unreachable     ⚠ grey, the parent's reason
 *     version-mismatch active          ⚠ grey, "needs upgrading"
 *     uninstalling     (unchanged)     spinner (busy, as the store's mark)
 *     upgrading        (unchanged)     spinner, "being upgraded" (FR-000338-sJpO9KMY)
 *     detaching        (unchanged)     spinner, "being detached" (FR-000339-sJpO9KMY)
 *     no answer        unchanged       grey, "unknown"
 *
 * A child the parent no longer lists is retired only after a delete that
 * succeeded (`provision/manage.ts`), never here. A listed child the catalog
 * does not know yet (created from another window or machine) is recorded as
 * a sub-Sump of that parent, and joins the parent's project when it is in
 * none (`adopt`).
 *
 * Replication (phase 2; design sections 5.4, 5.5 and 6): the parent also
 * reports, per child, its clock offset, its last contact, how far each
 * source was copied, the ranges the child trimmed before they were copied
 * (gaps), whether its version matches, and how many records it refused.
 * They are carried as they are (`replicationOf`); a parent too old to report
 * them leaves them unknown.
 */
import type { Catalog, SumpEntry } from "./catalog.js";
import type { Lifecycle } from "./lifecycle.js";

/** A sub-Sump as its parent lists it (`GET /children`; design section 9.1). */
export interface Child {
  /** `ch-<12 hex>`. */
  id: string;
  /** The parent's data stream it collects, `ssh:<user>@<host>:<port>`. */
  stream: string;
  host: string;
  ssh_user: string;
  ssh_port: number;
  sump_port: number;
  fluent_port?: number;
  /** Its folder on the host, `~/.correlate-sump-child-<parent id>`. */
  folder?: string;
  project?: string;
  owner?: string;
  parent_user?: string;
  created_at?: number;
  cut?: number;
  state: string;
  /** Why it is unreachable, as the parent says. */
  error: string | null;
  version: string | null;
  /** The child's clock minus the parent's, in ms; null while not measured. */
  clock_offset_ms?: number | null;
  /** When the parent last reached it (ms). */
  last_contact_at?: number | null;
  /** Per `<source>:<kind>`, the time (ms) of the last record the parent copied. */
  replicated_until?: Record<string, number>;
  /** Ranges (ms) the child trimmed before the parent copied them; never filled. */
  gaps?: ChildGap[];
  /** Whether its version is the parent's; false: the parent stopped copying (`version-mismatch`). */
  version_ok?: boolean;
  /** Records the parent's checks refused. */
  dropped?: number;
  /**
   * Its port refused the parent's forward, the SSH host having answered: the
   * audit's "absent" once confirmed (br-SUMP-000005, REQ-000105-sJpO9KMY).
   */
  port_refused?: boolean;
}

/** A range of a source's records the child trimmed before its parent copied them (design 5.5). */
export interface ChildGap {
  source: string;
  kind: string;
  /** From (ms). */
  from: number;
  /** To (ms). */
  to: number;
}

/**
 * How a sub-Sump's data reaches its parent (design sections 5.4 and 5.5);
 * each part null (or empty) when the parent does not report it.
 */
export interface ChildReplication {
  /** The child's clock minus the parent's, in ms. */
  clockOffsetMs: number | null;
  /** When the parent last reached it (ms). */
  lastContactAt: number | null;
  /** The time (ms) of the last record copied, the latest of its sources'. */
  replicatedUntil: number | null;
  /** Records lost: trimmed by the child before they were copied. */
  gaps: ChildGap[];
  /** Records the parent's checks refused. */
  dropped: number;
}

/** How a sub-Sump is shown: its parent's report mapped, or "unknown" while the parent is silent. */
export type ShownChildState =
  | "provisioning"
  | "active"
  | "unreachable"
  | "uninstalling"
  | "unknown";

/** A sub-Sump's shown state and why. */
export interface ShownChild {
  state: ShownChildState;
  reason: string;
  /** The parent's data stream it collects, when the parent listed it. */
  stream?: string;
  /** Its version, as the parent reports it. */
  version?: string | null;
  /** Its version is not the parent's: the parent stopped copying its records (design section 6). */
  needsUpgrade?: boolean;
  /** How its data reaches its parent, when the parent reports it. */
  replication?: ChildReplication;
  /** While busy (shown `uninstalling`): what its parent is doing, "being upgraded" (FR-000338-sJpO9KMY). */
  busy?: string;
  /** The host it runs on, as the catalog has it (FR-000339-sJpO9KMY: named in Keep Running on Its Own…). */
  host?: string;
}

/** What the reports work with. */
export interface ChildReportsDeps {
  catalog: Catalog;
  lifecycle: Lifecycle;
  /**
   * A listed child is in the catalog (just recorded, or already there): put it
   * under its parent in the parent's project when it is in no project.
   */
  adopt?: (child: SumpEntry, parentId: string) => void;
  /** Something shown changed: tell the windows. */
  changed?: () => void;
  /** Where findings are logged. */
  logger?: { info(message: string): void };
}

/** The parent's states the app shows as busy (a spinner), as the store's `uninstalling` mark. */
const BUSY = new Set(["uninstalling", "upgrading", "detaching"]);

/** What a busy sub-Sump's node says, per the parent's state (FR-000338, FR-000339-sJpO9KMY). */
const BUSY_SAID: Record<string, string> = {
  uninstalling: "being uninstalled",
  upgrading: "being upgraded",
  detaching: "being detached",
};

/** The sub-Sumps' states, from their parents' reports. */
export class ChildReports {
  private readonly shownById = new Map<string, ShownChild>();

  constructor(private readonly deps: ChildReportsDeps) {}

  /** A sub-Sump's shown state; "unknown" until its parent has answered. */
  shown(id: string): ShownChild | undefined {
    const entry = this.deps.catalog.get(id);
    if (entry?.kind !== "child" || entry.retiredAt !== undefined) return undefined;
    const host = entry.host ? { host: entry.host } : {};
    const got = this.shownById.get(id);
    if (got) return { ...got, ...host };
    const parent = this.parentName(entry.parentId as string);
    return { state: "unknown", reason: `${parent} has not reported it yet`, ...host };
  }

  /**
   * One child as its parent just answered it (FR-000338-sJpO9KMY: `POST
   * /children/{id}/upgrade` answers the child, recreated): mapped as a
   * `GET /children` listing maps it, the parent's other children left as
   * they are.
   */
  reportChild(parentId: string, child: Child): void {
    const parent = this.deps.catalog.get(parentId);
    if (!parent || parent.kind === "child") return;
    if (!child || typeof child.id !== "string" || typeof child.host !== "string") return;
    const entry = this.record(parentId, child);
    if (!entry) return;
    const next = this.apply(entry.id, child, this.parentName(parentId));
    const before = this.shownById.get(entry.id);
    this.shownById.set(entry.id, next);
    if (JSON.stringify(before) !== JSON.stringify(next)) this.deps.changed?.();
  }

  /**
   * A parent's `GET /children` answer, or `null` when it did not answer:
   * each child mapped onto the lifecycle, the unknown ones recorded.
   */
  report(parentId: string, children: readonly Child[] | null): void {
    const { catalog } = this.deps;
    const parent = catalog.get(parentId);
    if (!parent || parent.kind === "child") return;
    let changed = false;
    const show = (id: string, next: ShownChild) => {
      const before = this.shownById.get(id);
      if (JSON.stringify(before) !== JSON.stringify(next)) changed = true;
      this.shownById.set(id, next);
    };
    const name = this.parentName(parentId);
    if (children === null) {
      for (const e of catalog.childrenOf(parentId))
        show(e.id, {
          ...this.shownById.get(e.id),
          state: "unknown",
          reason: `${name} does not answer`,
        });
    } else {
      const listed = new Set<string>();
      for (const child of children) {
        if (!child || typeof child.id !== "string" || typeof child.host !== "string") continue;
        const entry = this.record(parentId, child);
        if (!entry) continue;
        listed.add(entry.id);
        show(entry.id, this.apply(entry.id, child, name));
        this.deps.adopt?.(entry, parentId);
      }
      // Not listed: left as it is (retired only by a delete that succeeded).
      for (const e of catalog.childrenOf(parentId))
        if (!listed.has(e.id))
          show(e.id, { state: "unknown", reason: `${name} does not list it any more` });
    }
    if (changed) this.deps.changed?.();
  }

  /** The catalog's entry for a listed child: updated, or recorded if new. */
  private record(parentId: string, child: Child): SumpEntry | undefined {
    const { catalog } = this.deps;
    const known = catalog.childOf(parentId, child.id);
    if (known && known.sumpPort === child.sump_port && known.host === child.host) return known;
    try {
      const entry = catalog.recordChild({
        parentId,
        childId: child.id,
        host: child.host,
        sumpPort: child.sump_port,
      });
      if (!known)
        this.deps.logger?.info(`sub-Sump ${child.id} of ${parentId} recorded as ${entry.id}`);
      return entry;
    } catch (error) {
      this.deps.logger?.info(
        `sub-Sump ${child.id} of ${parentId} not recorded: ${(error as Error).message}`,
      );
      return known;
    }
  }

  /** Map the parent's state onto the lifecycle (unchanged transitions); what is shown. */
  private apply(id: string, child: Child, parent: string): ShownChild {
    const { lifecycle } = this.deps;
    const replication = replicationOf(child);
    const extra = {
      stream: child.stream,
      version: child.version ?? null,
      ...(replication ? { replication } : {}),
    };
    const current = lifecycle.get(id)?.state;
    if (current === "retired") return { state: "unknown", reason: "retired", ...extra };
    if (child.state === "provisioning") {
      if (current === undefined) lifecycle.provision(id, `${parent} reports it provisioning`);
      return { state: "provisioning", reason: `${parent} is provisioning it`, ...extra };
    }
    // A child of another version answers (the parent read its version): it
    // is reachable, but the parent stopped copying its records (design 6).
    const mismatch = child.state === "version-mismatch";
    if (child.state === "active" || mismatch) {
      const said = mismatch ? `${parent} reports its version does not match` : undefined;
      if (current === "provisioning")
        lifecycle.move(id, "active", said ?? `${parent} reports it active`);
      else lifecycle.reachable(id, said ?? `${parent} reports it active`);
      if (mismatch || child.version_ok === false)
        return {
          state: "active",
          reason: `needs upgrading: ${child.version ? `it runs ${child.version}, ` : ""}not ${parent}'s version, so ${parent} does not copy its records`,
          needsUpgrade: true,
          ...extra,
        };
      return { state: "active", reason: `${parent} reports it active`, ...extra };
    }
    if (BUSY.has(child.state)) {
      return {
        state: "uninstalling",
        reason: `${parent} reports it ${child.state}`,
        busy: BUSY_SAID[child.state] ?? `being ${child.state}`,
        ...extra,
      };
    }
    // unreachable, and any state this app does not know yet: not usable, the parent's reason.
    const reason = child.error
      ? child.error
      : child.state === "unreachable"
        ? `${parent} cannot reach it`
        : `${parent} reports it ${child.state}`;
    if (current !== "provisioning") lifecycle.unreachable(id, reason);
    return { state: "unreachable", reason, ...extra };
  }

  private parentName(parentId: string): string {
    return this.deps.catalog.get(parentId)?.name ?? parentId;
  }
}

/** A finite number, or null. */
function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * A child's replication as its parent reports it, read defensively: a field
 * missing or malformed is unknown (null, or no gap); none at all (a parent
 * from before replication) gives `undefined`.
 */
export function replicationOf(child: Child): ChildReplication | undefined {
  const raw = child as unknown as Record<string, unknown>;
  const keys = ["clock_offset_ms", "last_contact_at", "replicated_until", "gaps", "dropped"];
  if (!keys.some((k) => raw[k] !== undefined && raw[k] !== null)) return undefined;
  const until = raw.replicated_until;
  const times =
    until && typeof until === "object" && !Array.isArray(until)
      ? Object.values(until).filter((t): t is number => num(t) !== null)
      : [];
  const gaps = Array.isArray(raw.gaps)
    ? (raw.gaps as unknown[]).flatMap((g) => {
        const gap = (g ?? {}) as Record<string, unknown>;
        const from = num(gap.from);
        const to = num(gap.to);
        if (from === null || to === null) return [];
        return [
          {
            source: typeof gap.source === "string" ? gap.source : "",
            kind: typeof gap.kind === "string" ? gap.kind : "",
            from,
            to,
          },
        ];
      })
    : [];
  return {
    clockOffsetMs: num(raw.clock_offset_ms),
    lastContactAt: num(raw.last_contact_at),
    replicatedUntil: times.length > 0 ? Math.max(...times) : null,
    gaps,
    dropped: Math.max(0, num(raw.dropped) ?? 0),
  };
}

/** Where a sub-Sump is reached directly, for Reconnect… once it is orphaned. */
export interface ChildAddress {
  /** `user@host`, or the host alone when its SSH user is not known. */
  target: string;
  sshPort: number;
  sumpPort: number;
}

/**
 * Where an orphaned sub-Sump is reached directly, for Reconnect…
 * (FR-000341-sJpO9KMY; design sections 3 and 4.4): its host and port, from
 * the catalog, and the SSH user and port of the stream it collects
 * (`ssh:<user>@<host>:<port>`, as its parent last listed it) when known.
 * Undefined for an entry that is not a sub-Sump.
 */
export function childAddress(
  entry: Pick<SumpEntry, "kind" | "host" | "sumpPort"> | undefined,
  stream?: string,
): ChildAddress | undefined {
  if (entry?.kind !== "child" || !entry.host) return undefined;
  const m = stream ? /^ssh:([^@\s]+)@(.+):(\d+)$/.exec(stream) : null;
  const port = m ? Number(m[3]) : 22;
  return {
    target: m ? `${m[1]}@${entry.host}` : entry.host,
    sshPort: Number.isInteger(port) && port >= 1 && port <= 65535 ? port : 22,
    sumpPort: entry.sumpPort,
  };
}

/** The parent's `GET /children` answer's children, or `null` when it is not one. */
export function childrenOf(answer: unknown): Child[] | null {
  const list = (answer as { children?: unknown } | null)?.children;
  return Array.isArray(list) ? (list as Child[]) : null;
}

/**
 * Whether a sub-Sump marked `uninstalling` is still on its host, from its
 * parent's `GET /children/{id}` reply (recovery at start, br-SUMP-000004):
 * listed, gone (404), or not known (the parent did not answer).
 */
export function childHostState(
  reply: { ok: true; value: unknown } | { ok: false; error: { kind: string; status?: number } },
): "there" | "gone" | "unknown" {
  if (reply.ok) return "there";
  return reply.error.kind === "http" && reply.error.status === 404 ? "gone" : "unknown";
}
