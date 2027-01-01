/**
 * Add Data Source… (REQ-000147-sJpO9KMY, br-STREAM-000012-sJpO9KMY): a new
 * host for the window's Sump to collect, in three steps, each checked before
 * the next: where its containers are (a Docker host over SSH, or a log-sump
 * server), connecting to it, then what to collect there and how (directly, or
 * with a sub-Sump).
 *
 * The Sump tests a host by adding it, with nothing collected. It is taken out
 * again unless the last button is pressed (FR-000449-sJpO9KMY): by
 * `AddSourceDialog`, in the page that opened it, as in VS Code the steps are
 * in a window of their own that can be closed at any time.
 */
import { type FormEvent, useEffect, useRef, useState } from "react";
import { Button, CopyButton, Dialog } from "../components/index.js";
import { floating } from "../floating/floating.js";
import type { ShellBridge } from "../shell/bridge.js";
import { useVaultGate } from "../shell/VaultDialog.js";
import {
  addLogSumpStream,
  addStream,
  type LogSumpHost,
  listStreams,
  logSumpHosts,
  type Outcome,
  removeStream,
  type Stream,
  setFollowed,
  streamTargets,
  sumpPublicKey,
  type Targets,
} from "./api.js";
import { type Check, failedChecks, letInCommand, parseTarget } from "./connect.js";
import { consentSteps, promoteText } from "./PromoteDialog.js";
import { followedFrom, TargetList } from "./TargetList.js";
import "./addsource.css";

/** A refusal's words, a Sump without the log-sump plugin said plainly. */
export function logSumpMessage(message: string): string {
  return message === "Not Found" ? "This Sump has no log-sump plugin" : message;
}

/** What a log-sump server is, where it is chosen (REQ-000143-sJpO9KMY). */
export const LOG_SUMP_USE =
  "A separate program that already collects Docker hosts, not one of correlate's Log Sumps. Needs its URL and an API key.";

/** A source to connect to. */
export type SourceForm =
  | { kind: "ssh"; target: string; port: number }
  | { kind: "logsump"; url: string; apiKey: string; dockerHost: string };

/** The dialog's props. */
export interface AddSourceDialogProps {
  bridge: ShellBridge;
  open: boolean;
  onClose: () => void;
}

/** The steps' props: what the page that opened them does for them. */
interface StepsProps extends AddSourceDialogProps {
  /** Reach a source, in place of the one reached before; refused when the Sump has it already. */
  connect: (form: SourceForm) => Promise<Outcome<Stream>>;
  /** Forget the source reached, as another one is being given. */
  forget: () => void;
  /** Keep the source reached: it is added. */
  keep: () => void;
}

const STEPS = ["Where", "Connect", "What to collect"] as const;

