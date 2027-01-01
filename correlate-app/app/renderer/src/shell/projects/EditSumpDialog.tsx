/**
 * Sump Settings… and Sub-Sump Settings… (FR-000445-sJpO9KMY; Edit… before,
 * REQ-000070-sJpO9KMY): the Sump's name, and for a
 * remote Sump another SSH private key, pasted. The new key must log in
 * before it replaces the old one; a failed change keeps the current
 * connection (br-SUMP-000003-sJpO9KMY). A sub-Sump has its name only: it has
 * no SSH key of the app's own (FR-000392-sJpO9KMY). The name is what its
 * project's tree shows, kept in the project (unsaved until Save) and in the
 * catalog. From the tree, under them, what is done to the Sump itself
 * (`SumpSetting`), once nothing typed is left to save.
 */
import { type FormEvent, useEffect, useState } from "react";
import { Button, Dialog } from "../../components/index.js";
import { floating } from "../../floating/floating.js";
import type { ListedSump, ShellBridge } from "../bridge.js";
import "./settings.css";

/** The Sump or sub-Sump the settings open on: its id, its name as the tree shows it. */
export interface EditedSump {
  id: string;
  name: string;
  kind: ListedSump["kind"] | "child";
  sshTarget?: string;
}

/** Something done to the Sump from its settings: upgrade it, keep it on its host… */
export interface SumpSetting {
  id: string;
  /** Its button's words. */
  button: string;
  /** What it does, or why it cannot be done now. */
  about: string;
  disabled: boolean;
  onSelect: () => void;
}

/** The dialog's props. */
export interface EditSumpDialogProps {
  bridge: ShellBridge;
  /** The Sump being edited; null keeps the dialog closed. */
  sump: EditedSump | null;
  /** What else its settings offer; none when left out. */
  settings?: SumpSetting[];
  onClose: () => void;
  /** Tell the user, in the status bar. */
  say: (text: string) => void;
  /** Something changed: the store and the lists are asked again. */
  onChanged?: () => void;
}

/** Rename the Sump, give a remote one another key, or change it on its host. */
function EditSumpDialogShown({
  bridge,
  sump,
  settings = [],
  onClose,
  say,
  onChanged,
}: EditSumpDialogProps) {
  const [name, setName] = useState("");
  const [key, setKey] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setName(sump?.name ?? "");
    setKey("");
    setError("");
  }, [sump]);
  /** Typed and not saved yet: what would close the settings waits. */
  const unsaved = sump !== null && (name.trim() !== sump.name || key.trim() !== "");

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
        const kept = await bridge.store?.relabelSump?.(sump.id, name.trim());
        if (kept && !kept.ok) return setError(`Not renamed: ${kept.message ?? "refused"}`);
        const r = await bridge.sump.rename?.({ id: sump.id, name: name.trim() });
        if (!kept && !r?.ok) return setError(`Not renamed: ${r?.message ?? "not available here"}`);
        say(`Renamed the ${sump.kind === "child" ? "sub-Sump" : "Sump"} to ${name.trim()}.`);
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
      id="dlg-edit-sump"
      open={sump !== null}
      onClose={busy ? () => {} : onClose}
      icon="sump"
      title={`${sump?.kind === "child" ? "Sub-Sump" : "Sump"} Settings: ${sump?.name ?? ""}`}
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
        {settings.length > 0 ? (
          <fieldset className="keys-box us-settings">
            <legend>On its host</legend>
            {settings.map((s) => (
              <div key={s.id} className="us-setting">
                <p id={`us-${s.id}-about`} className="dlg-intro muted">
                  {s.about}
                </p>
                <Button
                  id={`us-${s.id}`}
                  aria-describedby={`us-${s.id}-about`}
                  disabled={busy || s.disabled || unsaved}
                  title={unsaved && !s.disabled ? "Save your changes first" : undefined}
                  onClick={s.onSelect}
                >
                  {s.button}
                </Button>
              </div>
            ))}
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
            Save
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

/** EditSumpDialog, in a window of its own in VS Code (REQ-000134-sJpO9KMY). */
export const EditSumpDialog = floating("EditSumpDialog", EditSumpDialogShown, {
  open: (p) => p.sump !== null,
  dismiss: (p) => p.onClose(),
  size: { width: 600 },
});
