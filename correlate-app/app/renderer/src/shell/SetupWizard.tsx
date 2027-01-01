/**
 * The setup wizard (FEAT-000101-sJpO9KMY, REQ-000128-sJpO9KMY): File > Setup
 * Wizard… walks through a new project, its Sump (installed on this computer
 * or on a host over SSH, optionally from a Sump template, or joined), its
 * data sources and its events, then sums them up; Set Up runs them one at a
 * time, each shown waiting, running, done or failed (FR-000398-sJpO9KMY,
 * FR-000399-sJpO9KMY). A failed step stops the run and keeps what is done;
 * its answers can be corrected and the run resumed from it.
 *
 * Install Now, on the Log Sump page, runs the project's and the Sump's steps
 * there (REQ-000148-sJpO9KMY): the containers to collect are then ticked in
 * the lists the Sump gives, and other hosts added in Add Data Source…'s
 * steps, which add them at once. Install Later keeps the whole setup for Set
 * Up, as a script does; the containers' names are then typed in.
 *
 * The answers save as a setup script, with no secret (Save as Setup
 * Script…), and File > Run Setup Script… opens the wizard filled from one, at
 * the first step missing a value, or at its summary (FR-000400-sJpO9KMY).
 * Nothing runs until the user presses Set Up (`br-PROJ-000010-sJpO9KMY`).
 * Secrets (a private Sump's access key, a log-sump stream's API key) are
 * asked for here and given to the run only.
 */
import { type FormEvent, useEffect, useState } from "react";
import { Button, CopyButton, Dialog, More, Steps } from "../components/index.js";
import { floating } from "../floating/floating.js";
import { AddSourceSteps, type StepsProps, useReached } from "../streams/AddSourceDialog.js";
import {
  type Stream,
  streamTargets,
  type Targets,
  removeStream as takeOut,
} from "../streams/api.js";
import { parseTarget } from "../streams/connect.js";
import { PickTargets } from "../streams/PickTargets.js";
import { followedFrom, initialChecked } from "../streams/TargetList.js";
import type {
  ImageChoice,
  SetupScript,
  SetupSecrets,
  SetupStep,
  SetupWhere,
  ShellBridge,
  SumpTemplate,
  TemplateEvent,
  TemplateFollowed,
  TemplateStream,
} from "./bridge.js";
import { type DockerHere, NO_LOCAL, useDockerHere } from "./dockerHere.js";
import { LetIn } from "./LetIn.js";
import { ACCESS_KEY_USE } from "./NewSumpDialog.js";
import { useVaultGate } from "./VaultDialog.js";

/** The wizard's pages, in order. */
export const PAGES = ["Project", "Log Sump", "Data sources", "Events", "Summary"] as const;

/** The wizard's answers: a script and the secrets for its run. */
export interface SetupAnswers {
  script: SetupScript;
  /** The private Sump's access key, to join it. */
  accessKey: string;
  /** Each log-sump stream's API key, by its index. */
  apiKeys: Record<number, string>;
}

/** A new wizard's answers: Add Log Sump…'s defaults. */
export function emptyAnswers(): SetupAnswers {
  return {
    script: {
      project: "",
      sump: {
        where: "remote",
        sshPort: 22,
        sumpPort: 8765,
        image: { kind: "default" },
        private: false,
      },
      selfFollowed: null,
      streams: [],
      events: [],
    },
    accessKey: "",
    apiKeys: {},
  };
}

/** Names, comma or space separated, as a list. */
export function namesOf(text: string): string[] {
  return text
    .split(/[\s,]+/)
    .map((n) => n.trim())
    .filter(Boolean);
}

/** A followed set's words. */
function followedText(f: TemplateFollowed | null): string {
  return f ? [...f.containers, ...f.services].join(", ") : "";
}

