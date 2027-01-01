/**
 * The encrypted project file (TEST-000458, TEST-000460-sJpO9KMY; ADR-000013,
 * br-PROJ-000007): its key read as shown and refused mistyped; the file shows
 * nothing of the project; another key, a byte changed, a piece cut off or
 * added are refused; and what it holds is checked whole.
 */
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGzip } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ARCHIVE_LIMITS } from "../../store/archive.js";
import { CHUNK_BYTES, isSealed, seal, unseal, WrongKeyError } from "../box.js";
import { readSealed, type SealedPlan, writeSealed } from "../content.js";
import { formatProjectKey, newProjectKey, ProjectKeyError, parseProjectKey } from "../key.js";
import { readTar, type TarFile, writeTar } from "../tar.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "sealed-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const all = async (source: AsyncIterable<Buffer>): Promise<Buffer> => {
  const parts: Buffer[] = [];
  for await (const part of source) parts.push(part);
  return Buffer.concat(parts);
};
async function* pieces(data: Buffer, size: number): AsyncGenerator<Buffer, void, void> {
  for (let at = 0; at < data.length; at += size) yield data.subarray(at, at + size);
}
const pem = () =>
  generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" }) as string;

const YAML = `schema: correlate-project
version: 1
name: Payments
sumps:
  - label: ops@box
    remote: {target: ops@box, sshPort: 22, sumpPort: 8765}
    streams: []
    events: []
metrics: []
`;
const plan = (extra: Partial<SealedPlan> = {}): SealedPlan => ({
  yaml: YAML,
  sumps: [
    {
      hostKey: "SHA256:abc",
      private: true,
      sshKey: pem(),
      sources: {
        self: { id: "self", followed: { containers: ["api"], services: [] } },
        streams: [
          {
            id: "ssh:ops@db:22",
            kind: "ssh",
            target: "ops@db",
            port: 22,
            followed: { containers: ["postgres"], services: [] },
          },
        ],
      },
      events: [{ name: "slow", stream: "self" }],
    },
  ],
  files: [],
  appVersion: "1.2.3",
  at: new Date("2027-01-01T00:00:00Z"),
  ...extra,
});
/** A file of `entries` as they are, whatever they are. */
async function crafted(key: Buffer, entries: Record<string, string>): Promise<string> {
  const file = path.join(dir, `crafted-${randomBytes(3).toString("hex")}`);
  const files = Object.entries(entries).map(
    ([name, text]): TarFile => ({
      name,
      size: Buffer.byteLength(text),
      body: [Buffer.from(text)],
    }),
  );
  const gzip = createGzip();
  const packed = all(gzip as AsyncIterable<Buffer>);
  await pipeline(Readable.from(writeTar(files)), gzip);
  writeFileSync(file, await all(seal(pieces(await packed, 1000), key)));
  return file;
}

describe("TEST-000458-sJpO9KMY: the file's key", () => {
  it("is read back as shown, whatever its case, spaces and look-alike letters", () => {
    for (let i = 0; i < 50; i++) {
      const key = newProjectKey();
      const shown = formatProjectKey(key);
      expect(shown).toMatch(/^CPK1(-[0-9A-HJKMNP-TV-Z]{4}){9}$/);
      expect(parseProjectKey(shown)).toEqual(key);
      const body = shown.slice(4).replace(/0/g, "o").replace(/1/g, "l");
      expect(parseProjectKey(` ${shown.slice(0, 4)}${body.toLowerCase()} \n`)).toEqual(key);
    }
  });

  it("says a key is incomplete, mistyped or not one", () => {
    const shown = formatProjectKey(Buffer.alloc(20, 7));
    expect(() => parseProjectKey("hello")).toThrow(/starts with CPK1/);
    expect(() => parseProjectKey(shown.slice(0, -1))).toThrow(/not complete/);
    const other = shown[10] === "2" ? "3" : "2";
    expect(() => parseProjectKey(shown.slice(0, 10) + other + shown.slice(11))).toThrow(
      ProjectKeyError,
    );
  });
});

describe("TEST-000458-sJpO9KMY: the encryption", () => {
  const key = newProjectKey();
  it("gives back any length, whatever the pieces", async () => {
    for (const size of [0, 1, CHUNK_BYTES - 1, CHUNK_BYTES, CHUNK_BYTES + 1, 2 * CHUNK_BYTES + 9]) {
      const data = randomBytes(size);
      const file = path.join(dir, `f${size}`);
      writeFileSync(file, await all(seal(pieces(data, 300_007), key)));
      expect((await all(unseal(file, key))).equals(data)).toBe(true);
    }
  });

  it("refuses another key, a changed byte, a lost or moved chunk, and more at the end", async () => {
    const file = path.join(dir, "f");
    const boxed = await all(seal(pieces(randomBytes(3 * CHUNK_BYTES), 300_007), key));
    const refused = async (bytes: Buffer, k = key) => {
      writeFileSync(file, bytes);
      await expect(all(unseal(file, k))).rejects.toThrow(/^The archive was not imported/);
    };
    writeFileSync(file, boxed);
    await expect(all(unseal(file, newProjectKey()))).rejects.toThrow(WrongKeyError);
    const start = boxed.length - 3 * (CHUNK_BYTES + 16);
    for (const at of [start - 3, start + 5, boxed.length - 1]) {
      const changed = Buffer.from(boxed);
      changed[at] = (changed[at] as number) ^ 1;
      await refused(changed);
    }
    const chunk = (i: number) =>
      boxed.subarray(start + i * (CHUNK_BYTES + 16), start + (i + 1) * (CHUNK_BYTES + 16));
    const head = boxed.subarray(0, start);
    await refused(Buffer.concat([head, chunk(0), chunk(1)]));
    await refused(Buffer.concat([head, chunk(1), chunk(0), chunk(2)]));
    await refused(Buffer.concat([boxed, Buffer.from("x")]));
    await refused(boxed.subarray(0, 12));
  });
});

