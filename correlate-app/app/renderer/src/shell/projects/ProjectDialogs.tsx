/**
 * The projects' dialogs, drawn from what they are told and answering with
 * callbacks only (br-STYLE-000001-sJpO9KMY): ProjectsArea's delete
 * confirmation, its failed steps, Export Project…'s missing files and the
 * store's conflict; the explorer's Keep both, Move to and file delete; and
 * Uninstall. Each is cttc's dialog (`Dialog`), its words in cttc's
 * `dlg-intro` and steps, so the parity check draws each alone under cttc's
 * stylesheet and ours (`tests/parity/`).
 */
import { Button, Dialog } from "../../components/index.js";
import { floating } from "../../floating/floating.js";
import type { ConfirmTopic } from "../../help/topics.js";
import type { IconName } from "../../icons/Icon.js";
import type { ChildChoice, StoreAnswer } from "../bridge.js";

/** A delete's confirmation: its steps, its button, and the sub-Sumps it may take along. */
export interface DeleteAsked {
  /** What its question mark explains; removing a Log Sump when left out. */
  help?: ConfirmTopic;
  /** The icon of what it is about; a Log Sump's when left out. */
  icon?: IconName;
  title: string;
  steps: string[];
  button: string;
  /** Sub-Sumps of a parent being deleted (FR-000340-sJpO9KMY). */
  children?: { id: string; label: string; parent: string }[];
  /** The confirming button's look: red for what removes, blue otherwise (Update…). */
  kind?: "danger" | "primary";
  /**
   * Upgrade…'s image choice (REQ-000130-sJpO9KMY): this app's image pulled
   * from its registry, or a local `.tar`/`.tar.gz` image file.
   */
  image?: boolean;
}

/**
 * Delete Project…'s and Remove…'s confirmation: the ways to do it, the least
 * destructive chosen (FR-000444-sJpO9KMY), the chosen one's steps, then each
 * sub-Sump's choice; Upgrade…'s, then where the image comes from.
 */
