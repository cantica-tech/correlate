# Preferences

This guide is for people who use correlate, the desktop app or the VS Code
extension. Open Preferences with ⚙ in the sidebar's toolbar.

## Settings

A change here applies at once, and stays when you close the window.

- **Time window**: how close to the cursor a log entry must be to be
  highlighted, in seconds before and after. 5 at first.
- **Live tracking**: whether the cursor follows now while the charts are live.
  The number of seconds beside it puts the cursor a little in the past: -10 is
  10 seconds ago. It is 0 at first, and never above.
- The number of seconds under it is how long live tracking pauses after you
  double-click a chart. 10 at first; 0 keeps it paused until you click
  **now**.
- **Docker on This Computer**: turn on **Never use Docker on this computer**
  when Docker may not be used here. Log Sumps are then installed on other
  hosts only.
- **Collect correlate-app's Own Logs**: writes correlate's own messages to
  files, in the folder shown. On at first; turning it on again asks for a
  folder. See [Send logs with a bug report](#send-logs-with-a-bug-report).
- **Status Bar**: how long a message stays in the status bar, in seconds. 5 at
  first.
- **Hard Reset**: see below.

## Appearance

You see each choice at once. **Save** keeps your choices; **Cancel**, or
closing the window, puts the colors back. **Reset** goes back to the first
colors, and still needs Save.

- **Mode**: **Light**, **Dark**, or **System** to match this computer.
- **Log highlight color**: the log entries near the cursor.
- **"Now" line**: its color, and whether it is **Dotted**, **Dashed** or
  **Solid**.
- **Live tracking**: the color of the cursor while it follows now.
- **Recording capture**: the color of the band over recorded ranges.
  **Sprocket holes** draws it like a strip of film.
- **Show status bar**: the bar at the bottom of the window.

Mode and Show status bar apply at once, and Cancel does not undo them.

## Send logs with a bug report

The button beside the own logs' folder, or **File > Ship Logs…**, puts
correlate's log files and the Sump's own log into one `.zip`. It asks where to
save it, then whether to erase the log files it has just saved. The Sump's log
is included only if you own the Sump. The `.zip` stays on this computer: you
send it yourself. Read it first, since it can name your hosts and containers.

## Hard Reset

**Hard Reset** erases every preference: the settings above, the window's
layout and the recent projects. It asks first, then starts correlate again. It
cannot be undone. Your Sumps, keys, projects, recordings and log files stay.

## The version

The version is at the foot of the left column. Click it for About, with the
build and the Sump's version.

## In VS Code

There is no **Mode**: correlate follows VS Code's own theme.
