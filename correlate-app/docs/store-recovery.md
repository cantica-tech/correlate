# The project store: backup, recovery and rollback

This guide is for whoever has to fix a correlate-app install: where its data
lives, how to back it up, what each message about it means, and how to go
back to the previous release.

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
- **Settings**: `~/.correlate/settings.json`.
- **Projects from before the store**: `~/.correlate/default.correlator` and
  the `.correlator` files you opened, never changed.
- **The key vault (SSH keys)**: on macOS
  `~/Library/Application Support/correlate-app/vault`, on Windows
  `%APPDATA%\correlate-app\vault`, on Linux `~/.config/correlate-app/vault`.

`store.yaml` holds no secret. The keys stay in the vault, protected by the
system's keychain.

## Backup

1. Quit correlate-app. At quit it saves unsaved changes and releases the
   lock.
1. Copy the whole `~/.correlate` folder.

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

## Rollback to the previous release

The release before the project store kept projects in `.correlator`
files. The migration to the store only reads them, so they are exactly as
they were.

1. Quit correlate-app.
1. Install the previous release.
1. It opens `~/.correlate/default.correlator` and your recent `.correlator`
   files as before.

What you did after the migration is not in those files: new projects,
moved or renamed metric files, imported archives and tabs. The previous
release does not read `store.yaml`. Keep the `~/.correlate` folder: a
later upgrade picks the store up again where you left it.