function ConfirmDeleteDialogShown({
  asked,
  choices,
  onChoose,
  onCancel,
  onConfirm,
  imageFile = null,
  onImageFile,
  onBrowseImage,
  ways = [],
  way = 0,
  onWay,
}: {
  /** The ways it can be done, when there are several (FR-000444-sJpO9KMY). */
  ways?: string[];
  /** Which of them is chosen. */
  way?: number;
  onWay?: (way: number) => void;
  asked: DeleteAsked | null;
  choices: Record<string, ChildChoice>;
  onChoose: (child: string, choice: ChildChoice) => void;
  onCancel: () => void;
  onConfirm: () => void;
  /** Upgrade…'s image file: null for the registry's, "" while none is chosen yet. */
  imageFile?: string | null;
  /** The image choice changed: null for the registry's, a path (or "") for a file. */
  onImageFile?: (file: string | null) => void;
  /** Browse… for an image file. */
  onBrowseImage?: () => void;
}) {
  const fileMissing = asked?.image === true && imageFile === "";
  return (
    <Dialog
      id="dlg-confirm-delete"
      topic={asked?.help ? `dlg-confirm-delete:${asked.help}` : undefined}
      open={asked !== null}
      onClose={onCancel}
      icon={asked?.icon ?? "sump"}
      title={asked?.title ?? ""}
      actions={
        <>
          <Button autoFocus onClick={onCancel}>
            Cancel
          </Button>
          <Button kind={asked?.kind ?? "danger"} disabled={fileMissing} onClick={onConfirm}>
            {asked?.button}
          </Button>
        </>
      }
    >
      {ways.length > 1 ? (
        <fieldset className="pn-child-choice pn-ways">
          <legend>What to do with it</legend>
          {ways.map((label, i) => (
            <label key={label} className="ctl">
              <input
                type="radio"
                name="remove-way"
                checked={way === i}
                onChange={() => onWay?.(i)}
              />
              {label}
            </label>
          ))}
        </fieldset>
      ) : null}
      <ol className="dlg-intro pn-steps">
        {(asked?.steps ?? []).map((step) => (
          <li key={step}>{step}</li>
        ))}
      </ol>
      {(asked?.children ?? []).map((c) => (
        <fieldset key={c.id} className="pn-child-choice">
          <legend>
            {c.label}, under {c.parent}
          </legend>
          <label className="ctl">
            <input
              type="radio"
              name={`child-${c.id}`}
              value="uninstall"
              checked={(choices[c.id] ?? "uninstall") === "uninstall"}
              onChange={() => onChoose(c.id, "uninstall")}
            />
            Uninstall it too
          </label>
          <label className="ctl">
            <input
              type="radio"
              name={`child-${c.id}`}
              value="detach"
              checked={choices[c.id] === "detach"}
              onChange={() => onChoose(c.id, "detach")}
            />
            Keep it running on its own
          </label>
        </fieldset>
      ))}
      {asked?.image ? (
        <fieldset className="pn-image-choice">
          <legend>Image</legend>
          <label className="ctl">
            <input
              type="radio"
              name="upgrade-image"
              value="registry"
              checked={imageFile === null}
              onChange={() => onImageFile?.(null)}
            />
            Pull this app's image from its registry
          </label>
          <label className="ctl">
            <input
              type="radio"
              name="upgrade-image"
              value="file"
              checked={imageFile !== null}
              onChange={() => onImageFile?.(imageFile ?? "")}
            />
            From a local .tar or .tar.gz image file (docker save, or the release's)
          </label>
          {imageFile !== null ? (
            <div className="ctl">
              <input
                id="upgrade-image-path"
                type="text"
                readOnly
                aria-label="Image file"
                value={imageFile}
              />
              <Button id="upgrade-image-browse" onClick={() => onBrowseImage?.()}>
                Browse…
              </Button>
            </div>
          ) : null}
        </fieldset>
      ) : null}
    </Dialog>
  );
}

/** Export Project…'s files that are gone, before going on without them. */
function ExportMissingDialogShown({
  missing,
  onCancel,
  onExport,
}: {
  missing: { name: string; missing: string[] } | null;
  onCancel: () => void;
  onExport: () => void;
}) {
  return (
    <Dialog
      id="dlg-export-missing"
      open={missing !== null}
      onClose={onCancel}
      icon="project"
      title={`${missing?.missing.length ?? 0} file(s) of ${missing?.name ?? "the project"} are missing`}
      actions={
        <>
          <Button autoFocus onClick={onCancel}>
            Cancel
          </Button>
          <Button kind="primary" onClick={onExport}>
            Export without them
          </Button>
        </>
      }
    >
      <p className="dlg-intro">
        These files are gone; the archive lists them as missing, so an import says so.
      </p>
      <ul className="dlg-intro pn-steps">
        {(missing?.missing ?? []).map((file) => (
          <li key={file}>{file}</li>
        ))}
      </ul>
    </Dialog>
  );
}

/** A deletion's steps that did not all succeed, and what stays. */
export interface FailedSteps {
  name: string;
  /** The icon of what was being deleted. */
  icon: IconName;
  steps: NonNullable<StoreAnswer["steps"]>;
  /** What is said under the steps: what stays. */
  note: string;
}

/** A delete that did not complete: each step, done or not, and what stays. */
function DeleteStepsDialogShown({
  failed,
  onClose,
}: {
  failed: FailedSteps | null;
  onClose: () => void;
}) {
  return (
    <Dialog
      id="dlg-delete-steps"
      open={failed !== null}
      onClose={onClose}
      icon={failed?.icon ?? "project"}
      title={`${failed?.name ?? "The project"} was not deleted`}
      actions={
        <Button autoFocus kind="primary" onClick={onClose}>
          OK
        </Button>
      }
    >
      <ol className="dlg-intro pn-steps">
        {(failed?.steps ?? []).map((step) => (
          <li key={step.what} data-ok={String(step.ok)}>
            {step.ok ? "✓" : "✗"} {step.what}
            {step.message ? `: ${step.message}` : ""}
          </li>
        ))}
      </ol>
      <p className="dlg-intro">{failed?.note}</p>
    </Dialog>
  );
}

/** A project changed on disk while it has unsaved changes here: whose to keep. */
function StoreConflictDialogShown({
  name,
  onCancel,
  onDisk,
  onMine,
}: {
  /** The project's name; null: closed. */
  name: string | null;
  onCancel: () => void;
  onDisk: () => void;
  onMine: () => void;
}) {
  return (
    <Dialog
      id="dlg-store-conflict"
      open={name !== null}
      onClose={onCancel}
      icon="project"
      title={`${name ?? "A project"} changed on disk`}
      actions={
        <>
          <Button autoFocus onClick={onCancel}>
            Cancel
          </Button>
          <Button kind="danger" onClick={onDisk}>
            Take the disk's
          </Button>
          <Button kind="primary" onClick={onMine}>
            Keep mine
          </Button>
        </>
      }
    >
      <p className="dlg-intro">
        {name} changed on disk while it has unsaved changes here. Keep mine saves your changes over
        the disk's; Take the disk's drops your unsaved changes. Cancel leaves both as they are.
      </p>
    </Dialog>
  );
}

/** A move onto names already there: Keep both adds a number, nothing is replaced. */
function KeepBothDialogShown({
  names,
  icon,
  onCancel,
  onKeepBoth,
}: {
  /** The icon of what is moved. */
  icon: IconName;
  /** The names already there; null: closed. */
  names: string[] | null;
  onCancel: () => void;
  onKeepBoth: () => void;
}) {
  return (
    <Dialog
      id="dlg-keep-both"
      open={names !== null}
      onClose={onCancel}
      icon={icon}
      title={
        names
          ? `${names.length === 1 ? names[0] : `${names.length} names`} already ${names.length === 1 ? "is" : "are"} there`
          : ""
      }
      actions={
        <>
          <Button autoFocus onClick={onCancel}>
            Cancel
          </Button>
          <Button kind="primary" onClick={onKeepBoth}>
            Keep both
          </Button>
        </>
      }
    >
      <p className="dlg-intro">
        Keep both moves it in with a number added, such as “run (2)”. Nothing is replaced.
      </p>
    </Dialog>
  );
}

/** Move to…'s question: where, from a list. */
function MoveToDialogShown({
  choosing,
  choice,
  onChoice,
  onCancel,
  onMove,
}: {
  choosing: {
    title: string /** What is moved. */;
    icon: IconName;
    choices: { row: string; label: string }[];
  } | null;
  /** The row chosen; "" for none. */
  choice: string;
  onChoice: (row: string) => void;
  onCancel: () => void;
  onMove: () => void;
}) {
  return (
    <Dialog
      id="dlg-move-to"
      open={choosing !== null}
      onClose={onCancel}
      icon={choosing?.icon ?? "load-data"}
      title={choosing?.title ?? ""}
      actions={
        <>
          <Button onClick={onCancel}>Cancel</Button>
          <Button kind="primary" disabled={!choice} onClick={onMove}>
            Move
          </Button>
        </>
      }
    >
      <select
        className="pn-choices"
        aria-label={choosing?.title ?? "Where to"}
        size={Math.min(8, Math.max(3, choosing?.choices.length ?? 3))}
        value={choice}
        // biome-ignore lint/a11y/noAutofocus: the dialog's one choice gets the focus, as a list box.
        autoFocus
        onChange={(event) => onChoice(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || !choice || !choosing) return;
          event.preventDefault();
          onMove();
        }}
      >
        {(choosing?.choices ?? []).map((c) => (
          <option key={c.row} value={c.row}>
            {c.label}
          </option>
        ))}
      </select>
    </Dialog>
  );
}

