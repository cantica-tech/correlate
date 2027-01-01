/**
 * The tar inside an encrypted project file (FR-000454-sJpO9KMY): plain files
 * only, written as ustar with a PAX record for a name ustar cannot hold, and
 * read one entry at a time, so a file is never held whole in memory. Links,
 * devices and anything else are refused.
 */
import { ArchiveError } from "../store/archive.js";

const BLOCK = 512;
/** The most a PAX record may hold: a path, no more. */
const PAX_MAX = 64 * 1024;

/** A file to write: its name in the tar, its exact size and its bytes. */
export interface TarFile {
  name: string;
  size: number;
  body: AsyncIterable<Buffer> | Iterable<Buffer>;
}

/** A file's header block. */
function header(name: string, size: number, type: "0" | "x"): Buffer {
  const block = Buffer.alloc(BLOCK);
  block.write(name, 0, 100, "utf8");
  block.write("0000600\0", 100);
  block.write("0000000\0", 108);
  block.write("0000000\0", 116);
  block.write(`${size.toString(8).padStart(11, "0")}\0`, 124);
  block.write("00000000000\0", 136);
  block.write("        ", 148);
  block.write(type, 156);
  block.write("ustar\u000000", 257);
  let sum = 0;
  for (const byte of block) sum += byte;
  block.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148);
  return block;
}

const padding = (size: number): Buffer => Buffer.alloc((BLOCK - (size % BLOCK)) % BLOCK);

/** One PAX record: its own length, in the record, counted. */
function paxRecord(key: string, value: string): Buffer {
  const rest = Buffer.from(` ${key}=${value}\n`, "utf8");
  let length = rest.length + 1;
  while (String(length).length + rest.length !== length)
    length = String(length).length + rest.length;
  return Buffer.concat([Buffer.from(String(length)), rest]);
}

/** The tar's bytes. A file whose body is not its size throws. */
export async function* writeTar(
  files: AsyncIterable<TarFile> | Iterable<TarFile>,
): AsyncGenerator<Buffer, void, void> {
  for await (const file of files) {
    if (Buffer.byteLength(file.name) > 100 || /[^\x20-\x7e]/.test(file.name)) {
      const record = paxRecord("path", file.name);
      yield header("pax", record.length, "x");
      yield record;
      yield padding(record.length);
      yield header("long-name", file.size, "0");
    } else yield header(file.name, file.size, "0");
    let written = 0;
    for await (const chunk of file.body) {
      written += chunk.length;
      yield chunk;
    }
    if (written !== file.size) throw new Error(`${file.name} changed while it was read`);
    yield padding(file.size);
  }
  yield Buffer.alloc(BLOCK * 2);
}

/** Bytes taken from a stream in the lengths asked. */
class Bytes {
  private readonly source: AsyncIterator<Buffer>;
  private held: Buffer = Buffer.alloc(0);

  constructor(source: AsyncIterable<Buffer>) {
    this.source = source[Symbol.asyncIterator]();
  }

  /** Up to `most` bytes, whatever is there; null at the end. */
  async some(most: number): Promise<Buffer | null> {
    while (this.held.length === 0) {
      const next = await this.source.next();
      if (next.done) return null;
      this.held = next.value;
    }
    const given = this.held.subarray(0, most);
    this.held = this.held.subarray(given.length);
    return given;
  }

  /** Exactly `length` bytes. */
  async exactly(length: number): Promise<Buffer> {
    const parts: Buffer[] = [];
    for (let left = length; left > 0; ) {
      const part = await this.some(left);
      if (!part) throw new ArchiveError("it ends early");
      parts.push(part);
      left -= part.length;
    }
    return Buffer.concat(parts);
  }
}

const octal = (field: Buffer): number => {
  const text = field
    .toString("latin1")
    .replace(/[\0 ]+$/, "")
    .trim();
  if (!/^[0-7]+$/.test(text)) throw new ArchiveError("its content is damaged");
  return Number.parseInt(text, 8);
};
const nameIn = (field: Buffer): string => {
  const end = field.indexOf(0);
  return field.subarray(0, end === -1 ? field.length : end).toString("utf8");
};

/** The `path` of a PAX record, or undefined. */
function paxPath(record: Buffer): string | undefined {
  let path: string | undefined;
  for (let at = 0; at < record.length; ) {
    const space = record.indexOf(0x20, at);
    const length = Number(record.subarray(at, space).toString("latin1"));
    if (space < 0 || !Number.isInteger(length) || length <= 0 || at + length > record.length)
      throw new ArchiveError("its content is damaged");
    const pair = record.subarray(space + 1, at + length - 1).toString("utf8");
    const equals = pair.indexOf("=");
    if (pair.slice(0, equals) === "path") path = pair.slice(equals + 1);
    at += length;
  }
  return path;
}

/**
 * Read a tar: `take` is given each file, in order, and its body, which it
 * need not read to the end. The source is read to its own end, so what
 * checks it there (the last chunk, the gzip's checksum) is always reached.
 */
export async function readTar(
  source: AsyncIterable<Buffer>,
  take: (name: string, size: number, body: AsyncGenerator<Buffer, void, void>) => Promise<void>,
): Promise<void> {
  const bytes = new Bytes(source);
  let long: string | undefined;
  for (;;) {
    const block = await bytes.exactly(BLOCK);
    if (block.every((b) => b === 0)) break;
    const sum = octal(block.subarray(148, 156));
    let counted = 0;
    block.forEach((b, i) => {
      counted += i >= 148 && i < 156 ? 0x20 : b;
    });
    if (sum !== counted) throw new ArchiveError("its content is damaged");
    const size = octal(block.subarray(124, 136));
    const type = String.fromCharCode(block[156] ?? 0);
    const prefix = nameIn(block.subarray(345, 500));
    const short = nameIn(block.subarray(0, 100));
    if (type === "x") {
      if (size > PAX_MAX) throw new ArchiveError("its content is damaged");
      long = paxPath(await bytes.exactly(size));
      await bytes.exactly(padding(size).length);
      continue;
    }
    const name = long ?? (prefix ? `${prefix}/${short}` : short);
    long = undefined;
    if (type === "1" || type === "2") throw new ArchiveError(`${name} is a link`);
    if (type !== "0" && type !== "\0") throw new ArchiveError(`${name} is not a file`);
    let left = size;
    async function* body(): AsyncGenerator<Buffer, void, void> {
      while (left > 0) {
        const part = await bytes.some(left);
        if (!part) throw new ArchiveError("it ends early");
        left -= part.length;
        yield part;
      }
    }
    await take(name, size, body());
    for await (const _rest of body());
    await bytes.exactly(padding(size).length);
  }
  for (let rest = await bytes.some(BLOCK); rest; rest = await bytes.some(BLOCK))
    if (rest.some((b) => b !== 0)) throw new ArchiveError("its content is damaged");
}
