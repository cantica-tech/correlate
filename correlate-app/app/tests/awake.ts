/**
 * Vitest's global setup: the Mac kept awake while tests run. One that starts
 * to sleep during a desktop-app test fails it and leaves its app running.
 * `caffeinate` holds off idle sleep for the whole run, not file by file: an
 * idle Mac would sleep in the gap between two files. It ends with the run,
 * however that ends (`-w`). Nothing is done in watch mode, which can stay open
 * for days, nor on other systems.
 */
import { spawn } from "node:child_process";
import type { TestProject } from "vitest/node";

/** Keep the Mac awake; the function returned lets it sleep again. */
export default function setup(project: TestProject): (() => void) | undefined {
  if (process.platform !== "darwin" || project.config.watch) return undefined;
  const awake = spawn("caffeinate", ["-i", "-s", "-d", "-w", String(process.pid)], {
    stdio: "ignore",
  });
  awake.on("error", (error) =>
    console.warn(`The Mac may sleep during the tests: ${error.message}`),
  );
  awake.unref();
  return () => {
    awake.kill();
  };
}
