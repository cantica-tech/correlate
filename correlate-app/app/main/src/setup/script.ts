/**
 * Setup scripts (FEAT-000101-sJpO9KMY, FR-000397-sJpO9KMY): the setup
 * wizard's answers as a YAML file the user can read, edit, keep and run again
 * (`br-PROJ-000010-sJpO9KMY`). A script is data, never code: it is parsed,
 * checked whole, and every problem named before any step changes anything.
 * It holds no secret; a script carrying one is refused, and none is ever
 * written into one. A value it leaves out (the project's name, the host) is
 * asked for when it runs; with no key file, the app's own key is used. Its
 * data streams and events have the shapes Sump templates use
 * (`templates/template.ts`).
 */
import { parse, stringify } from "yaml";
import { checkName } from "../store/names.js";
import {
  followedProblem,
  imageProblem,
  isPort,
  isRecord,
  isText,
  type TemplateEvent,
  type TemplateFollowed,
  type TemplateImage,
  type TemplateStream,
  templateEventProblem,
  templateStreamProblem,
} from "../templates/template.js";

/** The script version this app writes and reads, under the key `correlate-setup`. */
export const SETUP_VERSION = 1;

/** The key a script's version is under: it also says what the file is. */
export const VERSION_KEY = "correlate-setup";

/** Where the script's Sump comes from. */
export type SetupWhere = "local" | "remote" | "join";

/**
 * The script's Sump. `local` installs one on this computer; `remote`
 * installs one on a host over SSH; `join` joins the one running on a host
 * (shared, or private with an access key asked for when it runs).
 */
export interface SetupSump {
  where: SetupWhere;
  /** The Sump's label in the project; the app's default when absent. */
  name?: string;
  /** `host` or `user@host` (remote and join); asked for when absent. */
  target?: string;
  sshPort: number;
  sumpPort: number;
  /** The SSH key's file (remote and join), never its content; the app's own key when absent. */
  keyFile?: string;
  /** The image a new Sump runs (local and remote). */
  image: TemplateImage;
  /** A private Sump (remote and join), with its log input port. */
  private: boolean;
  fluentPort?: number;
  /** A Sump template's name, set up on the new Sump (local and remote). */
  template?: string;
}

/** A setup script, checked. */
export interface SetupScript {
  project: string;
  sump: SetupSump;
  /** What the Sump's own stream follows; null to leave it as it is. */
  selfFollowed: TemplateFollowed | null;
  streams: TemplateStream[];
  events: TemplateEvent[];
}

/** What reading a script found: the script and the values to ask for, or every problem. */
export type SetupRead =
  | { ok: true; script: SetupScript; ask: string[] }
  | { ok: false; problems: string[] };

/** Field names a secret goes under, compared without case, `-` or `_`. */
const SECRET_KEYS = new Set([
  "key",
  "keypem",
  "privatekey",
  "passphrase",
  "password",
  "passwd",
  "secret",
  "token",
  "apikey",
  "accesskey",
  "accesstoken",
  "authorization",
]);

/** A PEM private key, wherever it is. */
const PEM = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/;

/** `value`'s secrets, as the paths where they are (`sump.passphrase`, `streams[0].apiKey`). */
export function secretsIn(value: unknown, path = ""): string[] {
  if (typeof value === "string") return PEM.test(value) ? [path || "the script"] : [];
  if (Array.isArray(value)) return value.flatMap((v, i) => secretsIn(v, `${path}[${i}]`));
  if (!isRecord(value)) return [];
  return Object.entries(value).flatMap(([k, v]) => {
    const at = path ? `${path}.${k}` : k;
    if (SECRET_KEYS.has(k.toLowerCase().replace(/[-_]/g, "")) && v !== null && v !== "")
      return [at];
    return secretsIn(v, at);
  });
}

/** The SSH target's form, as New Log Sump… checks it (`provision/plan.ts`). */
const TARGET = /^(?:[A-Za-z0-9._-]+@)?[A-Za-z0-9.-]+$/;

