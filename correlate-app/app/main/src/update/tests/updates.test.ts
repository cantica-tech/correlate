/**
 * FEAT-000102-sJpO9KMY, br-BUILD-000011-sJpO9KMY: the update check, and the
 * installer downloaded only when asked, checked against the release's size
 * and SHA-256 digest before it is opened; connections only to GitHub over
 * HTTPS (br-CONN-000008-sJpO9KMY as narrowed).
 */
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { RELEASES_URL } from "../release.js";
import { allowedUrl, type FetchAnswer, type UpdateState, Updates } from "../updates.js";

const BYTES = Buffer.from("an installer's bytes, ".repeat(500));
const SHA = createHash("sha256").update(BYTES).digest("hex");
const URL_EXE = "https://github.com/cantica-tech/correlate/releases/download/v0.1.10/x.exe";

const release = (sha = SHA, size = BYTES.length) => ({
  tag_name: "v0.1.10",
  draft: false,
  prerelease: false,
  body: "notes",
  html_url: "https://github.com/cantica-tech/correlate/releases/tag/v0.1.10",
  assets: [
    {
      name: "correlate-app-0.1.10-win-x64.exe",
      size,
      digest: `sha256:${sha}`,
      browser_download_url: URL_EXE,
    },
  ],
});

/** A fetch answering the release and the installer, every URL asked kept. */
function fakeFetch(answer: unknown, status = 200, body: Buffer = BYTES) {
  const asked: string[] = [];
  const fetch = async (url: string): Promise<FetchAnswer> => {
    asked.push(url);
    if (url === RELEASES_URL)
      return { ok: status < 400, status, json: async () => answer, body: null };
    return {
      ok: true,
      status: 200,
      json: async () => ({}),
      body: {
        async *[Symbol.asyncIterator]() {
          for (let i = 0; i < body.length; i += 1000) yield body.subarray(i, i + 1000);
        },
      },
    };
  };
  return { fetch, asked };
}

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "updates-test-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function updatesWith(fetch: ReturnType<typeof fakeFetch>["fetch"], platform = "win32") {
  const opened: string[] = [];
  const shown: string[] = [];
  const states: UpdateState[] = [];
  const updates = new Updates({
    appVersion: "0.1.9",
    platform,
    arch: "x64",
    fetch,
    downloads: () => dir,
    opener: {
      openPath: async (file) => {
        opened.push(file);
        return "";
      },
      showItemInFolder: (file) => shown.push(file),
    },
    changed: (s) => states.push(s),
  });
  return { updates, opened, shown, states };
}

describe("FEAT-000102-sJpO9KMY: Check for Updates…", () => {
  it("says a newer release is available, downloading nothing", async () => {
    const f = fakeFetch(release());
    const u = updatesWith(f.fetch);
    const state = await u.updates.check();
    expect(state).toMatchObject({ status: "available", release: { version: "0.1.10" } });
    expect(f.asked).toEqual([RELEASES_URL]);
    expect(u.opened).toEqual([]);
    expect(u.states.map((s) => s.status)).toEqual(["checking", "available"]);
  });

  it("says the app is current for the same version or no release, and failed for an error", async () => {
    expect(
      (await updatesWith(fakeFetch({ ...release(), tag_name: "v0.1.9" }).fetch).updates.check())
        .status,
    ).toBe("current");
    expect((await updatesWith(fakeFetch({}, 404).fetch).updates.check()).status).toBe("current");
    const failed = await updatesWith(fakeFetch({}, 500).fetch).updates.check();
    expect(failed).toMatchObject({ status: "failed", message: /answered 500/ });
  });

  it("downloads only when asked, checks the file and opens it", async () => {
    const f = fakeFetch(release());
    const u = updatesWith(f.fetch);
    // Asked before anything is offered: nothing happens.
    expect((await u.updates.download()).status).toBe("idle");
    await u.updates.check();
    const state = await u.updates.download();
    const file = path.join(dir, "correlate-app-0.1.10-win-x64.exe");
    expect(state).toEqual(expect.objectContaining({ status: "downloaded", file }));
    expect(readFileSync(file)).toEqual(BYTES);
    expect(u.opened).toEqual([file]);
    expect(u.states.some((s) => s.status === "downloading")).toBe(true);
  });

  it("never opens a file whose digest or size differs from the release's, and removes it", async () => {
    for (const bad of [release("b".repeat(64)), release(SHA, BYTES.length + 1)]) {
      const u = updatesWith(fakeFetch(bad).fetch);
      await u.updates.check();
      const state = await u.updates.download();
      expect(state).toMatchObject({ status: "failed", message: /not downloaded/ });
      expect(u.opened).toEqual([]);
      expect(existsSync(path.join(dir, "correlate-app-0.1.10-win-x64.exe"))).toBe(false);
      expect(existsSync(path.join(dir, "correlate-app-0.1.10-win-x64.exe.part"))).toBe(false);
    }
  });

  it("makes a Linux AppImage executable and shows it in its folder", async () => {
    const r = release();
    const linux = {
      ...r,
      assets: [{ ...r.assets[0], name: "correlate-app-0.1.10-linux-x86_64.AppImage" }],
    };
    const u = updatesWith(fakeFetch(linux).fetch, "linux");
    await u.updates.check();
    const state = await u.updates.download();
    expect(state.status).toBe("downloaded");
    const file = path.join(dir, "correlate-app-0.1.10-linux-x86_64.AppImage");
    expect(u.shown).toEqual([file]);
    if (process.platform !== "win32") expect(statSync(file).mode & 0o111).not.toBe(0);
  });

  it("connects only to GitHub over HTTPS (br-CONN-000008-sJpO9KMY as narrowed)", async () => {
    expect(allowedUrl(RELEASES_URL)).toBe(true);
    expect(allowedUrl(URL_EXE)).toBe(true);
    expect(allowedUrl("http://github.com/x")).toBe(false);
    expect(allowedUrl("https://evil.example/x")).toBe(false);
    expect(allowedUrl("https://github.com.evil.example/x")).toBe(false);
    expect(allowedUrl("http://127.0.0.1:9/r", "http://127.0.0.1:9/latest")).toBe(true);
    const r = release();
    const elsewhere = {
      ...r,
      assets: [{ ...r.assets[0], browser_download_url: "https://evil.example/x.exe" }],
    };
    const f = fakeFetch(elsewhere);
    const u = updatesWith(f.fetch);
    await u.updates.check();
    expect(await u.updates.download()).toMatchObject({
      status: "failed",
      message: /not a GitHub release address/,
    });
    expect(f.asked).toEqual([RELEASES_URL]);
  });
});
