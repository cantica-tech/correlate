/**
 * Starting an Electron app that does not outlive its test. Playwright's
 * `close()` returns at once when it has lost its connection to the app, as
 * when the Mac goes to sleep, and the app then runs on with nobody to end it.
 */
import { _electron, type ElectronApplication } from "playwright-core";

/** Make `app.close()` end the app's process (and its helpers) if it is still running after it. */
export function endedByClose<App extends Pick<ElectronApplication, "close" | "process">>(
  app: App,
): App {
  const child = app.process();
  const close = app.close.bind(app);
  app.close = async () => {
    try {
      await close();
    } finally {
      if (child.pid && child.exitCode === null && child.signalCode === null) {
        console.warn(`The app (pid ${child.pid}) was still running after close(): ended.`);
        const exited = new Promise((resolve) => child.once("exit", resolve));
        // Playwright starts the app as the leader of its own process group, except on Windows.
        if (process.platform === "win32") child.kill("SIGKILL");
        else process.kill(-child.pid, "SIGKILL");
        await exited;
      }
    }
  };
  return app;
}

/** Playwright's `_electron.launch`, the app ended by its `close()` whatever happens. */
export async function launch(
  options: Parameters<typeof _electron.launch>[0],
): Promise<ElectronApplication> {
  return endedByClose(await _electron.launch(options));
}
