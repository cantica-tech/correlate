/**
 * A template and a Sump (FEAT-000096-sJpO9KMY): Save as Template… copies a
 * Sump's setup into a template (REQ-000113-sJpO9KMY), and a new Sump is set
 * up from one (REQ-000114-sJpO9KMY). Both go through the Sump's session, as
 * any of the app's calls do (br-CONN-000008-sJpO9KMY).
 */
import type { SumpReply, SumpRequestMessage } from "../sump/ipc.js";
import {
  EVENT_STATE_FIELDS,
  type SumpTemplate,
  streamLabel,
  type TemplateEvent,
  type TemplateFollowed,
  type TemplateStream,
} from "./template.js";

/** A call to Sump `message.sump` through its session. */
export type SumpCall = (message: SumpRequestMessage) => Promise<SumpReply>;

/** A stream as `GET /streams` lists it: the fields a template reads. */
export interface ListedStream {
  id: string;
  kind: string;
  user?: string | null;
  host?: string | null;
  port?: number | null;
  server?: string;
  followed?: { containers?: string[]; services?: string[] };
  /** Collected by a sub-Sump: not this Sump's own to copy. */
  secondary?: unknown;
}

/** A refused call's reason, in the Sump's words when it gave some. */
export function refusal(reply: Extract<SumpReply, { ok: false }>): string {
  const error = reply.error;
  if (error.kind === "http") {
    const detail = error.detail as { detail?: unknown } | string | undefined;
    const said = typeof detail === "string" ? detail : detail?.detail;
    if (typeof said === "string" && said.trim()) return said;
  }
  return error.message;
}

/** A Sump's answer, or why there is none. */
export async function ask<T>(
  call: SumpCall,
  sump: string,
  method: SumpRequestMessage["method"],
  path: string,
  body?: unknown,
): Promise<{ ok: true; value: T } | { ok: false; message: string }> {
  const reply = await call({ sump, method, path, ...(body === undefined ? {} : { body }) });
  return reply.ok ? { ok: true, value: reply.value as T } : { ok: false, message: refusal(reply) };
}

/** What a listed stream follows. */
export function followedOf(stream: ListedStream): TemplateFollowed {
  return {
    containers: [...(stream.followed?.containers ?? [])],
    services: [...(stream.followed?.services ?? [])],
  };
}

/** A listed stream as a template holds it; undefined for one a template does not copy. */
export function templateStream(stream: ListedStream): TemplateStream | undefined {
  if (stream.secondary) return undefined;
  if (stream.kind === "ssh" && stream.host) {
    return {
      kind: "ssh",
      target: stream.user ? `${stream.user}@${stream.host}` : stream.host,
      port: stream.port ?? 22,
      followed: followedOf(stream),
    };
  }
  if (stream.kind === "logsump" && stream.server && stream.host) {
    return {
      kind: "logsump",
      url: stream.server,
      dockerHost: stream.host,
      followed: followedOf(stream),
    };
  }
  return undefined;
}

/** An event as the Sump answers it, reduced to its definition. */
export function templateEvent(event: Record<string, unknown>): TemplateEvent {
  const kept: Record<string, unknown> = { ...event };
  for (const field of EVENT_STATE_FIELDS) delete kept[field];
  return kept as TemplateEvent;
}

/**
 * What Sump `sump` holds, as a template named `name` (decision 2): its
 * ports, its data sources (a log-sump's key never: the Sump never sends it),
 * what its own stream follows, and its events' definitions. The image is
 * this version's, since a Sump does not say which it runs; it can be changed
 * afterwards.
 */
export async function captureTemplate(
  call: SumpCall,
  sump: { id: string; sumpPort: number; sshPort?: number },
  name: string,
): Promise<
  { ok: true; value: Omit<SumpTemplate, "id" | "createdAt"> } | { ok: false; message: string }
