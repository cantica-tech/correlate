/**
 * Sump Templates… (REQ-000115-sJpO9KMY, FEAT-000096-sJpO9KMY decision 2):
 * the templates, each shown with what it holds. The one selected can be
 * renamed, its image choice and ports changed, a data stream's Private
 * switched, a stream or an event removed, and it can be deleted after a
 * confirmation. A change is saved whole by the main process, which refuses a
 * name already used or a port out of range; no Sump made from a template
 * changes with it.
 */
import { useCallback, useEffect, useState } from "react";
import { Button, Dialog } from "../components/index.js";
import type { ImageChoice, ShellBridge, SumpTemplate, TemplateStream } from "./bridge.js";

/** The dialog's props. */
export interface TemplatesDialogProps {
  bridge: ShellBridge;
  open: boolean;
  onClose: () => void;
  /** Tell the user, in the status bar's live region. */
  say: (text: string) => void;
}

/** A stream's words in the list. */
export function streamText(stream: TemplateStream): string {
  const where =
    stream.kind === "ssh"
      ? `SSH ${stream.target}:${stream.port}`
      : `log-sump ${stream.dockerHost} at ${stream.url} (its key is asked when set up)`;
  const n = stream.followed.containers.length + stream.followed.services.length;
  return `${where}, following ${n}`;
}

/** What the edit pane holds: the template as it will be saved. */
type Draft = SumpTemplate;

