# Review: the project trees' context menus

Reviewed on 2026-12-24 against the code
(`correlate-app/app/renderer/src/shell/projects/ProjectsArea.tsx`,
`Explorer.tsx`) and the design's menu rules (`correlate-sidebar.md` §3:
every item names its target; destructive items are red, last in their
group, and always confirm; disabled items stay visible with the reason in
their tooltip).

## 1. The menus as they are

**Project:** Save · Rename (F2) · Delete Project… (red) | New Log Sump… |
Import Metrics File… | Close Panel.

**Log Sumps group:** New Log Sump… · Join Log Sump….

**Sump:** [Revalidate · Use This Sump… when it answers as another Sump] ·
[Reconnect… when imported] · Edit… · Show Sump Log · [Replace Access Key…
when private] · [Leave Log Sump… when others use it] · Delete Log Sump…
(red) | New Log Sump… · Join Log Sump… · Save as Template… | Capture
Metrics · Take Snapshot… · Import Metrics File… | New Data Stream… · Create
Event….

**Sub-Sump:** [Update… when it needs updating] · Keep Running on Its Own… |
Delete Sub-Sump… (red).

**Orphaned sub-Sump:** Reconnect… · Remove from Project (red).

**Sub-Sumps group:** no menu.

**Data Streams group:** New Data Stream… · Edit Data Streams….

**Data stream:** Use Data Stream · Edit Followed Containers… · Close Data
Stream or Open Data Stream · Remove Data Stream… (red) | Create Sub-Sump on
This Host….

**Events group:** Create Event… · Edit Events….

**Event:** Edit Event… · Delete Event… (red).

**Disabled stream or event:** Revalidate · Delete… (red).

**Metrics or Retained metrics:** New Folder… | Import Metrics File….

**Folder:** New Folder… · Import Metrics File… | Rename · Move to… ·
[Move to Project… when orphaned] · Duplicate | Delete… (red).

**Metric file:** Open | Rename · Move to… · [Move to Project… when
orphaned] · Duplicate | Delete… (red).

**Missing file:** Remove from Project (red).

## 2. "Update" to be replaced by "edit"

Where "update" means changing a thing's settings, "edit" replaces it:

- The Sump's **Edit…** item opens a dialog titled "Update *name*"
  (`UpdateSumpDialog.tsx`): the title becomes "Edit *name*". The code names
  that follow it (`update-sump`, `UpdateSumpDialog`, `setUpdating`) would be
  renamed with it.
- Saving an edited event says "Event "*name*" updated" or "could not update
  event" (`EventFormDialog.tsx`): "edited" and "could not edit".
- The design's §3 still lists **Update…** on the Sump node: it becomes
  Edit…, as built.

**Decided by the user on 2026-12-24:** the sub-Sump's **Update…** does
not edit anything (its parent recreates it at the parent's version, keeping
its data), so it becomes **Upgrade…**, and its confirmation ("Upgrade
*name*?"), states ("needs upgrading", "being upgraded") and results
("Upgraded *name* to …'s version") follow.

## 3. Items that mislead or add nothing

1. **Import Metrics File… on a project, a Sump and a project's Metrics
   group** always copies the file into *Retained metrics*, never into the
   project it was chosen on (its tooltip says so). On those three menus it
   reads as "import into this", and the user must then Move to Project….
   Either import into that project's Metrics, or keep the item on Orphaned
   metrics only.
1. **New Log Sump… and Join Log Sump… on a Sump** act on the project, not
   on the Sump; they repeat the Log Sumps group's menu and lengthen the
   Sump menu, which is already 15 items or more. They can go.
1. **Delete Log Sump… on a Sump that does not answer** only takes it out
   of the project (its confirmation says "Remove *name* from *project*?",
   nothing uninstalled), but the item and its tooltip still say "Uninstall
   *name* from its host". It should read "Remove from Project…" while the
   Sump is unreachable.
1. **Open Data Stream** (on a closed stream) means "collect again", while
   **Use Data Stream** means "show in the live view", and **Open** on a
   metric file means "open the file". Three meanings of "open/use" in one
   tree. "Resume Data Stream" and "Pause Data Stream" (or "Resume/Stop
   Collecting") would say what they do.
1. **Close Data Stream is shown before the Sump answers**: the open/closed
   state is asked when the menu opens, so a closed stream first shows
   "Close Data Stream", then changes under the pointer.

## 4. Gaps

1. **No confirmation for two destructive items:** Remove from Project on an
   orphaned sub-Sump and on a missing file run at once, against the design
   rule that destructive items always confirm (and their labels have no
   "…").
1. **The group menus skip the checks the Sump menu makes:** New Data
   Stream… is disabled on the Sump menu while the Sump is imported or being
   uninstalled, and Create Event… while it is being uninstalled; the same
   items on the Data Streams and Events groups, and every item on a stream
   or event, are never disabled, so they open their dialog on a Sump the
   Sump menu would not offer it for.
1. **No way to try an unreachable Sump again:** Revalidate is offered only
   to a Sump answering as another one, and to a disabled stream or event. A
   Sump marked unreachable has nothing but Delete (that is, remove).
   "Revalidate" or "Check Again" on it would ask now instead of at the next
   monitor pass.
1. **A Sump cannot be brought to the app's version from its menu:** a
   sub-Sump has Update…; a Sump installed by the user has no counterpart,
   in the tree or the application menu.
1. **A sub-Sump cannot be renamed:** Edit… (rename in this app) exists on a
   Sump, not on a sub-Sump.
1. **Join Log Sump… is missing from the project menu,** which offers New
   Log Sump… only, while the Log Sumps group and the Sump offer both.
1. **No Export Project… on the project menu:** export is on the toolbar
   and the File menu, both acting on the selected project, not on the one
   right-clicked.
1. **No way to discard unsaved changes:** a project with changes has Save,
   but no Revert to Saved.
1. **A project's metric file or folder cannot move to another project:**
   Move to… lists only folders of its own project; Move to Project… is
   offered for orphaned items only.
1. **No way to turn an event on or off from the tree:** the event list
    dialog has the switch; the event's menu has only Edit Event… and Delete
    Event….
1. **Show in Finder (or Explorer, Files) for metric files and folders** is
    absent: the files are on disk, under the project's metrics folder.
1. **The Sub-Sumps group has no menu:** "Create Sub-Sump on This Host…" is
    only on a data stream, which is where its host comes from, so the group
    has nothing to add; noted only so that its silence is a choice.

## 5. Smaller inconsistencies

- "New Data Stream…" against "Create Event…": one verb for both (the
  design keeps "New" for things a user makes: New Log Sump…, New Folder…).
- "Delete…" on a disabled stream, "Remove Data Stream…" on a working one,
  for what the user sees as one thing.
- "Update…" on a sub-Sump is hidden unless needed, while other items stay
  visible, disabled, with their reason.
