/**
 * Add Log Sump… (REQ-000148-sJpO9KMY, first REQ-000058-sJpO9KMY, from cttc's
 * New Gateway dialog, `#dlg-gateway-setup`), in the steps Add Data Source…
 * has: where the Log Sump is (another machine, this computer, or a private
 * Sump to join), connecting to that machine, then what to collect on it.
 *
 * Nothing is installed before the button that names the host. A failure says
 * its step; nothing is left on the host (br-SUMP-000007). A host whose shared
 * Sump runs is joined instead (FR-000368-sJpO9KMY). What is rarely changed is
 * under More Options: a template (REQ-000114-sJpO9KMY), a private Sump on the
 * next free ports (FR-000375-sJpO9KMY), whose access key is shown once
 * (FR-000376-sJpO9KMY), keeping it on its host (FR-000412-sJpO9KMY), and its
 * image: this version's, a registry reference, or a local image file (`.tar`
 * or `.tar.gz`, `docker save` output) copied over SSH, for a host that cannot
 * reach the registry. The SSH key is the app's own, a key file (read by the
 * main process) or a pasted one.
 *
 * The last step lists the containers of the Sump's own host. A template has
 * them already: it is set up on the Sump by the main process, and the dialog
 * closes.
 */
import { type FormEvent, useEffect, useState } from "react";
import { Button, CopyButton, Dialog, More, Steps } from "../components/index.js";
import { floating } from "../floating/floating.js";
import { setFollowed, streamTargets, type Targets } from "../streams/api.js";
import { type Check, parseTarget, sumpHostChecks } from "../streams/connect.js";
import { PickTargets } from "../streams/PickTargets.js";
import { followedFrom, initialChecked } from "../streams/TargetList.js";
import "../streams/addsource.css";
import type {
  ImageChoice,
  ProvisionAnswer,
  ProvisionJoin,
  RemoteProvision,
  ShellBridge,
  SumpTemplate,
} from "./bridge.js";
import { NO_LOCAL, useDockerHere } from "./dockerHere.js";
import { LetIn } from "./LetIn.js";
import { useVaultGate } from "./VaultDialog.js";

/** The dialog's props. */
export interface NewSumpDialogProps {
  bridge: ShellBridge;
  open: boolean;
  onClose: () => void;
  /** Said once the Sump is added and this window is on it. */
  onAdded?: (id: string) => void;
}

type KeyMode = "own" | "path" | "paste";
type ImageMode = "default" | "registry" | "tarball";
/** Where the Log Sump is: another machine, this computer, or a private Sump to join there. */
export type SumpWhere = "remote" | "local" | "join";

/** What the form holds. */
export interface NewSumpForm {
  where: SumpWhere;
  /** The machine, as `user@host`. */
  target: string;
  port: number;
  keyMode: KeyMode;
  keyPath: string;
  keyPaste: string;
  imageMode: ImageMode;
  imageRef: string;
  imagePath: string;
  /** The template started from; "" for none. */
  template: string;
  /** The Sump port a template gives, or a private Sump's; null: the default. */
  sumpPort: number | null;
  /** A private Sump beside the host's shared one (REQ-000121-sJpO9KMY). */
  private: boolean;
  /** A private Sump's log input port; null until filled in. */
  fluentPort: number | null;
  /** The access key a private Sump is joined with. */
  accessKey: string;
  /** Keep the new Sump on its host until you remove it (FR-000412-sJpO9KMY). */
  kept: boolean;
}

export const EMPTY_FORM: NewSumpForm = {
  where: "remote",
  target: "",
  port: 22,
  keyMode: "own",
  keyPath: "",
  keyPaste: "",
  imageMode: "default",
  imageRef: "",
  imagePath: "",
  template: "",
  sumpPort: null,
  private: false,
  fluentPort: null,
  accessKey: "",
  kept: false,
};

/** The form once template `t` is chosen: its image and ports; host, user and key kept. */
export function withTemplate(form: NewSumpForm, t: SumpTemplate | undefined): NewSumpForm {
  if (!t) return { ...form, template: "", sumpPort: null };
  const image = t.image;
  return {
    ...form,
    template: t.id,
    port: t.sshPort,
    sumpPort: t.sumpPort,
    imageMode:
      image.kind === "registry" ? "registry" : image.kind === "file" ? "tarball" : "default",
    imageRef: image.kind === "registry" ? image.ref : "",
    imagePath: image.kind === "file" ? image.path : "",
  };
}