/** A file or folder's delete: its view closes if open, and it goes to the system trash. */
function DeleteEntryDialogShown({
  deleting,
  onCancel,
  onDelete,
}: {
  deleting: {
    name: string /** What it is: a folder or a kind of file. */;
    icon: IconName;
    open: boolean;
  } | null;
  onCancel: () => void;
  onDelete: () => void;
}) {
  return (
    <Dialog
      id="dlg-delete-entry"
      open={deleting !== null}
      onClose={onCancel}
      icon={deleting?.icon ?? "load-data"}
      title={deleting ? `Delete ${deleting.name}?` : ""}
      actions={
        <>
          <Button autoFocus onClick={onCancel}>
            Cancel
          </Button>
          <Button kind="danger" onClick={onDelete}>
            {`Delete ${deleting?.name ?? ""}`}
          </Button>
        </>
      }
    >
      <ol className="dlg-intro pn-steps">
        {deleting?.open ? <li>{`Its view closes: ${deleting.name} is open.`}</li> : null}
        <li>{`${deleting?.name ?? ""} goes to the system trash, where it can be restored.`}</li>
      </ol>
    </Dialog>
  );
}

/** Uninstall's confirmation, from the status bar's Sump menu: its three steps. */
function UninstallSumpDialogShown({
  name,
  onCancel,
  onUninstall,
}: {
  /** The Sump's name; null: closed. */
  name: string | null;
  onCancel: () => void;
  onUninstall: () => void;
}) {
  return (
    <Dialog
      id="dlg-uninstall-sump"
      open={name !== null}
      onClose={onCancel}
      icon="sump"
      title={name !== null ? `Uninstall ${name}?` : ""}
      actions={
        <>
          <Button autoFocus onClick={onCancel}>
            Cancel
          </Button>
          <Button kind="danger" onClick={onUninstall}>
            {`Uninstall ${name ?? ""}`}
          </Button>
        </>
      }
    >
      <ol className="dlg-intro pn-steps">
        <li>{`A recording on ${name ?? ""} is abandoned first: what it captured is not saved.`}</li>
        <li>{`${name ?? ""} is uninstalled from its host: its containers, image and data (users, keys, stored records) are removed.`}</li>
        <li>{`If a project holds ${name ?? ""}, it leaves the project.`}</li>
      </ol>
    </Dialog>
  );
}

