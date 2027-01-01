# Getting started

correlate shows your containers' telemetry and your services' logs on one
shared, clickable timeline. It runs as a desktop app, correlate-app, and as
an extension of VS Code. This guide is for both.

## Start

1. On the first start, answer whether correlate may use Docker on this
   computer. You can change the answer later in Preferences > Settings.
1. Create a project with the first button of the sidebar's toolbar.
1. Choose **Add Log Sump…** on the project's menu. A Log Sump collects the logs
   and telemetry of the containers on its host, which you reach over SSH.
1. Open the project with a double click. Its charts and logs follow live.

**File > Setup Wizard…** does all of this in one dialog, page by page.

## The guides

- [Projects, Sumps and metrics](projects.md): projects, Log Sumps, metric
  files, tabs, recording, the setup wizard, import and export, and updates.
- [Data sources](streams.md): the hosts a Log Sump collects from, and the
  containers it collects there.
- [Charts and the timeline](charts.md): reading the charts, moving through
  time, snapshots, captures and opened metric files.
- [Logs](logs.md): the log panels, their search, and the entries behind a
  spike.
- [Events](events.md): saving telemetry and logs by itself when something
  happens.
- [Preferences](preferences.md): every setting, the colors, and logs for a
  bug report.
- [The project store](store-recovery.md): where your data is, how to back it
  up, what each message about it means, and how to go back to an earlier
  release.

## Help on a form

Every form has a **?** beside its title. Point at it for what the form is for;
click it for the part of these guides about it. The guide opens where the
charts and logs show. Search all the guides from there, or read the others.

The form waits meanwhile, with what you typed in it. **Back to** and the
form's name returns to it. In VS Code the form stays open in its own window.

## The key vault

correlate keeps its SSH keys in a vault on this computer. Your system's
keychain protects it, and you are asked nothing. Where there is no keychain,
correlate asks for a passphrase of yours instead: once to create the vault,
then each time it starts and needs a key. A lost passphrase cannot be
recovered.

## Which version you have

The version is at the foot of the left column in Preferences. Click it, or
choose **Help > About correlate-app**, for the build, its commit and your
Sump's version. **Copy** there puts them on the clipboard for a bug report.

## In VS Code

- The version that runs is in the sidebar's title. After an update it
  stays the old one until you reload the window.
- **correlate: Help** and **correlate: About** are in the Command Palette and
  on the sidebar's **…** menu.
- **correlate: Open** opens the editor tab again after you close it, and
  **correlate: Restart** stops correlate and starts it again.
- Dialogs open in windows of their own.
- Of the Ctrl and ⌘ shortcuts these guides name, only Save Project's (Ctrl+S,
  ⌘S on macOS) works: VS Code has the others.
- VS Code updates the extension, so there is no Check for Updates….
