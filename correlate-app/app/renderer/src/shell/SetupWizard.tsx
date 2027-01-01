/**
 * The setup wizard (FEAT-000101-sJpO9KMY, REQ-000128-sJpO9KMY): File > Setup
 * Wizard… walks through a new project, its Sump (installed on this computer
 * or on a host over SSH, optionally from a Sump template, or joined), its
 * data sources and its events, then sums them up; Set Up runs them one at a
 * time, each shown waiting, running, done or failed (FR-000398-sJpO9KMY,
 * FR-000399-sJpO9KMY). A failed step stops the run and keeps what is done;
 * its answers can be corrected and the run resumed from it.
 *
 * The answers save as a setup script, with no secret (Save as Setup
 * Script…), and File > Run Setup Script… opens the wizard filled from one, at
 * the first step missing a value, or at its summary (FR-000400-sJpO9KMY).
 * Nothing runs until the user presses Set Up (`br-PROJ-000010-sJpO9KMY`).
 * Secrets (a private Sump's access key, a log-sump stream's API key) are
 * asked for here and given to the run only.
 */
import { type FormEvent, useEffect, useState } from "react";
import { Button, CopyButton, Dialog } from "../components/index.js";
import { floating } from "../floating/floating.js";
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

/**
 * Docker on this computer: refused by the user, being asked, not answering,
 * or answering. Only the last lets a Sump be installed here
 * (br-CONN-000006-sJpO9KMY).
 */
export type DockerHere = "refused" | "checking" | "absent" | "ready";