/** The SSH key a form gives: none for the app's own; or why it cannot be used yet. */
function keyOf(form: NewSumpForm): { keyFile?: string; keyPem?: string } | string {
  if (form.keyMode === "path")
    return form.keyPath ? { keyFile: form.keyPath } : "Choose the SSH private key file.";
  if (form.keyMode === "paste")
    return form.keyPaste.trim() ? { keyPem: form.keyPaste } : "Paste the SSH private key.";
  return {};
}

/** The provisioning request for a form, or why it cannot be sent yet. */
export function provisionFor(form: NewSumpForm): RemoteProvision | string {
  const at = parseTarget(form.target);
  if (!at) return "Give the host as user@host.";
  if (!Number.isInteger(form.port) || form.port < 1 || form.port > 65535) {
    return "The SSH port is a whole number from 1 to 65535.";
  }
  let image: ImageChoice = { kind: "default" };
  if (form.imageMode === "registry") {
    if (!form.imageRef.trim()) return "Give the registry image reference.";
    image = { kind: "registry", ref: form.imageRef.trim() };
  } else if (form.imageMode === "tarball") {
    if (!form.imagePath) return "Choose the image file (.tar or .tar.gz).";
    image = { kind: "file", path: form.imagePath };
  }
  const request: RemoteProvision = {
    sshTarget: form.target.trim(),
    sshPort: form.port,
    name: at.host,
    image,
    switchTo: true,
  };
  if (form.sumpPort !== null) request.sumpPort = form.sumpPort;
  const joining = form.where === "join";
  if (joining || form.private) {
    const port = (n: number | null) => n !== null && Number.isInteger(n) && n >= 1 && n <= 65535;
    if (!port(form.sumpPort)) return "The Sump port is a whole number from 1 to 65535.";
    if (joining && !form.accessKey.trim()) return "Paste the Sump's access key.";
    if (!joining) {
      if (!port(form.fluentPort)) return "The log input port is a whole number from 1 to 65535.";
      if (form.fluentPort === form.sumpPort)
        return "The Sump port and the log input port must differ.";
      request.private = true;
      request.fluentPort = form.fluentPort as number;
    }
  }
  if (form.template) request.template = form.template;
  // A Sump you install; joining one keeps it as it is (br-SUMP-000016-sJpO9KMY).
  if (form.kept && !joining) request.kept = true;
  const key = keyOf(form);
  return typeof key === "string" ? key : { ...request, ...key };
}

/** A failed provisioning's words: its step, and why. */
export function failureText(answer: Extract<ProvisionAnswer, { ok: false }>): string {
  return answer.step === "check" ? answer.message : `Could not ${answer.step}: ${answer.message}`;
}

/**
 * What the dialog says while the Sump is installed: the host pulls the image
 * from its registry, or a local image file is copied to it over SSH first
 * (BUG-000105-sJpO9KMY).
 */
export function waitText(form: NewSumpForm): string {
  if (form.where === "local")
    return "Installing the Sump on this computer, please wait… Docker pulls its image first.";
  const host = parseTarget(form.target)?.host ?? "the host";
  const how =
    form.imageMode === "tarball"
      ? "A local image file is copied over SSH first."
      : "The host pulls the Sump's image from its registry first.";
  return `Installing the Sump on ${host}, please wait… ${how}`;
}

/** What the dialog says while it joins a host's shared Sump (FR-000368-sJpO9KMY), or a private one. */
export function joinWaitText(form: NewSumpForm): string {
  if (form.where === "local") return "Joining the Sump on this computer, please wait…";
  const which = form.where === "join" ? "private" : "shared";
  return `Joining the ${which} Sump on ${parseTarget(form.target)?.host ?? "the host"}, please wait…`;
}

/** What the owner is told with a new private Sump's access key (FR-000376-sJpO9KMY). */
export const KEY_SHOWN_ONCE =
  "This is the Sump's access key, shown this once: copy it now and give it only to those who may join. Neither the app nor the Sump can show it again; Replace Access Key… makes a new one.";

/** What a private Sump's access key is for, under the key (REQ-000142-sJpO9KMY). */
export const ACCESS_KEY_USE =
  "What it is: the secret that lets someone else use this private Sump. How to use it: they choose Add Log Sump… on their project's menu, then Join a private Sump with its access key, and give this key, the Sump's host and port, and an SSH login of their own on that host. You need no key: you are its owner.";

