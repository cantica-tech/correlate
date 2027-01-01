/**
 * What each dialog is for (REQ-000145-sJpO9KMY): the summary its question
 * mark shows, and the guide and section it opens. Keyed by the dialog's `id`.
 * A confirmation that serves several actions has one for each, `<id>:<action>`.
 * Every dialog has one, and every section is a heading of its guide
 * (`tests/topics.test.ts`).
 */

/** A dialog's help: its summary, and where its guide explains it. */
export interface HelpTopic {
  summary: string;
  /** The guide's file in `docs/`. */
  guide: string;
  /** The heading's address in it (`slug`, `build/build-help.js`). */
  section: string;
}

const t = (summary: string, guide: string, section: string): HelpTopic => ({
  summary,
  guide,
  section,
});

/** The actions the confirmation dialog explains apart from removing a Log Sump. */
export type ConfirmTopic = "project" | "upgrade" | "event" | "access-key" | "sub-sump" | "file";

/** Every dialog's help, by the dialog's `id`. */
export const TOPICS: Readonly<Record<string, HelpTopic>> = {
  "dlg-set": t(
    "Changes what this Sump collects on a host. Tick the containers and services to collect; what you untick stops, and its records stay.",
    "streams.md",
    "change-what-is-collected",
  ),
  "dlg-add-source": t(
    "Adds a host for this Sump to collect from, in three steps: where its containers are, connecting to it, then what to collect there. Cancel leaves nothing behind.",
    "streams.md",
    "add-a-data-source",
  ),
  "dlg-remove-daemon": t(
    "Stops collecting from a host and forgets how to reach it. The records already collected stay. To stop for a while only, pause it instead.",
    "streams.md",
    "pause-resume-or-remove",
  ),
  "dlg-promote": t(
    "Installs a second Sump on a host, under this one, so that the host goes on being collected while the two are disconnected. It lists what is installed before anything happens.",
    "streams.md",
    "add-a-sub-sump-to-a-host",
  ),
  "dlg-gateway-setup": t(
    "Adds a Log Sump to the project in three steps: where it is, connecting to that machine, then what to collect there. It collects containers' logs and telemetry, even while correlate is closed.",
    "projects.md",
    "add-a-log-sump",
  ),
  "dlg-edit-sump": t(
    "The Log Sump's name, the SSH key you reach it with, and what you do to it rarely: upgrade it, keep it on its host, save it as a template.",
    "projects.md",
    "sump-settings",
  ),
  "dlg-reconnect-sump": t(
    "Connects this computer to a Log Sump that came with an imported project, or that the other correlate app set up. Give its address and an SSH key it accepts.",
    "projects.md",
    "import-and-export",
  ),
  "dlg-access-key": t(
    "A private Log Sump's access key, shown this once. Give it with the Sump's address to the people who may join it.",
    "projects.md",
    "private-log-sumps",
  ),
  "dlg-uninstall-sump": t(
    "Uninstalls a Log Sump from its host: its containers, its image and the records it holds.",
    "projects.md",
    "remove-a-log-sump",
  ),
  "dlg-use-sump": t(
    "Another Log Sump now answers at this one's address. Use it if the Sump was reinstalled; cancel if you did not expect it.",
    "projects.md",
    "log-sumps",
  ),
  "dlg-save-template": t(
    "Keeps this Log Sump's ports, data sources and events as a template, to set up the next one the same way. No host, user or key is kept.",
    "projects.md",
    "sump-templates",
  ),
  "dlg-templates": t(
    "Lists the templates a new Log Sump can start from, to rename, change or delete.",
    "projects.md",
    "sump-templates",
  ),
  "dlg-setup-wizard": t(
    "Sets a project up step by step: its Log Sump, what it collects and its events. Install Now makes the project and its Sump at once; otherwise nothing is made until Set Up.",
    "projects.md",
    "setup-wizard-and-setup-scripts",
  ),
  "dlg-setup-stop": t(
    "Stops the setup where it is. What is already created stays.",
    "projects.md",
    "setup-wizard-and-setup-scripts",
  ),
  "dlg-confirm-delete": t(
    "Lists, in order, what this action does before it does any of it. Cancel changes nothing.",
    "projects.md",
    "remove-a-log-sump",
  ),
  "dlg-confirm-delete:project": t(
    "Lists, in order, what happens to the project, its Log Sumps and its metric files. Nothing is done until you confirm.",
    "projects.md",
    "projects",
  ),
  "dlg-confirm-delete:upgrade": t(
    "Brings the Sump to this app's version. Its records are kept, and it stops for a moment. The new version comes from the registry or from an image file.",
    "projects.md",
    "updates-and-sump-upgrades",
  ),
  "dlg-confirm-delete:event": t(
    "Deletes the event from its Sump, for everyone who uses it. What it already fired and saved stays.",
    "events.md",
    "change-stop-or-delete-an-event",
  ),
  "dlg-confirm-delete:access-key": t(
    "Replaces a private Sump's access key. People who join it from now on need the new one.",
    "projects.md",
    "private-log-sumps",
  ),
  "dlg-confirm-delete:sub-sump": t(
    "Lists what happens to the sub-Sump, and who collects its host from then on. Nothing is done until you confirm.",
    "streams.md",
    "add-a-sub-sump-to-a-host",
  ),
  "dlg-confirm-delete:file": t(
    "Takes a file that is no longer on disk out of the project. Nothing else changes.",
    "projects.md",
    "metrics",
  ),
  "dlg-delete-steps": t(
    "The deletion stopped part-way: the steps that were done, the one that failed and why. What is not done is unchanged, and you can try again.",
    "projects.md",
    "if-something-goes-wrong",
  ),
  "dlg-export-project": t(
    "Writes the project to a file: encrypted, with access to its Log Sumps and a key shown once, or a .zip archive without any key.",
    "projects.md",
    "export-a-project-with-its-keys",
  ),
  "dlg-import-key": t(
    "An encrypted project opens only with the key that was shown when it was exported. Nothing is imported until the whole file is checked.",
    "projects.md",
    "export-a-project-with-its-keys",
  ),
  "dlg-connect-imported": t(
    "Connects you to the imported project's Log Sumps with the SSH keys it came with, then adds its data sources and events you do not have yet.",
    "projects.md",
    "export-a-project-with-its-keys",
  ),
  "dlg-exported-keys": t(
    "The SSH keys that exported projects gave to this Log Sump's host. Revoke one to end the access given with that file.",
    "projects.md",
    "export-a-project-with-its-keys",
  ),
  "dlg-export-missing": t(
    "Files this project lists are no longer on disk. Export without them, or cancel and put them back first.",
    "projects.md",
    "import-and-export",
  ),
  "dlg-store-conflict": t(
    "The project was changed on disk while it had unsaved changes here. Choose which version to keep.",
    "projects.md",
    "a-project-changed-on-disk",
  ),
  "dlg-keep-both": t(
    "The folder already has a file with this name. Keep both to give the moved one a new name; nothing is ever overwritten.",
    "projects.md",
    "metrics",
  ),
  "dlg-move-to": t(
    "Moves metric files to a folder or to another project. Their settings follow them.",
    "projects.md",
    "metrics",
  ),
  "dlg-delete-entry": t(
    "Sends a metric file or folder to the system's trash, where you can take it back from.",
    "projects.md",
    "metrics",
  ),
  "dlg-event-form": t(
    "Has the Log Sump watch for something, such as high CPU or a word in the logs, or fire at a set time, and save what happened around it.",
    "events.md",
    "create-an-event",
  ),
  "dlg-event-list": t(
    "Every event of the Log Sump, with when each fired and what it saved. Change, turn off or delete them here.",
    "events.md",
    "change-stop-or-delete-an-event",
  ),
  "dlg-snapshot": t(
    "The values at one moment and the log entries around it, to read here or save as a file.",
    "charts.md",
    "snapshots",
  ),
  "dlg-export-metrics": t(
    "Saves a range of an opened metric file as a new file, with the containers you choose.",
    "charts.md",
    "opened-metric-files",
  ),
  "dlg-track-delay": t(
    "Shifts one container's data in time, to line up files recorded by computers whose clocks differ.",
    "charts.md",
    "opened-metric-files",
  ),
  "dlg-abandon-recording": t(
    "This action would drop a recording that is not saved yet. Cancel, then stop the recording, to keep it.",
    "projects.md",
    "recording",
  ),
  "dlg-recording-resume-choice": t(
    "correlate closed while it recorded. Go on from where the recording stopped, or from now; the Log Sump kept collecting in between.",
    "projects.md",
    "recording",
  ),
  "dlg-docker-question": t(
    "Whether correlate may use Docker on this computer, to run a Log Sump here. You can change the answer in Preferences.",
    "preferences.md",
    "settings",
  ),
  "dlg-preferences": t(
    "How correlate looks and behaves on this computer: its settings, colors and logs.",
    "preferences.md",
    "preferences",
  ),
  "dlg-vault": t(
    "The passphrase that protects the SSH keys correlate keeps on this computer. It is asked for when a key is needed, and cannot be recovered if you lose it.",
    "help.md",
    "the-key-vault",
  ),
  "dlg-update": t(
    "Says whether a newer release exists, and downloads it when you ask. Nothing is installed without you.",
    "projects.md",
    "updates-and-sump-upgrades",
  ),
};
