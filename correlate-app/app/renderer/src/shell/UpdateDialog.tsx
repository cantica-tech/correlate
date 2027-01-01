/**
 * Check for Updates… (FEAT-000102-sJpO9KMY, br-BUILD-000011-sJpO9KMY): what
 * the app knows of a newer published release, and, after the user confirms
 * with Download and Open, its installer downloaded, checked against the
 * release's size and SHA-256 digest, and opened for the user to finish.
 * Nothing is downloaded without that confirmation. Once the new version
 * runs, the Sumps the user installed show "needs upgrading", each upgraded
 * by its Upgrade….
 */
import { Button, Dialog } from "../components/index.js";
import { floating } from "../floating/floating.js";
import type { UpdateBridge, UpdateState } from "./bridge.js";

/** The dialog's props. */
export interface UpdateDialogProps {
  update: UpdateBridge;
  /** The update state, kept by the shell. */
  state: UpdateState;
  open: boolean;
  onClose: () => void;
}

/** Bytes as megabytes, one decimal. */
function mb(bytes: number): string {
  return `${(bytes / 1_000_000).toFixed(1)} MB`;
}

/** The dialog. */
function UpdateDialogShown({ update, state, open, onClose }: UpdateDialogProps) {
  const release = "release" in state ? state.release : undefined;
  const busy = state.status === "checking" || state.status === "downloading";
  const actions = (
    <>
      {state.status === "available" && state.release.installer ? (
        <Button id="update-download" kind="primary" onClick={() => void update.download()}>
          Download and Open
        </Button>
      ) : null}
      {state.status === "downloaded" ? (
        <Button id="update-open" onClick={() => void update.open()}>
          Open Installer Again
        </Button>
      ) : null}
      {state.status === "failed" ? (
        <Button
          id="update-retry"
          onClick={() => void (state.release ? update.download() : update.check())}
        >
          Try Again
        </Button>
      ) : null}
      {state.status === "current" || state.status === "idle" ? (
        <Button id="update-check" onClick={() => void update.check()}>
          Check Again
        </Button>
      ) : null}
      <Button id="update-close" disabled={state.status === "downloading"} onClick={onClose}>
        {state.status === "available" ? "Later" : "Close"}
      </Button>
    </>
  );
  return (
    <Dialog
      id="dlg-update"
      open={open}
      onClose={busy ? () => {} : onClose}
      icon="correlator-app"
      title="Check for Updates"
      actions={actions}
    >
      <div id="update-state" data-status={state.status}>
        {state.status === "idle" || state.status === "checking" ? (
          <p>Checking for a newer release…</p>
        ) : null}
        {state.status === "current" ? (
          <p>correlate-app {state.appVersion} is the latest published release.</p>
        ) : null}
        {release && state.status !== "failed" ? (
          <>
            <p id="update-available">
              correlate-app {release.version} is available; this is {state.appVersion}.
            </p>
            {release.notes ? (
              <pre id="update-notes" className="update-notes">
                {release.notes}
              </pre>
            ) : null}
          </>
        ) : null}
        {state.status === "available" && state.release.installer ? (
          <p className="muted">
            Download and Open downloads its installer for this computer (
            {mb(state.release.installer.size)}), checks it against the release, and opens it: finish
            the install, then start the new version. Your Sumps then show "needs upgrading", each
            upgraded by its Upgrade…, its records kept.
          </p>
        ) : null}
        {state.status === "available" && !state.release.installer ? (
          <p id="update-no-installer">
            This release has no installer for this computer: download it from {state.release.page}
          </p>
        ) : null}
        {state.status === "downloading" ? (
          <p>
            <progress id="update-progress" max={state.total} value={state.received} />{" "}
            {mb(state.received)} of {mb(state.total)}
          </p>
        ) : null}
        {state.status === "downloaded" ? (
          <p id="update-downloaded">
            The installer is open: {state.file}. Quit correlate-app and finish the install.
          </p>
        ) : null}
        {state.status === "failed" ? (
          <p id="update-error" role="alert">
            {state.message}
          </p>
        ) : null}
      </div>
    </Dialog>
  );
}

/** UpdateDialog, in a window of its own in VS Code (REQ-000134-sJpO9KMY). */
export const UpdateDialog = floating("UpdateDialog", UpdateDialogShown, {
  open: (p) => p.open,
  dismiss: (p) => p.onClose(),
  size: { width: 600 },
});
