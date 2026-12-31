# The project store: backup, recovery and rollback

This guide is for whoever has to fix a correlate install, the desktop app's
or the VS Code extension's: where its data lives, how to back it up, what
each message about it means, and how to go back to an earlier release.

## Where things are

- **The project store**: `~/.correlate/store.yaml` (Windows:
  `%USERPROFILE%\.correlate\store.yaml`).
- **Metric files**: `~/.correlate/metrics/<project>/`, in the project's
  folders.
- **Orphaned metrics**: `~/.correlate/metrics/.orphaned/`, deleted projects'
  folders included.
- **Moves and deletions in progress**: `~/.correlate/pending-ops.json`.
- **The store's lock**: `~/.correlate/store.lock`, naming the process that
  holds the store.
- **The Sump catalog**: `~/.correlate/catalog.db`.
- **Sumps removed from this app only**: `~/.correlate/hidden-sumps.yaml`, the
  VS Code extension's in `~/.correlate-vscode/`. Delete it to show them all.
- **Settings**: `~/.correlate/settings.json`.
- **Projects from before the store**: `~/.correlate/default.correlator` and
  the `.correlator` files you opened, never changed.
- **The key vault (SSH keys)**: on macOS
  `~/Library/Application Support/correlate-app/vault`, on Windows
  `%APPDATA%\correlate-app\vault`, on Linux `~/.config/correlate-app/vault`.

`store.yaml` holds no secret. The keys stay in the vault, protected by the
system's keychain.

### In VS Code

The extension uses the same project store, metric files and lock, in
`~/.correlate`. Everything else is its own, in `~/.correlate-vscode`
(Windows: `%USERPROFILE%\.correlate-vscode`):

- **What it has open**: `session.yaml`.
- **The Sump catalog**: `catalog.db`.
- **Settings**: `settings.json`.
- **The key vault**: `user-data/vault`. The key that protects it is in
  VS Code's secret storage; on Linux, a passphrase protects it instead.
- **Its logs**: `logs/`, unless you chose another folder in Preferences.

## Backup

1. Quit correlate-app, and close the VS Code window that has correlate open.
   At quit each saves unsaved changes and releases the lock.
1. Copy the whole `~/.correlate` folder, and `~/.correlate-vscode` if you use
   the extension.

To restore, quit the app and put the folder back. The vault is separate:
back it up with the rest of your user data, never alone, since it is
encrypted with a key held by the system.

## How the store protects itself

- **Writes are atomic.** The store is written to a temporary file, flushed,
  then renamed over `store.yaml`. A failed write leaves the previous file
  as it was.
- **One app at a time.** A second correlate-app opens the store read-only.
  A lock left by a process that is gone is taken over at the next start.
- **Moves and deletions are recorded first.** They go in `pending-ops.json`
  before they start. At the next start, one that reached the disk is
  finished and one that did not is undone, and the status bar says which.
- **A damaged store is set aside, never overwritten.** It is renamed
  `store.yaml.damaged-<time>` and an empty store starts. Your metric files
  stay on disk; Load Project… and the `project.yaml` files of deleted
  projects help rebuild.
- **A store from a newer release is left alone.** The app shows no project
  rather than risk changing it.

## Messages and what to do

Each message appears in the status bar and stays in its history.

- `Another correlate app has the projects: they are read-only here until it closes.`

  Another copy of the app, or the VS Code extension, which shares the
  projects, holds the store's lock. Use the other one, or quit it; changes
  here are refused until then. The projects are read again as it changes
  them, and taken over once it lets go, which the status bar says.

- `The project store is open read-only: another correlate-app uses it.`

  A change was refused for the same reason. As above.

- `it is left as it is, and no project is shown.`

  The store was written by a newer release. Install that release again, or
  restore a backup made by this one.

- `and an empty store started.`

  `store.yaml` could not be read; it was renamed `store.yaml.damaged-<time>`.
  Restore a backup, or fix the damaged file and put it back while the app is
  closed.

- `The project store could not be saved:`

  The disk refused the write (full, read-only, permissions). The previous
  `store.yaml` is unchanged and your changes are kept in the app. Free space
  or fix permissions, then Save again.

- `The project store changed on disk and cannot be read`

  Another program wrote a broken `store.yaml` while the app ran. Quit the app
  and restore a backup; the app does not overwrite the file.

- `changed on disk while it has unsaved changes here`

  Another program changed a project you are editing. Choose in the dialog:
  Keep mine saves over the disk's; Take the disk's drops your unsaved changes.

- `was interrupted; it was`

  A rename, move or deletion was cut off by a stop. The message says whether
  it was finished or undone. Nothing; check the tree. A finished deletion
  names its orphan folder.

- `to the trash was interrupted; it is in the trash.`

  A delete reached the trash before the stop. Restore it from the trash if it
  was a mistake.

- `this system could not move it to the trash`

  The system has no trash for that file (some Linux desktops, network drives).
  Nothing was deleted. Delete it with your file manager if you mean to.

- `is gone: its tab was not restored.`

  A file open in a tab was moved or deleted while the app was closed. Open it
  again from its new place.

- `The archive was not imported:`

  An archive failed a check; the rest of the message names which. Nothing was
  written. Ask for a new archive, or fix what the message names.

- `was not deleted:`

  A step of Delete Project… or Delete Log Sump… failed; the project and its
  Sumps stay as the dialog lists. Fix the cause (often a Sump host that cannot
  be reached), then delete again.

## Rollback to an earlier release

1. Quit correlate-app, and copy the whole `~/.correlate` folder.
1. Install the earlier release. In VS Code, choose **Install Specific
   Version…** on the extension's menu in the Extensions view, then reload the
   window.

What it shows depends on that release:

- **0.1.3 or later** reads the same project store: your projects, metric
  files and tabs are there. If a later release ever changes the store's
  version, the earlier one leaves the store alone and shows no project, as
  under "Messages and what to do".
- **0.1.2 or earlier** does not read the store. It opens
  `~/.correlate/default.correlator` and your recent `.correlator` files,
  which the store's migration only read. What you did since is not in them:
  new projects, moved or renamed metric files, imported archives and tabs.
  Keep `~/.correlate`: a later release picks the store up again where you
  left it.

A Sump newer than the app is never taken back: see
[Updates and Sump upgrades](projects.md#updates-and-sump-upgrades).
