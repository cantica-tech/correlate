/**
 * TEST-000398-sJpO9KMY (br-PROJ-000010-sJpO9KMY, FR-000397-sJpO9KMY): a
 * setup script reads back as it was saved, for every kind of Sump; one
 * holding a secret, wherever it is, is refused and never written; one that
 * is not YAML, of another version, or with a bad value is refused whole with
 * every problem named; a taken or invalid project name is a problem; the
 * values left out are the ones to ask for (br-PROJ-000001-sJpO9KMY).
 */
import { describe, expect, it } from "vitest";
import { stringify } from "yaml";
import { readSetup, type SetupScript, secretsIn, writeSetup } from "../script.js";

const followed = { containers: ["web"], services: [] };

/** A complete script installing a Sump on `host` from a template, with a stream and an event. */
function remote(): SetupScript {
  return {
    project: "Shop",
    sump: {
      where: "remote",
      name: "Shop Sump",
      target: "ops@shop.example",
      sshPort: 2222,
      sumpPort: 8765,
      keyFile: "~/.ssh/shop_ed25519",
      image: { kind: "registry", ref: "ghcr.io/x/sump:1.2" },
      private: false,
      template: "Web hosts",
    },
    selfFollowed: followed,
    streams: [{ kind: "ssh", target: "ops@db.example", port: 22, followed }],
    events: [{ name: "Errors", stream: "self", containers: ["web"], match: "any" }],
  };
}

/** Read `script` as text, expecting it valid. */
function readBack(text: string, projects: string[] = []) {
  const read = readSetup(text, projects);
  if (!read.ok) throw new Error(read.problems.join("; "));
  return read;
}

