/**
 * The setup runner (FEAT-000101-sJpO9KMY, FR-000399-sJpO9KMY): a checked
 * setup script's steps, run one at a time, in order, through the app's
 * existing calls: create the project, install or join its Sump, set what
 * the Sump's own stream follows, add each data source and each event. A step
 * that fails stops the run with its reason; the steps done stay done and
 * are never undone; after the user corrects the failed step, the run
 * resumes from it, running the steps done no more (`br-PROJ-000010-sJpO9KMY`).
 * A stop asked for during a run takes effect after the step running.
 *
 * Secrets the run needs (a private Sump's access key, a log-sump stream's
 * API key) come with the run, are held in memory only,
 * and are never part of the script.
 */
import { streamLabel, type TemplateFollowed, type TemplateStream } from "../templates/template.js";
import type { SetupScript, SetupSump } from "./script.js";

/** A call's outcome: its value, or why not in the user's words. */
export type Outcome<T = undefined> = { ok: true; value: T } | { ok: false; message: string };

/** The secrets a run is given, asked for by the wizard; never written anywhere. */
export interface SetupSecrets {
  /** A private Sump's access key, to join it. */
  accessKey?: string;
  /** Each log-sump stream's API key, by its index in the script's streams. */
  apiKeys?: Record<number, string>;
}

/** The app's calls a run makes, one per kind of step. */
export interface SetupCalls {
  /** Create the project and make it this window's. */
  createProject(name: string): Promise<Outcome>;
  /**
   * Install or join the Sump into `project`: its id, and a new private
   * Sump's access key, answered this once.
   */
  sump(
    sump: SetupSump,
    project: string,
    secrets: SetupSecrets,
  ): Promise<Outcome<{ id: string; accessKey?: string }>>;
  /** Set what is collected on the Sump's own host. */
  followSelf(sumpId: string, followed: TemplateFollowed): Promise<Outcome>;
  /** Add a data source and set what it follows; `apiKey` for a log-sump stream. */
  addStream(sumpId: string, stream: TemplateStream, apiKey?: string): Promise<Outcome>;
  /** Add an event. */
  addEvent(sumpId: string, event: SetupScript["events"][number]): Promise<Outcome>;
}

/** Where a step stands. */
export type StepState = "waiting" | "running" | "done" | "failed";

/** A step, as the wizard shows it. */
export interface SetupStep {
  /** `project`, `sump`, `self`, `stream:<i>` or `event:<i>`. */
  key: string;
  label: string;
  state: StepState;
  /** Why it failed. */
  reason?: string;
}

/** How a run ended. */
export type RunEnd = "done" | "failed" | "stopped";

/** The words of the Sump step. */
function sumpLabel(sump: SetupSump): string {
  const host = sump.target ?? "its host";
  const what = sump.private ? "a private Sump" : "a Sump";
  if (sump.where === "local") return "Install a Sump on this computer";
  if (sump.where === "join")
    return `Join ${sump.private ? "the private Sump" : "the Sump"} on ${host}`;
  return `Install ${what} on ${host}`;
}

/** The steps of `script`, all waiting, in the order they run. */
export function stepsOf(script: SetupScript): SetupStep[] {
  const steps: SetupStep[] = [
    { key: "project", label: `Create project ${script.project}`, state: "waiting" },
    { key: "sump", label: sumpLabel(script.sump), state: "waiting" },
  ];
  const self = script.selfFollowed;
  if (self && (self.containers.length > 0 || self.services.length > 0))
    steps.push({
      key: "self",
      label: "Set what is collected on the Sump's own host",
      state: "waiting",
    });
  script.streams.forEach((s, i) => {
    steps.push({
      key: `stream:${i}`,
      label: `Add data source ${streamLabel(s)}`,
      state: "waiting",
    });
  });
  script.events.forEach((e, i) => {
    steps.push({ key: `event:${i}`, label: `Add event ${e.name}`, state: "waiting" });
  });
  return steps;
}

/** One setup's run: started, stopped and resumed by the wizard. */
export class SetupRun {
  private current: SetupStep[];
  /** The first step not done. */
  private next = 0;
  private sumpId?: string;
  private madeKey?: string;
  private stopAsked = false;
  private active = false;

  constructor(
    private script: SetupScript,
    private secrets: SetupSecrets,
    private readonly calls: SetupCalls,
    private readonly onChange: (steps: SetupStep[]) => void = () => {},
  ) {
    this.current = stepsOf(script);
  }

  /** The steps and where each stands (a copy). */
  get steps(): SetupStep[] {
    return this.current.map((s) => ({ ...s }));
  }

  /** A new private Sump's access key, for the wizard to show once. */
  get accessKey(): string | undefined {
    return this.madeKey;
  }

  /** Whether a step is running. */
  get running(): boolean {
    return this.active;
  }

  /** Stop after the step running; the steps done stay done. */
  stop(): void {
    if (this.active) this.stopAsked = true;
  }

  /**
   * Resume from the failed (or stopped) step with the corrected `script`
   * and `secrets`: the steps done stay done and are not run again.
   */
  async resume(script: SetupScript, secrets: SetupSecrets = this.secrets): Promise<RunEnd> {
    if (this.active) throw new Error("The setup is running.");
    const done = this.current.slice(0, this.next);
    const rest = stepsOf(script).slice(this.next);
    this.script = script;
    this.secrets = secrets;
    this.current = [...done, ...rest];
    return this.run();
  }

  /** Run the steps from the first not done, until one fails, a stop is asked, or all are done. */
  async run(): Promise<RunEnd> {
    if (this.active) throw new Error("The setup is running.");
    this.active = true;
    this.stopAsked = false;
    try {
      while (this.next < this.current.length) {
        if (this.stopAsked) return "stopped";
        const step = this.current[this.next];
        step.state = "running";
        step.reason = undefined;
        this.changed();
        let outcome: Outcome<unknown>;
        try {
          outcome = await this.perform(step.key);
        } catch (error) {
          outcome = { ok: false, message: (error as Error).message };
        }
        if (!outcome.ok) {
          step.state = "failed";
          step.reason = outcome.message;
          this.changed();
          return "failed";
        }
        step.state = "done";
        this.next += 1;
        this.changed();
      }
      return "done";
    } finally {
      this.active = false;
    }
  }

  private changed(): void {
    this.onChange(this.steps);
  }

  /** Do the step `key`. */
  private async perform(key: string): Promise<Outcome<unknown>> {
    const { script, calls } = this;
    if (key === "project") return calls.createProject(script.project);
    if (key === "sump") {
      const added = await calls.sump(script.sump, script.project, this.secrets);
      if (added.ok) {
        this.sumpId = added.value.id;
        this.madeKey = added.value.accessKey;
      }
      return added;
    }
    const sumpId = this.sumpId;
    if (!sumpId) return { ok: false, message: "The Sump was not set up." };
    if (key === "self" && script.selfFollowed) return calls.followSelf(sumpId, script.selfFollowed);
    const [kind, at] = key.split(":");
    const index = Number(at);
    if (kind === "stream") {
      const stream = script.streams[index];
      return calls.addStream(sumpId, stream, this.secrets.apiKeys?.[index]);
    }
    if (kind === "event") return calls.addEvent(sumpId, script.events[index]);
    return { ok: false, message: `No such step: ${key}` };
  }
}
