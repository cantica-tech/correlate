/**
 * The encryption of a project file (FR-000454-sJpO9KMY, ADR-000013): a clear
 * header (the format, its version, the cipher, a salt; nothing of the
 * project), then the content in chunks, each AES-256-GCM under a key derived
 * from the file's own (HKDF-SHA-256). A chunk's nonce holds its place and
 * whether it is the last, and the header is authenticated with each, so a
 * chunk changed, moved or cut off, or a header changed, is refused.
 */
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { closeSync, openSync, readSync } from "node:fs";
import { open } from "node:fs/promises";
import { ArchiveError } from "../store/archive.js";

/** An encrypted project file's extension. */
export const SEALED_EXTENSION = "correlate-project";
/** The version this app writes, and the highest it reads. */
export const SEALED_VERSION = 1;
/** What the file starts with, before its header. */
const MAGIC = Buffer.from("correlate-project\n", "utf8");
const CIPHER = "aes-256-gcm";
/** The clear bytes in every chunk but the last. */
export const CHUNK_BYTES = 1024 * 1024;
const TAG_BYTES = 16;
const HEADER_MAX = 4096;

/** The clear header. */
interface SealedHeader {
  version: number;
  cipher: string;
  /** Base64: what the file's key is derived with. */
  salt: string;
  /** Base64, derived from the key one way: tells a wrong key from a damaged file. */
  check: string;
}

/** The file was opened with another file's key. */
export class WrongKeyError extends ArchiveError {
  constructor() {
    super("that key does not open it");
    this.name = "WrongKeyError";
  }
}

function derive(key: Buffer, salt: Buffer, what: "content" | "check", length: number): Buffer {
  return Buffer.from(hkdfSync("sha256", key, salt, `correlate-project v1 ${what}`, length));
}

/** The nonce of chunk `index`: the key is this file's alone, so none is ever used twice. */
function nonce(index: number, last: boolean): Buffer {
  const iv = Buffer.alloc(12);
  iv.writeUInt32BE(index, 7);
  iv[11] = last ? 1 : 0;
  return iv;
}

/** `source` encrypted under `key`: the file's bytes, in order. */
export async function* seal(
  source: AsyncIterable<Buffer>,
  key: Buffer,
): AsyncGenerator<Buffer, void, void> {
  const salt = randomBytes(32);
  const header: SealedHeader = {
    version: SEALED_VERSION,
    cipher: CIPHER,
    salt: salt.toString("base64"),
    check: derive(key, salt, "check", 16).toString("base64"),
  };
  const text = Buffer.from(JSON.stringify(header), "utf8");
  const length = Buffer.alloc(2);
  length.writeUInt16BE(text.length);
  const clear = Buffer.concat([MAGIC, length, text]);
  yield clear;
  const contentKey = derive(key, salt, "content", 32);
  let index = 0;
  const box = (chunk: Buffer, last: boolean): Buffer => {
    const cipher = createCipheriv(CIPHER, contentKey, nonce(index++, last));
    cipher.setAAD(clear);
    return Buffer.concat([cipher.update(chunk), cipher.final(), cipher.getAuthTag()]);
  };
  let held: Buffer[] = [];
  let size = 0;
  for await (const piece of source) {
    held.push(piece);
    size += piece.length;
    // The last chunk is only known at the end: a full one is kept until more comes.
    if (size <= CHUNK_BYTES) continue;
    let all = Buffer.concat(held);
    while (all.length > CHUNK_BYTES) {
      yield box(all.subarray(0, CHUNK_BYTES), false);
      all = all.subarray(CHUNK_BYTES);
    }
    held = [all];
    size = all.length;
  }
  yield box(Buffer.concat(held), true);
}

/** Whether `file` is an encrypted project file, whatever it is named. */
export function isSealed(file: string): boolean {
  let fd: number;
  try {
    fd = openSync(file, "r");
  } catch (error) {
    throw new ArchiveError(`it could not be read (${(error as Error).message})`);
  }
  try {
    const start = Buffer.alloc(MAGIC.length);
    return readSync(fd, start, 0, start.length, 0) === start.length && start.equals(MAGIC);
  } catch (error) {
    throw new ArchiveError(`it could not be read (${(error as Error).message})`);
  } finally {
    closeSync(fd);
  }
}

function headerOf(text: string): SealedHeader {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new ArchiveError("its header is damaged");
  }
  const h = (raw ?? {}) as Partial<SealedHeader>;
  if (typeof h.version !== "number") throw new ArchiveError("its header is damaged");
  if (h.version > SEALED_VERSION)
    throw new ArchiveError(`it was made by a newer correlate-app (version ${h.version})`);
  if (
    h.version !== SEALED_VERSION ||
    h.cipher !== CIPHER ||
    typeof h.salt !== "string" ||
    typeof h.check !== "string"
  )
    throw new ArchiveError("its header is damaged");
  return h as SealedHeader;
}

/** The content of `file`, decrypted under `key`; each chunk is authenticated before it is given. */
export async function* unseal(file: string, key: Buffer): AsyncGenerator<Buffer, void, void> {
  const handle = await open(file, "r");
  try {
    const { size } = await handle.stat();
    let at = 0;
    const read = async (length: number): Promise<Buffer> => {
      const buffer = Buffer.alloc(length);
      let done = 0;
      while (done < length) {
        const { bytesRead } = await handle.read(buffer, done, length - done, at + done);
        if (bytesRead === 0) throw new ArchiveError("it ends early");
        done += bytesRead;
      }
      at += length;
      return buffer;
    };
    const magic = await read(MAGIC.length);
    if (!magic.equals(MAGIC)) throw new ArchiveError("it is not an encrypted project file");
    const length = await read(2);
    if (length.readUInt16BE() > HEADER_MAX) throw new ArchiveError("its header is damaged");
    const text = await read(length.readUInt16BE());
    const header = headerOf(text.toString("utf8"));
    const clear = Buffer.concat([magic, length, text]);
    const salt = Buffer.from(header.salt, "base64");
    if (derive(key, salt, "check", 16).toString("base64") !== header.check)
      throw new WrongKeyError();
    const contentKey = derive(key, salt, "content", 32);
    for (let index = 0; ; index++) {
      const left = size - at;
      const last = left <= CHUNK_BYTES + TAG_BYTES;
      if (left < TAG_BYTES) throw new ArchiveError("it ends early");
      const boxed = await read(last ? left : CHUNK_BYTES + TAG_BYTES);
      const decipher = createDecipheriv(CIPHER, contentKey, nonce(index, last));
      decipher.setAAD(clear);
      decipher.setAuthTag(boxed.subarray(boxed.length - TAG_BYTES));
      let chunk: Buffer;
      try {
        chunk = Buffer.concat([
          decipher.update(boxed.subarray(0, boxed.length - TAG_BYTES)),
          decipher.final(),
        ]);
      } catch {
        throw new ArchiveError("it is damaged or was changed");
      }
      yield chunk;
      if (last) return;
    }
  } finally {
    await handle.close();
  }
}
