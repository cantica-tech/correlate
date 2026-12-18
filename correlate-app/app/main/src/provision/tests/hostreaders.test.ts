/**
 * BUG-000100-sJpO9KMY: a Sump's host reader container outlived it; an
 * uninstall now stops the Sump and removes its readers before its images.
 * The remote command runs here in `sh`, against a fake `docker` that records
 * what it is asked.
 */
import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { hostReaders, hostReadersRemoval } from "../manage.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "hostreaders-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("BUG-000100-sJpO9KMY: an uninstall removes the Sump's host reader containers", () => {
  it("names each container's reader from its ID, ignoring anything else", () => {
    const full = "0123456789ab".padEnd(64, "c");
    expect(hostReaders(`${full}\nfedcba987654\n\nwarning: x\n`)).toEqual([
      "correlate-sump-host-0123456789ab",
      "correlate-sump-host-fedcba987654",
    ]);
    expect(hostReaders("")).toEqual([]);
  });

  it.skipIf(process.platform === "win32")(
    "on the host: lists the containers, stops the Sump, then removes each one's reader",
    () => {
      const calls = path.join(dir, "calls");
      const docker = path.join(dir, "docker");
      const full = "0123456789ab".padEnd(64, "c");
      writeFileSync(
        docker,
        [
          "#!/bin/sh",
          `echo "$*" >> '${calls}'`,
          `case "$*" in *" ps -aq") echo ${full}; echo fedcba987654 ;; esac`,
          "",
        ].join("\n"),
      );
      chmodSync(docker, 0o755);
      const compose = "docker compose -f ~/.correlate-sump/docker-compose.yml -p correlate-sump";
      execFileSync("sh", ["-c", `${hostReadersRemoval(compose)}; echo done`], {
        env: { ...process.env, PATH: `${dir}${path.delimiter}${process.env.PATH}` },
      });
      // The shell expands `~` to the home folder.
      const file = `${process.env.HOME}/.correlate-sump/docker-compose.yml`;
      expect(readFileSync(calls, "utf8").trim().split("\n")).toEqual([
        `compose -f ${file} -p correlate-sump ps -aq`,
        `compose -f ${file} -p correlate-sump stop`,
        "rm -f correlate-sump-host-0123456789ab",
        "rm -f correlate-sump-host-fedcba987654",
      ]);
    },
  );
});
