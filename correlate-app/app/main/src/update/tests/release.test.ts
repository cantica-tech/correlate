/**
 * FEAT-000102-sJpO9KMY, br-BUILD-000011-sJpO9KMY: GitHub's latest release
 * set against the app's version, and this system's installer picked with
 * its size and digest.
 */
import { describe, expect, it } from "vitest";
import { installerName, isNewer, readRelease, versionParts } from "../release.js";

const DIGEST = "a".repeat(64);
const asset = (name: string, extra: Record<string, unknown> = {}) => ({
  name,
  size: 1234,
  digest: `sha256:${DIGEST}`,
  browser_download_url: `https://github.com/cantica-tech/correlate/releases/download/v0.1.10/${name}`,
  ...extra,
});
const RELEASE = {
  tag_name: "v0.1.10",
  draft: false,
  prerelease: false,
  body: "Fixes.\n",
  html_url: "https://github.com/cantica-tech/correlate/releases/tag/v0.1.10",
  assets: [
    asset("correlate-app-0.1.10-mac-arm64.dmg"),
    asset("correlate-app-0.1.10-mac-x64.dmg"),
    asset("correlate-app-0.1.10-win-x64.exe"),
    asset("correlate-app-0.1.10-linux-x86_64.AppImage"),
    asset("correlate-sump-0.1.10-linux-amd64.tar"),
  ],
};

describe("FEAT-000102-sJpO9KMY: a newer published release", () => {
  it("compares versions number by number", () => {
    expect(versionParts("v0.1.10")).toEqual([0, 1, 10]);
    expect(versionParts("0.1")).toBeNull();
    expect(isNewer("0.1.10", "0.1.9")).toBe(true);
    expect(isNewer("0.1.9", "0.1.10")).toBe(false);
    expect(isNewer("1.0.0", "0.9.9")).toBe(true);
    expect(isNewer("0.1.9", "0.1.9")).toBe(false);
    expect(isNewer("0.2.0-rc1", "0.1.9")).toBe(false);
  });

  it("names each system's installer as electron-builder does", () => {
    expect(installerName("0.1.10", "darwin", "arm64")).toBe("correlate-app-0.1.10-mac-arm64.dmg");
    expect(installerName("0.1.10", "darwin", "x64")).toBe("correlate-app-0.1.10-mac-x64.dmg");
    expect(installerName("0.1.10", "win32", "x64")).toBe("correlate-app-0.1.10-win-x64.exe");
    expect(installerName("0.1.10", "linux", "x64")).toBe(
      "correlate-app-0.1.10-linux-x86_64.AppImage",
    );
    expect(installerName("0.1.10", "linux", "arm64")).toBeNull();
  });

  it("offers a newer release with this system's installer, its size and digest", () => {
    const r = readRelease(RELEASE, "0.1.9", "darwin", "arm64");
    expect(r).toEqual({
      version: "0.1.10",
      notes: "Fixes.",
      page: RELEASE.html_url,
      installer: {
        name: "correlate-app-0.1.10-mac-arm64.dmg",
        url: RELEASE.assets[0]?.browser_download_url,
        size: 1234,
        sha256: DIGEST,
      },
    });
  });

  it("offers nothing for the same or an older version, a draft or a pre-release", () => {
    expect(readRelease(RELEASE, "0.1.10", "darwin", "arm64")).toBeNull();
    expect(readRelease(RELEASE, "0.2.0", "darwin", "arm64")).toBeNull();
    expect(readRelease({ ...RELEASE, draft: true }, "0.1.9", "darwin", "arm64")).toBeNull();
    expect(readRelease({ ...RELEASE, prerelease: true }, "0.1.9", "darwin", "arm64")).toBeNull();
    expect(() => readRelease({ message: "Not Found" }, "0.1.9", "darwin", "arm64")).toThrow(
      /not a release/,
    );
  });

  it("offers no installer without a digest, or for a system with none", () => {
    const noDigest = {
      ...RELEASE,
      assets: [asset("correlate-app-0.1.10-win-x64.exe", { digest: null })],
    };
    expect(readRelease(noDigest, "0.1.9", "win32", "x64")?.installer).toBeNull();
    expect(readRelease(RELEASE, "0.1.9", "linux", "arm64")?.installer).toBeNull();
  });
});
