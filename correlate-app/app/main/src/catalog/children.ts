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
 *     uninstalling     (unchanged)     spinner (busy, as the store's mark)
 *     no answer        unchanged       grey, "unknown"
 *
 * A child the parent no longer lists is retired only after a delete that
 * succeeded (`provision/manage.ts`), never here. A listed child the catalog
 * does not know yet (created from another window or machine) is recorded as
 * a sub-Sump of that parent, and joins the parent's project when it is in
 * none (`adopt`).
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

/** The sub-Sumps' states, from their parents' reports. */
export class ChildReports {
  private readonly shownById = new Map<string, ShownChild>();

  constructor(private readonly deps: ChildReportsDeps) {}

  /** A sub-Sump's shown state; "unknown" until its parent has answered. */
  shown(id: string): ShownChild | undefined {
    const entry = this.deps.catalog.get(id);
    if (entry?.kind !== "child" || entry.retiredAt !== undefined) return undefined;
    const got = this.shownById.get(id);
    if (got) return { ...got };
    const parent = this.parentName(entry.parentId as string);
    return { state: "unknown", reason: `${parent} has not reported it yet` };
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
    const extra = { stream: child.stream, version: child.version ?? null };
    const current = lifecycle.get(id)?.state;
    if (current === "retired") return { state: "unknown", reason: "retired", ...extra };
    if (child.state === "provisioning") {
      if (current === undefined) lifecycle.provision(id, `${parent} reports it provisioning`);
      return { state: "provisioning", reason: `${parent} is provisioning it`, ...extra };
    }
    if (child.state === "active") {
      if (current === "provisioning") lifecycle.move(id, "active", `${parent} reports it active`);
      else lifecycle.reachable(id, `${parent} reports it active`);
      return { state: "active", reason: `${parent} reports it active`, ...extra };
    }
    if (BUSY.has(child.state)) {
      return { state: "uninstalling", reason: `${parent} reports it ${child.state}`, ...extra };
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
