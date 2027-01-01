/**
 * Asking before abandoning a recording (br-REC-000001-sJpO9KMY, cttc's
 * `confirmAbandonRecordingIfAny` `app.js:3573`; REQ-000039-sJpO9KMY
 * Requirement 2): while the recording is not idle, every action that
 * changes, edits or removes the active Sump or the recording's data source
 * asks first, in one dialog; Abandon recording discards it, then the action
 * goes on. The Shell provides the question; components ask it with
 * `useConfirmAbandon()`.
 */
import { type ReactNode, useCallback, useContext, useRef, useState } from "react";
import { Button, Dialog } from "../components/index.js";
import { floating } from "../floating/floating.js";
import type { RecordingState, ShellBridge } from "../shell/bridge.js";
import { AbandonContext, type ConfirmAbandon, needsAsking } from "./abandonContext.js";

export { AbandonContext, type ConfirmAbandon, needsAsking };

/** The question, as the Shell provides it. */
export function useConfirmAbandon(): ConfirmAbandon {
  return useContext(AbandonContext);
}

/** The recording's state in words, as the dialog says it. */
export function recordingWords(status: RecordingState["status"]): string {
  if (status === "recording") return "in progress";
  if (status === "paused") return "paused";
  return "stopped but not saved";
}

/** The dialog's props. */
export interface AbandonDialogProps {
  /** The action and the recording's state, or null when closed. */
  asking: { action: string; status: RecordingState["status"] } | null;
  onCancel: () => void;
  onAbandon: () => void;
}

/** "Abandon the recording?": Cancel, or Abandon recording (danger). */
function AbandonDialogShown({ asking, onCancel, onAbandon }: AbandonDialogProps) {
  return (
    <Dialog
      id="dlg-abandon-recording"
      open={asking !== null}
      onClose={onCancel}
      icon="recordind"
      title="Abandon the recording?"
      actions={
        <>
          <Button id="dlg-abandon-recording-cancel" onClick={onCancel}>
            Cancel
          </Button>
          <Button
            id="dlg-abandon-recording-confirm"
            kind="danger"
            title="Discard the recording, then go on"
            onClick={onAbandon}
          >
            Abandon recording
          </Button>
        </>
      }
    >
      <p className="dlg-intro">
        {asking
          ? `${asking.action} will abandon the recording ${recordingWords(asking.status)}: it has not been saved and will be discarded. Stop first to keep it.`
          : ""}
      </p>
    </Dialog>
  );
}

/** The Shell's side: the question for its components, and its dialog. */
export function AbandonProvider({
  bridge,
  children,
}: {
  bridge: Pick<ShellBridge, "recording">;
  children: ReactNode;
}) {
  const [asking, setAsking] = useState<AbandonDialogProps["asking"]>(null);
  const answer = useRef<((go: boolean) => void) | null>(null);

  const confirmAbandon = useCallback<ConfirmAbandon>(
    async (action, when) => {
      const recording = await bridge.recording?.get();
      if (!needsAsking(recording, when)) return true;
      answer.current?.(false);
      const go = await new Promise<boolean>((resolve) => {
        answer.current = resolve;
        setAsking({ action, status: recording.status });
      });
      if (go) await bridge.recording?.discard?.();
      return go;
    },
    [bridge],
  );

  const close = (go: boolean) => {
    setAsking(null);
    const resolve = answer.current;
    answer.current = null;
    resolve?.(go);
  };

  return (
    <AbandonContext.Provider value={confirmAbandon}>
      {children}
      <AbandonDialog asking={asking} onCancel={() => close(false)} onAbandon={() => close(true)} />
    </AbandonContext.Provider>
  );
}

/** AbandonDialog, in a window of its own in VS Code (REQ-000134-sJpO9KMY). */
export const AbandonDialog = floating("AbandonDialog", AbandonDialogShown, {
  open: (p) => p.asking !== null,
  dismiss: (p) => p.onCancel(),
});
