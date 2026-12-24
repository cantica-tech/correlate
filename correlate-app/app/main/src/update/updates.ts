/**
 * Updates from published releases (FEAT-000102-sJpO9KMY, br-BUILD-000011-sJpO9KMY):
 * the app's update state, the checks (at start, then daily, and on demand)
 * and, once the user confirms, the installer's download, checked against
 * the release's size and SHA-256 digest before it is opened.
 *
 * Nothing is downloaded or opened without the user's confirmation: a check
 * only says a newer release exists. The installer is opened for the user to
 * finish (the installers are unsigned, so the app does not replace itself).
 */
import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { chmod, mkdir, rename, rm } from "node:fs/promises";
import path from "node:path";
import { type NewerRelease, RELEASES_URL, readRelease } from "./release.js";

/** What the app knows of updates, as the window shows it. */
export type UpdateState =
  | { status: "idle"; appVersion: string }
  | { status: "checking"; appVersion: string }
  | { status: "current"; appVersion: string }
  | { status: "available"; appVersion: string; release: NewerRelease }
  | {
      status: "downloading";
      appVersion: string;
      release: NewerRelease;
      received: number;
      total: number;
    }
  | { status: "downloaded"; appVersion: string; release: NewerRelease; file: string }
  | { status: "failed"; appVersion: string; message: string; release?: NewerRelease };

/** A download's body, read chunk by chunk. */
export interface Body {
  [Symbol.asyncIterator](): AsyncIterator<Uint8Array>;
}

/** The part of `fetch`'s answer used here. */
export interface FetchAnswer {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
  body: Body | null;
}

/** How an installer is opened for the user, by system. */
export interface Opener {
  /** Open a file with the system (a DMG mounts, an installer runs); answers an error text or "". */
  openPath(file: string): Promise<string>;
  /** Show a file in its folder. */
  showItemInFolder(file: string): void;
}

/** What the updates need from the app. */
export interface UpdatesDeps {
  appVersion: string;
  platform: string;
  arch: string;
  /** The HTTP call; the global `fetch` by default (tests give their own). */
  fetch?: (url: string, init?: { headers?: Record<string, string> }) => Promise<FetchAnswer>;
  /** The folder installers download to. */
  downloads: () => string;
  opener: Opener;
  /** Tell every window the state changed. */
  changed: (state: UpdateState) => void;
  /**
   * Where the release is read; GitHub's latest release by default. Only a
   * development build or a test sets it (`CORRELATE_RELEASES_URL`): its
   * origin is then allowed too.
   */
  url?: string;
  log?: (text: string) => void;
}

/** The only hosts the updates connect to, over HTTPS (br-CONN-000008-sJpO9KMY as narrowed). */
export const RELEASE_HOSTS: readonly string[] = ["api.github.com", "github.com"];

/**
 * Whether the updates may connect to `url`: HTTPS to GitHub's API or
 * release downloads, or the origin of a release URL set for a test.
 */
export function allowedUrl(url: string, testUrl?: string): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (testUrl && u.origin === new URL(testUrl).origin) return true;
  return u.protocol === "https:" && RELEASE_HOSTS.includes(u.hostname);
}

/** How long after start the first check runs. */
export const FIRST_CHECK_MS = 30_000;
/** How often the check runs after that. */
export const CHECK_EVERY_MS = 24 * 60 * 60_000;

/**
 * Open a downloaded installer for the user: with the system on macOS (the
 * DMG mounts) and Windows (the installer runs); on Linux the AppImage is
 * made executable and shown in its folder, to be started in place of the
 * running one. Answers an error text, or "" when opened.
 */
export async function openInstaller(
  file: string,
  platform: string,
  opener: Opener,
): Promise<string> {
  if (platform === "linux") {
    await chmod(file, 0o755);
    opener.showItemInFolder(file);
    return "";
  }
  return opener.openPath(file);
}

/** The app's updates: one per app. */
export class Updates {
  private current: UpdateState;
  private timers: ReturnType<typeof setTimeout>[] = [];

  constructor(private readonly deps: UpdatesDeps) {
    this.current = { status: "idle", appVersion: deps.appVersion };
  }

  /** One HTTP call, to an allowed URL only. */
  private get(url: string, headers: Record<string, string>): Promise<FetchAnswer> {
    if (!allowedUrl(url, this.deps.url))
      return Promise.reject(new Error(`${url} is not a GitHub release address`));
    const call = this.deps.fetch ?? (globalThis.fetch as unknown as UpdatesDeps["fetch"]);
    if (!call) return Promise.reject(new Error("no HTTP client here"));
    return call(url, { headers });
  }

  /** The state now. */
  state(): UpdateState {
    return this.current;
  }

  private set(state: UpdateState): void {
    this.current = state;
    this.deps.changed(state);
  }

