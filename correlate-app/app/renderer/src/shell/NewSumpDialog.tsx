/**
 * Add Log Sump… (REQ-000058-sJpO9KMY, FEAT-000060-sJpO9KMY): cttc's New Gateway
 * dialog (`#dlg-gateway-setup`, `index.html:667-729`) for correlate-app: a Sump
 * provisioned on a host over SSH (REQ-000016-sJpO9KMY), owned by this app's
 * own key, reached through its own SSH forward (br-SUMP-000009).
 *
 * The SSH key opening the host is the app's own (shown, to add to the host's
 * `authorized_keys`), a key file (read by the main process) or a pasted key.
 * The server image is this version's, a registry reference, or a local image
 * file (`.tar` or `.tar.gz`, `docker save` output), copied to the host over
 * SSH and loaded there: a host that cannot reach the registry gets a Sump
 * too. A failure says its step; nothing is left on the host (br-SUMP-000007).
 *
 * The Sump is the host's shared one (the default), or a private one beside it
 * (FR-000375-sJpO9KMY) on ports filled in with the next free ones there,
 * whose access key is shown once when it is installed (FR-000376-sJpO9KMY);
 * or the dialog joins a private Sump with its port and access key
 * (FR-000377-sJpO9KMY), as Join Log Sump… opens it.
 *
 * It can start from a template (REQ-000114-sJpO9KMY): its image and ports
 * fill the form, and once the Sump is added the main process sets the
 * template's streams and events up on it, what is refused said in the
 * notifications.
 */
import { type FormEvent, useEffect, useState } from "react";
import { Button, CopyButton, Dialog } from "../components/index.js";
import { floating } from "../floating/floating.js";
import type {
  ImageChoice,
  ProvisionAnswer,
  ProvisionJoin,
  RemoteProvision,
  ShellBridge,
  SumpTemplate,
} from "./bridge.js";
import { useVaultGate } from "./VaultDialog.js";

/** The dialog's props. */
export interface NewSumpDialogProps {
  bridge: ShellBridge;
  open: boolean;
  onClose: () => void;
  /** Said once the Sump is added and this window is on it. */
  onAdded?: (id: string) => void;
  /** Opened as Join Log Sump…: joining a private Sump with its access key. */
  joining?: boolean;
}

type KeyMode = "own" | "path" | "paste";
type ImageMode = "default" | "registry" | "tarball";
/** The host's shared Sump, a private one, or joining a private one (REQ-000121-sJpO9KMY). */
export type SumpKind = "shared" | "private" | "join";

/** What the form holds. */
export interface NewSumpForm {
  user: string;
  host: string;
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
  kind: SumpKind;
  /** A private Sump's log input port; null until filled in. */
  fluentPort: number | null;
  /** The access key a private Sump is joined with. */
  accessKey: string;
  /** Keep the new Sump on its host until you remove it (FR-000412-sJpO9KMY). */
  kept: boolean;
}

export const EMPTY_FORM: NewSumpForm = {
  user: "",
  host: "",
  port: 22,
  keyMode: "own",
  keyPath: "",
  keyPaste: "",
  imageMode: "default",
  imageRef: "",
  imagePath: "",
  template: "",
  sumpPort: null,
  kind: "shared",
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

/** The provisioning request for a form, or why it cannot be sent yet. */
export function provisionFor(form: NewSumpForm): RemoteProvision | string {
  const user = form.user.trim();
  const host = form.host.trim();
  if (!user || !host) return "Fill in the SSH username and the remote SSH host.";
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
    sshTarget: `${user}@${host}`,
    sshPort: form.port,
    name: host,
    image,
    switchTo: true,
  };
  if (form.sumpPort !== null) request.sumpPort = form.sumpPort;
  if (form.kind !== "shared") {
    const port = (n: number | null) => n !== null && Number.isInteger(n) && n >= 1 && n <= 65535;
    if (!port(form.sumpPort)) return "The Sump port is a whole number from 1 to 65535.";
    if (form.kind === "join" && !form.accessKey.trim()) return "Paste the Sump's access key.";
    if (form.kind === "private") {
      if (!port(form.fluentPort)) return "The log input port is a whole number from 1 to 65535.";
      if (form.fluentPort === form.sumpPort)
        return "The Sump port and the log input port must differ.";
      request.private = true;
      request.fluentPort = form.fluentPort as number;
    }
  }
  if (form.template) request.template = form.template;
  // A Sump you install; joining one keeps it as it is (br-SUMP-000016-sJpO9KMY).
  if (form.kept && form.kind !== "join") request.kept = true;
  if (form.keyMode === "path") {
    if (!form.keyPath) return "Choose the SSH private key file.";
    request.keyFile = form.keyPath;
  } else if (form.keyMode === "paste") {
    if (!form.keyPaste.trim()) return "Paste the SSH private key.";
    request.keyPem = form.keyPaste;
  }
  return request;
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
  const host = form.host.trim() || "the host";
  const how =
    form.imageMode === "tarball"
      ? "A local image file is copied over SSH first."
      : "The host pulls the Sump's image from its registry first.";
  return `Installing the Sump on ${host}, please wait… ${how}`;
}

