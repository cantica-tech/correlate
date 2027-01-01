/**
 * The setup wizard's calls (FEAT-000101-sJpO9KMY, REQ-000128-sJpO9KMY):
 * `setup:open` (Run Setup Script…: a script chosen, read and checked,
 * FR-000400-sJpO9KMY), `setup:save` (Save as Setup Script…), `setup:run`,
 * `setup:resume` and `setup:stop` (FR-000399-sJpO9KMY), each step's progress
 * sent to the window as `setup:progress`. Each answers a result object and
 * never throws.
 *
 * A run's steps go through the app's own calls, the very handlers New
 * Project, New and Join Log Sump… use (`invoke`), and the Sump's API for its
 * streams and events, so their rules hold unchanged. A script is checked
 * whole again before a run (`br-PROJ-000010-sJpO9KMY`): the window's copy is
 * never trusted as it is.
 */
import { anyFollowed, ask, type SumpCall, streamPath } from "../templates/sump.js";
import type { SumpTemplate, TemplateFollowed } from "../templates/template.js";
import {
  type Outcome,
  type SetupCalls,
  SetupRun,
  type SetupSecrets,
  type SetupStep,
} from "./run.js";
import { readSetup, type SetupScript, writeSetup } from "./script.js";

export const SETUP_OPEN_CHANNEL = "setup:open";
export const SETUP_SAVE_CHANNEL = "setup:save";
export const SETUP_RUN_CHANNEL = "setup:run";
export const SETUP_RESUME_CHANNEL = "setup:resume";
export const SETUP_STOP_CHANNEL = "setup:stop";
/** Sent to the window at each step's change: the steps. */
export const SETUP_PROGRESS_CHANNEL = "setup:progress";

/** The part of an IPC event the setup uses: which window, and sending to it. */
export interface SetupEvent {
  sender?: { id: number; send?: (channel: string, ...args: unknown[]) => void };
}

/** The IPC registry the setup answers on. */
export interface SetupIpcMain {
  handle(
    channel: string,
    listener: (event: SetupEvent, message: unknown) => Promise<unknown> | unknown,
  ): void;
}

/** What the setup's calls need. */
export interface SetupContext {
  /** Call the app's own handler on `channel`, as if the window had. */
  invoke(channel: string, event: SetupEvent, message: unknown): Promise<unknown>;
  /** A call to a Sump through its session. */
  call: SumpCall;
  /** The projects' names, to check a script's against. */
  projectNames(): string[];
  /** The Sump templates, to fill a script naming one. */
  templates(): SumpTemplate[];
  /** The system's open and save dialogs: a path, or null when cancelled. */
  chooseOpen(event: SetupEvent): Promise<string | null>;
  chooseSave(event: SetupEvent, suggested: string): Promise<string | null>;
  readFile(file: string): string;
  writeFile(file: string, text: string): void;
  fileExists(file: string): boolean;
  /** A path as the user wrote it, made usable (`~` as the home folder). */
  expandPath?(file: string): string;
  /** A line in the app's own log, never with a secret. */
  log?(line: string): void;
}

/** What Run Setup Script… answers: a script to fill the wizard with, and what to ask. */
export type OpenAnswer =
  | { ok: true; file: string; script: SetupScript; ask: string[]; notes: string[] }
  | { ok: false; cancelled?: true; problems: string[] };

/** What a run answers: how it ended, its steps, and a new private Sump's access key. */
export type RunAnswer =
  | { ok: true; end: "done" | "failed" | "stopped"; steps: SetupStep[]; accessKey?: string }
  | { ok: false; problems: string[] };

/**
 * Fill `script` from the template it names: its own stream's followed set,
 * its streams and its events, where the script has none of its own.
 */
export function withTemplate(script: SetupScript, templates: SumpTemplate[]): Outcome<SetupScript> {
  const name = script.sump.template;
  if (!name) return { ok: true, value: script };
  const key = name.toLowerCase();
  const template = templates.find((t) => t.name.toLowerCase() === key);
  if (!template) return { ok: false, message: `sump.template: there is no template named ${name}` };
  return {
    ok: true,
    value: {
      ...script,
      selfFollowed: script.selfFollowed ?? template.selfFollowed,
      streams: script.streams.length > 0 ? script.streams : template.streams,
      events: script.events.length > 0 ? script.events : template.events,
    },
  };
}

/** A reply from one of the app's handlers, read loosely. */
type Reply = {
  ok?: boolean;
  message?: string;
  step?: string;
  id?: string;
  created?: string;
  accessKey?: string;
};

/** A handler's refusal in the user's words, as the dialogs say it. */
function refused(reply: Reply, fallback: string): string {
  const message = reply.message ?? fallback;
  return reply.step && reply.step !== "check" ? `Could not ${reply.step}: ${message}` : message;
}

