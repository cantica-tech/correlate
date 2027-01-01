/**
 * Save as Template… (REQ-000113-sJpO9KMY, FEAT-000096-sJpO9KMY decision 2):
 * a name for the template, then the main process copies from the Sump, through
 * its session, its ports, data sources and events, never a host, user, key or
 * secret. A refusal (a name already used, the Sump not answering) keeps the
 * dialog open with the reason.
 */
import { type FormEvent, useEffect, useState } from "react";
import { Button, Dialog } from "../../components/index.js";
import { floating } from "../../floating/floating.js";
import type { ShellBridge } from "../bridge.js";

/** The dialog's props. */
export interface SaveTemplateDialogProps {
  bridge: ShellBridge;
  /** The Sump to copy from; null: closed. */
  sump: { id: string; label: string } | null;
  onClose: () => void;
  /** Tell the user, in the status bar's live region. */
  say: (text: string) => void;
}

/** The dialog. */
function SaveTemplateDialogShown({ bridge, sump, onClose, say }: SaveTemplateDialogProps) {
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  // Each opening: the Sump's name, to change.
  useEffect(() => {
    if (!sump) return;
    setName(sump.label);
    setError("");
    setBusy(false);
  }, [sump]);

  const save = async (event?: FormEvent) => {
    event?.preventDefault();
    if (!sump) return;
    if (!bridge.templates) return setError("Templates are not available here.");
    if (!name.trim()) return setError("Give the template a name.");
    setBusy(true);
    const answer = await bridge.templates.save({ sump: sump.id, name: name.trim() });
    setBusy(false);
    if (!answer.ok) return setError(answer.message);
    say(`Template ${answer.value.name} saved from ${sump.label}`);
    onClose();
  };

  return (
    <Dialog
      id="dlg-save-template"
      open={sump !== null}
      onClose={busy ? () => {} : onClose}
      icon="template"
      title="Save as Template"
      actions={
        <>
          <Button id="save-template-cancel" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button id="save-template-ok" kind="primary" disabled={busy} onClick={() => void save()}>
            Save
          </Button>
        </>
      }
    >
      <p className="dlg-intro muted">
        {`Copies ${sump?.label ?? "the Sump"}'s ports, data sources and events into a template for Add Log Sump…. Its host, SSH user, keys and secrets are not kept; a log-sump stream's key is asked again.`}
      </p>
      <form onSubmit={(e) => void save(e)}>
        <label className="ctl block">
          Template name
          <input
            id="save-template-name"
            type="text"
            autoComplete="off"
            maxLength={80}
            value={name}
            disabled={busy}
            onChange={(e) => setName(e.currentTarget.value)}
          />
        </label>
      </form>
      <div id="save-template-error" className="error" hidden={!error}>
        {error}
      </div>
    </Dialog>
  );
}

/** SaveTemplateDialog, in a window of its own in VS Code (REQ-000134-sJpO9KMY). */
export const SaveTemplateDialog = floating("SaveTemplateDialog", SaveTemplateDialogShown, {
  open: (p) => p.sump !== null,
  dismiss: (p) => p.onClose(),
});