describe("TEST-000398-sJpO9KMY: setup scripts", () => {
  it("reads back as saved, for a remote, a local and a joined Sump", () => {
    const script = remote();
    expect(readBack(writeSetup(script))).toEqual({ ok: true, script, ask: [] });

    const local: SetupScript = {
      project: "Laptop",
      sump: {
        where: "local",
        sshPort: 22,
        sumpPort: 8765,
        image: { kind: "default" },
        private: false,
      },
      selfFollowed: null,
      streams: [],
      events: [],
    };
    expect(readBack(writeSetup(local)).script).toEqual(local);

    const join: SetupScript = {
      ...remote(),
      sump: {
        where: "join",
        target: "shop.example",
        sshPort: 22,
        sumpPort: 9000,
        keyFile: "/keys/id",
        image: { kind: "default" },
        private: true,
        fluentPort: 5200,
      },
    };
    const text = writeSetup(join);
    expect(text).not.toMatch(/image|template/);
    expect(readBack(text).script).toEqual(join);
  });

  it("starts with its version and names the key by its path only", () => {
    const text = writeSetup(remote());
    expect(text.split("\n")[0]).toBe("correlate-setup: 1");
    expect(text).toContain("keyFile: ~/.ssh/shop_ed25519");
  });

  it("refuses a secret wherever it is, naming it, and never writes one", () => {
    const pem = "-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n-----END OPENSSH PRIVATE KEY-----";
    const base = JSON.parse(JSON.stringify({ "correlate-setup": 1, ...remote() }));
    /** The script as plain data, to put a secret anywhere. */
    type Loose = {
      sump: Record<string, unknown>;
      streams: Record<string, unknown>[];
      events: Record<string, unknown>[];
    };
    const cases: [string, (d: Loose) => void][] = [
      [
        "sump.keyPem",
        (d) => {
          d.sump.keyPem = pem;
        },
      ],
      [
        "sump.passphrase",
        (d) => {
          d.sump.passphrase = "hunter2";
        },
      ],
      [
        "sump.access_key",
        (d) => {
          d.sump.access_key = "k";
        },
      ],
      [
        "streams[0].password",
        (d) => {
          d.streams[0].password = "p";
        },
      ],
      [
        "events[0].token",
        (d) => {
          d.events[0].token = "t";
        },
      ],
      [
        "streams[0].apiKey",
        (d) => {
          d.streams[0] = {
            kind: "logsump",
            url: "http://h",
            dockerHost: "h",
            followed,
            apiKey: "a",
          };
        },
      ],
      [
        "events[0].name",
        (d) => {
          d.events[0].name = pem;
        },
      ],
    ];
    for (const [at, change] of cases) {
      const doc = structuredClone(base);
      change(doc);
      const read = readSetup(stringify(doc), []);
      expect(read.ok, at).toBe(false);
      if (!read.ok)
        expect(
          read.problems.some((p) => p.startsWith(`${at}: `)),
          at,
        ).toBe(true);
    }
    const leaky = remote() as SetupScript & { sump: { passphrase?: string } };
    leaky.sump.passphrase = "hunter2";
    expect(() => writeSetup(leaky)).toThrow(/never holds a secret \(sump\.passphrase\)/);
    expect(secretsIn({ a: { key: "" } })).toEqual([]);
  });

  it("refuses a script that is not YAML, not one, or of another version", () => {
    const problems = (text: string) => {
      const read = readSetup(text, []);
      return read.ok ? [] : read.problems;
    };
    expect(problems("project: [unclosed")[0]).toMatch(/^the script is not YAML/);
    expect(problems("- a list")).toEqual(["the script is not a setup script"]);
    expect(problems("project: X")).toEqual([
      "the script has no correlate-setup version this app reads",
    ]);
    expect(problems("correlate-setup: 2\nproject: X")).toEqual([
      "the script was written by a newer correlate-app (version 2)",
    ]);
  });

  it("names every problem at once, and changes nothing", () => {
    const doc = {
      "correlate-setup": 1,
      project: "a/b",
      sump: {
        where: "remote",
        target: "bad host!",
        sshPort: 0,
        sumpPort: 70000,
        image: { kind: "x" },
      },
      streams: [{ kind: "ftp" }],
      events: [{ stream: "self" }],
      extra: true,
    };
    const read = readSetup(stringify(doc), []);
    expect(read.ok).toBe(false);
    if (read.ok) return;
    expect(read.problems).toEqual([
      "extra: not a setup field",
      'project: A project name has none of / \\ : * ? " < > |.',
      "sump.sshPort: must be 1-65535",
      "sump.sumpPort: must be 1-65535",
      'sump.target: must be "host" or "user@host"',
      "sump.image: the image choice must be default, registry or file",
      "streams[0]: followed must be an object",
      "events[0]: an event needs its name",
    ]);
  });

  it("refuses a project name already taken, ignoring case", () => {
    const read = readSetup(writeSetup(remote()), ["SHOP"]);
    expect(read).toEqual({
      ok: false,
      problems: ["project: A project named SHOP already exists."],
    });
  });

  it("lists the values left out as the ones to ask for", () => {
    const script = remote();
    script.project = "";
    delete script.sump.target;
    delete script.sump.keyFile;
    const read = readBack(writeSetup(script));
    expect(read.ask).toEqual(["project", "sump.target"]);
    expect(read.script.sump.keyFile).toBeUndefined();
  });

  it("refuses a template or an image for a joined Sump, and equal private ports", () => {
    const doc = {
      "correlate-setup": 1,
      project: "P",
      sump: {
        where: "join",
        target: "h",
        keyFile: "k",
        image: { kind: "default" },
        template: "T",
        private: true,
        fluentPort: 8765,
      },
    };
    const read = readSetup(stringify(doc), []);
    expect(read.ok ? [] : read.problems).toEqual([
      "sump.fluentPort: the Sump port and the log input port must differ",
      "sump.image: a joined Sump runs its own image",
      "sump.template: a joined Sump is set up already",
    ]);
  });
});

describe("TEST-000398-sJpO9KMY: the documented setup script", () => {
  it("reads as a valid script, asking for nothing", async () => {
    const { readFileSync } = await import("node:fs");
    const doc = readFileSync(new URL("../../../../../docs/projects.md", import.meta.url), "utf8");
    const yaml = /```yaml\n([\s\S]*?)```/.exec(doc)?.[1] ?? "";
    expect(yaml).toContain("correlate-setup: 1");
    const read = readSetup(yaml, []);
    expect(read.ok ? read.ask : read.problems).toEqual([]);
  });
});
