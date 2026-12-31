# Checks before a release

This list is for whoever cuts a release. It covers what the automated tests
cannot: a person using the app the way people do. Run it on macOS, on the
build from the commit to be tagged. Windows and Linux rely on CI.

## Against a real Sump

1. With Docker running, run `task app:smoke` from `correlate-app/`. It
   provisions its own Sumps, drives the app against them, has one create a
   sub-Sump over SSH on a throwaway sshd container (a failed creation first,
   which must leave nothing), copy its records (a gap said only for what the
   sub-Sump trimmed before they were copied), update and detach it, delete
   the parent with the app's own flow (the sub-Sump first, the parent kept
   when that fails), runs events, their artifacts, the log panels, Ship Logs,
   snapshots, captures and exports against a real Sump, and removes
   everything it made. It must pass. Its files run one at a time: about 9
   minutes, or up to half an hour on a busy computer.

## With VoiceOver

Turn VoiceOver on (⌘F5).

1. Tab into the sidebar's toolbar: each button is read with its name.
1. Move through a project's tree with the arrows: each row is read with its
   name, its level, whether it is open, and its state ("disabled: …",
   "unsaved", "needs reconnecting").
1. Open a project and a metric file (Enter): each tab is read with its name
   and whether it is selected; ← and → move between tabs.
1. Open a row's menu (Shift+F10): its items are read; Escape returns to the
   row.
1. Delete a test project: the confirmation is read, Cancel first.

## Zoom and contrast

1. View > Zoom In to 200 %: the toolbar, trees, tabs and dialogs stay usable,
   nothing is cut off or overlaps.
1. System Settings > Accessibility > Display > Increase contrast: rows,
   tabs, focus rings and disabled items stay distinct, in light and dark.

## The detached sidebar

1. Detach the sidebar and move it to a second display.
1. Create, rename and open a project there: the main window follows at
   once, comes forward when a tab opens, and Bring Back docks it again.

Record the result (pass, or what failed) in the release's notes.
