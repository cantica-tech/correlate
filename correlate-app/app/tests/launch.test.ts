/**
 * The desktop-app tests' `close()` (tests/e2e/launch.ts) ends an app that
 * Playwright's own leaves running.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import { endedByClose } from "./e2e/launch.js";

let child: ChildProcess;
/** A process that runs until ended, started as Playwright starts an app. */
function running(): ChildProcess {
  child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
    stdio: "ignore",
    detached: process.platform !== "win32",
  });
  return child;
}
afterEach(() => {
  child.kill("SIGKILL");
  vi.restoreAllMocks();
});

describe("an app's close() in the desktop-app tests", () => {
  it("ends an app still running once Playwright's close() has returned", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const app = endedByClose({ process: running, close: async () => {} });
    await app.close();
    expect(child.exitCode !== null || child.signalCode !== null).toBe(true);
    expect(warn).toHaveBeenCalledOnce();
  });

  it("ends it when close() fails too, and still says why it failed", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const app = endedByClose({
      process: running,
      close: () => Promise.reject(new Error("connection lost")),
    });
    await expect(app.close()).rejects.toThrow("connection lost");
    expect(child.exitCode !== null || child.signalCode !== null).toBe(true);
  });

  it("does nothing more to an app that quit", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const app = endedByClose({
      process: running,
      close: async () => {
        const exited = once(child, "exit");
        child.kill();
        await exited;
      },
    });
    await app.close();
    expect(warn).not.toHaveBeenCalled();
  });
});