/** Why no Sump can be installed on this computer: beside the choice, and as its page's problem. */
const NO_LOCAL: Record<Exclude<DockerHere, "ready">, { note: string; problem: string }> = {
  refused: { note: "Docker is not used here", problem: "Docker is not used on this computer." },
  checking: {
    note: "checking for Docker…",
    problem: "Still checking for Docker on this computer: try again in a moment.",
  },
  absent: {
    note: "Docker does not answer here",
    problem: "Docker does not answer on this computer: start it, or choose a host over SSH.",
  },
};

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
function SetupWizardShown({ bridge, open, onClose, from, say }: SetupWizardProps) {
  const [answers, setAnswers] = useState<SetupAnswers>(emptyAnswers);
  const [page, setPage] = useState(0);
  const [templates, setTemplates] = useState<SumpTemplate[]>([]);
  const [taken, setTaken] = useState<string[]>([]);
  const [dockerRefused, setDockerRefused] = useState(false);
  /** Whether Docker answers here; null until it was asked. */
  const [dockerAnswers, setDockerAnswers] = useState<boolean | null>(null);
  const [draft, setDraft] = useState<StreamDraft>(NEW_STREAM);
  const [steps, setSteps] = useState<SetupStep[] | null>(null);
  const [running, setRunning] = useState(false);
  /** Asking whether to stop the running setup: a dialog of ours, as VS Code's pages have no `confirm` (REQ-000133-sJpO9KMY). */
  const [stopping, setStopping] = useState(false);
  const [end, setEnd] = useState<"done" | "failed" | "stopped" | null>(null);
  const [shownKey, setShownKey] = useState("");
  const [error, setError] = useState("");
  const [notes, setNotes] = useState<string[]>([]);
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
    setDockerAnswers(null);
    void bridge.preferences?.docker?.().then((d) => setDockerRefused(d.refused));
  }, [open, from, bridge]);

  // Asked on opening and again on each visit to the Sump page, so Docker
  // started meanwhile is seen without losing the answers given.
  const onSumpPage = page === 1;
  // biome-ignore lint/correctness/useExhaustiveDependencies: onSumpPage asks again.
  useEffect(() => {
    if (!open) return;
    let current = true;
    const answer = (docker: boolean) => {
      if (current) setDockerAnswers(docker);
    };
    // An older main process has no plan: the install itself checks Docker.
    if (!bridge.sump.plan) answer(true);
    else
      bridge.sump.plan().then(
        (p) => answer(p.docker),
        () => answer(false),
      );
    return () => {
      current = false;
    };
  }, [open, from, bridge, onSumpPage]);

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

  const docker: DockerHere = dockerRefused
    ? "refused"
    : dockerAnswers === null
      ? "checking"
      : dockerAnswers
        ? "ready"
        : "absent";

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
    const answer = end ? await bridge.setup.resume(request) : await bridge.setup.run(request);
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

  const save = async () => {
    if (!bridge.setup) return setError("This window cannot save a setup script.");
    const answer = await bridge.setup.save({ script: cleaned() });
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
  };

  const done = end === "done";
  const locked = running || done;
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
              <Button kind="primary" id="setup-next" disabled={locked} onClick={() => next()}>
                Next
              </Button>
            )}
            <Button onClick={close}>{done ? "Close" : running ? "Stop" : "Cancel"}</Button>
          </>
        }
      >
        <ol id="setup-pages" aria-label="Steps">
          {PAGES.map((name, i) => (
            <li key={name} aria-current={i === page ? "step" : undefined}>
              {i === page ? <strong>{name}</strong> : name}
            </li>
          ))}
        </ol>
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
          <fieldset className="keys-box" disabled={locked}>
            <legend>Log Sump</legend>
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
                  ? "Install a Sump on a host over SSH"
                  : w === "local"
                    ? docker === "ready"
                      ? "Install a Sump on this computer"
                      : `Install a Sump on this computer (${NO_LOCAL[docker].note})`
                    : "Join a Sump running on a host"}
              </label>
            ))}
          </fieldset>
          {sump.where !== "join" && templates.length > 0 ? (
            <label className="ctl block">
              Start from a template
              <select
                id="setup-template"
                disabled={locked}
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
                SSH target (user@host)
                <input
                  id="setup-target"
                  type="text"
                  autoComplete="off"
                  disabled={locked}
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
                  disabled={locked}
                  value={sump.sshPort}
                  onChange={(e) => setSump({ sshPort: Number(e.currentTarget.value) })}
                />
              </label>
              <label className="ctl block">
                Sump port
                <input
                  id="setup-sump-port"
                  type="number"
                  min={1}
                  max={65535}
                  disabled={locked}
                  value={sump.sumpPort}
                  onChange={(e) => setSump({ sumpPort: Number(e.currentTarget.value) })}
                />
              </label>
              <fieldset className="keys-box" disabled={locked}>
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
                <div className="ctl">
                  <input id="setup-key-file" type="text" readOnly value={sump.keyFile ?? ""} />
                  <Button onClick={() => void pickKey()}>Choose Key File…</Button>
                </div>
              </fieldset>
              <label className="radio-row">
                <input
                  id="setup-private"
                  type="checkbox"
                  disabled={locked}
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
                    disabled={locked}
                    value={sump.fluentPort ?? 5141}
                    onChange={(e) => setSump({ fluentPort: Number(e.currentTarget.value) })}
                  />
                </label>
              ) : null}
              {sump.private && sump.where === "join" ? (
                <label className="ctl block">
                  Access key (kept for this setup only)
                  <input
                    id="setup-access-key"
                    type="password"
                    autoComplete="off"
                    disabled={locked}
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
            <fieldset className="keys-box" disabled={locked}>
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
          ) : null}
        </form>

        <form onSubmit={next} hidden={page !== 2}>
          <label className="ctl block">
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
          <fieldset className="keys-box" disabled={locked}>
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
              placeholder="Containers to follow, comma separated"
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
          <ol id="setup-steps">
            {(
              steps ??
              summaryOf(script).map((label): SetupStep => ({ key: label, label, state: "waiting" }))
            ).map((s) => (
              <li key={s.key} data-state={s.state}>
                {s.label}
                {steps ? ` — ${s.state}` : ""}
                {s.reason ? `: ${s.reason}` : ""}
              </li>
            ))}
          </ol>
          {shownKey ? (
            <div id="setup-access-shown" role="alert">
              The private Sump's access key, shown this once: <code>{shownKey}</code>{" "}
              <CopyButton id="setup-copy-access" text={shownKey} />
              <p className="tdoc ssh-key-hint">{ACCESS_KEY_USE}</p>
            </div>
          ) : null}
        </div>

        <div id="setup-error" className="error" hidden={!error}>
          {error}
        </div>
      </Dialog>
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

/** SetupWizard, in a window of its own in VS Code (REQ-000134-sJpO9KMY). */
export const SetupWizard = floating("SetupWizard", SetupWizardShown, {
  open: (p) => p.open,
  dismiss: (p) => p.onClose(),
  size: { width: 680, height: 560 },
});
