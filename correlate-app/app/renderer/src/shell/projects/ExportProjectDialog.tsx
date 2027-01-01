/**
 * Export Project… (FR-000454, FR-000455-sJpO9KMY, ADR-000013): an encrypted
 * file with what it takes to connect to the project's Sumps, or the `.zip`
 * without keys. The encrypted file's key is shown once it is written, with
 * Copy, until Done; nothing keeps it. A host that does not answer, or a
 * metric file that is gone, is named first, to go on without it or not.
 */
import { useEffect, useState } from "react";
import { Button, CopyButton, Dialog } from "../../components/index.js";
import { floating } from "../../floating/floating.js";
import type { ShellBridge, StoreAnswer } from "../bridge.js";
import { useVaultGate } from "../VaultDialog.js";

/** The dialog's props. */
export interface ExportProjectDialogProps {
  bridge: ShellBridge;
  /** The project to export; null keeps the dialog closed. */
  project: { id: string; name: string } | null;
  /** Export it as a `.zip` without keys instead. */
  onZip: (id: string) => void;
  onClose: () => void;
  /** Tell the user, in the status bar. */
  say: (text: string) => void;
}

/** What is asked before going on: hosts not reached, files gone. */
type Asked = Pick<StoreAnswer, "unreached" | "missing">;

/** The dialog. */
function ExportProjectDialogShown({
  bridge,
  project,
  onZip,
  onClose,
  say,
}: ExportProjectDialogProps) {
  const { ensure } = useVaultGate();
  const [sealed, setSealed] = useState(true);
  const [metrics, setMetrics] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [asked, setAsked] = useState<Asked | null>(null);
  const [done, setDone] = useState<StoreAnswer["sealed"] | null>(null);

  const id = project?.id;
  useEffect(() => {
    if (!id) {
      // The key goes with the dialog.
      setDone(null);
      return;
    }
    setSealed(true);
    setMetrics(false);
    setBusy(false);
    setError("");
    setAsked(null);
  }, [id]);

  const run = async () => {
    if (!project) return;
    if (!sealed) return onZip(project.id);
    if (!bridge.store?.exportSealed) return setError("Exporting is not available here.");
    if (!(await ensure())) return setError("The key vault is locked: unlock it to export.");
    setBusy(true);
    setError("");
    const answer = await bridge.store.exportSealed(project.id, {
      metrics,
      ...(asked ? { goOn: true, without: (asked.unreached ?? []).map((s) => s.id) } : {}),
    });
    setBusy(false);
    if (answer.cancelled) return;
    if (answer.ok && answer.sealed) {
      setAsked(null);
      setDone(answer.sealed);
      if (answer.message) say(answer.message);
      return;
    }
    const { unreached = [], missing = [] } = answer;
    if (unreached.length + missing.length > 0) return setAsked({ unreached, missing });
    setError(answer.message ?? "The project was not exported.");
  };

  if (done)
    return (
      <Dialog
        id="dlg-export-project"
        open={project !== null}
        onClose={() => {}}
        icon="project"
        title={`${done.file} is exported`}
        actions={
          <Button id="ep-done" kind="primary" onClick={onClose}>
            Done
          </Button>
        }
      >
        <p className="dlg-intro" role="alert">
          This is the key that opens the file. Copy it now: it is not shown again, and without it
          the file cannot be opened.
        </p>
        <div className="ctl">
          <input
            id="ep-key"
            type="text"
            readOnly
            aria-label="The file's key"
            // All of it in sight.
            size={done.key.length}
            value={done.key}
            onFocus={(e) => e.currentTarget.select()}
          />
          <CopyButton id="ep-copy" text={done.key} />
        </div>
        <p className="dlg-intro muted">
          Send the file and its key separately: with both, anyone can log in to the Sumps' hosts.
          Sump Settings… revokes the access given here.
        </p>
        {done.notes.length > 0 ? (
          <ul className="dlg-intro">
            {done.notes.map((note) => (
              <li key={note}>{note}</li>
            ))}
          </ul>
        ) : null}
      </Dialog>
    );

  const ask = asked !== null;
  return (
    <Dialog
      id="dlg-export-project"
      open={project !== null}
      onClose={busy ? () => {} : onClose}
      icon="project"
      title={`Export ${project?.name ?? ""}`}
      actions={
        <>
          <Button disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button id="ep-export" kind="primary" disabled={busy} onClick={() => void run()}>
            {busy ? "Exporting…" : ask ? "Export Without Them" : "Export…"}
          </Button>
        </>
      }
    >
      {ask ? (
        <>
          {asked.unreached?.length ? (
            <>
              <p className="dlg-intro">
                These Log Sumps' hosts were not reached, so the file would hold no key for them.
                They can be reconnected by hand after the import.
              </p>
              <ul className="dlg-intro">
                {asked.unreached.map((s) => (
                  <li key={s.id}>{`${s.label}: ${s.reason}`}</li>
                ))}
              </ul>
            </>
          ) : null}
          {asked.missing?.length ? (
            <>
              <p className="dlg-intro">These metric files are gone from disk:</p>
              <ul className="dlg-intro">
                {asked.missing.map((file) => (
                  <li key={file}>{file}</li>
                ))}
              </ul>
            </>
          ) : null}
        </>
      ) : (
        <fieldset className="keys-box" disabled={busy}>
          <legend>What to export</legend>
          <label className="radio-row">
            <input
              type="radio"
              name="export-as"
              checked={sealed}
              onChange={() => setSealed(true)}
            />
            Encrypted file, with access to its Log Sumps
          </label>
          {sealed ? (
            <>
              <p className="dlg-intro muted">
                Its Log Sumps, data sources and events, with a new SSH key made for each Sump's
                host. Whoever has the file and its key can log in to those hosts as the user you
                connect with, until you revoke it.
              </p>
              <label className="radio-row">
                <input
                  id="ep-metrics"
                  type="checkbox"
                  checked={metrics}
                  onChange={(e) => setMetrics(e.currentTarget.checked)}
                />
                Include its metric files
              </label>
            </>
          ) : null}
          <label className="radio-row">
            <input
              type="radio"
              name="export-as"
              checked={!sealed}
              onChange={() => setSealed(false)}
            />
            Archive without keys (.zip)
          </label>
          {sealed ? null : (
            <p className="dlg-intro muted">
              Its metric files, and where its Log Sumps are. Each Sump is reconnected by hand after
              the import.
            </p>
          )}
        </fieldset>
      )}
      <div id="ep-error" className="error" role="alert" hidden={!error}>
        {error}
      </div>
    </Dialog>
  );
}

/** ExportProjectDialog, in a window of its own in VS Code (REQ-000134-sJpO9KMY). */
export const ExportProjectDialog = floating("ExportProjectDialog", ExportProjectDialogShown, {
  open: (p) => p.project !== null,
  dismiss: (p) => p.onClose(),
  size: { width: 620 },
});
