/**
 * Import Project… of an encrypted file (FR-000456, FR-000457-sJpO9KMY,
 * ADR-000013): its key asked for, then, once the project is in, its Log
 * Sumps connected with the SSH keys they came with, on the user's word.
 */
import { type FormEvent, useEffect, useState } from "react";
import { Button, Dialog } from "../../components/index.js";
import { floating } from "../../floating/floating.js";
import type { PanelSumpView, ShellBridge } from "../bridge.js";
import { useVaultGate } from "../VaultDialog.js";

/** ImportKeyDialog's props. */
export interface ImportKeyDialogProps {
  /** The encrypted file, and why the last key did not open it; null keeps the dialog closed. */
  asked: { file: string; reason?: string } | null;
  /** Try a key; resolves once it is known whether it opens the file. */
  onKey: (key: string) => Promise<void>;
  onCancel: () => void;
}

function ImportKeyDialogShown({ asked, onKey, onCancel }: ImportKeyDialogProps) {
  const { ensure } = useVaultGate();
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const file = asked?.file;
  // biome-ignore lint/correctness/useExhaustiveDependencies: another file starts empty.
  useEffect(() => {
    setKey("");
    setBusy(false);
  }, [file]);
  useEffect(() => setError(asked?.reason ?? ""), [asked]);

  const open = async (event?: FormEvent) => {
    event?.preventDefault();
    if (busy) return;
    if (!key.trim()) return setError("Paste the key that was shown when the file was exported.");
    if (!(await ensure()))
      return setError("The key vault is locked: the project's keys are kept in it.");
    setBusy(true);
    setError("");
    await onKey(key);
    setBusy(false);
  };

  return (
    <Dialog
      id="dlg-import-key"
      open={asked !== null}
      onClose={busy ? () => {} : onCancel}
      icon="project"
      title="Open an Encrypted Project"
      actions={
        <>
          <Button disabled={busy} onClick={onCancel}>
            Cancel
          </Button>
          <Button id="ik-open" kind="primary" disabled={busy} onClick={() => void open()}>
            {busy ? "Opening…" : "Import"}
          </Button>
        </>
      }
    >
      <p className="dlg-intro muted">
        {`${file?.split(/[\\/]/).pop() ?? "The file"} is encrypted. Its key was shown once, when it was exported.`}
      </p>
      <form onSubmit={(e) => void open(e)}>
        <label className="ctl block">
          The file's key
          <input
            id="ik-key"
            type="text"
            autoComplete="off"
            spellCheck={false}
            placeholder="CPK1-…"
            value={key}
            disabled={busy}
            onChange={(e) => setKey(e.currentTarget.value)}
          />
        </label>
      </form>
      <div id="ik-error" className="error" role="alert" hidden={!error}>
        {error}
      </div>
    </Dialog>
  );
}

/** ImportKeyDialog, in a window of its own in VS Code (REQ-000134-sJpO9KMY). */
export const ImportKeyDialog = floating("ImportKeyDialog", ImportKeyDialogShown, {
  open: (p) => p.asked !== null,
  dismiss: (p) => p.onCancel(),
});

/** ConnectImportedDialog's props. */
export interface ConnectImportedDialogProps {
  bridge: ShellBridge;
  /** The imported Sumps that came with a key; null keeps the dialog closed. */
  sumps: PanelSumpView[] | null;
  onClose: () => void;
  /** Reconnect one with another key instead; offered when there is one Sump. */
  onOtherKey: (sump: PanelSumpView) => void;
  /** Tell the user, in the status bar. */
  say: (text: string) => void;
}

/** How connecting a Sump went. */
type Outcome = { state: "busy" | "done" | "failed"; text: string };

