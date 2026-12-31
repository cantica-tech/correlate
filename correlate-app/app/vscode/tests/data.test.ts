/**
 * TEST-000418-sJpO9KMY (FR-000417-sJpO9KMY): the extension's own folder, user
 * name and settings. TEST-000419-sJpO9KMY (FR-000418-sJpO9KMY): one window at
 * a time. TEST-000420-sJpO9KMY (FR-000419-sJpO9KMY): its settings are the
 * app's, none VS Code's.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { appEnv, dataFolder, prepare, takeWindow, vsCodeUser } from "../src/data.js";
import { appPage, messagePage } from "../src/html.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "correlate-vscode-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const file = () => path.join(dir, "settings.json");
const settings = () => JSON.parse(readFileSync(file(), "utf8"));

describe("TEST-000418-sJpO9KMY: the extension's own data", () => {
  it("moves everything the app keeps to its folder, under its own user name", () => {
    expect(path.basename(dataFolder({}))).toBe(".correlate-vscode");
    const env = appEnv("/d", "1.2.3", "/ext", {
      CORRELATE_USER: "ana",
      CORRELATE_SETTINGS: "/desktop/settings.json",
      CORRELATE_CATALOG: "/desktop/catalog.db",
      CORRELATE_USER_DATA: "/desktop",
      CORRELATE_RELEASES_URL: "http://example.invalid",
    });
    expect(env.CORRELATE_SETTINGS).toBe(path.join("/d", "settings.json"));
    expect(env.CORRELATE_CATALOG).toBe(path.join("/d", "catalog.db"));
    expect(env.CORRELATE_USER_DATA).toBe(path.join("/d", "user-data"));
    expect(env.CORRELATE_USER).toBe("ana-vscode");
    // The projects are the desktop app's (REQ-000137-sJpO9KMY).
    expect(env.CORRELATE_STORE_DIR).toBe(path.join(homedir(), ".correlate"));
    expect(
      appEnv("/d", "1.2.3", "/ext", { CORRELATE_VSCODE_STORE: "/shared" }).CORRELATE_STORE_DIR,
    ).toBe("/shared");
    expect(env.CORRELATE_RELEASES_URL).toBeUndefined();
  });

  it("keeps a long user name within what a Sump accepts", () => {
    const name = vsCodeUser({ CORRELATE_USER: "a".repeat(80) });
    expect(name).toHaveLength(64);
    expect(name.endsWith("-vscode")).toBe(true);
  });

  it("starts with the sidebar in its own window and the own log in its folder", () => {
    expect(prepare(dir)).toEqual({ asks: true });
    expect(settings()).toEqual({
      ownLog: { enabled: true, dir: path.join(dir, "logs") },
      sidebar: { dock: "detached" },
    });
  });

  it("leaves every other choice as it is", () => {
    const kept = {
      themeMode: "dark",
      docker: { refused: true },
      ownLog: { enabled: false, dir: null },
      sidebar: { dock: "right", width: 300 },
    };
    writeFileSync(file(), JSON.stringify(kept));
    expect(prepare(dir)).toEqual({ asks: false });
    expect(settings()).toEqual({ ...kept, sidebar: { dock: "detached", width: 300 } });
  });

  it("does not touch a settings file it cannot read", () => {
    writeFileSync(file(), "{ broken");
    prepare(dir);
    expect(readFileSync(file(), "utf8")).toBe("{ broken");
  });

  it("opens the editor tab for an interrupted recording", () => {
    writeFileSync(file(), JSON.stringify({ docker: { refused: false } }));
    expect(prepare(dir).asks).toBe(false);
    writeFileSync(path.join(dir, "recording-marker.json"), "{}");
    expect(prepare(dir).asks).toBe(true);
  });
});

describe("TEST-000419-sJpO9KMY: one VS Code window at a time", () => {
  it("says which window has correlate, and lets the next one in after it", () => {
    const first = takeWindow(dir, "shop");
    expect(first.ok).toBe(true);
    const busy = () => ({ held: false, release: () => {} });
    expect(takeWindow(dir, "billing", busy)).toEqual({ ok: false, where: "shop" });
    if (first.ok) first.release();
    expect(takeWindow(dir, "billing").ok).toBe(true);
  });
});

describe("TEST-000420-sJpO9KMY: the pages and the settings", () => {
  it("adds no setting to VS Code's", () => {
    const manifest = JSON.parse(
      readFileSync(new URL("../package.json", import.meta.url), "utf8"),
    ) as { contributes: Record<string, unknown>; version?: string };
    expect(manifest.contributes.configuration).toBeUndefined();
    // Its version is the app's, written by the build (br-BUILD-000007-sJpO9KMY).
    expect(manifest.version).toBeUndefined();
  });

  it("lets the page connect to nothing (br-CONN-000008-sJpO9KMY)", () => {
    const page = appPage({
      view: "sidebar",
      css: "",
      scripts: ["a.js"],
      cspSource: "https://x",
    });
    expect(page).toContain("default-src 'none'");
    expect(page).toContain("connect-src 'none'");
    expect(page).toContain('name="correlate-view" content="sidebar"');
  });

  it("writes a window's name as text", () => {
    expect(messagePage("open in <img onerror=x>")).not.toContain("<img");
  });
});