/** The app's calls a run makes for the window that sent `event`. */
export function setupCalls(ctx: SetupContext, event: SetupEvent): SetupCalls {
  const follow = async (sump: string, id: string, followed: TemplateFollowed): Promise<Outcome> => {
    if (!anyFollowed(followed)) return { ok: true, value: undefined };
    const set = await ask(ctx.call, sump, "PUT", `${streamPath(id)}/followed`, followed);
    return set.ok ? { ok: true, value: undefined } : set;
  };
  return {
    async createProject(name) {
      const made = ((await ctx.invoke("store:create", event, { name })) ?? {}) as Reply;
      if (!made.ok || !made.created)
        return { ok: false, message: refused(made, "The project was not created.") };
      const chosen = ((await ctx.invoke("store:select", event, { id: made.created })) ??
        {}) as Reply;
      return chosen.ok
        ? { ok: true, value: undefined }
        : { ok: false, message: refused(chosen, "The project was not opened.") };
    },
    async sump(sump, _project, secrets) {
      const common = {
        sshTarget: sump.target,
        sshPort: sump.sshPort,
        sumpPort: sump.sumpPort,
        ...(sump.name ? { name: sump.name } : {}),
        ...(sump.keyFile ? { keyFile: ctx.expandPath?.(sump.keyFile) ?? sump.keyFile } : {}),
        switchTo: true,
      };
      let reply: Reply;
      if (sump.where === "local") {
        reply = ((await ctx.invoke("sump:provisionLocal", event, { switchTo: true })) ??
          {}) as Reply;
      } else if (sump.where === "remote") {
        reply = ((await ctx.invoke("sump:provisionRemote", event, {
          ...common,
          image: sump.image,
          ...(sump.private ? { private: true, fluentPort: sump.fluentPort } : {}),
        })) ?? {}) as Reply;
      } else {
        reply = ((await ctx.invoke("sump:join", event, {
          ...common,
          ...(sump.private && secrets.accessKey ? { accessKey: secrets.accessKey } : {}),
        })) ?? {}) as Reply;
      }
      if (!reply.ok || !reply.id)
        return { ok: false, message: refused(reply, "The Sump was not added.") };
      return {
        ok: true,
        value: { id: reply.id, ...(reply.accessKey ? { accessKey: reply.accessKey } : {}) },
      };
    },
    async followSelf(sump, followed) {
      const listed = await ask<{ streams?: { id: string; kind: string }[] }>(
        ctx.call,
        sump,
        "GET",
        "/streams",
      );
      if (!listed.ok) return listed;
      const self = listed.value.streams?.find((s) => s.kind === "self");
      if (!self) return { ok: false, message: "The Sump does not collect its own host." };
      return follow(sump, self.id, followed);
    },
    async addStream(sump, stream, apiKey) {
      if (stream.kind === "logsump" && !apiKey)
        return { ok: false, message: "A log-sump data source needs its API key." };
      const body =
        stream.kind === "ssh"
          ? { target: stream.target, port: stream.port }
          : { kind: "logsump", url: stream.url, api_key: apiKey, docker_host: stream.dockerHost };
      const added = await ask<{ id: string }>(ctx.call, sump, "POST", "/streams", body);
      if (!added.ok) return added;
      return follow(sump, added.value.id, stream.followed);
    },
    async addEvent(sump, spec) {
      const made = await ask(ctx.call, sump, "POST", "/events", spec);
      return made.ok ? { ok: true, value: undefined } : made;
    },
  };
}

/** The secrets a window sent, kept to their shapes. */
function secretsOf(value: unknown): SetupSecrets {
  const v = (value ?? {}) as { accessKey?: unknown; apiKeys?: unknown };
  const secrets: SetupSecrets = {};
  if (typeof v.accessKey === "string" && v.accessKey.trim()) secrets.accessKey = v.accessKey.trim();
  if (typeof v.apiKeys === "object" && v.apiKeys !== null) {
    secrets.apiKeys = {};
    for (const [i, key] of Object.entries(v.apiKeys))
      if (typeof key === "string" && key) secrets.apiKeys[Number(i)] = key;
  }
  return secrets;
}

/**
 * Check the window's script whole, as a file would be: through its text.
 * `made` is the project a run made already, not taken for it.
 */
function recheck(
  ctx: SetupContext,
  value: unknown,
  made?: string,
): { ok: true; value: SetupScript } | { ok: false; problems: string[] } {
  let text: string;
  try {
    text = writeSetup(value as SetupScript);
  } catch (error) {
    return { ok: false, problems: [(error as Error).message] };
  }
  const taken = ctx.projectNames().filter((n) => n !== made);
  const read = readSetup(text, taken);
  if (!read.ok) return { ok: false, problems: read.problems };
  if (read.ask.length > 0)
    return { ok: false, problems: read.ask.map((a) => `${a}: still to be given`) };
  return { ok: true, value: read.script };
}

