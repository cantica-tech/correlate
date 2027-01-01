/**
 * The key of an encrypted project file (FR-000454-sJpO9KMY, ADR-000013): 160
 * random bits made for that file, shown once and never kept. It is written
 * `CPK1-` and nine groups of four characters of Crockford's base32 (no I, L,
 * O or U), the last group a checksum, so a mistyped key is told apart from
 * the wrong one.
 */
import { createHash, randomBytes } from "node:crypto";

const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
/** What every key starts with: a correlate project key, version 1. */
export const KEY_PREFIX = "CPK1";
const KEY_BYTES = 20;
/** 20 bytes are 32 characters, then 4 of checksum. */
const DATA_CHARS = 32;
const CHECK_CHARS = 4;

/** A text that is not a project file's key: incomplete or mistyped. */
export class ProjectKeyError extends Error {
  override readonly name = "ProjectKeyError";
}

/** `bytes` in base32, five bits a character; its bits are a multiple of five. */
function encode(bytes: Buffer): string {
  let out = "";
  let bits = 0;
  let value = 0;
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += ALPHABET[(value >>> bits) & 31];
    }
    value &= (1 << bits) - 1;
  }
  return out;
}

/** The checksum's characters for a key's bytes. */
function checksum(bytes: Buffer): string {
  const digest = createHash("sha256").update(KEY_PREFIX).update(bytes).digest();
  return encode(digest.subarray(0, 5)).slice(0, CHECK_CHARS);
}

/** A new random key. */
export function newProjectKey(): Buffer {
  return randomBytes(KEY_BYTES);
}

/** A key as it is shown and copied. */
export function formatProjectKey(key: Buffer): string {
  const groups = (encode(key) + checksum(key)).match(/.{4}/g) ?? [];
  return [KEY_PREFIX, ...groups].join("-");
}

/**
 * Read a key as typed or pasted: case, spaces and dashes do not matter, and
 * O, I and L are read as the digits they look like. Throws
 * `ProjectKeyError` when it is incomplete or mistyped.
 */
export function parseProjectKey(text: string): Buffer {
  const typed = text.toUpperCase().replace(/[\s-]/g, "");
  if (!typed.startsWith(KEY_PREFIX))
    throw new ProjectKeyError(`A project file's key starts with ${KEY_PREFIX}.`);
  const chars = typed.slice(KEY_PREFIX.length).replace(/O/g, "0").replace(/[IL]/g, "1");
  if (chars.length !== DATA_CHARS + CHECK_CHARS)
    throw new ProjectKeyError("That key is not complete: copy it again, whole.");
  const bytes = Buffer.alloc(KEY_BYTES);
  let at = 0;
  let bits = 0;
  let value = 0;
  for (const char of chars.slice(0, DATA_CHARS)) {
    const five = ALPHABET.indexOf(char);
    if (five < 0) throw new ProjectKeyError("That key is mistyped: check it, or copy it again.");
    value = (value << 5) | five;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes[at++] = (value >>> bits) & 255;
      value &= (1 << bits) - 1;
    }
  }
  if (checksum(bytes) !== chars.slice(DATA_CHARS))
    throw new ProjectKeyError("That key is mistyped: check it, or copy it again.");
  return bytes;
}