function ConnectImportedDialogShown({
  bridge,
  sumps,
  onClose,
  onOtherKey,
  say,
}: ConnectImportedDialogProps) {
  const { ensure } = useVaultGate();
  const [access, setAccess] = useState<Record<string, string>>({});
  const [servers, setServers] = useState<Record<string, string>>({});
  const [outcomes, setOutcomes] = useState<Record<string, Outcome>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  /** Which Sumps: the same ones given again keep what was typed. */
  const ids = sumps?.map((s) => s.id).join(" ");
  // biome-ignore lint/correctness/useExhaustiveDependencies: other Sumps start empty.
  useEffect(() => {
    setAccess({});
    setServers({});
    setOutcomes({});
    setBusy(false);
    setError("");
  }, [ids]);

  const all = sumps ?? [];
  const left = all.filter((s) => outcomes[s.id]?.state !== "done");
  const urls = [...new Set(all.flatMap((s) => s.imported?.servers ?? []))];

  const connect = async () => {
    const reconnect = bridge.store?.reconnectSump;
    if (!reconnect) return setError("Connecting is not available here.");
    const keyless = left.find((s) => s.imported?.private && !access[s.id]?.trim());
    if (keyless && left.length === 1)
      return setError(`${keyless.label} is a private Sump: give its access key.`);
    if (!(await ensure())) return setError("The key vault is locked: unlock it to connect.");
    setError("");
    setBusy(true);
    let failed = false;
    for (const sump of left) {
      const mark = (state: Outcome["state"], text: string) =>
        setOutcomes((o) => ({ ...o, [sump.id]: { state, text } }));
      mark("busy", "Connecting…");
      const answer = await reconnect(sump.id, {
        imported: true,
        ...(sump.imported?.private ? { accessKey: access[sump.id] ?? "" } : {}),
        apiKeys: servers,
      });
      failed ||= !answer.ok;
      mark(
        answer.ok ? "done" : "failed",
        answer.message ?? (answer.ok ? "Connected." : "Not connected."),
      );
      if (answer.ok && answer.message) say(answer.message);
    }
    setBusy(false);
    // What was not set up is only said here: the dialog stays to be read.
    if (failed) setError("What is not connected can be tried again, now or with Reconnect….");
  };

  const finished = all.length > 0 && left.length === 0;
  const one = all.length === 1 ? all[0] : undefined;
  return (
    <Dialog
      id="dlg-connect-imported"
      open={sumps !== null}
      onClose={busy ? () => {} : onClose}
      icon="sump"
      title={one ? `Connect to ${one.label}` : "Connect to the Project's Log Sumps"}
      actions={
        finished ? (
          <Button id="ci-done" kind="primary" onClick={onClose}>
            Done
          </Button>
        ) : (
          <>
            <Button disabled={busy} onClick={onClose}>
              Not Now
            </Button>
            {one ? (
              <Button id="ci-other" disabled={busy} onClick={() => onOtherKey(one)}>
                Use Another Key…
              </Button>
            ) : null}
            <Button id="ci-connect" kind="primary" disabled={busy} onClick={() => void connect()}>
              {busy ? "Connecting…" : "Connect"}
            </Button>
          </>
        )
      }
    >
      <p className="dlg-intro muted">
        The project came with a key for each of these. Connecting adds you to the Sump's users, and
        adds the project's data sources and events you do not have there yet.
      </p>
      <ul className="dlg-intro pn-steps">
        {all.map((s) => {
          const outcome = outcomes[s.id];
          return (
            <li key={s.id} data-state={outcome?.state}>
              <strong>{s.label}</strong>
              {s.remote ? ` ${s.remote.target}:${s.remote.sshPort}` : ""}
              {outcome ? <div role="status">{outcome.text}</div> : null}
              {s.imported?.private && outcome?.state !== "done" ? (
                <label className="ctl block">
                  Access key of this private Sump
                  <input
                    type="password"
                    autoComplete="off"
                    value={access[s.id] ?? ""}
                    disabled={busy}
                    onChange={(e) => {
                      const { value } = e.currentTarget;
                      setAccess((a) => ({ ...a, [s.id]: value }));
                    }}
                  />
                </label>
              ) : null}
            </li>
          );
        })}
      </ul>
      {finished
        ? null
        : urls.map((url) => (
            <label key={url} className="ctl block">
              {`API key of the log-sump server ${url} (leave empty to add it later)`}
              <input
                type="password"
                autoComplete="off"
                value={servers[url] ?? ""}
                disabled={busy}
                onChange={(e) => {
                  const { value } = e.currentTarget;
                  setServers((k) => ({ ...k, [url]: value }));
                }}
              />
            </label>
          ))}
      <div id="ci-error" className="error" role="alert" hidden={!error}>
        {error}
      </div>
    </Dialog>
  );
}

/** ConnectImportedDialog, in a window of its own in VS Code (REQ-000134-sJpO9KMY). */
export const ConnectImportedDialog = floating("ConnectImportedDialog", ConnectImportedDialogShown, {
  open: (p) => p.sumps !== null,
  dismiss: (p) => p.onClose(),
  size: { width: 620 },
});
