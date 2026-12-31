# correlate for VS Code

correlate correlates container telemetry with service logs on one shared,
clickable timeline. This extension runs it inside VS Code: your projects in
the Primary Side Bar, their charts and logs in an editor tab.

## Start

1. Select the correlate icon in the Activity Bar.
1. On the first start, answer whether correlate may use Docker on this
   computer.
1. Create a project, then add a Log Sump to it from its menu.

**correlate: Open** in the Command Palette opens the editor tab again after
you close it. **correlate: Restart** stops correlate and starts it again.
**correlate: Help** opens the guides, and **correlate: About** says the
version, build and Sump; both are on the sidebar's **…** menu too, and the
version that runs is in the sidebar's title.

## What to know

- **Settings** are in correlate's own Preferences, on the sidebar's toolbar.
  VS Code's settings have none for correlate.
- **Dialogs open in windows of their own**, sized to the dialog and kept on
  top, which you can move anywhere. Closing one cancels it, as Escape does.
- **Its projects are the desktop app's.** It opens the projects the
  correlate desktop app saved, in `~/.correlate`, one app at a time: while
  the other has them they are read-only, and taken over once it closes. A
  Sump set up in the desktop app asks for **Reconnect…** once here, as this
  extension has keys of its own, even while the desktop app is open; if the
  projects do not say where it runs, you give its address. Or take it out of
  this extension only with **Remove from This App…**, and bring it back with
  **Show Removed Log Sumps** in the menu of Log Sumps. Its keys, preferences
  and what it has open are in `~/.correlate-vscode`; projects it had there
  before come in once, with their metrics.
- **On a Sump you are another user**: your user name followed by `-vscode`.
  A Sump the desktop app installed can be used here, but not removed.
- **One VS Code window at a time** can have correlate open. Another one says
  which.
- **Closing or reloading the window stops correlate.** A recording that was
  running is offered again at the next start.
- **On Linux**, correlate asks for a passphrase to protect your SSH keys.
- In a remote window (SSH, container, WSL), correlate runs on your own
  computer.

## License

Apache License 2.0.