/** The three steps. */
function AddSourceSteps({ bridge, open, onClose, connect, forget, keep }: StepsProps) {
  const request = bridge.sump.request;
  const { ensure } = useVaultGate();
  const [step, setStep] = useState(0);
  const [kind, setKind] = useState<SourceForm["kind"]>("ssh");
  const [target, setTarget] = useState("");
  const [port, setPort] = useState(22);
  const [url, setUrl] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [hosts, setHosts] = useState<LogSumpHost[]>([]);
  const [dockerHost, setDockerHost] = useState("");
  const [sump, setSump] = useState("this Sump");
  const [version, setVersion] = useState<string | null>(null);
  const [publicKey, setPublicKey] = useState("");
  const [source, setSource] = useState<Stream | null>(null);
  const [targets, setTargets] = useState<Targets | null>(null);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [find, setFind] = useState("");
  const [viaSubSump, setViaSubSump] = useState(false);
  const [checks, setChecks] = useState<Check[]>([]);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  /** Added, its sub-Sump not created: nothing is left to do but close. */
  const [added, setAdded] = useState(false);

  // Each opening starts afresh, a key typed before forgotten.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once per opening.
  useEffect(() => {
    setStep(0);
    setKind("ssh");
    setTarget("");
    setPort(22);
    setUrl("");
    setFind("");
    setViaSubSump(false);
    setAdded(false);
    setBusy(false);
    setApiKey("");
    changed();
    if (!open) return;
    void (async () => {
      const active = await bridge.sump.active?.();
      if (active?.name) setSump(active.name);
      const key = await sumpPublicKey(request);
      if (key.ok) setPublicKey(key.value);
      const info = await request({ method: "GET", path: "/federation/info" });
      const v = info.ok ? (info.value as { version?: unknown } | null)?.version : null;
      setVersion(typeof v === "string" && v ? v : null);
    })();
  }, [open]);

  /** Another source than the one reached, if any, is being given. */
  const drop = () => {
    if (source) forget();
    setSource(null);
    setTargets(null);
    setChecked(new Set());
    setChecks([]);
  };
  /** As `drop`, and the log-sump's hosts are to be asked again. */
  const changed = () => {
    drop();
    setHosts([]);
    setDockerHost("");
    setStatus("");
    setError("");
  };

  const at = parseTarget(target);
  const host = kind === "ssh" ? (at?.host ?? "the host") : dockerHost || "the host";
  const command = letInCommand(publicKey);

  /** Reach the source and list what runs there; whether it answered. */
  const reach = async (): Promise<boolean> => {
    if (source && targets) return true;
    setBusy(true);
    setError("");
    setChecks([]);
    setStatus(`Connecting to ${host}…`);
    const reached = source
      ? ({ ok: true, value: source } as const)
      : await connect(
          kind === "ssh"
            ? { kind, target: target.trim(), port }
            : { kind, url: url.trim(), apiKey, dockerHost },
        );
    if (reached.ok) setSource(reached.value);
    const listed = reached.ok ? await streamTargets(request, reached.value.id) : reached;
    setBusy(false);
    setStatus("");
    if (!listed.ok) {
      if (kind === "ssh" && !reached.ok) setChecks(failedChecks(target, listed.message));
      setError(kind === "ssh" ? listed.message : logSumpMessage(listed.message));
      return false;
    }
    setTargets(listed.value);
    const n = listed.value.containers.length;
    setChecks([
      ...(kind === "ssh" ? [{ ok: true, text: `Signed in as ${at?.user}` }] : []),
      { ok: true, text: `Docker answers, ${n} ${n === 1 ? "container" : "containers"} running` },
    ]);
    return true;
  };

  /** The Docker hosts the log-sump lets this key read. */
  const listHosts = async () => {
    changed();
    setBusy(true);
    setError("");
    setStatus(`Asking the log-sump at ${url.trim()} for its hosts…`);
    const r = await logSumpHosts(request, url.trim(), apiKey);
    setBusy(false);
    setStatus("");
    if (!r.ok) return setError(logSumpMessage(r.message));
    setHosts(r.value);
    setDockerHost(r.value[0]?.id ?? "");
    if (r.value.length === 0) setError("This key may read no Docker host on that log-sump");
  };

  /** Collect what is ticked; then, when asked for, install the sub-Sump. */
  const add = async () => {
    if (!source || !targets) return;
    const withSubSump = viaSubSump && source.kind === "ssh" && bridge.stream?.promote;
    if (withSubSump && !(await ensure()))
      return setError("The key vault is locked: unlock it to create a sub-Sump.");
    setBusy(true);
    setError("");
    const r = await setFollowed(request, source, followedFrom(targets, checked));
    if (!r.ok) {
      setBusy(false);
      return setError(r.message);
    }
    keep();
    const n = r.value.containers.length + r.value.services.length;
    void bridge.status.add(`Added ${source.label}: collecting ${n} there`);
    if (withSubSump) {
      setStatus(`Creating a sub-Sump on ${host}…`);
      const made = await withSubSump(source.id);
      setStatus("");
      const text = promoteText(made);
      void bridge.status.add(text);
      if (!made.ok) {
        setBusy(false);
        setAdded(true);
        return setError(`${host} is added, and collected directly over SSH. ${text}`);
      }
    }
    setBusy(false);
    onClose();
  };

  /** Adding cannot be called off half-way. */
  const adding = busy && step === 2;
  const ready =
    step === 0
      ? kind === "ssh"
        ? at !== null && port >= 1 && port <= 65535
        : /^https?:\/\/\S+/.test(url.trim())
      : step === 1
        ? kind === "ssh" || dockerHost !== ""
        : targets !== null &&
          (checked.size > 0 || targets.containers.length + (targets.services?.length ?? 0) === 0);

  const next = async (event?: FormEvent) => {
    event?.preventDefault();
    if (busy || added || !ready) return;
    if (step === 0) return setStep(1);
    if (step === 1) return void ((await reach()) && setStep(2));
    await add();
  };

  const wanted = find.trim().toLowerCase();
  const shown: Targets | null = targets && {
    ...targets,
    containers: targets.containers.filter((c) =>
      `${c.name} ${c.image}`.toLowerCase().includes(wanted),
    ),
    services: targets.services?.filter((s) => s.name.toLowerCase().includes(wanted)) ?? null,
  };

  return (
    <Dialog
      id="dlg-add-source"
      open={open}
      onClose={adding ? () => {} : onClose}
      icon="host"
      title={`Add a Data Source to ${sump}`}
      actions={
        added ? (
          <Button id="as-close" kind="primary" onClick={onClose}>
            Close
          </Button>
        ) : (
          <>
            <Button
              id="as-cancel"
              title="Close; nothing is added"
              disabled={adding}
              onClick={onClose}
            >
              Cancel
            </Button>
            {step > 0 ? (
              <Button
                id="as-back"
                disabled={busy}
                onClick={() => {
                  setError("");
                  setStep(step - 1);
                }}
              >
                Back
              </Button>
            ) : null}
            <Button
              id="as-next"
              kind="primary"
              disabled={busy || !ready}
              onClick={() => void next()}
            >
              {step < 2 ? "Next" : `Add ${host}`}
            </Button>
          </>
        )
      }
    >
      <ol id="as-steps" aria-label="Steps">
        {STEPS.map((name, i) => (
          <li key={name} aria-current={i === step ? "step" : undefined}>
            {i === step ? <strong>{name}</strong> : name}
          </li>
        ))}
      </ol>

      {step === 0 ? (
        <form className="as-step" onSubmit={(e) => void next(e)}>
          <fieldset className="keys-box">
            <legend>Where are the containers?</legend>
            {(
              [
                ["ssh", "On another Docker host", `${sump} connects to it over SSH.`],
                ["logsump", "On a log-sump server", LOG_SUMP_USE],
              ] as const
            ).map(([value, text, about]) => (
              <label key={value} className="as-choice">
                <input
                  type="radio"
                  name="as-kind"
                  value={value}
                  checked={kind === value}
                  onChange={() => {
                    changed();
                    setKind(value);
                  }}
                />
                <span>{text}</span>
                <span className="tdoc">{about}</span>
              </label>
            ))}
          </fieldset>
          {kind === "ssh" ? (
            <>
              <label className="ctl block">
                Host
                <input
                  id="as-target"
                  type="text"
                  autoComplete="off"
                  placeholder="user@host"
                  value={target}
                  onChange={(e) => {
                    changed();
                    setTarget(e.currentTarget.value);
                  }}
                />
              </label>
              <label className="ctl block">
                SSH port
                <input
                  id="as-port"
                  type="number"
                  min={1}
                  max={65535}
                  value={port}
                  onChange={(e) => {
                    changed();
                    setPort(Number(e.currentTarget.value));
                  }}
                />
              </label>
            </>
          ) : (
            <>
              <label className="ctl block">
                log-sump URL
                <input
                  id="as-url"
                  type="url"
                  placeholder="http://logs-1:8080"
                  value={url}
                  onChange={(e) => {
                    changed();
                    setUrl(e.currentTarget.value);
                  }}
                />
              </label>
              <p className="dlg-intro muted">
                The machine its server runs on and its port, 8080 unless changed; not localhost,
                which is the Sump's own container.
              </p>
            </>
          )}
        </form>
      ) : null}

      {step === 1 && kind === "ssh" ? (
        <form className="as-step" onSubmit={(e) => void next(e)}>
          <fieldset className="keys-box">
            <legend>{`Let ${sump} into ${host}`}</legend>
            <p className="dlg-intro">
              {command
                ? `Run this once on ${host}, as ${at?.user}:`
                : `Add this line to ~/.ssh/authorized_keys on ${host}, as ${at?.user}:`}
            </p>
            <div className="as-command">
              <code id="as-command">
                {command ?? (publicKey || "The Sump did not give its key")}
              </code>
              <CopyButton text={command ?? publicKey} disabled={!publicKey} />
            </div>
            <p className="dlg-intro muted">
              {`It adds ${sump}'s public key. Its private key never leaves ${sump}. Already done? Go on.`}
            </p>
          </fieldset>
          <Button id="as-test" disabled={busy || targets !== null} onClick={() => void reach()}>
            Test Connection
          </Button>
        </form>
      ) : null}

      {step === 1 && kind === "logsump" ? (
        <form className="as-step" onSubmit={(e) => void next(e)}>
          <label className="ctl block">
            API key
            <input
              id="as-api-key"
              type="password"
              autoComplete="off"
              value={apiKey}
              onChange={(e) => {
                changed();
                setApiKey(e.currentTarget.value);
              }}
            />
          </label>
          <p className="dlg-intro muted">
            From whoever runs the log-sump; the Sump keeps it and never shows it again.
          </p>
          <Button id="as-hosts" disabled={busy || !apiKey.trim()} onClick={() => void listHosts()}>
            List Its Hosts
          </Button>
          {hosts.length > 0 ? (
            <label className="ctl block">
              Docker host
              <select
                id="as-docker-host"
                value={dockerHost}
                onChange={(e) => {
                  drop();
                  setDockerHost(e.currentTarget.value);
                }}
              >
                {hosts.map((h) => (
                  <option key={h.id} value={h.id}>
                    {h.id}
                    {h.enabled ? "" : " (not collecting)"}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
        </form>
      ) : null}

      {step === 1 && checks.length > 0 ? (
        <ul id="as-checks" className="as-checks" aria-label="The connection">
          {checks.map((c) => (
            <li key={c.text}>{`${c.ok ? "✔" : "✖"} ${c.text}`}</li>
          ))}
        </ul>
      ) : null}

      {step === 2 && shown && !added ? (
        <form className="as-step" onSubmit={(e) => void next(e)}>
          <fieldset className="keys-box">
            <legend>{`What should ${sump} collect from ${host}?`}</legend>
            <label className="ctl block">
              Find a container
              <input
                id="as-find"
                type="search"
                value={find}
                onChange={(e) => setFind(e.currentTarget.value)}
              />
            </label>
            <div className="as-targets">
              {wanted && shown.containers.length + (shown.services?.length ?? 0) === 0 ? (
                <p className="muted">Nothing there has that name.</p>
              ) : (
                <TargetList targets={shown} checked={checked} onChange={setChecked} />
              )}
            </div>
          </fieldset>
          {kind === "ssh" && bridge.stream?.promote ? (
            <fieldset className="keys-box">
              <legend>How?</legend>
              {(
                [
                  [false, "Directly over SSH", `Nothing is installed on ${host}.`],
                  [
                    true,
                    "With a sub-Sump",
                    "It keeps collecting while the two are disconnected. It is installed there.",
                  ],
                ] as const
              ).map(([value, text, about]) => (
                <label key={text} className="as-choice">
                  <input
                    type="radio"
                    name="as-how"
                    checked={viaSubSump === value}
                    onChange={() => setViaSubSump(value)}
                  />
                  <span>{text}</span>
                  <span className="tdoc">{about}</span>
                </label>
              ))}
              {viaSubSump && source ? (
                <ul id="as-consent" className="dlg-intro" aria-label="What creating it does">
                  {consentSteps(sump, source, version).map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
              ) : null}
            </fieldset>
          ) : null}
        </form>
      ) : null}

      <div id="as-status" className="muted" role="status">
        {status}
      </div>
      <div id="as-error" className="error" role="alert" hidden={!error}>
        {error}
      </div>
    </Dialog>
  );
}

/** The steps, in a window of their own in VS Code (REQ-000134-sJpO9KMY). */
const FloatingSteps = floating("AddSourceDialog", AddSourceSteps, {
  open: (p) => p.open,
  dismiss: (p) => p.onClose(),
  size: { width: 600, height: 520 },
});

/** Add Data Source…, and what it reached and did not add taken out again (FR-000449-sJpO9KMY). */
export function AddSourceDialog({ bridge, open, onClose }: AddSourceDialogProps) {
  const request = bridge.sump.request;
  /** The source reached and not added yet. */
  const reached = useRef<string | null>(null);
  /** Counts what makes an answer too late: another source asked for, or the dialog closed. */
  const turn = useRef(0);

  const forget = () => {
    turn.current++;
    const id = reached.current;
    reached.current = null;
    if (id) void removeStream(request, id);
  };
  const connect = async (form: SourceForm): Promise<Outcome<Stream>> => {
    forget();
    const mine = turn.current;
    const before = await listStreams(request);
    if (!before.ok) return before;
    const made =
      form.kind === "ssh"
        ? await addStream(request, form.target, form.port)
        : await addLogSumpStream(request, form.url, form.apiKey, form.dockerHost);
    if (!made.ok) return made;
    // One it had already is left as it is: never taken out by a Cancel here.
    if (before.value.some((s) => s.id === made.value.id))
      return {
        ok: false,
        message: `${made.value.label} is a data source already: use Choose Containers… on its menu.`,
      };
    if (mine !== turn.current) {
      void removeStream(request, made.value.id);
      return { ok: false, message: "Cancelled" };
    }
    reached.current = made.value.id;
    return made;
  };
  return (
    <FloatingSteps
      bridge={bridge}
      open={open}
      onClose={() => {
        forget();
        onClose();
      }}
      connect={connect}
      forget={forget}
      keep={() => {
        reached.current = null;
      }}
    />
  );
}