/** What the dialog says while it joins a host's shared Sump (FR-000368-sJpO9KMY), or a private one. */
export function joinWaitText(form: NewSumpForm): string {
  const which = form.kind === "join" ? "private" : "shared";
  return `Joining the ${which} Sump on ${form.host.trim() || "the host"}, please wait…`;
}

/** What the owner is told with a new private Sump's access key (FR-000376-sJpO9KMY). */
export const KEY_SHOWN_ONCE =
  "This is the Sump's access key, shown this once: copy it now and give it only to those who may join. Neither the app nor the Sump can show it again; Replace Access Key… makes a new one.";

/** What a private Sump's access key is for, under the key (REQ-000142-sJpO9KMY). */
export const ACCESS_KEY_USE =
  "What it is: the secret that lets someone else use this private Sump. How to use it: they choose Add Log Sump… on their project's menu, then Join a private Sump with its access key, and give this key, the Sump's host and port, and an SSH login of their own on that host. You need no key: you are its owner.";

/** What the app's own key is for, under the key (REQ-000142-sJpO9KMY). */
export const OWN_KEY_USE =
  "What it is: this app's public SSH key, which is not a secret; its private half stays on this computer. How to use it: before you connect, copy it and add it as a line of its own to ~/.ssh/authorized_keys on the remote host, in the home folder of the SSH username above. The host then lets the app in without a password.";