const FORBIDDEN = /[/\\:*?"<>|]/;

/** Why the project's name is refused, as New Project says it, or "". */
export function projectProblem(name: string, taken: string[]): string {
  const n = name.trim();
  if (!n) return "Give the project a name.";
  if (FORBIDDEN.test(n)) return 'A project name has none of / \\ : * ? " < > |.';
  if (n.toLowerCase() === "default") return `${n} is reserved.`;
  const same = taken.find((t) => t.toLowerCase() === n.toLowerCase());
  return same ? `A project named ${same} already exists.` : "";
}

const TARGET = /^(?:[A-Za-z0-9._-]+@)?[A-Za-z0-9.-]+$/;
const isPort = (n: number | undefined) =>
  Number.isInteger(n) && (n as number) >= 1 && (n as number) <= 65535;

/** Why the Sump page's answers are refused, or "". */
export function sumpProblem(a: SetupAnswers, docker: DockerHere): string {
  const s = a.script.sump;
  if (s.where === "local") return docker === "ready" ? "" : NO_LOCAL[docker].problem;
  if (!s.target || !TARGET.test(s.target)) return 'The SSH target is "host" or "user@host".';
  if (!isPort(s.sshPort)) return "The SSH port is a whole number from 1 to 65535.";
  if (!isPort(s.sumpPort)) return "The Sump port is a whole number from 1 to 65535.";
  if (s.private) {
    if (s.where === "remote" && !isPort(s.fluentPort))
      return "The log input port is a whole number from 1 to 65535.";
    if (s.where === "remote" && s.fluentPort === s.sumpPort)
      return "The Sump port and the log input port must differ.";
    if (s.where === "join" && !a.accessKey.trim()) return "Paste the Sump's access key.";
  }
  if (s.where === "remote" && s.image.kind === "registry" && !s.image.ref.trim())
    return "Give the registry image reference.";
  if (s.where === "remote" && s.image.kind === "file" && !s.image.path)
    return "Choose the image file (.tar or .tar.gz).";
  return "";
}

/** Why the streams page's answers are refused, or "". */
export function streamsProblem(a: SetupAnswers): string {
  for (const [i, s] of a.script.streams.entries()) {
    if (s.kind === "ssh" && (!TARGET.test(s.target) || !isPort(s.port)))
      return `Data source ${i + 1}: its target is "host" or "user@host", its port 1 to 65535.`;
    if (s.kind === "logsump" && !a.apiKeys[i]?.trim())
      return `Data source ${i + 1}: give the log-sump's API key.`;
  }
  return "";
}

/** The page a script missing `ask` opens at: the first needing a value, else the summary. */
export function pageFor(ask: string[]): number {
  if (ask.includes("project")) return 0;
  if (ask.some((a) => a.startsWith("sump."))) return 1;
  return PAGES.length - 1;
}

/** What the summary lists: each step that will run, in order. */
export function summaryOf(script: SetupScript): string[] {
  const s = script.sump;
  const lines = [`Create project ${script.project.trim()}`];
  if (s.where === "local") lines.push("Install a Sump on this computer");
  else if (s.where === "join")
    lines.push(`Join ${s.private ? "the private Sump" : "the Sump"} on ${s.target}`);
  else lines.push(`Install ${s.private ? "a private Sump" : "a Sump"} on ${s.target}`);
  if (script.selfFollowed && followedText(script.selfFollowed))
    lines.push(`Collect ${followedText(script.selfFollowed)} on the Sump's own host`);
  for (const st of script.streams)
    lines.push(
      st.kind === "ssh"
        ? `Add data source ${st.target}:${st.port}`
        : `Add data source log-sump ${st.dockerHost} at ${st.url}`,
    );
  for (const e of script.events) lines.push(`Add event ${e.name}`);
  return lines;
}

/** The dialog's props. */
export interface SetupWizardProps {
  bridge: ShellBridge;
  open: boolean;
  onClose: () => void;
  /** A script Run Setup Script… read: the wizard filled from it. */
  from?: { script: SetupScript; ask: string[]; notes: string[] } | null;
  /** A line in the notification feed. */
  say?: (text: string) => void;
}

/** What the page that opened the wizard does for its data source steps. */
type WizardProps = SetupWizardProps & Pick<StepsProps, "connect" | "forget" | "keep">;

/** A data source the wizard added to the running Sump already. */
interface Ready {
  id: string;
  label: string;
  /** As a setup script has it. */
  stream: TemplateStream;
}

/** A stream being added on the streams page. */
interface StreamDraft {
  kind: "ssh" | "logsump";
  target: string;
  port: number;
  url: string;
  dockerHost: string;
  apiKey: string;
  follow: string;
}

const NEW_STREAM: StreamDraft = {
  kind: "ssh",
  target: "",
  port: 22,
  url: "",
  dockerHost: "",
  apiKey: "",
  follow: "",
};

/** The dialog. */
function SetupWizardShown({
  bridge,
  open,
  onClose,
  from,
  say,
  connect,
  forget,
  keep,
}: WizardProps) {
  const request = bridge.sump.request;
  const [answers, setAnswers] = useState<SetupAnswers>(emptyAnswers);
  const [page, setPage] = useState(0);
  const [templates, setTemplates] = useState<SumpTemplate[]>([]);
  const [taken, setTaken] = useState<string[]>([]);
  const [draft, setDraft] = useState<StreamDraft>(NEW_STREAM);
  const [steps, setSteps] = useState<SetupStep[] | null>(null);
  const [running, setRunning] = useState(false);
  /** Asking whether to stop the running setup: a dialog of ours, as VS Code's pages have no `confirm` (REQ-000133-sJpO9KMY). */
  const [stopping, setStopping] = useState(false);
  const [end, setEnd] = useState<"done" | "failed" | "stopped" | null>(null);
  const [shownKey, setShownKey] = useState("");
  const [error, setError] = useState("");
  const [notes, setNotes] = useState<string[]>([]);
  /** Whether Install Now made the project and its Sump, which answers now. */
  const [installed, setInstalled] = useState(false);
  /** The data sources added to it already. */
  const [ready, setReady] = useState<Ready[]>([]);
  /** Whether Add Data Source…'s steps are open. */
  const [adding, setAdding] = useState(false);
  /** What runs on the Sump's own host. */
  const [targets, setTargets] = useState<Targets | null>(null);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [ownKey, setOwnKey] = useState<{ text: string; ok: boolean } | null>(null);
  const { ensure } = useVaultGate();

  // A new wizard, or one filled from a script, each time it opens.
  useEffect(() => {
    if (!open) return;
    const start = emptyAnswers();
    if (from) start.script = structuredClone(from.script);
    setAnswers(start);
    setPage(from ? pageFor(from.ask) : 0);
    setNotes(from?.notes ?? []);
    setDraft(NEW_STREAM);
    setSteps(null);
    setEnd(null);
    setShownKey("");
    setError("");
    void bridge.templates?.list().then((r) => setTemplates(r.ok ? r.value : []));
    void bridge.store?.get().then((v) => setTaken(v.projects.map((p) => p.name)));
    setInstalled(false);
    setReady([]);
    setAdding(false);
    setTargets(null);
    setChecked(new Set());
    setOwnKey(null);
  }, [open, from, bridge]);

  // Asked on opening and again on each visit to the Sump page, so Docker
  // started meanwhile is seen without losing the answers given.
  const docker = useDockerHere(bridge, open, page === 1);

  useEffect(() => {
    if (!open || !bridge.setup) return;
    return bridge.setup.onProgress(setSteps);
  }, [open, bridge]);

  const script = answers.script;
  const sump = script.sump;
  const setScript = (change: Partial<SetupScript>) =>
    setAnswers((a) => ({ ...a, script: { ...a.script, ...change } }));
  const setSump = (change: Partial<SetupScript["sump"]>) =>
    setAnswers((a) => ({ ...a, script: { ...a.script, sump: { ...a.script.sump, ...change } } }));

  const problemOf = (at: number): string => {
    if (at === 0) return projectProblem(script.project, steps?.[0]?.state === "done" ? [] : taken);
    if (at === 1) return sumpProblem(answers, docker);
    if (at === 2) return streamsProblem(answers);
    return "";
  };
  const problem = problemOf(page);
  const summary = page === PAGES.length - 1;

  const chooseTemplate = (name: string) => {
    const t = templates.find((x) => x.name === name);
    if (!t) return setSump({ template: undefined });
    setAnswers((a) => ({
      ...a,
      script: {
        ...a.script,
        sump: {
          ...a.script.sump,
          template: t.name,
          image: t.image,
          sumpPort: t.sumpPort,
          sshPort: t.sshPort,
        },
        selfFollowed: t.selfFollowed,
        streams: structuredClone(t.streams),
        events: structuredClone(t.events),
      },
      apiKeys: {},
    }));
  };

  const addStream = () => {
    const followed = { containers: namesOf(draft.follow), services: [] };
    const stream: TemplateStream =
      draft.kind === "ssh"
        ? { kind: "ssh", target: draft.target.trim(), port: draft.port, followed }
        : { kind: "logsump", url: draft.url.trim(), dockerHost: draft.dockerHost.trim(), followed };
    const at = script.streams.length;
    setAnswers((a) => ({
      ...a,
      script: { ...a.script, streams: [...a.script.streams, stream] },
      apiKeys: draft.kind === "logsump" ? { ...a.apiKeys, [at]: draft.apiKey } : a.apiKeys,
    }));
    setDraft(NEW_STREAM);
  };

  const removeStream = (at: number) =>
    setAnswers((a) => {
      const apiKeys: Record<number, string> = {};
      for (const [i, k] of Object.entries(a.apiKeys)) {
        const n = Number(i);
        if (n < at) apiKeys[n] = k;
        if (n > at) apiKeys[n - 1] = k;
      }
      return {
        ...a,
        script: { ...a.script, streams: a.script.streams.filter((_, i) => i !== at) },
        apiKeys,
      };
    });

  const removeEvent = (at: number) =>
    setScript({ events: script.events.filter((_: TemplateEvent, i: number) => i !== at) });

  /** List what runs on the Sump's own host, what the answers name ticked. */
  const listContainers = async () => {
    setError("");
    setTargets(null);
    const listed = await streamTargets(request, "self");
    if (!listed.ok) return setError(listed.message);
    const named = script.selfFollowed ?? listed.value.followed;
    const there = { ...listed.value, followed: named };
    setTargets(there);
    pick(there, initialChecked(there));
  };

  /** Collect what is ticked on the Sump's own host, and what was named and is not there now. */
  const pick = (there: Targets, ticked: Set<string>) => {
    setChecked(ticked);
    const on = followedFrom(there, ticked);
    const gone = {
      containers: there.followed.containers.filter(
        (n) => !there.containers.some((c) => c.name === n),
      ),
      services: there.followed.services.filter((n) => !there.services?.some((s) => s.name === n)),
    };
    const self = {
      containers: [...on.containers, ...gone.containers],
      services: [...on.services, ...gone.services],
    };
    setScript({ selfFollowed: self.containers.length + self.services.length > 0 ? self : null });
  };

  /** Take a data source added here out of the Sump again. */
  const removeReady = async (source: Ready) => {
    setError("");
    const r = await takeOut(request, source.id);
    if (!r.ok) return setError(r.message);
    setReady((all) => all.filter((s) => s.id !== source.id));
  };

  const secrets = (): SetupSecrets => ({
    ...(sump.where === "join" && sump.private && answers.accessKey.trim()
      ? { accessKey: answers.accessKey.trim() }
      : {}),
    apiKeys: answers.apiKeys,
  });

  const cleaned = (): SetupScript => ({ ...script, project: script.project.trim() });

  const setUp = async () => {
    if (!bridge.setup) return setError("This window cannot run a setup.");
    const blocked = [0, 1, 2].find((p) => problemOf(p));
    if (blocked !== undefined) {
      setPage(blocked);
      return setError(problemOf(blocked));
    }
    if (sump.where !== "local" && !(await ensure()))
      return setError("The key vault is locked: unlock it to set the Sump up.");
    setError("");
    setRunning(true);
    const request = { script: cleaned(), secrets: secrets() };
    const answer = steps ? await bridge.setup.resume(request) : await bridge.setup.run(request);
    setRunning(false);
    if (!answer.ok) return setError(answer.problems.join(" "));
    setSteps(answer.steps);
    setEnd(answer.end);
    if (answer.accessKey) setShownKey(answer.accessKey);
    if (answer.end === "done") say?.(`Project ${script.project.trim()} is set up`);
    if (answer.end === "failed") {
      const failed = answer.steps.find((s) => s.state === "failed");
      setError(`${failed?.label ?? "A step"} failed: ${failed?.reason ?? "no reason given"}`);
      // The failed step's page, to correct it before Resume.
      if (failed?.key === "project") setPage(0);
      else if (failed?.key === "sump") setPage(1);
      else if (failed?.key.startsWith("stream") || failed?.key === "self") setPage(2);
      else if (failed?.key.startsWith("event")) setPage(3);
    }
  };

  /**
   * Make the project and install or join its Sump now, its data sources and
   * events still to come (FR-000453-sJpO9KMY): the steps done are not run
   * again by Set Up.
   */
  const installNow = async () => {
    if (!bridge.setup) return setError("This window cannot run a setup.");
    const blocked = [0, 1].find((p) => problemOf(p));
    if (blocked !== undefined) {
      setPage(blocked);
      return setError(problemOf(blocked));
    }
    if (sump.where !== "local" && !(await ensure()))
      return setError("The key vault is locked: unlock it to set the Sump up.");
    setError("");
    setRunning(true);
    const asked = {
      script: { ...cleaned(), selfFollowed: null, streams: [], events: [] },
      secrets: { ...secrets(), apiKeys: {} },
    };
    const answer = steps ? await bridge.setup.resume(asked) : await bridge.setup.run(asked);
    setRunning(false);
    if (!answer.ok) return setError(answer.problems.join(" "));
    setSteps(answer.steps);
    if (answer.accessKey) setShownKey(answer.accessKey);
    if (answer.end !== "done") {
      setEnd(answer.end);
      const failed = answer.steps.find((s) => s.state === "failed");
      if (!failed) return;
      if (failed.key === "project") setPage(0);
      return setError(`${failed.label} failed: ${failed.reason ?? "no reason given"}`);
    }
    setEnd(null);
    setInstalled(true);
    // A private Sump's key is shown here once: the page turns when it was read.
    if (answer.accessKey) return;
    setPage(2);
    void listContainers();
  };

  const showKey = async () => {
    if (!(await ensure())) return setError("The key vault is locked: unlock it first.");
    const r = await bridge.sump.identityKey?.();
    if (r) setOwnKey({ text: r.ok ? r.publicKey : r.message, ok: r.ok });
  };

  const save = async () => {
    if (!bridge.setup) return setError("This window cannot save a setup script.");
    const whole = cleaned();
    const streams = [...ready.map((r) => r.stream), ...whole.streams];
    const answer = await bridge.setup.save({ script: { ...whole, streams } });
    if (answer.ok) say?.(`Setup script saved as ${answer.file}`);
    else if (!answer.cancelled) setError(answer.message);
  };

  const close = () => {
    if (running) return setStopping(true);
    onClose();
  };

  const next = (event?: FormEvent) => {
    event?.preventDefault();
    if (problem) return setError(problem);
    setError("");
    setPage((p) => Math.min(p + 1, PAGES.length - 1));
    if (installed && page === 1 && !targets) void listContainers();
  };

  const done = end === "done";
  const locked = running || done;
  /** The Sump's page: its answers can be changed until it is there. */
  const sumpLocked = locked || installed;
  /** Whether the Log Sump page asks when to install. */
  const asksWhen = page === 1 && !installed && steps?.[1]?.state !== "done";
  const at = parseTarget(sump.target ?? "");
  const where = sump.where === "local" ? "this computer" : (at?.host ?? sump.target ?? "its host");
  /** Every step, done or to come, those Add Data Source… did among them. */
  const plan = (): SetupStep[] => {
    const added = ready.map(
      (r): SetupStep => ({
        key: `ready:${r.id}`,
        label: `Add data source ${r.label}`,
        state: "done",
      }),
    );
    const coming = summaryOf(script).map(
      (label): SetupStep => ({ key: label, label, state: "waiting" }),
    );
    if (!steps) return coming;
    const ran = installed && !running && end === null ? [...steps, ...coming.slice(2)] : steps;
    return [...ran.slice(0, 2), ...added, ...ran.slice(2)];
  };
  const pickKey = async () => {
    const file = await bridge.sump.chooseFile?.("key");
    if (file) setSump({ keyFile: file });
  };
  const pickImage = async () => {
    const file = await bridge.sump.chooseFile?.("image");
    if (file) setSump({ image: { kind: "file", path: file } });
  };
  const image: ImageChoice = sump.image;

  return (
    <>
      <Dialog
        id="dlg-setup-wizard"
        open={open}
        onClose={running ? () => {} : onClose}
        icon="project"
        title="Setup Wizard"
        actions={
          <>
            {summary && !locked ? (
              <Button onClick={() => void save()}>Save as Setup Script…</Button>
            ) : null}
            <Button
              disabled={page === 0 || locked}
              onClick={() => {
                setError("");
                setPage((p) => p - 1);
              }}
            >
              Back
            </Button>
            {summary ? (
              <Button kind="primary" id="setup-run" disabled={locked} onClick={() => void setUp()}>
                {end === "failed" || end === "stopped" ? "Resume" : "Set Up"}
              </Button>
            ) : (
              <Button
                kind={asksWhen ? "default" : "primary"}
                id="setup-next"
                disabled={locked}
                title={
                  asksWhen
                    ? "Go on and type the containers' names; Set Up installs the Sump at the end"
                    : undefined
                }
                onClick={() => next()}
              >
                {asksWhen ? "Install Later" : "Next"}
              </Button>
            )}
            {asksWhen ? (
              <Button
                kind="primary"
                id="setup-install"
                disabled={locked}
                title="Make the project and its Sump now, then choose among its containers"
                onClick={() => void installNow()}
              >
                {sump.where === "join" ? "Join Now" : "Install Now"}
              </Button>
            ) : null}
            <Button onClick={close}>
              {running ? "Stop" : done || installed ? "Close" : "Cancel"}
            </Button>
          </>
        }
      >
        <Steps id="setup-pages" names={PAGES} at={page} />
        {notes.map((n) => (
          <p key={n} className="note">
            {n}
          </p>
        ))}

        <form onSubmit={next} hidden={page !== 0}>
          <label className="ctl block">
            Project name
            <input
              id="setup-project"
              type="text"
              autoComplete="off"
              disabled={locked || steps?.[0]?.state === "done"}
              value={script.project}
              onChange={(e) => setScript({ project: e.currentTarget.value })}
            />
          </label>
        </form>

        <form onSubmit={next} hidden={page !== 1}>
          <fieldset className="keys-box" disabled={sumpLocked}>
            <legend>Where is the Log Sump?</legend>
            {(["remote", "local", "join"] as SetupWhere[]).map((w) => (
              <label key={w} className="radio-row">
                <input
                  type="radio"
                  name="setup-where"
                  value={w}
                  disabled={w === "local" && docker !== "ready"}
                  checked={sump.where === w}
                  onChange={() => setSump({ where: w })}
                />{" "}
                {w === "remote"
                  ? "On another machine, installed over SSH"
                  : w === "local"
                    ? docker === "ready"
                      ? "On this computer"
                      : `On this computer (${NO_LOCAL[docker].note})`
                    : "Join one that runs on a machine"}
              </label>
            ))}
          </fieldset>
          {sump.where !== "join" && templates.length > 0 ? (
            <label className="ctl block">
              Start from a template
              <select
                id="setup-template"
                disabled={sumpLocked}
                value={sump.template ?? ""}
                onChange={(e) => chooseTemplate(e.currentTarget.value)}
              >
                <option value="">None</option>
                {templates.map((t) => (
                  <option key={t.id} value={t.name}>
                    {t.name}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          {sump.where !== "local" ? (
            <>
              <label className="ctl block">
                Host
                <input
                  id="setup-target"
                  type="text"
                  placeholder="user@host"
                  autoComplete="off"
                  disabled={sumpLocked}
                  value={sump.target ?? ""}
                  onChange={(e) => setSump({ target: e.currentTarget.value.trim() || undefined })}
                />
              </label>
              <label className="ctl block">
                SSH port
                <input
                  id="setup-ssh-port"
                  type="number"
                  min={1}
                  max={65535}
                  disabled={sumpLocked}
                  value={sump.sshPort}
                  onChange={(e) => setSump({ sshPort: Number(e.currentTarget.value) })}
                />
              </label>
              <fieldset className="keys-box" disabled={sumpLocked}>
                <legend>SSH private key</legend>
                <label className="radio-row">
                  <input
                    type="radio"
                    name="setup-key"
                    checked={!sump.keyFile}
                    onChange={() => setSump({ keyFile: undefined })}
                  />{" "}
                  Use correlate-app's own key
                </label>
                {sump.keyFile || !at ? null : ownKey ? (
                  <LetIn user={at.user} host={at.host} publicKey={ownKey.text} hasKey={ownKey.ok} />
                ) : (
                  <Button id="setup-let-in" onClick={() => void showKey()}>
                    {`Show How to Let It into ${at.host}`}
                  </Button>
                )}
                <div className="ctl">
                  <input id="setup-key-file" type="text" readOnly value={sump.keyFile ?? ""} />
                  <Button onClick={() => void pickKey()}>Choose Key File…</Button>
                </div>
              </fieldset>
              {sump.where === "join" ? (
                <>
                  <label className="ctl block">
                    Sump port
                    <input
                      id="setup-sump-port"
                      type="number"
                      min={1}
                      max={65535}
                      disabled={sumpLocked}
                      value={sump.sumpPort}
                      onChange={(e) => setSump({ sumpPort: Number(e.currentTarget.value) })}
                    />
                  </label>
                  <label className="radio-row">
                    <input
                      id="setup-private"
                      type="checkbox"
                      disabled={sumpLocked}
                      checked={sump.private}
                      onChange={(e) =>
                        setSump({
                          private: e.currentTarget.checked,
                          fluentPort: e.currentTarget.checked
                            ? (sump.fluentPort ?? 5141)
                            : undefined,
                        })
                      }
                    />{" "}
                    A private Sump, reached with its access key
                  </label>
                </>
              ) : null}
              {sump.private && sump.where === "join" ? (
                <label className="ctl block">
                  Access key (kept for this setup only)
                  <input
                    id="setup-access-key"
                    type="password"
                    autoComplete="off"
                    disabled={sumpLocked}
                    value={answers.accessKey}
                    onChange={(e) => {
                      const accessKey = e.currentTarget.value;
                      setAnswers((a) => ({ ...a, accessKey }));
                    }}
                  />
                </label>
              ) : null}
            </>
          ) : null}
          {sump.where === "remote" ? (
            <More
              id="setup-more"
              summary="More Options"
              start={sump.private || image.kind !== "default" || sump.sumpPort !== 8765}
            >
              <label className="ctl block">
                Sump port
                <input
                  id="setup-sump-port"
                  type="number"
                  min={1}
                  max={65535}
                  disabled={sumpLocked}
                  value={sump.sumpPort}
                  onChange={(e) => setSump({ sumpPort: Number(e.currentTarget.value) })}
                />
              </label>
              <label className="radio-row">
                <input
                  id="setup-private"
                  type="checkbox"
                  disabled={sumpLocked}
                  checked={sump.private}
                  onChange={(e) =>
                    setSump({
                      private: e.currentTarget.checked,
                      fluentPort: e.currentTarget.checked ? (sump.fluentPort ?? 5141) : undefined,
                    })
                  }
                />{" "}
                A private Sump, reached with its access key
              </label>
              {sump.private && sump.where === "remote" ? (
                <label className="ctl block">
                  Log input port
                  <input
                    id="setup-fluent-port"
                    type="number"
                    min={1}
                    max={65535}
                    disabled={sumpLocked}
                    value={sump.fluentPort ?? 5141}
                    onChange={(e) => setSump({ fluentPort: Number(e.currentTarget.value) })}
                  />
                </label>
              ) : null}
              <fieldset className="keys-box" disabled={sumpLocked}>
                <legend>Image</legend>
                <label className="radio-row">
                  <input
                    type="radio"
                    name="setup-image"
                    checked={image.kind === "default"}
                    onChange={() => setSump({ image: { kind: "default" } })}
                  />{" "}
                  This version's image
                </label>
                <label className="radio-row">
                  <input
                    type="radio"
                    name="setup-image"
                    checked={image.kind === "registry"}
                    onChange={() => setSump({ image: { kind: "registry", ref: "" } })}
                  />{" "}
                  From a registry
                </label>
                {image.kind === "registry" ? (
                  <input
                    id="setup-image-ref"
                    type="text"
                    value={image.ref}
                    onChange={(e) =>
                      setSump({ image: { kind: "registry", ref: e.currentTarget.value } })
                    }
                  />
                ) : null}
                <label className="radio-row">
                  <input
                    type="radio"
                    name="setup-image"
                    checked={image.kind === "file"}
                    onChange={() => void pickImage()}
                  />{" "}
                  From a file…{image.kind === "file" ? ` ${image.path}` : ""}
                </label>
              </fieldset>
            </More>
          ) : null}
          {running && !summary ? <StepList id="setup-installing" steps={plan()} ran /> : null}
          {installed && shownKey ? <AccessKeyShown accessKey={shownKey} /> : null}
        </form>

        <form onSubmit={next} hidden={page !== 2}>
          {!installed ? null : targets ? (
            <PickTargets
              legend={`What should it collect on ${where}?`}
              targets={targets}
              checked={checked}
              onChange={(ticked) => pick(targets, ticked)}
              disabled={locked}
            />
          ) : error ? (
            <Button id="setup-list" onClick={() => void listContainers()}>
              Try Again
            </Button>
          ) : (
            <p className="muted">{`Listing the containers on ${where}…`}</p>
          )}
          <label className="ctl block" hidden={installed}>
            Collected on the Sump's own host (containers, comma separated)
            <input
              id="setup-self-follow"
              type="text"
              disabled={locked}
              value={followedText(script.selfFollowed)}
              onChange={(e) => {
                const names = namesOf(e.currentTarget.value);
                setScript({
                  selfFollowed: names.length ? { containers: names, services: [] } : null,
                });
              }}
            />
          </label>
          <ul id="setup-streams">
            {ready.map((r) => (
              <li key={r.id}>
                {`${r.label}, added`}
                {followedText(r.stream.followed)
                  ? `, collecting ${followedText(r.stream.followed)}`
                  : ""}{" "}
                <Button disabled={locked} onClick={() => void removeReady(r)}>
                  Remove
                </Button>
              </li>
            ))}
            {script.streams.map((s, i) => (
              <li key={JSON.stringify(s)}>
                {s.kind === "ssh"
                  ? `${s.target}:${s.port}`
                  : `log-sump ${s.dockerHost} at ${s.url}`}
                {followedText(s.followed) ? `, collecting ${followedText(s.followed)}` : ""}
                {s.kind === "logsump" ? (
                  <input
                    type="password"
                    aria-label={`API key of data source ${i + 1}`}
                    placeholder="API key"
                    disabled={locked}
                    value={answers.apiKeys[i] ?? ""}
                    onChange={(e) => {
                      const key = e.currentTarget.value;
                      setAnswers((a) => ({ ...a, apiKeys: { ...a.apiKeys, [i]: key } }));
                    }}
                  />
                ) : null}{" "}
                <Button disabled={locked} onClick={() => removeStream(i)}>
                  Remove
                </Button>
              </li>
            ))}
          </ul>
          {installed ? (
            <Button id="setup-add-source" disabled={locked} onClick={() => setAdding(true)}>
              Add Data Source…
            </Button>
          ) : null}
          <fieldset className="keys-box" disabled={locked} hidden={installed}>
            <legend>Add a data source</legend>
            <label className="radio-row">
              <input
                type="radio"
                name="setup-stream-kind"
                checked={draft.kind === "ssh"}
                onChange={() => setDraft({ ...draft, kind: "ssh" })}
              />{" "}
              A Docker host over SSH
            </label>
            <label className="radio-row">
              <input
                type="radio"
                name="setup-stream-kind"
                checked={draft.kind === "logsump"}
                onChange={() => setDraft({ ...draft, kind: "logsump" })}
              />{" "}
              A log-sump Docker host
            </label>
            {draft.kind === "ssh" ? (
              <>
                <input
                  id="setup-stream-target"
                  type="text"
                  placeholder="user@host"
                  value={draft.target}
                  onChange={(e) => setDraft({ ...draft, target: e.currentTarget.value })}
                />
                <input
                  id="setup-stream-port"
                  type="number"
                  min={1}
                  max={65535}
                  aria-label="SSH port"
                  value={draft.port}
                  onChange={(e) => setDraft({ ...draft, port: Number(e.currentTarget.value) })}
                />
              </>
            ) : (
              <>
                <input
                  id="setup-stream-url"
                  type="text"
                  placeholder="https://log-sump.example.com"
                  value={draft.url}
                  onChange={(e) => setDraft({ ...draft, url: e.currentTarget.value })}
                />
                <input
                  id="setup-stream-docker-host"
                  type="text"
                  placeholder="Docker host"
                  value={draft.dockerHost}
                  onChange={(e) => setDraft({ ...draft, dockerHost: e.currentTarget.value })}
                />
                <input
                  id="setup-stream-api-key"
                  type="password"
                  placeholder="API key"
                  value={draft.apiKey}
                  onChange={(e) => setDraft({ ...draft, apiKey: e.currentTarget.value })}
                />
              </>
            )}
            <input
              id="setup-stream-follow"
              type="text"
              placeholder="Containers to collect, comma separated"
              value={draft.follow}
              onChange={(e) => setDraft({ ...draft, follow: e.currentTarget.value })}
            />
            <Button
              id="setup-stream-add"
              disabled={
                draft.kind === "ssh"
                  ? !draft.target.trim()
                  : !draft.url.trim() || !draft.dockerHost.trim()
              }
              onClick={addStream}
            >
              Add
            </Button>
          </fieldset>
        </form>

        <form onSubmit={next} hidden={page !== 3}>
          {script.events.length === 0 ? (
            <p className="note">
              No events. A Sump template brings its events; New Event… adds more once the project is
              set up.
            </p>
          ) : (
            <ul id="setup-events">
              {script.events.map((e, i) => (
                <li key={JSON.stringify(e)}>
                  {e.name} (on {e.stream}){" "}
                  <Button disabled={locked} onClick={() => removeEvent(i)}>
                    Remove
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </form>

        <div hidden={page !== PAGES.length - 1}>
          <StepList id="setup-steps" steps={plan()} ran={steps !== null} />
          {shownKey && !installed ? <AccessKeyShown accessKey={shownKey} /> : null}
        </div>

        <div id="setup-error" className="error" hidden={!error}>
          {error}
        </div>
      </Dialog>
      {installed ? (
        <AddSourceSteps
          bridge={bridge}
          open={open && adding}
          onClose={() => {
            forget();
            setAdding(false);
          }}
          connect={connect}
          forget={forget}
          keep={(source: Stream, stream: TemplateStream) => {
            keep(source, stream);
            setReady((all) => [...all, { id: source.id, label: source.label, stream }]);
          }}
        />
      ) : null}
      <Dialog
        id="dlg-setup-stop"
        open={open && running && stopping}
        onClose={() => setStopping(false)}
        icon="project"
        title="Stop the setup?"
        actions={
          <>
            <Button id="setup-stop-cancel" onClick={() => setStopping(false)}>
              Keep Going
            </Button>
            <Button
              id="setup-stop-confirm"
              kind="danger"
              onClick={() => {
                setStopping(false);
                void bridge.setup?.stop();
              }}
            >
              Stop
            </Button>
          </>
        }
      >
        <p className="dlg-intro">It stops after the step running now. The steps done stay done.</p>
      </Dialog>
    </>
  );
}

/** The steps in order; `ran` says where each stands. */
function StepList({ id, steps, ran }: { id: string; steps: SetupStep[]; ran: boolean }) {
  return (
    <ol id={id}>
      {steps.map((s) => (
        <li key={s.key} data-state={s.state}>
          {s.label}
          {ran ? ` — ${s.state}` : ""}
          {s.reason ? `: ${s.reason}` : ""}
        </li>
      ))}
    </ol>
  );
}

/** A new private Sump's access key, shown once (FR-000376-sJpO9KMY). */
function AccessKeyShown({ accessKey }: { accessKey: string }) {
  return (
    <div id="setup-access-shown" role="alert">
      The private Sump's access key, shown this once: <code>{accessKey}</code>{" "}
      <CopyButton id="setup-copy-access" text={accessKey} />
      <p className="tdoc ssh-key-hint">{ACCESS_KEY_USE}</p>
    </div>
  );
}

/** The wizard, in a window of its own in VS Code (REQ-000134-sJpO9KMY). */
const FloatingWizard = floating("SetupWizard", SetupWizardShown, {
  open: (p) => p.open,
  dismiss: (p) => p.onClose(),
  size: { width: 680, height: 560 },
});

/** The setup wizard; a host its data source steps reached and did not add is taken out again. */
export function SetupWizard(props: SetupWizardProps) {
  const reached = useReached(props.bridge.sump.request);
  return (
    <FloatingWizard
      {...props}
      {...reached}
      onClose={() => {
        reached.forget();
        props.onClose();
      }}
    />
  );
}
