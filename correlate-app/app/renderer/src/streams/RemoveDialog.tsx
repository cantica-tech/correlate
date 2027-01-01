/**
 * Remove Data Source… (REQ-000027-sJpO9KMY Requirement 4): cttc's
 * `#dlg-remove-daemon` (`index.html:380-391` at d8a444b). Pick a stream, over
 * SSH or from log-sump (BUG-000114-sJpO9KMY); Delete has the Sump stop its
 * collection and forget it (br-STREAM-000004-sJpO9KMY); its records stay.
 * "Self" is not offered: it is detected, and only closed. Opened from a
 * stream's node, that stream is already chosen (FR-000264-sJpO9KMY).
 */
import { useEffect, useState } from "react";
import { Button, Dialog } from "../components/index.js";
import { floating } from "../floating/floating.js";
import { useConfirmAbandon } from "../recording/Abandon.js";
import type { ShellBridge } from "../shell/bridge.js";
import { listStreams, removeStream, type Stream } from "./api.js";

/** The dialog's props. */
export interface RemoveDialogProps {
  bridge: ShellBridge;
  open: boolean;
  onClose: () => void;
  /** Called after a removal, for the pill to read the streams again. */
  onRemoved?: () => void;
  /** The stream chosen on opening (a stream node's Remove…), when listed. */
  stream?: string | null;
}

/** What the dialog offers: every stream the Sump can forget, "self" aside. */
export function removable(streams: Stream[]): Stream[] {
  return streams.filter((s) => s.kind !== "self");
}

/** A stream's line in the list: its label, and its kind where not SSH. */
export function removeLabel(stream: Stream): string {
  return stream.kind === "logsump" ? `${stream.label} (log-sump)` : stream.label;
}

/** The Remove dialog. */
function RemoveDialogShown({ bridge, open, onClose, onRemoved, stream }: RemoveDialogProps) {
  const confirmAbandon = useConfirmAbandon();
  const [streams, setStreams] = useState<Stream[]>([]);
  const [chosen, setChosen] = useState("");
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setChosen("");
    setStatus("");
    void listStreams(bridge.sump.request).then((r) => {
      if (!r.ok) return setStatus(r.message);
      const offered = removable(r.value);
      setStreams(offered);
      if (stream && offered.some((s) => s.id === stream)) setChosen(stream);
    });
  }, [open, bridge, stream]);

  const remove = async () => {
    const picked = streams.find((s) => s.id === chosen);
    if (!picked) return;
    // Removing the recording's stream abandons it (REQ-000039-sJpO9KMY).
    const go = await confirmAbandon(
      `Removing data source ${picked.label}`,
      (recording) => recording.target?.stream === picked.id,
    );
    if (!go) return;
    setBusy(true);
    const r = await removeStream(bridge.sump.request, picked.id);
    setBusy(false);
    if (!r.ok) return setStatus(r.message);
    void bridge.status.add(`Removed data source ${picked.label}; its collection stopped`);
    onRemoved?.();
    onClose();
  };

  return (
    <Dialog
      id="dlg-remove-daemon"
      open={open}
      onClose={onClose}
      icon="host"
      title="Remove Data Source"
      actions={
        <>
          <Button
            id="dlg-remove-daemon-close"
            title="Close without removing anything"
            onClick={onClose}
          >
            Close
          </Button>
          <Button
            id="dlg-remove-daemon-delete"
            kind="danger"
            disabled={!chosen || busy}
            title="Stop collecting this data source and forget it"
            onClick={() => void remove()}
          >
            Delete
          </Button>
        </>
      }
    >
      <p className="dlg-intro muted">
        Stops collecting a data source and forgets it: its connection, its selection and its host
        key. Its records stay. Pause Collecting keeps it; this doesn't.
      </p>
      <label className="ctl block">
        Saved data sources
        <select
          id="remove-daemon-select"
          value={chosen}
          onChange={(e) => setChosen(e.currentTarget.value)}
        >
          <option value="">— pick a data source to remove —</option>
          {streams.map((s) => (
            <option key={s.id} value={s.id}>
              {removeLabel(s)}
            </option>
          ))}
        </select>
      </label>
      <div id="remove-daemon-status" className="muted">
        {status}
      </div>
    </Dialog>
  );
}

/** RemoveDialog, in a window of its own in VS Code (REQ-000134-sJpO9KMY). */
export const RemoveDialog = floating("RemoveDialog", RemoveDialogShown, {
  open: (p) => p.open,
  dismiss: (p) => p.onClose(),
  size: { width: 600 },
});
