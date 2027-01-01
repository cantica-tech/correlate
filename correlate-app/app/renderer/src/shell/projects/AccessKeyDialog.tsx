/**
 * A private Sump's new access key, shown once (FR-000376-sJpO9KMY): after
 * Replace Access Key…, with Copy, until Done. Nothing keeps it: neither the
 * app nor the Sump can show it again.
 */
import { Button, CopyButton, Dialog } from "../../components/index.js";
import { floating } from "../../floating/floating.js";
import { ACCESS_KEY_USE, KEY_SHOWN_ONCE } from "../NewSumpDialog.js";

/** The dialog's props: the Sump's label and its new key; null when closed. */
export interface AccessKeyDialogProps {
  shown: { label: string; key: string } | null;
  onClose: () => void;
}

/** The dialog. */
function AccessKeyDialogShown({ shown, onClose }: AccessKeyDialogProps) {
  return (
    <Dialog
      id="dlg-access-key"
      open={shown !== null}
      onClose={onClose}
      icon="sump"
      title={`New access key for ${shown?.label ?? ""}`}
    >
      <p className="dlg-intro" role="alert">
        {KEY_SHOWN_ONCE} The old key joins no one from now on; its users stay.
      </p>
      <div className="ctl">
        <input
          id="ak-key"
          type="text"
          readOnly
          aria-label="Access key"
          value={shown?.key ?? ""}
          onFocus={(e) => e.currentTarget.select()}
        />
        <CopyButton id="ak-copy" text={shown?.key ?? ""} />
      </div>
      {/* In a box: the hint's flex-basis would stretch it in the dialog's own column. */}
      <div>
        <p className="tdoc ssh-key-hint">{ACCESS_KEY_USE}</p>
      </div>
      <div className="dlg-actions">
        <Button id="ak-done" kind="primary" onClick={onClose}>
          Done
        </Button>
      </div>
    </Dialog>
  );
}

/** AccessKeyDialog, in a window of its own in VS Code (REQ-000134-sJpO9KMY). */
export const AccessKeyDialog = floating("AccessKeyDialog", AccessKeyDialogShown, {
  open: (p) => p.shown !== null,
  dismiss: (p) => p.onClose(),
});