  /** Check at start (after `first` ms) and then every `every` ms. */
  start(first = FIRST_CHECK_MS, every = CHECK_EVERY_MS): void {
    this.stop();
    const later = () => {
      void this.check();
      const timer = setInterval(() => void this.check(), every);
      timer.unref?.();
      this.timers.push(timer);
    };
    const timer = setTimeout(later, first);
    timer.unref?.();
    this.timers.push(timer);
  }

  /** Stop the checks. */
  stop(): void {
    for (const timer of this.timers) clearTimeout(timer);
    this.timers = [];
  }

  /**
   * Read the latest published release. A download under way or done is
   * kept; otherwise the state becomes `available`, `current` or `failed`.
   */
  async check(): Promise<UpdateState> {
    const busy = this.current.status;
    if (busy === "checking" || busy === "downloading" || busy === "downloaded") return this.current;
    const { appVersion } = this.deps;
    this.set({ status: "checking", appVersion });
    try {
      const answer = await this.get(this.deps.url ?? RELEASES_URL, {
        Accept: "application/vnd.github+json",
        "User-Agent": "correlate-app",
      });
      // No release published yet.
      if (answer.status === 404) {
        this.set({ status: "current", appVersion });
        return this.current;
      }
      if (!answer.ok) throw new Error(`the release server answered ${answer.status}`);
      const release = readRelease(
        await answer.json(),
        appVersion,
        this.deps.platform,
        this.deps.arch,
      );
      this.set(
        release ? { status: "available", appVersion, release } : { status: "current", appVersion },
      );
    } catch (error) {
      const message = `Could not check for updates: ${(error as Error).message}`;
      this.deps.log?.(message);
      this.set({ status: "failed", appVersion, message });
    }
    return this.current;
  }

  /**
   * Download the offered release's installer, after the user confirmed,
   * check its size and SHA-256 digest, then open it. A file that does not
   * match is removed and never opened.
   */
  async download(): Promise<UpdateState> {
    const state = this.current;
    const { appVersion } = this.deps;
    if (state.status === "downloaded") return this.open();
    if (state.status !== "available" && !(state.status === "failed" && state.release))
      return this.current;
    const release = state.release as NewerRelease;
    const installer = release.installer;
    if (!installer) {
      this.set({
        status: "failed",
        appVersion,
        release,
        message: `Release ${release.version} has no installer for this system: download it from its page`,
      });
      return this.current;
    }
    const folder = this.deps.downloads();
    const file = path.join(folder, installer.name);
    const part = `${file}.part`;
    this.set({ status: "downloading", appVersion, release, received: 0, total: installer.size });
    try {
      await mkdir(folder, { recursive: true });
      const answer = await this.get(installer.url, { "User-Agent": "correlate-app" });
      if (!answer.ok || !answer.body) throw new Error(`the download answered ${answer.status}`);
      const hash = createHash("sha256");
      const out = createWriteStream(part);
      let received = 0;
      let shown = 0;
      try {
        for await (const chunk of answer.body) {
          received += chunk.length;
          if (received > installer.size)
            throw new Error("the file is larger than the release says");
          hash.update(chunk);
          if (!out.write(chunk)) await new Promise((done) => out.once("drain", done));
          // Progress at most every 1%.
          if (received - shown >= installer.size / 100) {
            shown = received;
            this.set({
              status: "downloading",
              appVersion,
              release,
              received,
              total: installer.size,
            });
          }
        }
      } finally {
        await new Promise<void>((done, fail) =>
          out.end((e?: Error | null) => (e ? fail(e) : done())),
        );
      }
      if (received !== installer.size)
        throw new Error(`the file has ${received} bytes, the release says ${installer.size}`);
      if (hash.digest("hex") !== installer.sha256)
        throw new Error("the file's SHA-256 digest does not match the release's");
      await rename(part, file);
    } catch (error) {
      await rm(part, { force: true });
      const message = `The update was not downloaded: ${(error as Error).message}`;
      this.deps.log?.(message);
      this.set({ status: "failed", appVersion, release, message });
      return this.current;
    }
    this.set({ status: "downloaded", appVersion, release, file });
    return this.open();
  }

  /** Open the downloaded installer again. */
  async open(): Promise<UpdateState> {
    const state = this.current;
    if (state.status !== "downloaded") return state;
    const error = await openInstaller(state.file, this.deps.platform, this.deps.opener).catch(
      (e: Error) => e.message,
    );
    if (error) {
      this.deps.log?.(`Could not open ${state.file}: ${error}`);
      this.set({
        status: "failed",
        appVersion: state.appVersion,
        release: state.release,
        message: `The installer was downloaded to ${state.file} but could not be opened: ${error}`,
      });
    }
    return this.current;
  }
}
