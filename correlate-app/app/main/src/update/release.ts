/**
 * Updates from published releases (FEAT-000102-sJpO9KMY, br-BUILD-000011-sJpO9KMY):
 * reading GitHub's latest release of the app, set against the app's
 * version, and picking this system's installer from its assets.
 *
 * Only a published release counts: a draft or a pre-release is never
 * offered. An installer is offered only with its size and SHA-256 digest,
 * which the download is checked against.
 */

/** Where the latest published release is read (GitHub skips drafts and pre-releases). */
export const RELEASES_URL = "https://api.github.com/repos/cantica-tech/correlate/releases/latest";

/** An installer of a release: its file name, where it downloads from, its size and digest. */
export interface Installer {
  name: string;
  url: string;
  size: number;
  /** The SHA-256 digest, lowercase hex. */
  sha256: string;
}

/** A release newer than the app, as offered to the user. */
export interface NewerRelease {
  version: string;
  /** The release's notes, as plain text. */
  notes: string;
  /** The release's page. */
  page: string;
  /** This system's installer, or null when the release has none (or no digest for it). */
  installer: Installer | null;
}

/** A version's numbers, or null when it is not `major.minor.patch` (a `v` before it allowed). */
export function versionParts(version: string): [number, number, number] | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(version.trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/**
 * Whether `version` is newer than `than`: compared number by number. A
 * version that is not `major.minor.patch` is never newer, nor older.
 */
export function isNewer(version: string, than: string): boolean {
  const a = versionParts(version);
  const b = versionParts(than);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return (a[i] as number) > (b[i] as number);
  return false;
}

/**
 * The installer's file name for a version on a system, as electron-builder's
 * `artifactName` (`${productName}-${version}-${os}-${arch}.${ext}`) names it:
 * macOS DMGs for arm64 and x64, a Windows x64 NSIS installer and a Linux
 * x64 AppImage (br-BUILD-000010-sJpO9KMY). Null for any other system.
 */
export function installerName(version: string, platform: string, arch: string): string | null {
  if (platform === "darwin" && (arch === "arm64" || arch === "x64"))
    return `correlate-app-${version}-mac-${arch}.dmg`;
  if (platform === "win32" && arch === "x64") return `correlate-app-${version}-win-x64.exe`;
  if (platform === "linux" && arch === "x64")
    return `correlate-app-${version}-linux-x86_64.AppImage`;
  return null;
}

/** A field of an object, when the value is an object. */
function field(value: unknown, name: string): unknown {
  return value && typeof value === "object" ? (value as Record<string, unknown>)[name] : undefined;
}

/**
 * GitHub's answer for the latest release, set against the app's version:
 * the release when it is published and newer, else null. Throws when the
 * answer is not a release.
 */
export function readRelease(
  answer: unknown,
  appVersion: string,
  platform: string,
  arch: string,
): NewerRelease | null {
  const tag = field(answer, "tag_name");
  if (typeof tag !== "string") throw new Error("the answer is not a release");
  if (field(answer, "draft") === true || field(answer, "prerelease") === true) return null;
  const version = tag.replace(/^v/, "");
  if (!isNewer(version, appVersion)) return null;
  const body = field(answer, "body");
  const page = field(answer, "html_url");
  const wanted = installerName(version, platform, arch);
  const assets = field(answer, "assets");
  let installer: Installer | null = null;
  if (wanted && Array.isArray(assets)) {
    const asset = assets.find((a) => field(a, "name") === wanted);
    const url = field(asset, "browser_download_url");
    const size = field(asset, "size");
    const digest = field(asset, "digest");
    const sha = typeof digest === "string" ? /^sha256:([0-9a-f]{64})$/i.exec(digest) : null;
    if (typeof url === "string" && typeof size === "number" && size > 0 && sha)
      installer = { name: wanted, url, size, sha256: (sha[1] as string).toLowerCase() };
  }
  return {
    version,
    notes: typeof body === "string" ? body.trim() : "",
    page: typeof page === "string" ? page : "",
    installer,
  };
}
