/**
 * The Sump menu's Update… (correlate-sidebar Phase 3, REQ-000070-sJpO9KMY;
 * design section 9: in place of Edit Sump…): the Sump's name, and for a
 * remote Sump another SSH private key, pasted. The new key must log in
 * before it replaces the old one; a failed change keeps the current
 * connection (br-SUMP-000003-sJpO9KMY). Updating the Sump's software is not
 * offered: there is no such service yet.
 */
import { type FormEvent, useEffect, useState } from "react";
import { Button, Dialog } from "../../components/index.js";
import type { ListedSump, ShellBridge } from "../bridge.js";

/** The dialog's props. */
export interface UpdateSumpDialogProps {
  bridge: ShellBridge;
  /** The Sump being updated; null keeps the dialog closed. */
  sump: ListedSump | null;
  onClose: () => void;
  /** Tell the user, in the status bar. */
  say: (text: string) => void;
  /** Something changed: the store and the lists are asked again. */
  onChanged?: () => void;
}

/** Update…: rename the Sump, or give a remote one another key. */
export function UpdateSumpDialog({ bridge, sump, onClose, say, onChanged }: UpdateSumpDialogProps) {
  const [name, setName] = useState("");
  const [key, setKey] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setName(sump?.name ?? "");
    setKey("");
    setError("");
  }, [sump]);

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!sump) return;
    const renamed = name.trim() !== sump.name;
    const rekeyed = key.trim() !== "";
    if (!renamed && !rekeyed) return onClose();
    setBusy(true);
    setError("");
    try {
      if (renamed) {
        const r = await bridge.sump.rename?.({ id: sump.id, name: name.trim() });
        if (!r?.ok) return setError(`Not renamed: ${r?.message ?? "not available here"}`);
        say(`Renamed the Sump to ${name.trim()}.`);
      }
      if (rekeyed) {
        const r = await bridge.sump.replaceKey?.({ id: sump.id, keyPem: key });
        if (!r?.ok)
          return setError(
            `The key was not replaced; the current one is kept: ${r?.message ?? "not available here"}`,
          );
        say(`${sump.name} now uses the new SSH key.`);
      }
      onChanged?.();
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      id="dlg-update-sump"
      open={sump !== null}
      onClose={busy ? () => {} : onClose}
      title={`Update ${sump?.name ?? "the Sump"}`}
    >
      <form onSubmit={(e) => void save(e)}>
        <label className="ctl block">
          Name
          <input
            id="us-name"
            type="text"
            required
            maxLength={100}
            autoComplete="off"
            value={name}
            onChange={(e) => setName(e.currentTarget.value)}
          />
        </label>
        {sump?.kind === "remote" ? (
          <fieldset className="keys-box">
            <legend>Replace SSH key</legend>
            <p className="dlg-intro muted">
              Paste another private key for {sump.sshTarget ?? "its host"}; it must log in first, or
              the current key is kept.
            </p>
            <textarea
              id="us-key"
              rows={6}
              aria-label="New SSH private key"
              placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"
              value={key}
              onChange={(e) => setKey(e.currentTarget.value)}
            />
          </fieldset>
        ) : null}
        <div id="us-error" className="error" role="alert" hidden={!error}>
          {error}
        </div>
        <div className="dlg-actions">
          <Button onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button kind="primary" type="submit" disabled={busy}>
            Update
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