const STEPS = ["Where", "Connect", "What to collect"] as const;

/** A Sump found running where one was to be installed, offered to join (FR-000368-sJpO9KMY). */
type Offer = ProvisionJoin | { local: true; sumpPort: number };

/** The Sump the dialog installed or joined. */
interface Added {
  id: string;
  name: string;
  /** Whether its host's containers are to be chosen here: not when a template has them. */
  choose: boolean;
}

/** The dialog. */
function NewSumpDialogShown({ bridge, open, onClose, onAdded }: NewSumpDialogProps) {
  const request = bridge.sump.request;
  const [step, setStep] = useState(0);
  const [form, setForm] = useState<NewSumpForm>(EMPTY_FORM);
  const [ownKey, setOwnKey] = useState("");
  /** Whether `ownKey` is the key, not why there is none. */
  const [hasOwnKey, setHasOwnKey] = useState(false);
  const [error, setError] = useState("");
  const [checks, setChecks] = useState<Check[]>([]);
  const [offer, setOffer] = useState<Offer | undefined>();
  /** What is being waited for; "" when nothing is. */
  const [waiting, setWaiting] = useState("");
  const [testing, setTesting] = useState(false);
  const [templates, setTemplates] = useState<SumpTemplate[]>([]);
  const [added, setAdded] = useState<Added | null>(null);
  /** A new private Sump's access key, shown once until Done (FR-000376-sJpO9KMY). */
  const [shownKey, setShownKey] = useState("");
  const [targets, setTargets] = useState<Targets | null>(null);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const { ensure } = useVaultGate();
  const docker = useDockerHere(bridge, open, step);

  // Each opening: a fresh form, the app's own key to show (the vault opened
  // for it first, BUG-000104-sJpO9KMY), and the templates.
  useEffect(() => {
    if (!open) return;
    setStep(0);
    setForm(EMPTY_FORM);
    setError("");
    setChecks([]);
    setOffer(undefined);
    setWaiting("");
    setTesting(false);
    setAdded(null);
    setShownKey("");
    setTargets(null);
    setChecked(new Set());
    void ensure()
      .then(() => bridge.sump.identityKey?.())
      .then((r) => {
        if (!r) return;
        setOwnKey(r.ok ? r.publicKey : r.message);
        setHasOwnKey(r.ok);
      });
    void bridge.templates?.list().then((r) => setTemplates(r.ok ? r.value : []));
  }, [open, bridge, ensure]);

  /** Another answer: what was tested, refused or offered for the last one goes. */
  const set = (change: Partial<NewSumpForm>) => {
    setForm((f) => ({ ...f, ...change }));
    setError("");
    setChecks([]);
    setOffer(undefined);
  };
  const choose = async (kind: "key" | "image") => {
    const file = await bridge.sump.chooseFile?.(kind);
    if (file) set(kind === "key" ? { keyPath: file } : { imagePath: file });
  };

  /** The shared Sump's ports: its template's, or the default ones. */
  const sharedPorts = {
    sumpPort: templates.find((t) => t.id === form.template)?.sumpPort ?? null,
    fluentPort: null,
  };
  const at = parseTarget(form.target);
  const host = form.where === "local" ? "this computer" : (at?.host ?? "the host");
  const busy = waiting !== "" || testing;

  /**
   * Connect to the host and see that Docker answers, changing nothing there
   * (FR-000451-sJpO9KMY); a private Sump's ports are filled in with the next
   * free ones. The form with them; null when it failed, the dialog saying why.
   */
  const test = async (): Promise<NewSumpForm | null> => {
    const key = keyOf(form);
    if (typeof key === "string") {
      setError(key);
      return null;
    }
    if (!bridge.sump.freePorts) {
      setError("This window cannot test a connection.");
      return null;
    }
    if (!(await ensure())) {
      setError("The key vault is locked: unlock it first.");
      return null;
    }
    setError("");
    setChecks([]);
    setTesting(true);
    const answer = await bridge.sump.freePorts({
      sshTarget: form.target.trim(),
      sshPort: form.port,
      ...key,
    });
    setTesting(false);
    setChecks(sumpHostChecks(form.target, answer.ok ? undefined : answer));
    if (!answer.ok) {
      setError(failureText(answer));
      return null;
    }
    const filled =
      form.where === "remote" && form.private
        ? {
            ...form,
            sumpPort: form.sumpPort ?? answer.sumpPort,
            fluentPort: form.fluentPort ?? answer.fluentPort,
          }
        : form;
    setForm(filled);
    return filled;
  };

  /** The Sump is in the project: go on to its host's containers, or end. */
  const arrived = (sump: Added, accessKey?: string) => {
    onAdded?.(sump.id);
    setAdded(sump);
    if (accessKey) return setShownKey(accessKey);
    goOn(sump);
  };
  const goOn = (sump: Added) => {
    setShownKey("");
    if (!sump.choose) return onClose();
    setStep(2);
    void listContainers();
  };

  const install = async () => {
    const local = form.where === "local";
    let asked = form;
    // A private Sump without its ports yet: the next free ones.
    if (!local && form.private && (form.sumpPort === null || form.fluentPort === null)) {
      const filled = await test();
      if (!filled) return;
      asked = filled;
    }
    const details = local ? null : provisionFor(asked);
    if (typeof details === "string") return setError(details);
    const call = details
      ? bridge.sump.provisionRemote && (() => bridge.sump.provisionRemote?.(details))
      : bridge.sump.provisionLocal &&
        (() =>
          bridge.sump.provisionLocal?.({
            switchTo: true,
            ...(form.template ? { template: form.template } : {}),
          }));
    if (!call) return setError("This window cannot add a Sump.");
    if (!(await ensure())) return setError("The key vault is locked: unlock it to add the Sump.");
    setError("");
    setChecks([]);
    setOffer(undefined);
    setWaiting(waitText(asked));
    // A recording stays on the Sump it started on: nothing is asked
    // (br-REC-000001-sJpO9KMY as narrowed 2026-12-15).
    const answer = (await call()) as ProvisionAnswer;
    setWaiting("");
    if (!answer.ok) {
      setOffer(answer.join ?? (answer.joinLocal && { local: true, ...answer.joinLocal }));
      if (!local) setChecks(sumpHostChecks(form.target, answer));
      return setError(failureText(answer));
    }
    void bridge.status.add(
      `${!local && form.private ? "Private Sump" : "Sump"} on ${host} added, and this window is on it`,
    );
    const template = templates.find((t) => t.id === form.template);
    if (template) void bridge.status.add(`Setting template ${template.name} up on ${host}…`);
    arrived(
      { id: answer.id, name: host, choose: !template && answer.switched !== false },
      answer.accessKey,
    );
  };

  /**
   * Join the Sump `found` running there, or the private Sump the form names,
   * with its access key (FR-000368-sJpO9KMY, FR-000377-sJpO9KMY): this
   * machine's key is added as one of its users, nothing else changes there.
   */
  const join = async (found?: Offer) => {
    let details: Parameters<NonNullable<ShellBridge["sump"]["join"]>>[0];
    if (found && "local" in found) details = { ...found, switchTo: true };
    else {
      const asked = provisionFor(form);
      if (typeof asked === "string") return setError(asked);
      const { image: _image, template: _template, kept: _kept, ...rest } = asked;
      details = found
        ? { ...rest, ...found }
        : { ...rest, sumpPort: form.sumpPort as number, accessKey: form.accessKey.trim() };
    }
    if (!bridge.sump.join) return setError("This window cannot join a Sump.");
    if (!(await ensure())) return setError("The key vault is locked: unlock it to join the Sump.");
    setError("");
    setWaiting(joinWaitText(form));
    const answer = await bridge.sump.join(details);
    setWaiting("");
    if (!answer.ok) return setError(failureText(answer));
    setOffer(undefined);
    void bridge.status.add(
      found
        ? `${answer.already ? "You were already a user of" : "You joined"} the Sump on ${host}; it is in your project, and this window is on it`
        : `You joined the private Sump on ${host}; it is in your project, and this window is on it`,
    );
    arrived({ id: answer.id, name: host, choose: true });
  };

  /** List what runs on the Sump's own host. */
  const listContainers = async () => {
    setError("");
    setTargets(null);
    const listed = await streamTargets(request, "self");
    if (!listed.ok) return setError(listed.message);
    setTargets(listed.value);
    setChecked(initialChecked(listed.value));
  };

  const collect = async () => {
    if (!targets || !added) return;
    setWaiting(`Collecting on ${added.name}…`);
    const r = await setFollowed(request, "self", followedFrom(targets, checked));
    setWaiting("");
    if (!r.ok) return setError(r.message);
    const n = r.value.containers.length + r.value.services.length;
    void bridge.status.add(`The Sump on ${added.name} collects ${n} there`);
    onClose();
  };

  const ready =
    step === 0
      ? form.where === "local"
        ? docker === "ready"
        : at !== null && form.port >= 1 && form.port <= 65535
      : step === 1 || (targets !== null && checked.size > 0);

  const next = async (event?: FormEvent) => {
    event?.preventDefault();
    if (busy || !ready) return;
    if (offer) return join(offer);
    if (step === 2) return collect();
    if (step === 0 && form.where !== "local") return setStep(1);
    return form.where === "join" ? join() : install();
  };
  const nextLabel = offer
    ? "Join It"
    : step === 2
      ? "Collect Selected"
      : step === 0 && form.where !== "local"
        ? "Next"
        : form.where === "join"
          ? `Join the Sump on ${host}`
          : `Install on ${host}`;

  return (
    <Dialog
      id="dlg-gateway-setup"
      open={open}
      onClose={waiting || shownKey ? () => {} : onClose}
      icon="sump"
      title="Add Log Sump"
      actions={
        shownKey ? (
          <Button id="gw-btn-key-done" kind="primary" onClick={() => added && goOn(added)}>
            Done
          </Button>
        ) : waiting ? null : (
          <>
            <Button
              id="gw-btn-cancel"
              title={added ? "Close; choose its containers later" : "Close; nothing is installed"}
              onClick={onClose}
            >
              {added ? "Not Now" : "Cancel"}
            </Button>
            {step === 1 ? (
              <Button
                id="gw-btn-back"
                disabled={busy}
                onClick={() => {
                  setError("");
                  setChecks([]);
                  setOffer(undefined);
                  setStep(0);
                }}
              >
                Back
              </Button>
            ) : null}
            <Button
              id={offer ? "gw-btn-join" : "gw-btn-connect"}
              kind="primary"
              disabled={busy || !ready}
              onClick={() => void next()}
            >
              {nextLabel}
            </Button>
          </>
        )
      }
    >
      <Steps id="gw-steps" names={STEPS} at={shownKey ? 1 : step} />

      {shownKey ? (
        <div id="gw-key-shown" role="alert">
          <p className="dlg-intro">{KEY_SHOWN_ONCE}</p>
          <div className="ctl">
            <input
              id="gw-access-key"
              type="text"
              readOnly
              aria-label="Access key"
              value={shownKey}
              onFocus={(e) => e.currentTarget.select()}
            />
            <CopyButton id="gw-btn-copy-key" text={shownKey} />
          </div>
          <p className="tdoc ssh-key-hint">{ACCESS_KEY_USE}</p>
        </div>
      ) : null}

      {step === 0 && !waiting && !shownKey ? (
        <form id="gw-form" className="as-step" onSubmit={(e) => void next(e)}>
          <fieldset className="keys-box" id="gw-where">
            <legend>Where is the Log Sump?</legend>
            {(
              [
                [
                  "remote",
                  "On another machine",
                  "Installed there over SSH. If its shared Log Sump already runs, you join that one.",
                ],
                [
                  "local",
                  "On this computer",
                  docker === "ready" ? "Installed here, in Docker." : `${NO_LOCAL[docker].note}.`,
                ],
                [
                  "join",
                  "Join a private Sump with its access key",
                  "Its owner gives you the key and the Sump's port.",
                ],
              ] as const
            ).map(([value, text, about]) => (
              <label key={value} className="as-choice">
                <input
                  type="radio"
                  name="gw-where"
                  value={value}
                  disabled={value === "local" && docker !== "ready"}
                  checked={form.where === value}
                  onChange={() => set({ where: value, private: false, ...sharedPorts })}
                />
                <span>{text}</span>
                <span className="tdoc">{about}</span>
              </label>
            ))}
          </fieldset>
          {form.where !== "local" ? (
            <>
              <label className="ctl block">
                Host
                <input
                  id="gw-target"
                  type="text"
                  autoComplete="off"
                  placeholder="user@host"
                  value={form.target}
                  onChange={(e) => set({ target: e.currentTarget.value })}
                />
              </label>
              <label className="ctl block">
                SSH port
                <input
                  id="gw-ssh-port"
                  type="number"
                  min={1}
                  max={65535}
                  value={form.port}
                  onChange={(e) => set({ port: Number(e.currentTarget.value) })}
                />
              </label>
            </>
          ) : null}
          {form.where === "join" ? (
            <>
              <PortField
                id="gw-sump-port"
                label="Sump port"
                value={form.sumpPort}
                onChange={(sumpPort) => set({ sumpPort })}
              />
              <label className="ctl block">
                Access key
                <input
                  id="gw-join-key"
                  type="password"
                  autoComplete="off"
                  value={form.accessKey}
                  onChange={(e) => set({ accessKey: e.currentTarget.value })}
                />
              </label>
            </>
          ) : form.where === "remote" || templates.length > 0 ? (
            <More
              id="gw-more"
              summary="More Options"
              start={form.template !== "" || form.private || form.imageMode !== "default"}
            >
              {templates.length > 0 ? (
                <label className="ctl block">
                  Template
                  <select
                    id="gw-template"
                    value={form.template}
                    onChange={(e) => {
                      const id = e.currentTarget.value;
                      const template = templates.find((t) => t.id === id);
                      setForm((f) => withTemplate(f, template));
                    }}
                  >
                    <option value="">None</option>
                    {templates.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}
              {form.where === "remote" ? (
                <>
                  <label className="as-choice">
                    <input
                      id="gw-private"
                      type="checkbox"
                      checked={form.private}
                      onChange={(e) =>
                        set({
                          private: e.currentTarget.checked,
                          ...(e.currentTarget.checked ? {} : sharedPorts),
                        })
                      }
                    />
                    <span>A private Sump, behind an access key</span>
                    <span className="tdoc">
                      Beside the host's shared one. Only those you give its key to can use it.
                    </span>
                  </label>
                  <label className="as-choice">
                    <input
                      id="gw-kept"
                      type="checkbox"
                      checked={form.kept}
                      onChange={(e) => set({ kept: e.currentTarget.checked })}
                    />
                    <span>Keep on this host until I remove it</span>
                    <span className="tdoc">
                      It stays when it leaves the project, or the project is deleted.
                    </span>
                  </label>
                  <ImageFields form={form} set={set} browse={() => void choose("image")} />
                </>
              ) : null}
            </More>
          ) : null}
        </form>
      ) : null}

      {step === 1 && !waiting && !shownKey ? (
        <form className="as-step" onSubmit={(e) => void next(e)}>
          <fieldset className="keys-box">
            <legend>{`Let this app into ${host}`}</legend>
            {form.keyMode === "own" ? (
              <LetIn
                user={at?.user ?? "the user"}
                host={host}
                publicKey={ownKey}
                hasKey={hasOwnKey}
              />
            ) : (
              <p className="dlg-intro muted">{`With a key that ${host} already lets in.`}</p>
            )}
            <More id="gw-keys" summary="Use Another SSH Key" start={form.keyMode !== "own"}>
              <KeyFields form={form} set={set} browse={() => void choose("key")} />
            </More>
          </fieldset>
          {form.where === "remote" && form.private ? (
            <fieldset className="keys-box" id="gw-ports">
              <legend>{`Ports on ${host}`}</legend>
              <p className="dlg-intro muted">
                Test Connection fills in the next free ones; you may change them.
              </p>
              <PortField
                id="gw-sump-port"
                label="Sump port"
                value={form.sumpPort}
                onChange={(sumpPort) => set({ sumpPort })}
              />
              <PortField
                id="gw-fluent-port"
                label="Log input port"
                value={form.fluentPort}
                onChange={(fluentPort) => set({ fluentPort })}
              />
            </fieldset>
          ) : null}
          <Button id="gw-btn-test" disabled={busy} onClick={() => void test()}>
            {testing ? "Testing…" : "Test Connection"}
          </Button>
          {checks.length > 0 ? (
            <ul id="gw-checks" className="as-checks" aria-label="The connection">
              {checks.map((c) => (
                <li key={c.text}>{`${c.ok ? "✔" : "✖"} ${c.text}`}</li>
              ))}
            </ul>
          ) : null}
        </form>
      ) : null}

      {step === 2 && !waiting ? (
        <form className="as-step" onSubmit={(e) => void next(e)}>
          {targets ? (
            <PickTargets
              legend={`What should it collect on ${host}?`}
              targets={targets}
              checked={checked}
              onChange={setChecked}
            />
          ) : error ? (
            <Button id="gw-btn-list" onClick={() => void listContainers()}>
              Try Again
            </Button>
          ) : (
            <p className="muted">{`Listing the containers on ${host}…`}</p>
          )}
        </form>
      ) : null}

      <div id="gw-error" className="error" role="alert" hidden={!error}>
        {error}
      </div>
      <div id="gw-wait" className="wait" hidden={!waiting}>
        <div className="spinner" />
        <p id="gw-wait-msg">{waiting}</p>
      </div>
    </Dialog>
  );
}

/** The fields' props: the form, a change to it, and choosing a file for it. */
interface FieldsProps {
  form: NewSumpForm;
  set: (change: Partial<NewSumpForm>) => void;
  browse: () => void;
}

/** A port to fill in; empty until it is known. */
function PortField({
  id,
  label,
  value,
  onChange,
}: {
  id: string;
  label: string;
  value: number | null;
  onChange: (port: number | null) => void;
}) {
  return (
    <label className="ctl block">
      {label}
      <input
        id={id}
        type="number"
        min={1}
        max={65535}
        value={value ?? ""}
        onChange={(e) =>
          onChange(e.currentTarget.value === "" ? null : Number(e.currentTarget.value))
        }
      />
    </label>
  );
}

/** Which SSH key opens the host: the app's own, a file, or a pasted one. */
function KeyFields({ form, set, browse }: FieldsProps) {
  const mode = (value: KeyMode, text: string) => (
    <label className="radio-row">
      <input
        type="radio"
        name="gw-key-mode"
        value={value}
        checked={form.keyMode === value}
        onChange={() => set({ keyMode: value })}
      />{" "}
      {text}
    </label>
  );
  return (
    <>
      {mode("own", "Use correlate-app's own key")}
      {mode("path", "Use a key file already on this machine")}
      <div id="gw-key-path-row" className="ctl">
        <input
          id="gw-key-path"
          type="text"
          readOnly
          placeholder="No file selected"
          value={form.keyPath}
        />
        <Button
          id="gw-btn-browse"
          onClick={() => {
            set({ keyMode: "path" });
            browse();
          }}
        >
          Browse…
        </Button>
      </div>
      {mode("paste", "Paste the key's contents")}
      <textarea
        id="gw-key-paste"
        rows={6}
        placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"
        disabled={form.keyMode !== "paste"}
        value={form.keyPaste}
        onChange={(e) => set({ keyPaste: e.currentTarget.value })}
      />
    </>
  );
}

/** Which image the Sump runs. */
function ImageFields({ form, set, browse }: FieldsProps) {
  const mode = (value: ImageMode, text: string) => (
    <label className="radio-row">
      <input
        type="radio"
        name="gw-image-source"
        value={value}
        checked={form.imageMode === value}
        onChange={() => set({ imageMode: value })}
      />{" "}
      {text}
    </label>
  );
  return (
    <fieldset className="keys-box">
      <legend>Server image</legend>
      {mode("default", "Use this version's image (recommended)")}
      {mode("registry", "Registry image reference")}
      <div className="ctl" id="gw-image-ref-row" hidden={form.imageMode !== "registry"}>
        <input
          id="gw-image-ref"
          type="text"
          placeholder="ghcr.io/cantica-tech/correlate-sump:0.1.1"
          value={form.imageRef}
          onChange={(e) => set({ imageRef: e.currentTarget.value })}
        />
      </div>
      {mode("tarball", "Local .tar or .tar.gz file")}
      <div className="ctl" id="gw-image-tarball-row" hidden={form.imageMode !== "tarball"}>
        <input
          id="gw-image-tarball-path"
          type="text"
          readOnly
          disabled
          placeholder="No file selected"
          value={form.imagePath}
        />
        <Button id="gw-image-tarball-browse" onClick={browse}>
          Browse…
        </Button>
      </div>
    </fieldset>
  );
}

/** NewSumpDialog, in a window of its own in VS Code (REQ-000134-sJpO9KMY). */
export const NewSumpDialog = floating("NewSumpDialog", NewSumpDialogShown, {
  open: (p) => p.open,
  dismiss: (p) => p.onClose(),
  size: { width: 640, height: 560 },
});
