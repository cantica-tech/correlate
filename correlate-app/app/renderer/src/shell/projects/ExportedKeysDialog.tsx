/**
 * Exported Keys…, from Sump Settings… (FR-000458-sJpO9KMY, ADR-000013): the
 * SSH keys that exports of a project made on the Sump's host, read from the
 * host itself, each with Revoke.
 */
import { useCallback, useEffect, useState } from "react";
import { Button, Dialog } from "../../components/index.js";
import { floating } from "../../floating/floating.js";
import type { ExportedKeyView, ShellBridge } from "../bridge.js";
import { useVaultGate } from "../VaultDialog.js";

/** The dialog's props. */
export interface ExportedKeysDialogProps {
  bridge: ShellBridge;
  /** The Sump whose host is asked; null keeps the dialog closed. */
  sump: { id: string; label: string } | null;
  onClose: () => void;
  /** Tell the user, in the status bar. */
  say: (text: string) => void;
}

/** The dialog. */
function ExportedKeysDialogShown({ bridge, sump, onClose, say }: ExportedKeysDialogProps) {
  const { ensure } = useVaultGate();
  const [keys, setKeys] = useState<ExportedKeyView[] | null>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");

  const store = bridge.store;
  const read = useCallback(
    async (id: string) => {
      const answer = await store?.exportedKeys?.(id);
      if (answer?.ok) return setKeys(answer.keys);
      setError(answer?.message ?? "Exported keys are not available here.");
    },
    [store],
  );
  useEffect(() => {
    setKeys(null);
    setError("");
    setBusy("");
    if (sump) void read(sump.id);
  }, [sump, read]);

  const revoke = async (key: ExportedKeyView) => {
    if (!sump) return;
    if (!(await ensure())) return setError("The key vault is locked: unlock it to revoke.");
    setBusy(key.id);
    setError("");
    const answer = await store?.revokeKey?.(sump.id, key.id);
    if (answer?.ok) {
      say(`The key exported with ${key.project || "a project"} on ${key.made} is revoked.`);
      await read(sump.id);
    } else setError(`Not revoked: ${answer?.message ?? "not available here"}`);
    setBusy("");
  };

  return (
    <Dialog
      id="dlg-exported-keys"
      open={sump !== null}
      onClose={onClose}
      held={busy !== ""}
      icon="sump"
      title={`Exported Keys: ${sump?.label ?? ""}`}
      actions={
        <Button id="ek-close" disabled={busy !== ""} onClick={onClose}>
          Close
        </Button>
      }
    >
      <p className="dlg-intro muted">
        Each export of an encrypted project made an SSH key on this Sump's host. Revoking one takes
        it off the host: the file it came in no longer connects, and whoever imported it loses the
        connection unless they have a key of their own there.
      </p>
      {keys === null && !error ? <p className="dlg-intro">Asking the host…</p> : null}
      {keys?.length === 0 ? <p className="dlg-intro">No exported key is on this host.</p> : null}
      {(keys ?? []).map((key) => (
        <div key={key.id} className="us-setting">
          <p id={`ek-${key.id}`} className="dlg-intro">
            {`${key.project || "A project"}, exported on ${key.made}`}
            {key.own ? ". This app connects with this one." : ""}
          </p>
          <Button
            aria-describedby={`ek-${key.id}`}
            disabled={busy !== "" || key.own}
            title={key.own ? "Revoking it here would cut this app off" : undefined}
            onClick={() => void revoke(key)}
          >
            {busy === key.id ? "Revoking…" : "Revoke"}
          </Button>
        </div>
      ))}
      <div id="ek-error" className="error" role="alert" hidden={!error}>
        {error}
      </div>
    </Dialog>
  );
}

/** ExportedKeysDialog, in a window of its own in VS Code (REQ-000134-sJpO9KMY). */
export const ExportedKeysDialog = floating("ExportedKeysDialog", ExportedKeysDialogShown, {
  open: (p) => p.sump !== null,
  dismiss: (p) => p.onClose(),
  size: { width: 620 },
});
