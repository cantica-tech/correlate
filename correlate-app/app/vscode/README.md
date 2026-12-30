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

## What to know

- **Settings** are in correlate's own Preferences, on the sidebar's toolbar.
  VS Code's settings have none for correlate.
- **Dialogs open in windows of their own**, which you can move anywhere.
  Closing one cancels it, as Escape does.
- **Its data is its own.** Projects, keys and preferences are in
  `~/.correlate-vscode`, apart from the correlate desktop app's. To bring a
  project over, export it there, import it here, then reconnect its Sumps.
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
