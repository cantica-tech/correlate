/**
 * Choose Containers… (REQ-000025-sJpO9KMY Requirement 4): cttc's Set
 * Sources dialog (`index.html:312-375`, `set-dialog.ts` at d8a444b), for
 * the data sources the Sump has; Add Data Source… adds one
 * (`AddSourceDialog.tsx`, REQ-000147-sJpO9KMY). Pick a source; Fetch
 * Sources lists what runs there; OK makes the Sump's followed set exactly
 * the checklist (br-STREAM-000002-sJpO9KMY), and the Sump collects it; a
 * stream with a sub-Sump through its parent's `PUT /children/{id}/followed`
 * (FR-000336-sJpO9KMY).
 */
import { useEffect, useState } from "react";
import { Button, Dialog } from "../components/index.js";
import { floating } from "../floating/floating.js";
import { Icon } from "../icons/Icon.js";
import { useConfirmAbandon } from "../recording/Abandon.js";
import type { ShellBridge } from "../shell/bridge.js";
import { listStreams, type Stream, setFollowed, streamTargets, type Targets } from "./api.js";
import { followedFrom, initialChecked, TargetList } from "./TargetList.js";

/** The dialog's props. */
export interface StreamsDialogProps {
  bridge: ShellBridge;
  open: boolean;
  /** It opens on this data source, as a stream node's menu asks (FR-000374-sJpO9KMY). */
  stream?: string | null;
  onClose: () => void;
}

/** The picker. */
function StreamsDialogShown({ bridge, open, stream, onClose }: StreamsDialogProps) {
  const confirmAbandon = useConfirmAbandon();
  const request = bridge.sump.request;
  const [streams, setStreams] = useState<Stream[]>([]);
  const [chosen, setChosen] = useState("");
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [targets, setTargets] = useState<Targets | null>(null);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [sumpId, setSumpId] = useState<string | null>(null);

  const fetchTargets = async (id: string) => {
    setBusy(true);
    setError("");
    setStatus("Listing what runs there…");
    const r = await streamTargets(request, id);
    setBusy(false);
    if (!r.ok) {
      setStatus("");
      setTargets(null);
      return setError(r.message);
    }
    setTargets(r.value);
    setChecked(initialChecked(r.value));
    const n = r.value.containers.length + (r.value.services?.length ?? 0);
    setStatus(`${n} running`);
  };

  // On opening: the data sources, and what runs on the first one.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once per opening.
  useEffect(() => {
    // Cleared on closing too, so a reopened dialog never shows the last one's list.
    setTargets(null);
    setStatus("");
    setError("");
    if (!open) return;
    void (async () => {
      const list = await listStreams(request);
      if (!list.ok) return setError(list.message);
      setStreams(list.value);
      // It opens on the stream last submitted on this Sump (REQ-000026-sJpO9KMY).
      const sump = (await bridge.sump.active?.())?.id;
      setSumpId(sump ?? null);
      const last = sump ? await bridge.picker?.lastStream(sump) : null;
      const first =
        list.value.find((s) => s.id === stream)?.id ??
        list.value.find((s) => s.id === last)?.id ??
        list.value[0]?.id ??
        "";
      setChosen(first);
      if (first) await fetchTargets(first);
    })();
  }, [open, stream]);

  const submit = async () => {
    if (!targets || !chosen) return;
    // Only editing the recording's own stream, on its own Sump, abandons it;
    // applying another stream is a switch, which never touches the recording
    // (br-REC-000001-sJpO9KMY as narrowed 2026-12-15; FR-000350-sJpO9KMY).
    const label = streams.find((s) => s.id === chosen)?.label ?? chosen;
    const go = await confirmAbandon(
      `Editing data source ${label}`,
      (recording) =>
        recording.target?.stream === chosen &&
        (sumpId === null || recording.target.sump === sumpId),
    );
    if (!go) return;
    setBusy(true);
    const wanted = followedFrom(targets, checked);
    // A stream with a sub-Sump is changed through its parent (FR-000336-sJpO9KMY).
    const r = await setFollowed(request, streams.find((s) => s.id === chosen) ?? chosen, wanted);
    setBusy(false);
    if (!r.ok) return setError(r.message);
    if (sumpId) void bridge.picker?.setLastStream({ sump: sumpId, stream: chosen });
    // What the tab shows does not change (FR-000446-sJpO9KMY): Show in Tab does that.
    const n = r.value.containers.length + r.value.services.length;
    void bridge.status.add(`Collecting ${n} on ${label}`);
    onClose();
  };

  return (
    <Dialog
      id="dlg-set"
      open={open}
      onClose={onClose}
      icon="container"
      title="Choose Containers"
      actions={
        <>
          <Button
            id="dlg-cancel"
            title="Close without changing what is collected"
            onClick={onClose}
          >
            Cancel
          </Button>
          <Button
            id="dlg-ok"
            kind="primary"
            title="Collect exactly the ticked containers and services"
            disabled={busy || !targets}
            onClick={() => void submit()}
          >
            Collect Selected
          </Button>
        </>
      }
    >
      <fieldset className="dlg-section" id="set-source-box">
        <legend>
          <Icon name="set-source" svgClassName="legend-icon" />
          Set source
        </legend>
        <label className="ctl block">
          Data source
          <select
            id="stream-select"
            value={chosen}
            onChange={(e) => {
              setChosen(e.currentTarget.value);
              setTargets(null);
              void fetchTargets(e.currentTarget.value);
            }}
          >
            {streams.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label}
              </option>
            ))}
          </select>
        </label>
        <div className="ctl fetch-row">
          <Button
            id="btn-ps-refresh"
            kind="fetch"
            title="Lists the containers and services running there now"
            disabled={busy || !chosen}
            onClick={() => void fetchTargets(chosen)}
          >
            Fetch Sources
          </Button>
        </div>
        <div id="docker-status" className="muted">
          {status}
        </div>
        <div id="docker-error" className="error">
          {error}
        </div>
      </fieldset>
      <p className="dlg-intro muted">
        Logs and CPU/MEM/NET telemetry are collected for what you tick, by the Sump, even while this
        app is closed.
      </p>
      <fieldset className="dlg-section">
        <legend>
          <Icon name="history" svgClassName="legend-icon" />
          Logs
        </legend>
        <p className="dlg-section-help muted">
          Collected per container — tick the ones you want; what you untick stops.
        </p>
        {targets ? <TargetList targets={targets} checked={checked} onChange={setChecked} /> : null}
      </fieldset>
    </Dialog>
  );
}

/** StreamsDialog, in a window of its own in VS Code (REQ-000134-sJpO9KMY). */
export const StreamsDialog = floating("StreamsDialog", StreamsDialogShown, {
  open: (p) => p.open,
  dismiss: (p) => p.onClose(),
  size: { width: 640, height: 560 },
});