/** The dialog. */
function NewSumpDialogShown({ bridge, open, onClose, onAdded, joining }: NewSumpDialogProps) {
  const [form, setForm] = useState<NewSumpForm>(EMPTY_FORM);
  const [ownKey, setOwnKey] = useState("");
  /** Whether `ownKey` is the key, not why there is none. */
  const [hasOwnKey, setHasOwnKey] = useState(false);
  const [error, setError] = useState("");
  /** The host's running shared Sump, offered to join (FR-000368-sJpO9KMY). */
  const [offer, setOffer] = useState<ProvisionJoin | undefined>();
  const [busy, setBusy] = useState(false);
  const [templates, setTemplates] = useState<SumpTemplate[]>([]);
  /** A new private Sump's access key, shown once until Done (FR-000376-sJpO9KMY). */
  const [shown, setShown] = useState<{ key: string; id: string } | null>(null);
  const [findingPorts, setFindingPorts] = useState(false);
  const { ensure } = useVaultGate();

  // Each opening: a fresh form, the app's own key to show (the vault opened
  // for it first, BUG-000104-sJpO9KMY), and the templates.
  useEffect(() => {
    if (!open) return;
    setForm(joining ? { ...EMPTY_FORM, kind: "join" } : EMPTY_FORM);
    setError("");
    setOffer(undefined);
    setBusy(false);
    setShown(null);
    void ensure()
      .then(() => bridge.sump.identityKey?.())
      .then((r) => {
        if (!r) return;
        setOwnKey(r.ok ? r.publicKey : r.message);
        setHasOwnKey(r.ok);
      });
    void bridge.templates?.list().then((r) => setTemplates(r.ok ? r.value : []));
  }, [open, bridge, ensure, joining]);

  const set = (change: Partial<NewSumpForm>) => setForm((f) => ({ ...f, ...change }));
  const choose = async (kind: "key" | "image") => {
    const file = await bridge.sump.chooseFile?.(kind);
    if (file) set(kind === "key" ? { keyPath: file } : { imagePath: file });
  };

  /** Fill a private Sump's ports with the next free ones on the host (FR-000375-sJpO9KMY). */
  const findPorts = async () => {
    const user = form.user.trim();
    const host = form.host.trim();
    if (!user || !host) return setError("Fill in the SSH username and the remote SSH host first.");
    if (!bridge.sump.freePorts) return setError("This window cannot look for free ports.");
    if (!(await ensure())) return setError("The key vault is locked: unlock it first.");
    setError("");
    setFindingPorts(true);
    const answer = await bridge.sump.freePorts({
      sshTarget: `${user}@${host}`,
      sshPort: form.port,
      ...(form.keyMode === "path" && form.keyPath ? { keyFile: form.keyPath } : {}),
      ...(form.keyMode === "paste" && form.keyPaste.trim() ? { keyPem: form.keyPaste } : {}),
    });
    setFindingPorts(false);
    if (!answer.ok) return setError(failureText(answer));
    set({ sumpPort: answer.sumpPort, fluentPort: answer.fluentPort });
  };

  const connect = async (event?: FormEvent) => {
    event?.preventDefault();
    if (form.kind === "join") return void joinPrivate();
    const request = provisionFor(form);
    if (typeof request === "string") return setError(request);
    if (!bridge.sump.provisionRemote) return setError("This window cannot add a Sump.");
    if (!(await ensure())) return setError("The key vault is locked: unlock it to add the Sump.");
    setError("");
    setOffer(undefined);
    setBusy(true);
    // A recording stays on the Sump it started on: nothing is asked
    // (br-REC-000001-sJpO9KMY as narrowed 2026-12-15).
    const answer = await bridge.sump.provisionRemote(request);
    setBusy(false);
    if (!answer.ok) {
      setOffer(answer.join);
      return setError(failureText(answer));
    }
    void bridge.status.add(
      `${request.private ? "Private Sump" : "Sump"} ${request.name} added, and this window is on it`,
    );
    const template = templates.find((t) => t.id === request.template);
    if (template) {
      void bridge.status.add(`Setting template ${template.name} up on ${request.name}…`);
    }
    // A private Sump's key: shown once, the dialog kept open until Done.
    if (answer.accessKey) return setShown({ key: answer.accessKey, id: answer.id });
    onAdded?.(answer.id);
    onClose();
  };

  // Join a private Sump with its access key (FR-000377-sJpO9KMY): this
  // machine's key is added as a new user there, through the SSH forward.
  const joinPrivate = async () => {
    const request = provisionFor(form);
    if (typeof request === "string") return setError(request);
    if (!bridge.sump.join) return setError("This window cannot join a Sump.");
    if (!(await ensure())) return setError("The key vault is locked: unlock it to join the Sump.");
    setError("");
    setBusy(true);
    const { image: _image, template: _template, ...rest } = request;
    const answer = await bridge.sump.join({
      ...rest,
      sumpPort: form.sumpPort as number,
      accessKey: form.accessKey.trim(),
    });
    setBusy(false);
    if (!answer.ok) return setError(failureText(answer));
    void bridge.status.add(
      `You joined the private Sump on ${request.name}; it is in your project, and this window is on it`,
    );
    onAdded?.(answer.id);
    onClose();
  };

  const done = () => {
    const id = shown?.id;
    setShown(null);
    if (id) onAdded?.(id);
    onClose();
  };

  // Join the shared Sump found on the host: this machine's key is added as
  // one of its users, nothing else changes there (FR-000368-sJpO9KMY).
  const join = async () => {
    const request = provisionFor(form);
    if (!offer || typeof request === "string") return;
    if (!bridge.sump.join) return setError("This window cannot join a Sump.");
    if (!(await ensure())) return setError("The key vault is locked: unlock it to join the Sump.");
    setError("");
    setBusy(true);
    const { image: _image, template: _template, ...rest } = request;
    const answer = await bridge.sump.join({ ...rest, ...offer });
    setBusy(false);
    if (!answer.ok) return setError(failureText(answer));
    setOffer(undefined);
    const name = request.name ?? offer.sshTarget;
    void bridge.status.add(
      answer.already
        ? `You were already a user of Sump ${name}; it is in your project, and this window is on it`
        : `You joined Sump ${name}; it is in your project, and this window is on it`,
    );
    onAdded?.(answer.id);
    onClose();
  };

  return (
    <Dialog
      id="dlg-gateway-setup"
      open={open}
      onClose={busy || shown ? () => {} : onClose}
      icon="sump"
      title={joining ? "Join Log Sump" : "Add Log Sump"}
    >
      <p id="gw-intro" className="dlg-intro muted">
        Run a Sump on a separate Docker-enabled host over ssh -- it collects that host's containers
        and is reached through its own SSH forward.
      </p>
      {shown ? (
        <div id="gw-key-shown" role="alert">
          <p className="dlg-intro">{KEY_SHOWN_ONCE}</p>
          <div className="ctl">
            <input
              id="gw-access-key"
              type="text"
              readOnly
              aria-label="Access key"
              value={shown.key}
              onFocus={(e) => e.currentTarget.select()}
            />
            <CopyButton id="gw-btn-copy-key" text={shown.key} />
          </div>
          <p className="tdoc ssh-key-hint">{ACCESS_KEY_USE}</p>
          <div className="dlg-actions">
            <Button id="gw-btn-key-done" kind="primary" onClick={done}>
              Done
            </Button>
          </div>
        </div>
      ) : null}
      <form id="gw-form" hidden={busy || Boolean(shown)} onSubmit={(e) => void connect(e)}>
        <fieldset className="keys-box" id="gw-kind">
          <legend>Log Sump</legend>
          {(
            [
              ["shared", "The host's shared Sump (joined when one runs)"],
              ["private", "A private Sump beside it, behind an access key"],
              ["join", "Join a private Sump with its access key"],
            ] as const
          ).map(([kind, text]) => (
            <label className="radio-row" key={kind}>
              <input
                type="radio"
                name="gw-kind"
                value={kind}
                checked={form.kind === kind}
                onChange={() => {
                  set({ kind, ...(kind === "shared" ? { sumpPort: null, fluentPort: null } : {}) });
                  setOffer(undefined);
                  // A private Sump's ports: the next free ones, as soon as the host is known.
                  if (kind === "private" && form.sumpPort === null && form.user && form.host)
                    void findPorts();
                }}
              />{" "}
              {text}
            </label>
          ))}
          <label className="radio-row" hidden={form.kind === "join"}>
            <input
              id="gw-kept"
              type="checkbox"
              checked={form.kept}
              onChange={(e) => set({ kept: e.currentTarget.checked })}
            />{" "}
            Keep on this host until I remove it
          </label>
        </fieldset>
        {templates.length > 0 ? (
          <label className="ctl block">
            Template
            <select
              id="gw-template"
              value={form.template}
              onChange={(e) => {
                const id = e.currentTarget.value;
                setForm((f) =>
                  withTemplate(
                    f,
                    templates.find((t) => t.id === id),
                  ),
                );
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
        <label className="ctl block">
          SSH username
          <input
            id="gw-ssh-user"
            type="text"
            required
            autoComplete="off"
            value={form.user}
            onChange={(e) => set({ user: e.currentTarget.value })}
          />
        </label>
        <label className="ctl block">
          Remote SSH host
          <input
            id="gw-ssh-host"
            type="text"
            required
            autoComplete="off"
            placeholder="docker-host.example.com"
            value={form.host}
            onChange={(e) => set({ host: e.currentTarget.value })}
          />
        </label>
        <label className="ctl block">
          SSH port
          <input
            id="gw-ssh-port"
            type="number"
            min={1}
            max={65535}
            required
            value={form.port}
            onChange={(e) => set({ port: Number(e.currentTarget.value) })}
          />
        </label>

        <fieldset className="keys-box">
          <legend>SSH private key</legend>
          <label className="radio-row">
            <input
              type="radio"
              name="gw-key-mode"
              value="own"
              checked={form.keyMode === "own"}
              onChange={() => set({ keyMode: "own" })}
            />{" "}
            Use correlate-app's own key
          </label>
          {form.keyMode === "own" ? (
            <>
              <div className="ctl" id="gw-own-key-row">
                <input
                  id="gw-own-key"
                  type="text"
                  readOnly
                  aria-label="correlate-app's public key"
                  aria-describedby="gw-own-key-use"
                  value={ownKey}
                />
                <CopyButton id="gw-btn-copy-own-key" text={ownKey} disabled={!hasOwnKey} />
              </div>
              <p id="gw-own-key-use" className="tdoc ssh-key-hint">
                {OWN_KEY_USE}
              </p>
            </>
          ) : null}
          <label className="radio-row">
            <input
              type="radio"
              name="gw-key-mode"
              value="path"
              checked={form.keyMode === "path"}
              onChange={() => set({ keyMode: "path" })}
            />{" "}
            Use a key file already on this machine
          </label>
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
                void choose("key");
              }}
            >
              Browse…
            </Button>
          </div>
          <label className="radio-row">
            <input
              type="radio"
              name="gw-key-mode"
              value="paste"
              checked={form.keyMode === "paste"}
              onChange={() => set({ keyMode: "paste" })}
            />{" "}
            Paste the key's contents
          </label>
          <textarea
            id="gw-key-paste"
            rows={6}
            placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"
            disabled={form.keyMode !== "paste"}
            value={form.keyPaste}
            onChange={(e) => set({ keyPaste: e.currentTarget.value })}
          />
        </fieldset>

        {form.kind !== "shared" ? (
          <fieldset className="keys-box" id="gw-ports">
            <legend>{form.kind === "private" ? "Ports on the host" : "The private Sump"}</legend>
            <label className="ctl block">
              Sump port
              <input
                id="gw-sump-port"
                type="number"
                min={1}
                max={65535}
                value={form.sumpPort ?? ""}
                onChange={(e) =>
                  set({
                    sumpPort: e.currentTarget.value === "" ? null : Number(e.currentTarget.value),
                  })
                }
              />
            </label>
            {form.kind === "private" ? (
              <>
                <label className="ctl block">
                  Log input port
                  <input
                    id="gw-fluent-port"
                    type="number"
                    min={1}
                    max={65535}
                    value={form.fluentPort ?? ""}
                    onChange={(e) =>
                      set({
                        fluentPort:
                          e.currentTarget.value === "" ? null : Number(e.currentTarget.value),
                      })
                    }
                  />
                </label>
                <Button
                  id="gw-btn-ports"
                  disabled={findingPorts}
                  title="Fill in the next free ports on the host; you may change them"
                  onClick={() => void findPorts()}
                >
                  {findingPorts ? "Looking…" : "Find Free Ports"}
                </Button>
              </>
            ) : (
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
            )}
          </fieldset>
        ) : null}

        <fieldset className="keys-box" hidden={form.kind === "join"}>
          <legend>Server image</legend>
          <label className="radio-row">
            <input
              type="radio"
              name="gw-image-source"
              value="default"
              checked={form.imageMode === "default"}
              onChange={() => set({ imageMode: "default" })}
            />{" "}
            Use this version's image (recommended)
          </label>
          <label className="radio-row">
            <input
              type="radio"
              name="gw-image-source"
              value="registry"
              checked={form.imageMode === "registry"}
              onChange={() => set({ imageMode: "registry" })}
            />{" "}
            Registry image reference
          </label>
          <div className="ctl" id="gw-image-ref-row" hidden={form.imageMode !== "registry"}>
            <input
              id="gw-image-ref"
              type="text"
              placeholder="ghcr.io/cantica-tech/correlate-sump:0.1.1"
              value={form.imageRef}
              onChange={(e) => set({ imageRef: e.currentTarget.value })}
            />
          </div>
          <label className="radio-row">
            <input
              type="radio"
              name="gw-image-source"
              value="tarball"
              checked={form.imageMode === "tarball"}
              onChange={() => set({ imageMode: "tarball" })}
            />{" "}
            Local .tar or .tar.gz file
          </label>
          <div className="ctl" id="gw-image-tarball-row" hidden={form.imageMode !== "tarball"}>
            <input
              id="gw-image-tarball-path"
              type="text"
              readOnly
              disabled
              placeholder="No file selected"
              value={form.imagePath}
            />
            <Button id="gw-image-tarball-browse" onClick={() => void choose("image")}>
              Browse…
            </Button>
          </div>
        </fieldset>

        <div id="gw-error" className="error" hidden={!error}>
          {error}
        </div>
        {offer ? (
          <div className="dlg-actions" id="gw-join-row">
            <Button id="gw-btn-join" kind="primary" onClick={() => void join()}>
              Join
            </Button>
          </div>
        ) : null}

        <div className="dlg-actions">
          <Button id="gw-btn-cancel" onClick={onClose}>
            Cancel
          </Button>
          <Button id="gw-btn-connect" kind="primary" type="submit">
            {form.kind === "join" ? "Join" : "Connect"}
          </Button>
        </div>
      </form>

      <div id="gw-wait" className="wait" hidden={!busy}>
        <div className="spinner" />
        <p id="gw-wait-msg">
          {offer || form.kind === "join" ? joinWaitText(form) : waitText(form)}
        </p>
      </div>
    </Dialog>
  );
}

/** NewSumpDialog, in a window of its own in VS Code (REQ-000134-sJpO9KMY). */
export const NewSumpDialog = floating("NewSumpDialog", NewSumpDialogShown, {
  open: (p) => p.open,
  dismiss: (p) => p.onClose(),
  size: { width: 640, height: 940 },
});
