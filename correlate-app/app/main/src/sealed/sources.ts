/**
 * What a Sump collects and watches, in an encrypted project file
 * (FR-000455, FR-000457-sJpO9KMY): its data sources with what each collects,
 * and its events' definitions, read from the Sump at export and set up for
 * the person who imports them. No secret: a log-sump server's API key is
 * never given back by a Sump, so it is asked for again.
 */
import {
  type Applied,
  anyFollowed,
  ask,
  followedOf,
  type ListedStream,
  type SumpCall,
  streamPath,
  templateEvent,
  templateStream,
} from "../templates/sump.js";
import {
  followedProblem,
  isText,
  streamLabel,
  type TemplateEvent,
  type TemplateFollowed,
  type TemplateStream,
  templateEventProblem,
  templateStreamProblem,
} from "../templates/template.js";

/** A data source, with the ID the events name it by. */
export type SealedStream = TemplateStream & { id: string };

/** `sources.json`. */
export interface SealedSources {
  /** What is collected on the Sump's own host; null when it has no stream of its own. */
  self: { id: string; followed: TemplateFollowed } | null;
  streams: SealedStream[];
}

/** What a Sump collects and watches. */
export interface SumpSetup {
  sources: SealedSources;
  events: TemplateEvent[];
}

/** Why `value` is not a `sources.json`, or undefined. */
export function sourcesProblem(value: unknown): string | undefined {
  const v = (value ?? {}) as Partial<SealedSources>;
  if (!Array.isArray(v.streams)) return "its data sources are not a list";
  for (const s of v.streams) {
    const problem = templateStreamProblem(s);
    if (problem) return problem;
    if (!isText((s as SealedStream).id)) return "a data source needs its ID";
  }
  if (v.self === null) return undefined;
  if (!v.self || !isText(v.self.id)) return "what its own host collects is damaged";
  return followedProblem(v.self.followed);
}

/** Why `value` is not an `events.json`, or undefined. */
export function eventsProblem(value: unknown): string | undefined {
  if (!Array.isArray(value)) return "its events are not a list";
  for (const e of value) {
    const problem = templateEventProblem(e);
    if (problem) return problem;
  }
  return undefined;
}

/** Read what Sump `sump` collects and watches for this user, or why it could not be read. */
export async function readSetup(
  call: SumpCall,
  sump: string,
): Promise<{ ok: true; value: SumpSetup } | { ok: false; message: string }> {
  const [streams, events] = await Promise.all([
    ask<{ streams: ListedStream[] }>(call, sump, "GET", "/streams"),
    ask<{ events: Record<string, unknown>[] }>(call, sump, "GET", "/events"),
  ]);
  if (!streams.ok) return streams;
  if (!events.ok) return events;
  const listed = streams.value.streams ?? [];
  const self = listed.find((s) => s.kind === "self");
  return {
    ok: true,
    value: {
      sources: {
        self: self ? { id: self.id, followed: followedOf(self) } : null,
        streams: listed.flatMap((s) => {
          const stream = templateStream(s);
          return stream ? [{ ...stream, id: s.id }] : [];
        }),
      },
      events: (events.value.events ?? []).map(templateEvent),
    },
  };
}

/** Whether `listed` is the same source as `stream`, for this user. */
function same(listed: ListedStream, stream: SealedStream): boolean {
  const there = templateStream(listed);
  if (there?.kind === "ssh" && stream.kind === "ssh")
    return there.target === stream.target && there.port === stream.port;
  if (there?.kind === "logsump" && stream.kind === "logsump")
    return there.url === stream.url && there.dockerHost === stream.dockerHost;
  return false;
}

/**
 * Set `setup` up on Sump `sump` for this user: each data source and event
 * they do not have there yet, `apiKeys` giving a log-sump server's key by its
 * address. What they have already is left as it is. A part the Sump refuses
 * is listed with its reason, and the rest is still done.
 */
export async function applySetup(
  call: SumpCall,
  sump: string,
  setup: SumpSetup,
  apiKeys: Readonly<Record<string, string>> = {},
): Promise<Applied> {
  const done: Applied = { applied: [], failed: [] };
  const listed = await ask<{ streams: ListedStream[] }>(call, sump, "GET", "/streams");
  if (!listed.ok) return { applied: [], failed: [`its data sources: ${listed.message}`] };
  const there = listed.value.streams ?? [];
  /** A source's ID where it was exported from, and here: another user's source has one of its own. */
  const here = new Map<string, string>();
  const follow = async (id: string, label: string, followed: TemplateFollowed) => {
    if (!anyFollowed(followed)) return;
    const set = await ask(call, sump, "PUT", `${streamPath(id)}/followed`, followed);
    if (set.ok) done.applied.push(`what is collected on ${label}`);
    else done.failed.push(`what is collected on ${label}: ${set.message}`);
  };
  const self = there.find((s) => s.kind === "self");
  if (setup.sources.self && self) {
    here.set(setup.sources.self.id, self.id);
    if (!anyFollowed(followedOf(self)))
      await follow(self.id, "the Sump's own host", setup.sources.self.followed);
  }
  for (const stream of setup.sources.streams) {
    const label = `data source ${streamLabel(stream)}`;
    const known = there.find((s) => same(s, stream));
    if (known) {
      here.set(stream.id, known.id);
      continue;
    }
    const apiKey = stream.kind === "logsump" ? apiKeys[stream.url]?.trim() : undefined;
    if (stream.kind === "logsump" && !apiKey) {
      done.failed.push(`${label}: it needs its API key; add it with Add Data Source…`);
      continue;
    }
    const added = await ask<{ id: string }>(
      call,
      sump,
      "POST",
      "/streams",
      stream.kind === "ssh"
        ? { target: stream.target, port: stream.port }
        : { kind: "logsump", url: stream.url, api_key: apiKey, docker_host: stream.dockerHost },
    );
    if (!added.ok) {
      done.failed.push(`${label}: ${added.message}`);
      continue;
    }
    here.set(stream.id, added.value.id);
    done.applied.push(label);
    await follow(added.value.id, label, stream.followed);
  }
  if (setup.events.length === 0) return done;
  const events = await ask<{ events: { name?: string }[] }>(call, sump, "GET", "/events");
  if (!events.ok) return { ...done, failed: [...done.failed, `its events: ${events.message}`] };
  const names = new Set((events.value.events ?? []).map((e) => e.name));
  for (const event of setup.events) {
    if (names.has(event.name)) continue;
    const label = `event ${event.name}`;
    const body = { ...event, stream: here.get(event.stream) ?? event.stream };
    const made = await ask(call, sump, "POST", "/events", body);
    if (made.ok) done.applied.push(label);
    else done.failed.push(`${label}: ${made.message}`);
  }
  return done;
}