describe("TEST-000458-sJpO9KMY: the tar", () => {
  it("keeps long and accented names, and refuses a link", async () => {
    const long = `metrics/${"incidents/".repeat(20)}é.recording`;
    const files = [
      { name: "a", size: 0, body: [] },
      { name: long, size: 600, body: [Buffer.alloc(600, 1)] },
    ];
    const tar = await all(writeTar(files));
    const got: [string, number][] = [];
    await readTar(pieces(tar, 77), async (name, _size, body) => {
      got.push([name, (await all(body)).length]);
    });
    expect(got).toEqual([
      ["a", 0],
      [long, 600],
    ]);
    const link = Buffer.from(tar.subarray(0, 512));
    link[156] = "2".charCodeAt(0);
    link.write("        ", 148);
    const sum = link.reduce((a, b) => a + b, 0);
    link.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148);
    await expect(
      readTar(pieces(Buffer.concat([link, Buffer.alloc(1024)]), 512), async () => {}),
    ).rejects.toThrow(/a is a link/);
  });
});

describe("TEST-000460-sJpO9KMY: what the file holds", () => {
  it("comes back whole, the clear part saying nothing of the project", async () => {
    const metric = path.join(dir, "run.recording");
    writeFileSync(metric, randomBytes(5000));
    const target = path.join(dir, "Payments.correlate-project");
    const key = newProjectKey();
    const wanted = plan({ files: [{ entry: "metrics/incidents/run.recording", abs: metric }] });
    await writeSealed(target, key, wanted);
    expect(isSealed(target)).toBe(true);
    expect(isSealed(metric)).toBe(false);
    const raw = readFileSync(target).toString("latin1");
    for (const word of ["Payments", "ops@box", "PRIVATE KEY", "postgres", "incidents"])
      expect(raw).not.toContain(word);
    const staged = path.join(dir, "staged");
    const content = await readSealed(target, key, { staged });
    expect(content.definition.name).toBe("Payments");
    expect(content.sumps).toEqual(wanted.sumps);
    expect(readFileSync(path.join(staged, "incidents", "run.recording"))).toEqual(
      readFileSync(metric),
    );
  });

  it("leaves nothing behind when writing fails", async () => {
    const gone = { entry: "metrics/x.recording", abs: path.join(dir, "gone.recording") };
    await expect(
      writeSealed(path.join(dir, "x"), newProjectKey(), plan({ files: [gone] })),
    ).rejects.toThrow(/ENOENT/);
    expect(readdirSync(dir)).toEqual([]);
  });

  it("refuses a name leaving its folder, an unknown one, a hash that differs, a file missing, a bomb", async () => {
    const key = newProjectKey();
    const manifest = (files: object[]) =>
      JSON.stringify({ format: "correlate-project", version: 1, files });
    const read = async (entries: Record<string, string>, limits = ARCHIVE_LIMITS) =>
      readSealed(await crafted(key, entries), key, { limits });
    await expect(read({ "metrics/../../x.recording": "x" })).rejects.toThrow(/leaves its folder/);
    await expect(read({ "/etc/x": "x" })).rejects.toThrow(/absolute path/);
    await expect(read({ "sumps/0/other.txt": "x" })).rejects.toThrow(/not part of a project file/);
    await expect(read({ "metrics/x.sh": "x" })).rejects.toThrow(/not a metric file/);
    await expect(read({ "project.yaml": YAML })).rejects.toThrow(/no manifest/);
    await expect(
      read({
        "project.yaml": YAML,
        "manifest.json": manifest([{ name: "project.yaml", sha256: "0" }]),
      }),
    ).rejects.toThrow(/not as its manifest says/);
    await expect(
      read({ "manifest.json": manifest([{ name: "project.yaml", sha256: "0" }]) }),
    ).rejects.toThrow(/missing from it/);
    await expect(
      read({ "metrics/a.recording": "x".repeat(99) }, { ...ARCHIVE_LIMITS, totalBytes: 50 }),
    ).rejects.toThrow(/unpacks to more than/);
    await expect(
      read({
        "manifest.json": JSON.stringify({ format: "correlate-project", version: 2, files: [] }),
      }),
    ).rejects.toThrow(/newer correlate-app/);
  });
});