/** Register the setup's calls with `ctx`. */
export function registerSetupIpc(ipcMain: SetupIpcMain, ctx: SetupContext): void {
  const runs = new Map<number, { run: SetupRun; project: string }>();
  const windowOf = (event: SetupEvent) => event?.sender?.id ?? -1;
  const progress = (event: SetupEvent) => (steps: SetupStep[]) => {
    event?.sender?.send?.(SETUP_PROGRESS_CHANNEL, steps);
    const last = steps.find((s) => s.state === "running" || s.state === "failed");
    if (last)
      ctx.log?.(`setup: ${last.label}: ${last.state}${last.reason ? ` (${last.reason})` : ""}`);
  };
  const answer = async (
    run: SetupRun,
    ended: Promise<"done" | "failed" | "stopped">,
  ): Promise<RunAnswer> => {
    const end = await ended;
    return {
      ok: true,
      end,
      steps: run.steps,
      ...(run.accessKey ? { accessKey: run.accessKey } : {}),
    };
  };

  ipcMain.handle(SETUP_OPEN_CHANNEL, async (event): Promise<OpenAnswer> => {
    try {
      const file = await ctx.chooseOpen(event);
      if (!file) return { ok: false, cancelled: true, problems: [] };
      const read = readSetup(ctx.readFile(file), ctx.projectNames());
      if (!read.ok) return { ok: false, problems: read.problems };
      const filled = withTemplate(read.script, ctx.templates());
      if (!filled.ok) return { ok: false, problems: [filled.message] };
      const script = filled.value;
      const ask = [...read.ask];
      const notes: string[] = [];
      if (
        script.sump.keyFile &&
        !ctx.fileExists(ctx.expandPath?.(script.sump.keyFile) ?? script.sump.keyFile)
      ) {
        notes.push(`There is no key file ${script.sump.keyFile} here: choose it again.`);
        script.sump = { ...script.sump, keyFile: undefined };
        ask.push("sump.keyFile");
      }
      return { ok: true, file, script, ask, notes };
    } catch (error) {
      return { ok: false, problems: [(error as Error).message] };
    }
  });

  ipcMain.handle(SETUP_SAVE_CHANNEL, async (event, message) => {
    const m = (message ?? {}) as { script?: unknown };
    try {
      const text = writeSetup(m.script as SetupScript);
      const read = readSetup(text, []);
      if (!read.ok) return { ok: false, message: read.problems.join("; ") };
      const name = read.script.project || "setup";
      const file = await ctx.chooseSave(event, `${name}.setup.yaml`);
      if (!file) return { ok: false, cancelled: true, message: "" };
      ctx.writeFile(file, text);
      return { ok: true, file };
    } catch (error) {
      return { ok: false, message: (error as Error).message };
    }
  });

  ipcMain.handle(SETUP_RUN_CHANNEL, async (event, message): Promise<RunAnswer> => {
    const m = (message ?? {}) as { script?: unknown; secrets?: unknown };
    const window = windowOf(event);
    if (runs.get(window)?.run.running)
      return { ok: false, problems: ["A setup is running in this window."] };
    const checked = recheck(ctx, m.script);
    if (!checked.ok) return { ok: false, problems: checked.problems };
    const run = new SetupRun(
      checked.value,
      secretsOf(m.secrets),
      setupCalls(ctx, event),
      progress(event),
    );
    runs.set(window, { run, project: checked.value.project });
    return answer(run, run.run());
  });

  ipcMain.handle(SETUP_RESUME_CHANNEL, async (event, message): Promise<RunAnswer> => {
    const m = (message ?? {}) as { script?: unknown; secrets?: unknown };
    const held = runs.get(windowOf(event));
    if (!held) return { ok: false, problems: ["There is no setup to resume in this window."] };
    if (held.run.running) return { ok: false, problems: ["The setup is running."] };
    const made = held.run.steps[0]?.state === "done" ? held.project : undefined;
    const checked = recheck(ctx, m.script, made);
    if (!checked.ok) return { ok: false, problems: checked.problems };
    if (made && checked.value.project !== made)
      return { ok: false, problems: [`project: the project ${made} is made already`] };
    held.project = checked.value.project;
    return answer(held.run, held.run.resume(checked.value, secretsOf(m.secrets)));
  });

  ipcMain.handle(SETUP_STOP_CHANNEL, (event) => {
    runs.get(windowOf(event))?.run.stop();
    return { ok: true };
  });
}
