/**
 * The first start's question (FR-000378-sJpO9KMY): may correlate-app use
 * Docker on this computer? Asked once, while no Sump is known and the choice
 * was never made; the answer is the Settings pane's "Never use Docker on this
 * computer" (br-CONN-000010-sJpO9KMY), changed there later.
 */
import { Button, Dialog } from "../components/index.js";
import { floating } from "../floating/floating.js";
import type { DockerChoice } from "./bridge.js";
import { DOCKER_HELP } from "./PreferencesDialog.js";

/**
 * Whether the first start's answer opens Add Log Sump… (FR-000384-sJpO9KMY):
 * only "Never Use Docker Here", kept, while no Sump is known; then a Log Sump
 * is installed on a host over SSH, and the dialog can be cancelled.
 */
export function offersNewSump(
  refused: boolean,
  kept: (DockerChoice & { ok: boolean }) | undefined,
): boolean {
  return refused && kept?.ok === true && kept.refused && kept.noSump === true;
}

/** The dialog's props. */
export interface DockerQuestionDialogProps {
  open: boolean;
  /** The answer: true when Docker must never be used here. */
  onAnswer: (refused: boolean) => void;
  /** Closed without an answer: nothing kept, asked again on the next start. */
  onDismiss: () => void;
}

/** The dialog. */
function DockerQuestionDialogShown({ open, onAnswer, onDismiss }: DockerQuestionDialogProps) {
  return (
    <Dialog
      id="dlg-docker-question"
      open={open}
      onClose={onDismiss}
      icon="host"
      title="Docker on this computer"
    >
      <p className="dlg-intro">
        May correlate-app use Docker on this computer, when it is installed?
      </p>
      <p className="dlg-section-help muted">{DOCKER_HELP}</p>
      <p className="dlg-section-help muted">
        You can change this later in Preferences &gt; Settings.
      </p>
      <div className="dlg-actions">
        <Button id="dq-never" onClick={() => onAnswer(true)}>
          Never Use Docker Here
        </Button>
        <Button id="dq-allow" kind="primary" onClick={() => onAnswer(false)}>
          Use Docker When Installed
        </Button>
      </div>
    </Dialog>
  );
}

/** DockerQuestionDialog, in a window of its own in VS Code (REQ-000134-sJpO9KMY). */
export const DockerQuestionDialog = floating("DockerQuestionDialog", DockerQuestionDialogShown, {
  open: (p) => p.open,
  dismiss: (p) => p.onDismiss(),
});