/**
 * Review the Change…'s confirmation (br-PROJ-000008-sJpO9KMY): a Sump answering
 * as another one is taken as this node's Sump from now on.
 */
function UseSumpDialogShown({
  name,
  onCancel,
  onUse,
}: {
  /** The Sump's name; null: closed. */
  name: string | null;
  onCancel: () => void;
  onUse: () => void;
}) {
  return (
    <Dialog
      id="dlg-use-sump"
      open={name !== null}
      onClose={onCancel}
      icon="sump"
      title={name !== null ? `Use the Sump now answering as ${name}?` : ""}
      actions={
        <>
          <Button autoFocus onClick={onCancel}>
            Cancel
          </Button>
          <Button kind="primary" onClick={onUse}>
            Use This Sump
          </Button>
        </>
      }
    >
      <ol className="dlg-intro pn-steps">
        <li>{`The Sump answering at ${name ?? ""}'s address is not the one this app knew: it was reinstalled, or another Sump took the address.`}</li>
        <li>{`It is kept as ${name ?? ""} from now on, and its data sources and events are asked for again.`}</li>
        <li>Nothing in the project is deleted.</li>
      </ol>
    </Dialog>
  );
}

/** ConfirmDeleteDialog, in a window of its own in VS Code (REQ-000134-sJpO9KMY). */
export const ConfirmDeleteDialog = floating("ConfirmDeleteDialog", ConfirmDeleteDialogShown, {
  open: (p) => p.asked !== null,
  dismiss: (p) => p.onCancel(),
  size: { width: 620 },
});

/** ExportMissingDialog, in a window of its own in VS Code (REQ-000134-sJpO9KMY). */
export const ExportMissingDialog = floating("ExportMissingDialog", ExportMissingDialogShown, {
  open: (p) => p.missing !== null,
  dismiss: (p) => p.onCancel(),
});

/** DeleteStepsDialog, in a window of its own in VS Code (REQ-000134-sJpO9KMY). */
export const DeleteStepsDialog = floating("DeleteStepsDialog", DeleteStepsDialogShown, {
  open: (p) => p.failed !== null,
  dismiss: (p) => p.onClose(),
});

/** StoreConflictDialog, in a window of its own in VS Code (REQ-000134-sJpO9KMY). */
export const StoreConflictDialog = floating("StoreConflictDialog", StoreConflictDialogShown, {
  open: (p) => p.name !== null,
  dismiss: (p) => p.onCancel(),
});

/** KeepBothDialog, in a window of its own in VS Code (REQ-000134-sJpO9KMY). */
export const KeepBothDialog = floating("KeepBothDialog", KeepBothDialogShown, {
  open: (p) => p.names !== null,
  dismiss: (p) => p.onCancel(),
});

/** MoveToDialog, in a window of its own in VS Code (REQ-000134-sJpO9KMY). */
export const MoveToDialog = floating("MoveToDialog", MoveToDialogShown, {
  open: (p) => p.choosing !== null,
  dismiss: (p) => p.onCancel(),
});

/** DeleteEntryDialog, in a window of its own in VS Code (REQ-000134-sJpO9KMY). */
export const DeleteEntryDialog = floating("DeleteEntryDialog", DeleteEntryDialogShown, {
  open: (p) => p.deleting !== null,
  dismiss: (p) => p.onCancel(),
});

/** UninstallSumpDialog, in a window of its own in VS Code (REQ-000134-sJpO9KMY). */
export const UninstallSumpDialog = floating("UninstallSumpDialog", UninstallSumpDialogShown, {
  open: (p) => p.name !== null,
  dismiss: (p) => p.onCancel(),
});

/** UseSumpDialog, in a window of its own in VS Code (REQ-000134-sJpO9KMY). */
export const UseSumpDialog = floating("UseSumpDialog", UseSumpDialogShown, {
  open: (p) => p.name !== null,
  dismiss: (p) => p.onCancel(),
});