/** The dialog. */
export function TemplatesDialog({ bridge, open, onClose, say }: TemplatesDialogProps) {
  const [templates, setTemplates] = useState<SumpTemplate[]>([]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [error, setError] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(
    async (select?: string) => {
      const r = await bridge.templates?.list();
      if (!r) return setError("Templates are not available here.");
      if (!r.ok) {
        setTemplates([]);
        setDraft(null);
        return setError(r.message);
      }
      setTemplates(r.value);
      const chosen = r.value.find((t) => t.id === select) ?? r.value[0] ?? null;
      setDraft(chosen ? structuredClone(chosen) : null);
    },
    [bridge],
  );

  useEffect(() => {
    if (!open) return;
    setError("");
    setConfirming(false);
    void load();
  }, [open, load]);

  const choose = (id: string) => {
    const t = templates.find((x) => x.id === id);
    setDraft(t ? structuredClone(t) : null);
    setError("");
    setConfirming(false);
  };
  const change = (patch: Partial<Draft>) => setDraft((d) => (d ? { ...d, ...patch } : d));
  const setImage = (image: ImageChoice) => change({ image });

  const save = async () => {
    if (!draft || !bridge.templates) return;
    setBusy(true);
    const { name, image, sumpPort, sshPort, streams, events } = draft;
    const r = await bridge.templates.update({
      id: draft.id,
      change: { name, image, sumpPort, sshPort, streams, events },
    });
    setBusy(false);
    if (!r.ok) return setError(r.message);
    setError("");
    say(`Template ${r.value.name} saved`);
    await load(r.value.id);
  };

  const remove = async () => {
    if (!draft || !bridge.templates) return;
    setBusy(true);
    const r = await bridge.templates.remove({ id: draft.id });
    setBusy(false);
    setConfirming(false);
    if (!r.ok) return setError(r.message);
    say(`Template ${draft.name} deleted`);
    await load();
  };

  return (
    <Dialog
      id="dlg-templates"
      open={open}
      onClose={busy ? () => {} : onClose}
      title="Sump Templates"
      actions={
        <Button id="tpl-close" disabled={busy} onClick={onClose}>
          Close
        </Button>
      }
    >
      <p className="dlg-intro muted">
        New Log Sump… can start from a template. Changing or deleting one changes no Sump made from
        it.
      </p>
      {templates.length === 0 && !error ? (
        <p id="tpl-empty" className="muted">
          No template yet: use Save as Template… on a Sump's menu.
        </p>
      ) : null}
      {templates.length > 0 ? (
        <label className="ctl block">
          Template
          <select
            id="tpl-select"
            value={draft?.id ?? ""}
            disabled={busy}
            onChange={(e) => choose(e.currentTarget.value)}
          >
            {templates.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      {draft ? (
        <div id="tpl-edit">
          <label className="ctl block">
            Name
            <input
              id="tpl-name"
              type="text"
              autoComplete="off"
              maxLength={80}
              value={draft.name}
              onChange={(e) => change({ name: e.currentTarget.value })}
            />
          </label>
          <fieldset className="keys-box">
            <legend>Server image</legend>
            <label className="radio-row">
              <input
                type="radio"
                name="tpl-image"
                value="default"
                checked={draft.image.kind === "default"}
                onChange={() => setImage({ kind: "default" })}
              />{" "}
              This version's image
            </label>
            <label className="radio-row">
              <input
                type="radio"
                name="tpl-image"
                value="registry"
                checked={draft.image.kind === "registry"}
                onChange={() => setImage({ kind: "registry", ref: "" })}
              />{" "}
              Registry image reference
            </label>
            {draft.image.kind === "registry" ? (
              <input
                id="tpl-image-ref"
                type="text"
                value={draft.image.ref}
                onChange={(e) => setImage({ kind: "registry", ref: e.currentTarget.value })}
              />
            ) : null}
            <label className="radio-row">
              <input
                type="radio"
                name="tpl-image"
                value="file"
                checked={draft.image.kind === "file"}
                onChange={() => setImage({ kind: "file", path: "" })}
              />{" "}
              Local .tar or .tar.gz file
            </label>
            {draft.image.kind === "file" ? (
              <div className="ctl">
                <input id="tpl-image-path" type="text" readOnly value={draft.image.path} />
                <Button
                  id="tpl-image-browse"
                  onClick={() =>
                    void bridge.sump.chooseFile?.("image").then((file) => {
                      if (file) setImage({ kind: "file", path: file });
                    })
                  }
                >
                  Browse…
                </Button>
              </div>
            ) : null}
          </fieldset>
          <label className="ctl block">
            SSH port
            <input
              id="tpl-ssh-port"
              type="number"
              min={1}
              max={65535}
              value={draft.sshPort}
              onChange={(e) => change({ sshPort: Number(e.currentTarget.value) })}
            />
          </label>
          <label className="ctl block">
            Sump port
            <input
              id="tpl-sump-port"
              type="number"
              min={1}
              max={65535}
              value={draft.sumpPort}
              onChange={(e) => change({ sumpPort: Number(e.currentTarget.value) })}
            />
          </label>
          <fieldset className="keys-box">
            <legend>Data streams</legend>
            {draft.streams.length === 0 ? <p className="muted">None.</p> : null}
            <ul id="tpl-streams" className="tpl-list">
              {draft.streams.map((s, i) => (
                <li key={`${s.kind}-${streamText(s)}`}>
                  <span>{streamText(s)}</span>{" "}
                  <label>
                    <input
                      type="checkbox"
                      checked={s.private}
                      onChange={(e) => {
                        const on = e.currentTarget.checked;
                        change({
                          streams: draft.streams.map((x, j) =>
                            j === i ? { ...x, private: on } : x,
                          ),
                        });
                      }}
                    />{" "}
                    Private
                  </label>{" "}
                  <Button
                    title="Remove this data stream from the template"
                    onClick={() => change({ streams: draft.streams.filter((_, j) => j !== i) })}
                  >
                    Remove
                  </Button>
                </li>
              ))}
            </ul>
          </fieldset>
          <fieldset className="keys-box">
            <legend>Events</legend>
            {draft.events.length === 0 ? <p className="muted">None.</p> : null}
            <ul id="tpl-events" className="tpl-list">
              {draft.events.map((e, i) => (
                <li key={`${e.name}-${e.stream}`}>
                  <span>{`${e.name}, on ${e.stream}`}</span>{" "}
                  <Button
                    title="Remove this event from the template"
                    onClick={() => change({ events: draft.events.filter((_, j) => j !== i) })}
                  >
                    Remove
                  </Button>
                </li>
              ))}
            </ul>
          </fieldset>
          <div id="tpl-error" className="error" hidden={!error}>
            {error}
          </div>
          <div className="dlg-actions">
            {confirming ? (
              <>
                <span>{`Delete ${draft.name}?`}</span>
                <Button id="tpl-delete-cancel" onClick={() => setConfirming(false)}>
                  Keep It
                </Button>
                <Button id="tpl-delete-confirm" kind="danger" onClick={() => void remove()}>
                  Delete
                </Button>
              </>
            ) : (
              <>
                <Button
                  id="tpl-delete"
                  kind="danger"
                  disabled={busy}
                  onClick={() => setConfirming(true)}
                >
                  Delete…
                </Button>
                <Button id="tpl-save" kind="primary" disabled={busy} onClick={() => void save()}>
                  Save
                </Button>
              </>
            )}
          </div>
        </div>
      ) : (
        <div id="tpl-error" className="error" hidden={!error}>
          {error}
        </div>
      )}
    </Dialog>
  );
}