/** Check the script's Sump into `problems`; the values left out into `ask`. */
function readSump(raw: unknown, problems: string[], ask: string[]): SetupSump | undefined {
  if (!isRecord(raw)) {
    problems.push("sump: the script needs its Sump");
    return undefined;
  }
  const where = raw.where;
  if (where !== "local" && where !== "remote" && where !== "join") {
    problems.push("sump.where: must be local, remote or join");
    return undefined;
  }
  const port = (name: "sshPort" | "sumpPort" | "fluentPort", fallback: number): number => {
    const value = raw[name];
    if (value === undefined || value === null) return fallback;
    if (!isPort(value)) problems.push(`sump.${name}: must be 1-65535`);
    return value as number;
  };
  const sump: SetupSump = {
    where,
    sshPort: port("sshPort", 22),
    sumpPort: port("sumpPort", 8765),
    image: { kind: "default" },
    private: raw.private === true,
  };
  if (raw.private !== undefined && typeof raw.private !== "boolean")
    problems.push("sump.private: must be true or false");
  if (raw.name !== undefined) {
    if (isText(raw.name, 100)) sump.name = raw.name.trim();
    else problems.push("sump.name: must be 1 to 100 characters");
  }
  if (where !== "local") {
    if (raw.target === undefined || raw.target === null || raw.target === "")
      ask.push("sump.target");
    else if (typeof raw.target === "string" && TARGET.test(raw.target.trim()))
      sump.target = raw.target.trim();
    else problems.push('sump.target: must be "host" or "user@host"');
    // No key file: the app's own key, as New Log Sump… offers first.
    if (raw.keyFile !== undefined && raw.keyFile !== null && raw.keyFile !== "") {
      if (isText(raw.keyFile, 4096)) sump.keyFile = raw.keyFile;
      else problems.push("sump.keyFile: must be a file's path");
    }
    if (sump.private) {
      sump.fluentPort = port("fluentPort", 5141);
      if (sump.fluentPort === sump.sumpPort)
        problems.push("sump.fluentPort: the Sump port and the log input port must differ");
    }
  }
  if (where !== "join") {
    if (raw.image !== undefined) {
      const problem = imageProblem(raw.image);
      if (problem) problems.push(`sump.image: ${problem}`);
      else sump.image = raw.image as TemplateImage;
    }
    if (raw.template !== undefined) {
      if (isText(raw.template, 80)) sump.template = raw.template.trim();
      else problems.push("sump.template: must be a template's name");
    }
  } else {
    if (raw.image !== undefined) problems.push("sump.image: a joined Sump runs its own image");
    if (raw.template !== undefined) problems.push("sump.template: a joined Sump is set up already");
  }
  return sump;
}

/**
 * Read a script's text: YAML, of this version, every value checked, no
 * secret, and its project's name free beside `projects` (ignoring case).
 * Every problem is named; none stops the others from being found.
 */
export function readSetup(text: string, projects: Iterable<string>): SetupRead {
  let doc: unknown;
  try {
    doc = parse(text);
  } catch (error) {
    return { ok: false, problems: [`the script is not YAML: ${(error as Error).message}`] };
  }
  if (!isRecord(doc)) return { ok: false, problems: ["the script is not a setup script"] };
  const version = doc[VERSION_KEY];
  if (typeof version === "number" && version > SETUP_VERSION)
    return {
      ok: false,
      problems: [`the script was written by a newer correlate-app (version ${version})`],
    };
  if (version !== SETUP_VERSION)
    return { ok: false, problems: [`the script has no ${VERSION_KEY} version this app reads`] };

  const problems: string[] = secretsIn(doc).map(
    (at) => `${at}: a setup script never holds a secret; it is asked for when the script runs`,
  );
  const ask: string[] = [];
  const known = new Set([VERSION_KEY, "project", "sump", "selfFollowed", "streams", "events"]);
  for (const key of Object.keys(doc))
    if (!known.has(key)) problems.push(`${key}: not a setup field`);

  let project = "";
  if (doc.project === undefined || doc.project === null || doc.project === "") ask.push("project");
  else if (typeof doc.project !== "string") problems.push("project: must be a name");
  else {
    const check = checkName(doc.project, projects);
    if (check.ok) project = check.name;
    else problems.push(`project: ${check.reason}`);
  }

  const sump = readSump(doc.sump, problems, ask);

  let selfFollowed: TemplateFollowed | null = null;
  if (doc.selfFollowed !== undefined && doc.selfFollowed !== null) {
    const problem = followedProblem(doc.selfFollowed);
    if (problem) problems.push(`selfFollowed: ${problem}`);
    else selfFollowed = doc.selfFollowed as TemplateFollowed;
  }

  const list = <T>(
    name: "streams" | "events",
    problemOf: (v: unknown) => string | undefined,
  ): T[] => {
    const value = doc[name] ?? [];
    if (!Array.isArray(value)) {
      problems.push(`${name}: must be a list`);
      return [];
    }
    value.forEach((item, i) => {
      const problem = problemOf(item);
      if (problem) problems.push(`${name}[${i}]: ${problem}`);
    });
    return value as T[];
  };
  const streams = list<TemplateStream>("streams", templateStreamProblem);
  const events = list<TemplateEvent>("events", templateEventProblem);

  if (problems.length > 0 || !sump) return { ok: false, problems };
  return { ok: true, script: { project, sump, selfFollowed, streams, events }, ask };
}

/**
 * A script's text, the version first. Refuses (throws) a script holding a
 * secret: none is ever written into one.
 */
export function writeSetup(script: SetupScript): string {
  const secrets = secretsIn(script);
  if (secrets.length > 0)
    throw new Error(`A setup script never holds a secret (${secrets.join(", ")}).`);
  const { where, name, target, sshPort, sumpPort, keyFile, image, fluentPort, template } =
    script.sump;
  const sump: Record<string, unknown> = { where };
  if (name) sump.name = name;
  if (where !== "local") {
    if (target) sump.target = target;
    sump.sshPort = sshPort;
    if (keyFile) sump.keyFile = keyFile;
    if (script.sump.private) {
      sump.private = true;
      sump.fluentPort = fluentPort;
    }
  }
  sump.sumpPort = sumpPort;
  if (where !== "join") {
    sump.image = image;
    if (template) sump.template = template;
  }
  const doc: Record<string, unknown> = { [VERSION_KEY]: SETUP_VERSION };
  if (script.project) doc.project = script.project;
  doc.sump = sump;
  if (script.selfFollowed) doc.selfFollowed = script.selfFollowed;
  doc.streams = script.streams;
  doc.events = script.events;
  return stringify(doc);
}