> {
  const streams = await ask<{ streams: ListedStream[] }>(call, sump.id, "GET", "/streams");
  if (!streams.ok) return { ok: false, message: `Its data sources: ${streams.message}` };
  const events = await ask<{ events: Record<string, unknown>[] }>(call, sump.id, "GET", "/events");
  if (!events.ok) return { ok: false, message: `Its events: ${events.message}` };
  const listed = streams.value.streams ?? [];
  const self = listed.find((s) => s.kind === "self");
  return {
    ok: true,
    value: {
      name,
      image: { kind: "default" },
      sumpPort: sump.sumpPort,
      sshPort: sump.sshPort ?? 22,
      selfFollowed: self ? followedOf(self) : null,
      streams: listed.map(templateStream).filter((s): s is TemplateStream => s !== undefined),
      events: (events.value.events ?? []).map(templateEvent),
    },
  };
}

/** What applying a template did: each part set up, and each part that was not and why. */
export interface Applied {
  applied: string[];
  failed: string[];
}

/** Whether `followed` names anything. */
export function anyFollowed(followed: TemplateFollowed): boolean {
  return followed.containers.length + followed.services.length > 0;
}

/** A stream's path in the Sump's API. */
export const streamPath = (id: string) => `/streams/${encodeURIComponent(id)}`;

/**
 * Set template `template` up on Sump `sump` (decisions 4 and 5): each data
 * stream added and what it follows set, what is collected on the Sump's own host
 * set, and each event created. A log-sump stream needs its key, which a
 * template never holds: it is listed as not set up. Each refused part is
 * listed with the Sump's reason; the rest is applied, and nothing applied is
 * undone. The ports and the image are Add Log Sump…'s, not this.
 */
export async function applyTemplate(
  call: SumpCall,
  sump: string,
  template: SumpTemplate,
): Promise<Applied> {
  const done: Applied = { applied: [], failed: [] };
  const follow = async (id: string, label: string, followed: TemplateFollowed) => {
    if (!anyFollowed(followed)) return;
    const set = await ask(call, sump, "PUT", `${streamPath(id)}/followed`, followed);
    if (set.ok) done.applied.push(`what is collected on ${label}`);
    else done.failed.push(`what is collected on ${label}: ${set.message}`);
  };
  if (template.selfFollowed && anyFollowed(template.selfFollowed)) {
    const listed = await ask<{ streams: ListedStream[] }>(call, sump, "GET", "/streams");
    const self = listed.ok ? listed.value.streams?.find((s) => s.kind === "self") : undefined;
    if (self) await follow(self.id, "the Sump's own host", template.selfFollowed);
    else
      done.failed.push(
        `what is collected on the Sump's own host: ${listed.ok ? "it does not collect its own host" : listed.message}`,
      );
  }
  for (const stream of template.streams) {
    const label = `data source ${streamLabel(stream)}`;
    if (stream.kind === "logsump") {
      done.failed.push(`${label}: it needs its API key; add it with Add Data Source…`);
      continue;
    }
    const added = await ask<{ id: string }>(call, sump, "POST", "/streams", {
      target: stream.target,
      port: stream.port,
    });
    if (!added.ok) {
      done.failed.push(`${label}: ${added.message}`);
      continue;
    }
    done.applied.push(label);
    await follow(added.value.id, label, stream.followed);
  }
  for (const event of template.events) {
    const label = `event ${event.name}`;
    const made = await ask(call, sump, "POST", "/events", event);
    if (made.ok) done.applied.push(label);
    else done.failed.push(`${label}: ${made.message}`);
  }
  return done;
}

/**
 * The notifications for template `name` applied to Sump `label`: one line
 * saying what was set up, then one per part that was not (decision 5).
 */
export function appliedNotices(name: string, label: string, done: Applied): string[] {
  const head =
    done.failed.length === 0
      ? `Template ${name} set up on ${label}`
      : `Template ${name} set up on ${label}, except ${done.failed.length} part${done.failed.length === 1 ? "" : "s"}`;
  return [head, ...done.failed.map((f) => `Not set up on ${label} from ${name}: ${f}`)].map((t) =>
    t.length > 500 ? `${t.slice(0, 497)}...` : t,
  );
}
