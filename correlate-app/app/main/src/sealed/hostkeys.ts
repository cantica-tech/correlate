/**
 * The SSH keys an export makes on the Sumps' hosts (FR-000455, FR-000458,
 * ADR-000013): a new Ed25519 key per export and host, its public half added
 * to the host's `authorized_keys` with a comment naming the export, and
 * proved by a login before it goes into a file. The comment is the only
 * record of it, so what is listed is what the host accepts, whichever app or
 * computer exported it. Only lines with that comment are ever removed.
 */
import { generateKeyPairSync, randomBytes } from "node:crypto";
import type { SumpEntry } from "../catalog/catalog.js";
import { privateKeyFrom, publicKeyLine } from "../identity/sshkey.js";
import { sshTargetOf } from "../provision/manage.js";
import type { RemoteContext } from "../provision/remote.js";
import { connectSsh, type RemoteShell, type SshTarget, shellQuote } from "../provision/ssh.js";

/** What an exported key's comment starts with, before the export's ID. */
const COMMENT = "correlate-export-";
const EXPORT_ID = /^[0-9a-f]{12}$/;
const LINE = /^ssh-ed25519 (\S+) correlate-export-([0-9a-f]{12}) (\d{4}-\d{2}-\d{2}) ?(.*)$/;

/** What reaching a host needs. */
export type HostContext = Pick<RemoteContext, "vault" | "connect" | "logger">;
/** A Sump's address and key, as the catalog has them. */
export type HostEntry = Pick<SumpEntry, "sshTarget" | "sshPort" | "sshKeyId" | "hostKey">;

/** An export: the ID its keys are found by. */
export interface ExportMark {
  id: string;
  project: string;
  at: Date;
}

/** A key a host accepts from an export. */
export interface ExportedKey {
  /** The export's ID. */
  id: string;
  /** The day it was made, `YYYY-MM-DD`. */
  made: string;
  /** The project exported, as its name could be written. */
  project: string;
  /** This app itself reaches the host with it: revoking it here would cut the app off. */
  own: boolean;
}

/** A new export's ID. */
export const newExportId = (): string => randomBytes(6).toString("hex");

/** A project's name in a comment: one line of plain characters. */
const plain = (name: string): string =>
  name
    .normalize("NFKD")
    .replace(/[^A-Za-z0-9._ -]/g, "")
    .trim()
    .slice(0, 60);

/** The file, a link followed: many hosts keep it elsewhere. */
const FILE =
  'f=$(readlink -f "$HOME/.ssh/authorized_keys" 2>/dev/null); [ -n "$f" ] || f="$HOME/.ssh/authorized_keys"';

/** Adds the line on standard input, on a line of its own. */
const ADD = [
  'umask 077; mkdir -p "$HOME/.ssh" || exit 1',
  FILE,
  'if [ -s "$f" ] && [ -n "$(tail -c 1 "$f")" ]; then echo >> "$f" || exit 1; fi',
  'cat >> "$f"',
].join("; ");

/** Lists the lines of every export. */
const LIST = `${FILE}; [ -f "$f" ] || exit 0; grep "${COMMENT}" "$f"; [ $? -le 1 ]`;

/** Takes export `id`'s lines out: a copy changed beside the file, then put in its place. */
function removal(id: string): string {
  return [
    FILE,
    '[ -f "$f" ] || exit 0',
    't="$f.correlate.$$"; cp -p "$f" "$t" || exit 1',
    `grep -v " ${COMMENT}${id} " "$f" > "$t"`,
    'if [ $? -gt 1 ]; then rm -f "$t"; exit 1; fi',
    'mv -f "$t" "$f"',
  ].join("; ");
}

async function run(shell: RemoteShell, script: string, input?: string): Promise<string> {
  const r = await shell.exec(`sh -c ${shellQuote(script)}`, {
    timeoutMs: 30_000,
    ...(input === undefined ? {} : { input }),
  });
  if (r.timedOut) throw new Error("its host did not answer in time");
  if (r.code !== 0) throw new Error((r.stderr || r.stdout || `exit ${r.code}`).trim());
  return r.stdout;
}

async function on<T>(
  ctx: HostContext,
  target: SshTarget,
  work: (shell: RemoteShell) => Promise<T>,
): Promise<T> {
  const shell = await (ctx.connect ?? connectSsh)(target);
  try {
    return await work(shell);
  } finally {
    shell.close();
  }
}

/** One host for several Sumps: the same user, address and port. */
export function hostOfEntry(entry: HostEntry): string {
  return `${(entry.sshTarget ?? "").toLowerCase()}:${entry.sshPort ?? 22}`;
}

/** Log in to a Sump's host and leave; throws with the reason when it cannot. */
export async function reachHost(ctx: HostContext, entry: HostEntry): Promise<void> {
  await on(ctx, sshTargetOf(ctx, entry), async () => undefined);
}

/**
 * Make a key for `entry`'s host and have the host accept it, proved by a
 * login with it; returned as PEM. One that does not log in is taken out again.
 */
export async function addExportKey(
  ctx: HostContext,
  entry: HostEntry,
  mark: ExportMark,
): Promise<string> {
  const pem = generateKeyPairSync("ed25519").privateKey.export({
    type: "pkcs8",
    format: "pem",
  }) as string;
  const key = privateKeyFrom(pem);
  const comment = `${COMMENT}${mark.id} ${mark.at.toISOString().slice(0, 10)} ${plain(mark.project)}`;
  const target = sshTargetOf(ctx, entry);
  try {
    await on(ctx, target, (shell) => run(shell, ADD, `${publicKeyLine(key, comment)}\n`));
    await on(ctx, { ...target, key }, async () => undefined);
  } catch (error) {
    await removeExportKey(ctx, entry, mark.id).catch(() => {
      (ctx.logger ?? console).warn(`export ${mark.id}: its key may be left on ${target.host}`);
    });
    throw error;
  }
  return pem;
}

/** Take the keys of export `id` off `entry`'s host. */
export async function removeExportKey(
  ctx: HostContext,
  entry: HostEntry,
  id: string,
): Promise<void> {
  if (!EXPORT_ID.test(id)) throw new Error("That is not an exported key.");
  await on(ctx, sshTargetOf(ctx, entry), (shell) => run(shell, removal(id)));
}

/** The exported keys `entry`'s host accepts, the newest first. */
export async function listExportKeys(ctx: HostContext, entry: HostEntry): Promise<ExportedKey[]> {
  const target = sshTargetOf(ctx, entry);
  const mine = publicKeyLine(target.key).split(" ")[1];
  const text = await on(ctx, target, (shell) => run(shell, LIST));
  return text
    .split("\n")
    .flatMap((line) => {
      const m = LINE.exec(line.trim());
      return m
        ? [{ id: m[2] as string, made: m[3] as string, project: m[4] ?? "", own: m[1] === mine }]
        : [];
    })
    .sort((a, b) => b.made.localeCompare(a.made));
}
