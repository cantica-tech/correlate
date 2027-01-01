/**
 * The packaged app (br-BUILD-000010-sJpO9KMY, REQ-000054-sJpO9KMY): once
 * `task app:package` has built this system's installer, the app it holds
 * starts, opens its window from the archive, says its own version (the
 * Sump image it provisions is tagged with it, `sumpImage`), and carries its
 * build stamp, its license and its notice. Skipped when nothing was packaged here.
 *
 * It runs with a throwaway home folder, so the user's own catalog, vault and
 * settings are never read or written.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { _electron } from "playwright-core";
import { describe, expect, it } from "vitest";

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const VERSION = (
  JSON.parse(readFileSync(path.join(APP, "package.json"), "utf8")) as {
    version: string;
  }
).version;

/** This system's packaged executable, as electron-builder lays it out. */
function packaged(): string | undefined {
  const name = "correlate-app";
  const candidates =
    process.platform === "darwin"
      ? [`mac-${process.arch}`, "mac"].map((d) =>
          path.join(APP, "dist", d, `${name}.app`, "Contents", "MacOS", name),
        )
      : process.platform === "win32"
        ? [path.join(APP, "dist", "win-unpacked", `${name}.exe`)]
        : [path.join(APP, "dist", "linux-unpacked", name)];
  return candidates.find((c) => existsSync(c));
}

const executable = packaged();

describe.skipIf(!executable)("br-BUILD-000010-sJpO9KMY: the packaged app", () => {
  it("starts from its archive, says its version and carries its build stamp", async () => {
    const home = mkdtempSync(path.join(tmpdir(), "correlate-packaged-"));
    const env = {
      ...process.env,
      HOME: home,
      USERPROFILE: home,
      // Its own folder, never the developer's app's (BUG-000101-sJpO9KMY).
      CORRELATE_USER_DATA: path.join(home, "user-data"),
    } as Record<string, string>;
    if (process.platform === "win32") {
      // Windows keeps app and Chromium data here, not under the home folder.
      env.APPDATA = path.join(home, "AppData", "Roaming");
      env.LOCALAPPDATA = path.join(home, "AppData", "Local");
      mkdirSync(env.APPDATA, { recursive: true });
      mkdirSync(env.LOCALAPPDATA, { recursive: true });
    }
    delete env.ELECTRON_RUN_AS_NODE;
    // CI's Linux runners cannot use Chromium's sandbox for an unpacked build.
    const args = process.platform === "linux" ? ["--no-sandbox"] : [];
    const app = await _electron.launch({ executablePath: executable as string, args, env });
    try {
      const window = await app.firstWindow();
      await window.waitForLoadState("domcontentloaded");
      expect(window.url()).toMatch(/app\.asar\/renderer\/index\.html/);
      const facts = await app.evaluate(({ app: electronApp }) => ({
        version: electronApp.getVersion(),
        packaged: electronApp.isPackaged,
        name: electronApp.getName(),
      }));
      expect(facts).toEqual({ version: VERSION, packaged: true, name: "correlate-app" });
      // The stamp About shows (REQ-000051-sJpO9KMY), packaged beside main.cjs.
      const stamp = await app.evaluate(({ app: electronApp }) => {
        const fs = process.getBuiltinModule("node:fs") as typeof import("node:fs");
        return fs.readFileSync(`${electronApp.getAppPath()}/build-info.json`, "utf8");
      });
      expect(JSON.parse(stamp as string).version).toBe(VERSION);
      // The guides Help opens (REQ-000140-sJpO9KMY), in the archive too.
      const help = await app.evaluate(({ app: electronApp }) => {
        const fs = process.getBuiltinModule("node:fs") as typeof import("node:fs");
        return fs.readdirSync(`${electronApp.getAppPath()}/renderer/dist/help`);
      });
      expect(help).toEqual(expect.arrayContaining(["help.html", "help.css"]));
      // The license and the credits of its icons, beside the archive, as in the repository.
      const shipped = await app.evaluate(() => {
        const fs = process.getBuiltinModule("node:fs") as typeof import("node:fs");
        return ["LICENSE", "NOTICE"].map((name) =>
          fs.readFileSync(`${process.resourcesPath}/${name}`, "utf8"),
        );
      });
      expect(shipped).toEqual(
        ["LICENSE", "NOTICE"].map((name) => readFileSync(path.join(APP, "../..", name), "utf8")),
      );
    } finally {
      await app.close();
      rmSync(home, { recursive: true, force: true });
    }
  }, 60_000);
});
