/**
 * The calls the Phase 4 screens use to add and manage Sumps: `sump:plan`,
 * `sump:provisionLocal`, `sump:provisionRemote` (REQ-000014-sJpO9KMY), and
 * `sump:list`, `sump:rename`, `sump:replaceKey`, `sump:switch`,
 * `sump:uninstall` (REQ-000015-sJpO9KMY), and `sump:audit`
 * (REQ-000017-sJpO9KMY); `sump:identityKey` (the app's own public key, for a
 * host's `authorized_keys`) and `sump:chooseFile` (an SSH key or an image
 * file, by the system's dialog) for the Add Log Sump dialog (REQ-000058-sJpO9KMY).
 * Either provisioning call may name a template (`template`), set up on the
 * new Sump once it is added (REQ-000114-sJpO9KMY). `sump:join` joins the
 * host's running shared Sump that Add Log Sump… found (FR-000368-sJpO9KMY),
 * or, with `accessKey`, a private Sump (FR-000377-sJpO9KMY); `sump:freePorts`
 * answers the next free ports on a host for a private Sump (FR-000375).
 * Each answers with a result object and never throws; the calling window is
 * the one a new Sump may become active in, and only when the call asks for
 * it (`switchTo`), once the Sump is connected (cttc BUG-000006-uKKrzikI).
 */

import { existsSync, readFileSync, statSync } from "node:fs";
import { identityPublicKey } from "../identity/identity.js";
import type { IpcEventLike, IpcMainLike } from "../sump/ipc.js";
import { joinLocal, provisionLocal } from "./local.js";
import { renameSump, replaceSshKey, switchSump, uninstallSump } from "./manage.js";
import { checkRemoteDetails, DetailsError, startupPlan } from "./plan.js";
import { reconnectRemote } from "./reconnect.js";
import { checkImageChoice, hostFreePorts, provisionRemote, type RemoteContext } from "./remote.js";
import { ProvisionError } from "./runner.js";

export const PLAN_CHANNEL = "sump:plan";
export const PROVISION_LOCAL_CHANNEL = "sump:provisionLocal";
export const PROVISION_REMOTE_CHANNEL = "sump:provisionRemote";
export const LIST_CHANNEL = "sump:list";
export const RENAME_CHANNEL = "sump:rename";
export const REPLACE_KEY_CHANNEL = "sump:replaceKey";
export const SWITCH_CHANNEL = "sump:switch";
export const UNINSTALL_CHANNEL = "sump:uninstall";
export const AUDIT_CHANNEL = "sump:audit";
export const IDENTITY_KEY_CHANNEL = "sump:identityKey";
export const CHOOSE_FILE_CHANNEL = "sump:chooseFile";
export const JOIN_CHANNEL = "sump:join";
export const FREE_PORTS_CHANNEL = "sump:freePorts";

/** The most an access key may hold: far above the Sump's 32 characters. */
const ACCESS_KEY_MAX = 256;

/** The most an SSH key file may hold. */
const KEY_FILE_MAX = 64 * 1024;

/** What the Add Log Sump dialog's file choosers ask the system's dialog for. */
export type FileKind = "key" | "image";

/**
 * The selected project's hold on Sumps (br-PROJ-000004-sJpO9KMY,
 * br-SUMP-000010-sJpO9KMY; FEAT-000070-sJpO9KMY's decision): a Sump of
 * another project is never listed or switched to; a Sump chosen or made
 * joins, or is selected in, the selected project.
 */
export interface SumpProjects {
  /** Whether a window may be on `id`; when not, why (the project that has it). */
  check(id: string): { ok: true } | { ok: false; message: string };
  /** A Sump the window moved to, or one just made. */
  chosen(id: string): void;
}

/** The provisioning calls' extra needs: the system's file dialog, the projects. */
export interface ProvisionIpcExtras {
  /** The system's open dialog for `kind`: the path, or null when cancelled. */
  chooseFile?: (event: IpcEventLike, kind: FileKind) => Promise<string | null>;
  projects?: SumpProjects;
  /**
   * Sets a template up on a Sump just added, in the background
   * (REQ-000114-sJpO9KMY): when Add Log Sump… sends `template`.
   */
  applyTemplate?: (sumpId: string, templateId: string) => Promise<void>;
  /**
   * Keep a new Sump's identity from its `/health` (br-PROJ-000008-sJpO9KMY):
   * at provisioning, whatever was kept for that catalog ID before.
   */
  learnIdentity?: (sumpId: string) => Promise<void>;
}

