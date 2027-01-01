/**
 * A Sump template (FEAT-000096-sJpO9KMY, REQ-000113-sJpO9KMY): what New Log
 * Sump… asks for and what is then set up on the new Sump. It holds the
 * image choice, the Sump and SSH ports, the data sources and what they
 * follow, and the events' definitions; never the Sump's host, an SSH user, a
 * key or any secret, so a template can be shown and exported safely
 * (decision 1). A template is not linked to the Sumps made from it.
 */

/** The image a Sump made from the template runs, as Add Log Sump… offers it. */
export type TemplateImage =
  | { kind: "default" }
  | { kind: "registry"; ref: string }
  | { kind: "file"; path: string };

/** What a data source follows. */
export interface TemplateFollowed {
  containers: string[];
  services: string[];
}

/**
 * A data source to add: over SSH (`target` `user@host` or `host`, `port`),
 * or a log-sump Docker host (`url`, `dockerHost`; its API key never kept).
 */
export type TemplateStream =
  | { kind: "ssh"; target: string; port: number; followed: TemplateFollowed }
  | {
      kind: "logsump";
      url: string;
      dockerHost: string;
      followed: TemplateFollowed;
    };

/**
 * An event's definition, as `POST /events` takes it (the app's `EventSpec`):
 * `name` and `stream` checked here, the rest checked by the Sump on apply.
 */
export interface TemplateEvent {
  name: string;
  stream: string;
  [field: string]: unknown;
}

/** A template. */
export interface SumpTemplate {
  /** `tpl-<12 hex>`, made when saved. */
  id: string;
  /** Unique among the templates, case ignored. */
  name: string;
  createdAt: string;
  image: TemplateImage;
  /** The Sump's HTTP port on its host. */
  sumpPort: number;
  /** The SSH port of the host (remote Sumps only). */
  sshPort: number;
  /** What the Sump's own stream (`self`) follows; null when it has none. */
  selfFollowed: TemplateFollowed | null;
  streams: TemplateStream[];
  events: TemplateEvent[];
}

/** The longest name a template may have. */
export const NAME_MAX = 80;

/** The fields an event has on a Sump but not in its definition: dropped when saved. */
export const EVENT_STATE_FIELDS = [
  "id",
  "owner",
  "version",
  "status",
  "trigger_count",
  "trigger_detail",
  "triggered_at",
  "next_due",
  "warnings",
] as const;

/** Whether `value` is a TCP port, 1-65535. */
export function isPort(value: unknown): value is number {
  return Number.isInteger(value) && (value as number) >= 1 && (value as number) <= 65535;
}

/** Whether `value` is non-blank text of at most `max` characters. */
export function isText(value: unknown, max = 512): value is string {
  return typeof value === "string" && value.trim() !== "" && value.length <= max;
}

/** Whether `value` is a plain object (not null, not a list). */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function namesProblem(value: unknown): boolean {
  return !Array.isArray(value) || value.some((n) => !isText(n, 256));
}

/** Why `value` is not a followed set, or undefined. */
export function followedProblem(value: unknown): string | undefined {
  if (!isRecord(value)) return "followed must be an object";
  if (namesProblem(value.containers)) return "followed containers must be names";
  if (namesProblem(value.services)) return "followed services must be names";
  return undefined;
}

/** Why `value` is not an image choice, or undefined. */
export function imageProblem(value: unknown): string | undefined {
  if (!isRecord(value)) return "the image choice is missing";
  if (value.kind === "default") return undefined;
  if (value.kind === "registry") {
    return isText(value.ref) ? undefined : "a registry image needs its reference";
  }
  if (value.kind === "file")
    return isText(value.path, 4096) ? undefined : "an image file needs its path";
  return "the image choice must be default, registry or file";
}

/** Why `value` is not a template's data source, or undefined. */
export function templateStreamProblem(value: unknown): string | undefined {
  if (!isRecord(value)) return "a data source must be an object";
  const followed = followedProblem(value.followed);
  if (followed) return followed;
  if (value.kind === "ssh") {
    if (!isText(value.target)) return "an SSH data source needs its target";
    if (!isPort(value.port)) return "an SSH data source's port must be 1-65535";
    return undefined;
  }
  if (value.kind === "logsump") {
    if (!isText(value.url, 2048)) return "a log-sump data source needs its server's URL";
    if (!isText(value.dockerHost)) return "a log-sump data source needs its Docker host";
    if ("apiKey" in value || "api_key" in value) return "a template never holds a key";
    return undefined;
  }
  return "a data source's kind must be ssh or logsump";
}

/** Why `value` is not a template's event, or undefined. */
export function templateEventProblem(value: unknown): string | undefined {
  if (!isRecord(value)) return "an event must be an object";
  if (!isText(value.name, 256)) return "an event needs its name";
  if (!isText(value.stream, 512)) return "an event needs its data source";
  return undefined;
}

/** Why `value` is not a template, or undefined when it is one. */
export function templateProblem(value: unknown): string | undefined {
  if (!isRecord(value)) return "a template must be an object";
  if (!isText(value.id, 64)) return "a template needs its id";
  if (!isText(value.name, NAME_MAX)) return `a template's name is 1 to ${NAME_MAX} characters`;
  if (!isText(value.createdAt, 64)) return "a template needs its creation time";
  const image = imageProblem(value.image);
  if (image) return image;
  if (!isPort(value.sumpPort)) return "the Sump port must be 1-65535";
  if (!isPort(value.sshPort)) return "the SSH port must be 1-65535";
  if (value.selfFollowed !== null) {
    const self = followedProblem(value.selfFollowed);
    if (self) return `the Sump's own stream: ${self}`;
  }
  if (!Array.isArray(value.streams)) return "a template's data sources must be a list";
  for (const s of value.streams) {
    const problem = templateStreamProblem(s);
    if (problem) return problem;
  }
  if (!Array.isArray(value.events)) return "a template's events must be a list";
  for (const e of value.events) {
    const problem = templateEventProblem(e);
    if (problem) return problem;
  }
  return undefined;
}

/** A stream's words in a notification or a list: `ssh user@host:22`, `log-sump host at url`. */
export function streamLabel(stream: TemplateStream): string {
  return stream.kind === "ssh"
    ? `${stream.target}:${stream.port}`
    : `log-sump ${stream.dockerHost} at ${stream.url}`;
}
