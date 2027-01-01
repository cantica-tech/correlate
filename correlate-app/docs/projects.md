# Projects, Sumps and metrics

This guide is for people who use correlate, the desktop app or the VS Code
extension. It explains how the sidebar organizes your work: projects, their
Log Sumps, their metric files, and the tabs that show them. Where the
extension differs, an "In VS Code" note says so.

## Projects

A project groups the Log Sumps you collect from and the metric files you
keep. Every project you have lives in the **project store**. The sidebar
shows a panel for each project you have loaded.

- **New Project** (the toolbar's first button, or File > New Project) asks
  for a name in place. Names are unique, ignoring case. `default` is reserved,
  and names a file system cannot hold are refused, with the reason.
- **Load Project…** (Ctrl+O, ⌘O on macOS) shows a project from the store
  that has no panel yet.
- **Rename** (F2 on a project's row) renames it in place.
- **Save Project** (Ctrl+S) saves the active tab's project. A project with
  unsaved changes shows •.
- **Close Project** (the project's menu) takes the panel away. The project
  stays in the store, and Load Project… brings it back.
- **Delete Project…** asks first, listing what will happen:
  1. A recording on one of its Sumps is abandoned. Cancel and stop the
     recording first to keep it.
  1. Each of its Sumps is uninstalled from its host, except a Sump kept on
     its host: that one only leaves the project, and keeps running.
  1. Its metric files are kept in Kept Files, in a folder named
     `<project> (deleted <date> <time>)`, with a `project.yaml` describing
     the project.

  If any step fails, the project stays, and a dialog lists which steps
  passed and which failed. Files outside the store that the project
  referenced are never touched; the confirmation says how many there are.

### A project changed on disk

When a project's file changes while you have unsaved changes to it, correlate
asks which to keep. **Keep mine** saves yours over it. **Take the disk's**
drops your unsaved changes. Cancel leaves both as they are.

## Log Sumps

A Log Sump collects your containers' logs and telemetry. Each Sump belongs to
exactly one project.

- **Add Log Sump…** (the menu of the project, or of its Log Sumps) installs a
  Sump on a host over SSH, or joins one that runs there. It goes in that
  project.
- The status bar's Sump switcher lists the active project's Sumps, then the
  Sumps in no project. Choosing a Sump in no project adds it to the active
  project, unsaved until Save.
- If the window's own Sump is in no project, the Sump pill's menu offers
  **Add to** followed by the shown project's name, and the Sump's entry in
  the switcher ends with "· add to" and that name. Either puts the Sump in
  that project, as its selected Sump.
- A Sump's row shows its state: ⚠ when it cannot be reached or needs
  reconnecting, ⏺ while it records.
- Its data sources and events appear under it. A data source the Sump no longer
  has is shown disabled, with the reason. Its menu has **Check Again**, and an
  item to take it out of the project. Nothing is ever deleted on its own.

### Add a Log Sump

Choose **Add Log Sump…** on the project's menu. It asks in three steps, and
installs nothing before the button that names the host.

1. **Where the Log Sump is**: on another machine, given as `user@host` with
   its SSH port, or on this computer, when Docker answers here. That user must
   be able to use Docker there. If the machine's shared Log Sump already runs,
   correlate offers to join it instead of installing a second one.
1. **Connect**: run the command shown once on the machine. It lets correlate
   in with its own SSH key. **Test Connection** then says whether the machine
   answers, lets you in and has Docker. To use a key of yours, open **Use
   Another SSH Key**. Then press **Install on** followed by the host's name.
   If a step fails, the form says which one, and nothing is left there.
1. **What to collect**: tick the containers to collect on that machine, and
   press **Collect Selected**. **Not Now** leaves it for later:
   **Choose Containers…**, on the data source's menu, shows the same list.

**More Options**, in the first step, has what you rarely change: a template, a
private Sump, **Keep on this host until I remove it**, and the Sump's image. A
template brings its own data sources, so the third step is left out.

### Private Log Sumps

A private Log Sump runs beside the host's shared one, on ports of its own.
Tick **A private Sump, behind an access key** under **More Options**: Test
Connection fills in the next free ports, which you may change.

People join it with **Add Log Sump…**, choosing **Join a private Sump with its
access key**, and giving its host, its port and its access key. They need an
SSH login of their own on that host. The key is shown once, to its owner,
who alone can replace it, in **Sump Settings…**: after that the old key lets
no one else in, and those who joined stay.

### Sump templates

**Save as Template…**, in **Sump Settings…**, keeps its ports, data sources and
events, to start the next Sump from in **Add Log Sump…** or the setup wizard.
No host, user or key is kept. **File > Sump Templates…** lists the templates,
to change or delete them.

### Sump settings

**Sump Settings…**, on a Sump's menu, has what you change rarely:

- its name, and another SSH key to reach it with. The new key must log in
  before it replaces the old one;
- **Upgrade…**, when the app is newer than the Sump;
- **Replace Access Key…**, for a private Sump you own;
- **Keep on Host**, described below;
- **Save as Template…**, described above.

Save a changed name or key first: the buttons wait until you do. A sub-Sump
has **Sub-Sump Settings…**, on its host's menu, with its name and its upgrade.

### Sumps kept on their host

A Sump can stay on its host until the person who installed it, its
deployer, removes it. Tick **Keep on this host until I remove it** in Add
Log Sump…, or later press **Keep on Host** in Sump Settings…. Only its
deployer sees that button; **Don't Keep on Host** turns it off again. For a
Sump installed before this existed, its owner can keep it and becomes its
deployer.

Delete Project… only takes a kept Sump out of the project. Its deployer
cannot stop using it: they take it out of the project, or uninstall it once no
one else uses it.

### Remove a Log Sump

**Remove Log Sump…**, last on a Sump's menu, asks what should become of it. It
offers only what can be done now, with the choice that destroys least already
selected, and lists what each one does before you confirm:

- **Hide it in this app only**: for a Sump the other correlate app set up.
- **Take it out of the project and leave it running**: when only you use it,
  or when it is kept on its host. The status bar's Sump switcher still lists
  it, so you can add it to a project again.
- **Stop using it**: when others use it too. Your data sources on it are
  removed, and it keeps running for them.
- **Uninstall it from its host**: its containers, its image and everything it
  collected are removed. It is offered once no one else uses the Sump, and for
  a kept one only to its deployer.

With one choice left, the dialog only asks you to confirm it. A Sump that does
not answer can only be taken out: nothing is uninstalled on its host.

A Sump in no project has **Uninstall Log Sump…** instead, on the menu of the
status bar's Sump pill.

## Updates and Sump upgrades

In VS Code, VS Code updates the extension: there is no **Update to** and no
Check for Updates…. Reload the window to run the new version. Sumps are
upgraded as below.

The app checks for a newer published release when it starts, then once a
day. **Help > Check for Updates…** checks whenever you like. A draft
release is never offered.

- When a newer release exists, the status bar shows **Update to** and its
  version. Click it to open Check for Updates…, which shows the release's
  notes.
- **Download and Open** downloads the installer for this computer and checks
  it against the release's size and SHA-256 digest. The app then opens it:
  the DMG on macOS, the installer on Windows. On Linux it shows the new
  AppImage in its folder. Finish the install yourself and start the new
  version. Nothing is downloaded until you click.
- After the update, each Sump you installed shows "needs upgrading". Its
  **Upgrade…**, on its menu and in Sump Settings…, takes it to the app's
  version over SSH and keeps its records.
- A Sump newer than the app is never taken back: its Upgrade… says to
  update the app first.
- When the host cannot reach the registry, choose **From a local .tar or
  .tar.gz image file** in Upgrade…'s confirmation, then **Browse…**. Each
  release has the Sump's image file for each architecture
  (`correlate-sump-<version>-linux-amd64.tar` or `-arm64.tar`), and
  `docker save` output works too. The file is copied to the host over SSH
  and loaded there. The upgrade goes on only if it holds exactly the app's
  image; otherwise nothing on the Sump changes.

While a Sump is being upgraded, few or no records are lost, and everyone
using it sees it paused:

- Its logs are collected again from the last line stored before it stopped,
  up to an hour back. Container metrics have a gap of a few seconds while it
  restarts.
- Every user's views on it show **Paused**, with who upgrades it and to which
  version. They go on by themselves when it answers again.
- A recording on it pauses and then goes on as one segment, so the lines
  caught up after the restart are in it.
- A Sump older than 0.1.10 cannot announce its upgrade, so the other users'
  apps only see it stop answering for a moment.

## Metrics

A project's **Metrics** node shows its metric files (`.recording`, `.track`,
and cttc's files), in folders that are real folders on disk.

- **New Folder…**, **Rename**, **Move to…**, drag and drop, **Duplicate** and
  **Delete…** work as in a file explorer.
- A move onto a name already taken asks: Keep both (the moved one becomes
  `<name> (2)`) or Cancel. Nothing is ever overwritten.
- **Delete…** sends to the system trash. Where a system has no trash for that
  file, nothing is deleted and the status bar says why.
- A file's settings (each track's delay and visibility) follow it when it is
  renamed or moved, even to another project. Duplicate copies them.

### Kept Files

Files brought in from outside the store (File > Import Metrics File…, a
file dropped on the window, a file opened from your system) are **copied**
into **Kept Files**. The original is never changed. **Move to
Project…** gives one of them to a project.

Captures and recordings are saved straight into the project of the Sump
they came from.

## Tabs

Projects and metric files open in tabs above the view.

- **Enter** or a **double click** on a project, Sump or stream opens the
  project's tab on that Sump and stream. On a metric file, it opens the
  file's tab. An item already open has its tab shown instead.
- A single click only selects a row. If the row's item has a tab, the click
  shows that tab.
- Tabs keep the order you opened them in. ← and → move between them, Home and
  End go to the ends, Delete closes one. **Ctrl+Tab** and **Ctrl+Shift+Tab**
  move to the next and previous tab from anywhere, Ctrl on macOS too, since
  ⌘Tab belongs to the system.
- **Ctrl+W** (⌘W) closes the active tab. It closes the window only when no
  tab is left.
- A tab in the background keeps its time window, cursor and log searches,
  but does not poll its Sump.
- Your tabs and the active one come back the next time you start the app.

In VS Code these tabs are inside correlate's editor tab. Ctrl+Tab and Ctrl+W
are VS Code's own there and act on its editors.

### Recording

The app records one thing at a time. The recording items (File > Start,
Pause and Stop Recording, and the chart's ⏺ ⏸ ⏹) act on the active tab:

- In a metric file's tab, or with no tab, they are disabled: recording needs
  a live view of a Sump.
- While a recording runs in one project, the other projects' tabs cannot
  pause or stop it; their items say where it runs. Click the status bar's
  recording text to go to its tab.
- Switching tabs, Sumps or data sources never stops a recording. Closing its
  tab doesn't either. Removing or editing the recording's own data source
  asks first, since it drops what is not saved. Cancel and stop the recording
  to keep it.
- If correlate closes while it records, it asks at the next start how to go
  on. **Resume from the interruption point** continues the same part, with
  what the Sump collected meanwhile. **Resume from now** starts a new part and
  leaves a gap.

## Setup wizard and setup scripts

**File > Setup Wizard…** sets a new project up in one dialog, page by page:

1. **Project**: its name, checked as New Project checks it.
1. **Log Sump**: one on another machine, installed over SSH, one on this
   computer (offered only when Docker may be used here and answers; the page
   says why otherwise), or one to join. A Sump template can fill the ports,
   the image, the data sources and the events. **Install Now** makes the
   project and the Sump at once. **Install Later** leaves it all to Set Up.
1. **Data sources**: after Install Now, tick the containers to collect on the
   Sump's own host, and add other hosts with **Add Data Source…**, in the same
   steps as in the tree. After Install Later there is no Sump to list them
   yet: type the containers' names, separated by commas.
1. **Events**: those a template or a script brings. Add more with New
   Event… once the project is set up.
1. **Summary**: every step that will run, in order.

**Set Up** runs the steps not done yet, one at a time and shows each as
waiting, running, done or failed. If a step fails, the setup stops there. The
steps already done stay done, and nothing is undone. The wizard opens the
failed step's page: correct it, go to the summary and press **Resume**. The
setup goes on from that step and does not run the earlier steps again. Closing
the wizard while a step runs asks first, then stops after that step.

**Save as Setup Script…** (on the summary) writes the answers to a YAML file
you can read, edit and keep. **File > Run Setup Script…** opens the wizard
filled from a script. It opens on the first page that needs a value, or on
the summary when none does. Nothing runs until you press Set Up.

```yaml
correlate-setup: 1
project: Payments
sump:
  where: remote # remote, local or join
  target: ops@payments-host
  sshPort: 22
  keyFile: ~/.ssh/payments_ed25519 # leave out to use the app's own key
  sumpPort: 8765
  image:
    kind: default
selfFollowed:
  containers: [api]
  services: []
streams:
  - kind: ssh
    target: ops@db-host
    port: 22
    followed:
      containers: [postgres]
      services: []
events: []
```

A setup script never holds a secret. A script with a key, passphrase,
password, token, API key or access key in it is refused. When the setup
runs, the wizard asks for what it needs: a log-sump's API key, or a private
Sump's access key to join it. A script is checked whole before the wizard
opens, and every problem is named. A script you leave the project's name or
the host out of asks for them. If its key file is not on this computer, the
wizard asks for it again.

## Import and export

- **Export Project…** (Ctrl+Shift+S) asks how to write the active project:
  as an encrypted file with access to its Log Sumps, described below, or as
  an **Archive without keys (.zip)**. The `.zip` holds
  its `project.yaml` and its metric files, in their folders. It holds no key,
  token or password. Files outside the store that the project referenced are
  copied in. If some are missing, you are asked whether to export without
  them. Unsaved changes are included, and the status bar says so.
- **Import Project…** takes either. It checks the whole archive before
  writing anything. It
  refuses an archive with paths leaving it, links, encrypted entries or names
  that differ only by case, with more than 20,000 entries, that unpacks to
  more than 4 GiB in all or more than 2 GiB for one entry, or to more than
  200 times its packed size.

  Archives over 4 GiB (zip64) are not read. If the project's name is taken,
  the new panel opens with its name ready to edit, `<name> (2)`, and Escape
  imports nothing.
- An imported project's Sumps show **needs reconnecting**. **Reconnect…** on
  such a Sump lets this computer in over SSH, as installing does: give the
  SSH user@host and port (filled in from the archive) and the key that opens
  the host. Your key is added to the Sump's users and the owner stays. A
  Sump this computer already knows is linked at once; one that was local on
  the other computer is linked to this computer's local Sump. Until then,
  Remove Log Sump… only takes such a Sump out of the project.
- A Sump set up in the other correlate app (the desktop app or the VS Code
  extension, which share the projects) shows ⚠; point at the mark to read
  why. **Reconnect…** connects this app to it, and asks for its address when
  the projects do not have it. **Remove Log Sump…** can hide it in this app
  only; **Show Removed Log Sumps**, in the menu of Log Sumps, brings it back.
  Both work while the other app is open. Once the projects are writable,
  Remove Log Sump… can also take it out of the project in both apps.

### Export a project with its keys

**Encrypted file, with access to its Log Sumps** writes
`<project>.correlate-project`. It holds the project's Log Sumps, their data
sources with what each collects, their events, and a new SSH key for each
Sump's host. Tick **Include its metric files** to add those too.

- correlate makes each SSH key for this export and adds it to the host. Your
  own keys are never in the file. If a host does not answer, correlate names
  it and asks whether to go on without its key.
- Once the file is written, its key is shown with **Copy**. It is shown once
  and kept nowhere: if you lose it, export again.
- Send the file and its key separately. Whoever has both can log in to those
  hosts as the SSH user you connect with, who can use Docker there.

To import it, choose the file in **Import Project…**, in the desktop app or in
VS Code, and paste its key. correlate then offers to connect you to its Log
Sumps. **Connect** adds you to each Sump's users, and adds the project's data
sources and events that you do not have there yet. **Not Now** leaves it for
later: **Reconnect…**, on the Sump's menu, asks again.

Some things are not in the file:

- a private Sump's access key: give it separately, it is asked for when
  connecting;
- a log-sump server's API key: it is asked for when connecting, or later in
  **Add Data Source…**;
- a way to reach a Sump installed on the computer that exported the project.
  Like in a `.zip`, it is linked to the other computer's own local Sump.

**Exported Keys…**, in **Sump Settings…**, lists the keys that exports made on
the Sump's host. **Revoke** takes one off the host: the file no longer
connects, and whoever imported it loses the connection, unless they have a
key of their own on that host. An exported key does not expire by itself.

## If something goes wrong

See [store-recovery.md](store-recovery.md) for where the store lives, how to
back it up and recover it, and what each message means.
