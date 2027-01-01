/**
 * Reconnect… for a Sump that came with an imported project (FEAT-000093,
 * REQ-000087-sJpO9KMY): user@host and SSH port filled in from the archive,
 * the key that opens the host (this app's own, or a key file put in the
 * vault), then this machine is let in over SSH, as installing a Sump does.
 * A Sump this machine already knows at that address is linked without SSH.
 * A failure names its step and changes nothing.
 *
 * A sub-Sump just detached (FR-000339-sJpO9KMY), offered here at once, and
 * an orphaned sub-Sump (FR-000341-sJpO9KMY) are reconnected the same way, as
 * an ordinary Sump: its user@host and SSH port are those its lost parent
 * reached it with; the user owns it.
 */
import { type FormEvent, useEffect, useState } from "react";
import { Button, Dialog } from "../../components/index.js";
import { floating } from "../../floating/floating.js";
import type { PanelSumpView, ShellBridge } from "../bridge.js";
import { useVaultGate } from "../VaultDialog.js";

/** The dialog's props. */
export interface ReconnectDialogProps {
  bridge: ShellBridge;
  /** The imported Sump, or orphaned sub-Sump, to reconnect, or null when closed. */
  sump: PanelSumpView | null;
  onClose: () => void;
  /** Tell the user, in the status bar's live region. */
  say: (text: string) => void;
}

/** An SSH target: `user@host`. */
const TARGET = /^[^\s@]+@[^\s@]+$/;

/** The dialog. */
function ReconnectDialogShown({ bridge, sump, onClose, say }: ReconnectDialogProps) {
  const { ensure } = useVaultGate();
  const [target, setTarget] = useState("");
  const [port, setPort] = useState(22);
  const [sumpPort, setSumpPort] = useState(8765);
  const [keyMode, setKeyMode] = useState<"own" | "file">("own");
  const [keyFile, setKeyFile] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!sump) return;
    // Not recorded by the other app: the Sump's name, when it is an address.
    setTarget(sump.remote?.target ?? (sump.elsewhere && TARGET.test(sump.label) ? sump.label : ""));
    setPort(sump.remote?.sshPort ?? 22);
    setSumpPort(8765);
    setKeyMode("own");
    setKeyFile("");
    setError("");
    setBusy(false);
  }, [sump]);

  /** Where it runs is not in the projects: asked here (REQ-000139-sJpO9KMY). */
  const unknown = Boolean(sump?.elsewhere && !sump.remote);
  const remote = Boolean(sump?.remote) || unknown;
  const choose = async () => {
    const file = await bridge.sump.chooseFile?.("key");
    if (file) setKeyFile(file);
  };

  const reconnect = async (event?: FormEvent) => {
    event?.preventDefault();
    if (!sump || !bridge.store?.reconnectSump) return;
    if (remote) {
      if (!TARGET.test(target.trim())) return setError("The SSH target is user@host.");
      if (!Number.isInteger(port) || port < 1 || port > 65535)
        return setError("The SSH port is a whole number from 1 to 65535.");
      if (unknown && (!Number.isInteger(sumpPort) || sumpPort < 1 || sumpPort > 65535))
        return setError("The Sump's port is a whole number from 1 to 65535.");
      if (keyMode === "file" && !keyFile) return setError("Choose the SSH private key file.");
    }
    if (!(await ensure())) return setError("The key vault is locked: unlock it to reconnect.");
    setError("");
    setBusy(true);
    say(`Reconnecting ${sump.label}…`);
    const answer = await bridge.store.reconnectSump(
      sump.id,
      remote
        ? {
            target: target.trim(),
            sshPort: port,
            ...(unknown ? { sumpPort } : {}),
            ...(keyMode === "file" ? { keyFile } : {}),
          }
        : {},
    );
    setBusy(false);
    if (!answer.ok) return setError(answer.message ?? "The Sump was not reconnected.");
    if (answer.message) say(answer.message);
    onClose();
  };

  return (
    <Dialog
      id="dlg-reconnect-sump"
      open={sump !== null}
      onClose={busy ? () => {} : onClose}
      icon="sump"
      title={sump ? `Reconnect ${sump.label}` : ""}
      actions={
        <>
          <Button onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button kind="primary" onClick={() => void reconnect()} disabled={busy}>
            {busy ? "Reconnecting…" : "Reconnect"}
          </Button>
        </>
      }
    >
      <form onSubmit={(event) => void reconnect(event)}>
        <p className="dlg-intro muted">
          {sump?.detached
            ? "It now runs on its own, owned by you: reconnect it to add it back to the project as an ordinary Sump; this machine is let in over SSH, as when a Sump is installed. Cancel, and it is no longer in the app."
            : sump?.state === "orphaned"
              ? "Its parent left the project, so this sub-Sump is reached directly, as an ordinary Sump you own: this machine is let in over SSH, as when a Sump is installed, then it is no longer listed as orphaned."
              : unknown
                ? "It was set up in the other correlate app, which has not recorded where it runs: check its address. This app is let in over SSH, as when a Sump is installed; the other app keeps using it."
                : remote
                  ? "This machine is let in over SSH, as when a Sump is installed: its key is added to the Sump's users, the owner stays. A Sump this machine already knows there is linked at once."
                  : "This Sump was local on the machine it came from: it is linked to this machine's own local Sump, if there is one in no project."}
        </p>
        {remote ? (
          <>
            <label className="ctl block">
              SSH target (user@host)
              <input
                value={target}
                onChange={(e) => setTarget(e.target.value)}
                disabled={busy}
                spellCheck={false}
              />
            </label>
            <label className="ctl block">
              SSH port
              <input
                type="number"
                min={1}
                max={65535}
                value={port}
                onChange={(e) => setPort(Number(e.target.value))}
                disabled={busy}
              />
            </label>
            {unknown ? (
              <label className="ctl block">
                Sump port
                <input
                  type="number"
                  min={1}
                  max={65535}
                  value={sumpPort}
                  onChange={(e) => setSumpPort(Number(e.target.value))}
                  disabled={busy}
                />
              </label>
            ) : null}
            <fieldset className="keys-box" disabled={busy}>
              <legend>The key that opens the host</legend>
              <label className="radio-row">
                <input
                  type="radio"
                  name="reconnect-key"
                  checked={keyMode === "own"}
                  onChange={() => setKeyMode("own")}
                />
                This app's own key
              </label>
              <label className="radio-row">
                <input
                  type="radio"
                  name="reconnect-key"
                  checked={keyMode === "file"}
                  onChange={() => setKeyMode("file")}
                />
                A key file
              </label>
              {keyMode === "file" ? (
                <div className="ctl">
                  <input type="text" readOnly value={keyFile} placeholder="No file chosen" />
                  <Button onClick={() => void choose()}>Choose…</Button>
                </div>
              ) : null}
            </fieldset>
          </>
        ) : null}
        {error ? (
          <p className="error" role="alert">
            {error}
          </p>
        ) : null}
      </form>
    </Dialog>
  );
}

/** ReconnectDialog, in a window of its own in VS Code (REQ-000134-sJpO9KMY). */
export const ReconnectDialog = floating("ReconnectDialog", ReconnectDialogShown, {
  open: (p) => p.sump !== null,
  dismiss: (p) => p.onClose(),
  size: { width: 620 },
});