/** An SSH key file's contents, read here (the window never reads files). */
export function readKeyFile(file: string): string {
  if (!existsSync(file)) throw new ProvisionError("check", `There is no file ${file}.`);
  if (statSync(file).size > KEY_FILE_MAX) {
    throw new ProvisionError("check", "That file is too large to be an SSH private key.");
  }
  return readFileSync(file, "utf8");
}

/** Answer the provisioning calls with `ctx`. */
export function registerProvisionIpc(
  ipcMain: IpcMainLike,
  ctx: RemoteContext,
  extras: ProvisionIpcExtras = {},
): void {
  const windowOf = (event: IpcEventLike) => event?.sender?.id;
  ipcMain.handle(PLAN_CHANNEL, () => startupPlan(ctx.catalog, ctx.run));
  /** After a new Sump's first connect, audit the others (br-SUMP-000005-sJpO9KMY). */
  const audited = <T extends { ok: boolean }>(result: T, template?: unknown): T => {
    if (result.ok) {
      ctx.afterConnect?.();
      const id = (result as { id?: unknown }).id;
      if (typeof id === "string") {
        extras.projects?.chosen(id);
        void extras.learnIdentity?.(id);
        // A template's streams and events: set up after the answer, said in the feed.
        if (typeof template === "string" && template) void extras.applyTemplate?.(id, template);
      }
    }
    return result;
  };
  ipcMain.handle(PROVISION_LOCAL_CHANNEL, async (event, message) => {
    const m = (message ?? {}) as { switchTo?: unknown; template?: unknown };
    return audited(
      await provisionLocal(ctx, {
        windowId: windowOf(event),
        switchTo: m.switchTo === true,
      }),
      m.template,
    );
  });
  ipcMain.handle(AUDIT_CHANNEL, async () => {
    if (!ctx.audit) return { ok: false, step: "check", message: "no audit here" };
    return { ok: true, results: await ctx.audit() };
  });
  // The Sumps a picker shows: live catalog Sumps with their lifecycle state
  // and whether the calling window is on them (br-SUMP-000010-sJpO9KMY). A
  // sub-Sump is never one: it shows under its parent (FR-000324-sJpO9KMY).
  ipcMain.handle(LIST_CHANNEL, (event) => {
    const current = ctx.active?.get(windowOf(event) ?? -1);
    const listed = (ctx.catalog?.list() ?? []).filter(
      (e) => e.kind !== "child" && (extras.projects?.check(e.id).ok ?? true),
    );
    return listed.map((e) => ({
      id: e.id,
      name: e.name,
      kind: e.kind,
      sshTarget: e.sshTarget,
      sshPort: e.sshPort,
      sumpPort: e.sumpPort,
      // Where a remote Sump is reached on this machine: its forward.
      forwardUrl: e.kind === "remote" ? ctx.forwards?.urlOf(e.id) : undefined,
      state: ctx.lifecycle.get(e.id)?.state ?? "unreachable",
      current: e.id === current,
    }));
  });
  ipcMain.handle(RENAME_CHANNEL, (_event, message) => {
    const m = (message ?? {}) as { id?: unknown; name?: unknown };
    return renameSump(ctx, String(m.id ?? ""), m.name);
  });
  ipcMain.handle(REPLACE_KEY_CHANNEL, (_event, message) => {
    const m = (message ?? {}) as { id?: unknown; keyPem?: unknown };
    if (typeof m.keyPem !== "string")
      return { ok: false, step: "check", message: "keyPem is needed" };
    return replaceSshKey(ctx, String(m.id ?? ""), m.keyPem);
  });
  ipcMain.handle(SWITCH_CHANNEL, async (event, message) => {
    const m = (message ?? {}) as { id?: unknown };
    const window = windowOf(event);
    if (window === undefined) return { ok: false, step: "check", message: "no window" };
    const id = String(m.id ?? "");
    const allowed = extras.projects?.check(id) ?? { ok: true };
    if (!allowed.ok) return { ok: false, step: "check", message: allowed.message };
    const result = await switchSump(ctx, window, id);
    if (result.ok) extras.projects?.chosen(id);
    return result;
  });
  ipcMain.handle(UNINSTALL_CHANNEL, (_event, message) => {
    const m = (message ?? {}) as { id?: unknown; confirmed?: unknown };
    return uninstallSump(ctx, String(m.id ?? ""), { confirmed: m.confirmed === true });
  });
  ipcMain.handle(IDENTITY_KEY_CHANNEL, () => {
    const vault = ctx.vault;
    if (!vault) return { ok: false, message: "the key vault is not available" };
    try {
      if (vault.state === "none" && !vault.needsPassphrase()) vault.create();
      if (vault.state !== "unlocked") return { ok: false, message: "the key vault is locked" };
      return { ok: true, publicKey: identityPublicKey(vault) };
    } catch (error) {
      return { ok: false, message: (error as Error).message };
    }
  });
  ipcMain.handle(CHOOSE_FILE_CHANNEL, async (event, kind) => {
    if (kind !== "key" && kind !== "image") return null;
    return (await extras.chooseFile?.(event, kind)) ?? null;
  });
  // The next free ports on a host, for a private Sump (FR-000375-sJpO9KMY).
  ipcMain.handle(FREE_PORTS_CHANNEL, async (_event, message) => {
    const m = (message ?? {}) as { keyPem?: unknown; keyFile?: unknown };
    try {
      const details = checkRemoteDetails(message);
      const keyPem =
        typeof m.keyFile === "string" && m.keyFile
          ? readKeyFile(m.keyFile)
          : typeof m.keyPem === "string" && m.keyPem.trim()
            ? m.keyPem
            : undefined;
      return await hostFreePorts(ctx, details, keyPem);
    } catch (error) {
      if (error instanceof DetailsError || error instanceof ProvisionError)
        return {
          ok: false,
          step: "check",
          message: error instanceof ProvisionError ? error.reason : error.message,
        };
      return { ok: false, step: "find free ports", message: (error as Error).message };
    }
  });
  ipcMain.handle(PROVISION_REMOTE_CHANNEL, async (event, message) => {
    const m = (message ?? {}) as {
      keyPem?: unknown;
      keyFile?: unknown;
      image?: unknown;
      switchTo?: unknown;
      template?: unknown;
    };
    try {
      const details = checkRemoteDetails(message);
      const image = checkImageChoice(m.image, existsSync);
      const keyPem =
        typeof m.keyFile === "string" && m.keyFile
          ? readKeyFile(m.keyFile)
          : typeof m.keyPem === "string" && m.keyPem.trim()
            ? m.keyPem
            : undefined;
      return audited(
        await provisionRemote(ctx, details, {
          keyPem,
          image,
          windowId: windowOf(event),
          switchTo: m.switchTo === true,
        }),
        m.template,
      );
    } catch (error) {
      if (error instanceof DetailsError)
        return { ok: false, step: "check", message: error.message };
      if (error instanceof ProvisionError)
        return { ok: false, step: error.step, message: error.reason };
      return { ok: false, step: "provision", message: (error as Error).message };
    }
  });
  // Join the host's running shared Sump (br-SUMP-000013-sJpO9KMY,
  // FR-000368-sJpO9KMY): this machine's key is added as one of its users,
  // then it joins the window's project as a new Sump does.
  ipcMain.handle(JOIN_CHANNEL, async (event, message) => {
    const m = (message ?? {}) as {
      keyPem?: unknown;
      keyFile?: unknown;
      switchTo?: unknown;
      local?: unknown;
      sumpPort?: unknown;
      accessKey?: unknown;
    };
    // This machine's running Sump (FR-000368-sJpO9KMY): no SSH, its port only.
    if (m.local === true) {
      const port = m.sumpPort;
      if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535)
        return { ok: false, step: "check", message: "The Sump port must be from 1 to 65535." };
      return audited(
        await joinLocal(ctx, {
          sumpPort: port,
          windowId: windowOf(event),
          switchTo: m.switchTo === true,
        }),
      );
    }
    try {
      const details = checkRemoteDetails(message);
      const keyPem =
        typeof m.keyFile === "string" && m.keyFile
          ? readKeyFile(m.keyFile)
          : typeof m.keyPem === "string" && m.keyPem.trim()
            ? m.keyPem
            : undefined;
      const accessKey = typeof m.accessKey === "string" ? m.accessKey.trim() : "";
      if (accessKey.length > ACCESS_KEY_MAX)
        return { ok: false, step: "check", message: "That is not an access key." };
      const result = await reconnectRemote(ctx, details, {
        keyPem,
        joining: true,
        ...(accessKey ? { accessKey } : {}),
      });
      const windowId = windowOf(event);
      if (result.ok && m.switchTo === true && windowId !== undefined && ctx.active) {
        ctx.active.set(windowId, result.id);
      }
      return audited(result);
    } catch (error) {
      if (error instanceof DetailsError)
        return { ok: false, step: "check", message: error.message };
      return { ok: false, step: "join", message: (error as Error).message };
    }
  });
}
