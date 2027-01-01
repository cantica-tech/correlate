#!/usr/bin/env node
/**
 * Run correlate-app's live scenarios (scenarios.mjs) against the test host.
 *
 *   node run.mjs --list                  the scenarios
 *   node run.mjs --setup                 sync the fixtures; build the images; start the VM
 *   node run.mjs [ids or groups...]      run them (all when none given): A01 B C02 ...
 *   node run.mjs --teardown              remove the suite's containers and keys
 *   node run.mjs --purge                 that, plus the VM, the images and the build folder
 *   node run.mjs --image REF [ids...]    install each Sump from image REF, which the host pulls
 *   node run.mjs --image-file TAR [ids...]  install each Sump from a `docker save` file,
 *                                        copied to the host (a Sump built here)
 *   node run.mjs --image-gz TGZ N        the gzipped `docker save` file the no-Docker
 *                                        scenarios (group N) are given; made from
 *                                        server/ into build/ when left out
 *   node run.mjs --vscode VSIX [ids...]  the same scenarios in VS Code: the extension
 *                                        installed from VSIX into a VS Code of its own
 *
 * Each scenario installs its own Sump and uninstalls it, whatever happens;
 * the suite stops if a Sump is left behind. Output (a log and screenshots
 * per scenario, summary.md) goes to runs/<time>/, or to --out DIR.
 */
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as A from "./lib/app.mjs";
import { compare, describe } from "./lib/check.mjs";
import * as R from "./lib/remote.mjs";
import { scenarios } from "./scenarios.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const flag = (f) => args.includes(f);
const outAt = args.indexOf("--out");
const imageAt = args.indexOf("--image");
const IMAGE = imageAt >= 0 ? args[imageAt + 1] : undefined;
const fileAt = args.indexOf("--image-file");
const IMAGE_FILE = fileAt >= 0 ? path.resolve(args[fileAt + 1]) : undefined;
const OUT =
  outAt >= 0 ? args[outAt + 1] : path.join(HERE, "runs", new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19));
const gzAt = args.indexOf("--image-gz");
let IMAGE_GZ = gzAt >= 0 ? path.resolve(args[gzAt + 1]) : undefined;
/** The image the no-Docker scenarios' .tar.gz holds, when the suite makes it. */
const GZ_TAG = "scn-correlate-sump:nodocker";
const vsixAt = args.indexOf("--vscode");
if (vsixAt >= 0) {
  // Read by lib/app.mjs when it starts the app.
  process.env.SCN_SURFACE = "vscode";
  process.env.SCN_VSIX = path.resolve(args[vsixAt + 1] ?? "");
}
const valueAt = new Set([outAt, imageAt, fileAt, gzAt, vsixAt].filter((i) => i >= 0).map((i) => i + 1));
const picked = args.filter((a, i) => !a.startsWith("--") && !valueAt.has(i));

/** The steps a scenario's `run` is given: watching, comparing, its verdicts. */
class Steps {
  constructor(ctx, env, say) {
    this.ctx = ctx;
    this.env = env;
    this.say = say;
    this.failures = [];
    this.notes = [];
  }

  /** Wait `seconds` (then run `during`, if given); the window it spans. */
  async watch(seconds, during) {
    const since = new Date();
    this.say(`watching ${seconds} s`);
    await A.pause(seconds * 1000);
    if (during) await during();
    return { since, until: new Date() };
  }

  /** Docker's lines of `name` (on "host" or "vm") in window `w`. */
  dockerLines(where, name, w) {
    return R.dockerLines(where, name, w.since, w.until);
  }

  /**
   * Every line `origin` (default `name`) wrote in `w` -- or `lines` -- is in
   * the Sump's records of `<stream>/<name>`, at least `min` of them, none twice.
   * `joined`: no record starts with a traceback's further line: each joined
   * the record of the line before it (br-RECORD-000005-sJpO9KMY).
   */
  async expect({ w, stream, name, origin = name, where = "host", mode = "equal", lagS = 3, edgeS = 3, min = 1, lines, joined = false }) {
    await A.pause(Math.max(5, lagS) * 1000); // let the last lines land
    const got = await A.records(this.ctx, `${stream}/${name}`, w.since, new Date());
    const wrote = lines ?? R.dockerLines(where, origin, w.since, w.until);
    const c = compare(wrote, got, { since: w.since, until: w.until, edgeS, lagS, mode });
    const line = describe(`${stream}/${name}${origin !== name ? ` (relaying ${origin})` : ""}`, c);
    this.say(line);
    this.check(c.missing.length === 0, `lines missing: ${line}`);
    this.check(c.wanted >= min, `too few lines to judge (${c.wanted} < ${min}): ${line}`);
    this.check(c.duplicates === 0, `records twice: ${line}`);
    if (joined) {
      const loose = got.filter((r) => /^(Traceback \(most recent call last\)|\s+File ")/.test(r.text));
      const whole = got.filter((r) => r.text.includes("\nTraceback (most recent call last):"));
      this.say(`${stream}/${name}: ${whole.length} traceback(s) joined to their message, ${loose.length} loose`);
      this.check(loose.length === 0, `a traceback's line is a record of its own: ${JSON.stringify(loose[0]?.text)}`);
      this.check(whole.length > 0, "no traceback joined to its message");
    }
  }

  /** No record of `<stream>/<name>` in `w` (past its first 3 s). */
  async expectNone({ w, stream, name }) {
    const got = await A.records(this.ctx, `${stream}/${name}`, new Date(w.since.getTime() + 3_000), w.until);
    this.say(`${stream}/${name}: ${got.length} record(s) where none was wanted`);
    this.check(got.length === 0, `${got.length} record(s) of ${stream}/${name} after it stopped, e.g. ${JSON.stringify(got[0]?.text)}`);
  }

  /** A verdict: `ok`, or a failure saying `why`. */
  check(ok, why) {
    if (!ok) {
      this.failures.push(why);
      this.say(`CHECK FAILED: ${why}`);
    }
  }

  /** Something worth reporting that is not a verdict. */
  note(text) {
    this.notes.push(text);
    this.say(`note: ${text}`);
  }
}

/**
 * The gzipped Sump image of the no-Docker scenarios: `docker build` of
 * server/ and `docker save | gzip`, into build/, remade only when the image
 * changed. Made here, by the suite, before the app starts: the app itself
 * runs without Docker and is given only this file.
 */
function makeImageGz() {
  const dir = path.join(HERE, "build");
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "scn-correlate-sump-nodocker.tar.gz");
  const server = path.resolve(HERE, "../../server");
  const id = execFileSync("docker", ["build", "-q", "-t", GZ_TAG, server], { encoding: "utf8" }).trim();
  const idFile = `${file}.id`;
  if (existsSync(file) && existsSync(idFile) && readFileSync(idFile, "utf8").trim() === id) return file;
  console.log(`saving ${GZ_TAG} to ${file}`);
  execFileSync("sh", ["-c", `docker save "$1" | gzip -1 > "$2"`, "sh", GZ_TAG, file], { stdio: "inherit" });
  writeFileSync(idFile, id);
  return file;
}

/** The image of `oldImage` scenarios: the suite's, saying an older version (FR-000391). */
const OLD_TAG = "scn-correlate-sump:old";

/**
 * The gzipped old image: the suite's own Sump image with its version
 * changed to 0.0.1, into build/, remade only when the image changed.
 */
function makeOldImageGz() {
  makeImageGz();
  const file = path.join(HERE, "build", "scn-correlate-sump-old.tar.gz");
  const dockerfile = [
    `FROM ${GZ_TAG}`,
    "USER root",
    `RUN sed -i 's/^__version__ = .*/__version__ = "0.0.1"/' "$(/opt/correlate-sump/.venv/bin/python -c 'import correlate_sump;print(correlate_sump.__file__)')"`,
    "USER sump",
    "",
  ].join("\n");
  const id = execFileSync("docker", ["build", "-q", "-t", OLD_TAG, "-"], { input: dockerfile, encoding: "utf8" }).trim();
  const idFile = `${file}.id`;
  if (existsSync(file) && existsSync(idFile) && readFileSync(idFile, "utf8").trim() === id) return file;
  console.log(`saving ${OLD_TAG} to ${file}`);
  execFileSync("sh", ["-c", `docker save "$1" | gzip -1 > "$2"`, "sh", OLD_TAG, file], { stdio: "inherit" });
  writeFileSync(idFile, id);
  return file;
}
/** The old image's file, made when a scenario needs it. */
let OLD_GZ;

/** The fixtures' addresses and the log-sump API key of this run. */
function fixturesEnv(needVm) {
  const env = { apiKey: `scn-${randomBytes(12).toString("hex")}` };
  if (needVm) {
    env.vmIp = R.fx("vm-ip");
    env.bridgeIp = R.fx("bridge-ip");
  }
  return env;
}

/** Run one scenario; its result. */
async function runOne(s, env) {
  const dir = path.join(OUT, s.id);
  mkdirSync(dir, { recursive: true });
  const say = (text) => {
    const line = `${new Date().toISOString().slice(11, 19)} ${text}`;
    console.log(`[${s.id}] ${line}`);
    appendFileSync(path.join(dir, "log.txt"), `${line}\n`);
  };
  say(`${s.id} — ${s.title}`);
  const result = { id: s.id, title: s.title, failures: [], notes: [], leftover: false, skipped: null };
  const why = s.requires ? await s.requires(env) : null;
  if (why) {
    result.skipped = why;
    say(`SKIPPED: ${why}`);
    return result;
  }
  // The user's own Sump may run on the host: every scenario installs its
  // Sump in the VM, and must leave the host's Sump containers and folder
  // exactly as they were (B07's sub-Sump there included, once uninstalled).
  const hostSump = () =>
    R.onHost(
      'docker ps -a --format "{{.Names}} {{.Image}}" | grep -i correlate-sump | sort; ls -d ~/.correlate-sump* 2>/dev/null; true',
    );
  const hostBefore = hostSump();
  const clean = () => {
    const now = hostSump();
    const host = now === hostBefore || `the host's Sump changed: ${now.replace(/\n/g, "; ") || "nothing left"}`;
    const left = [host, R.vmHasNoSump()].filter((x) => x !== true);
    return left.length ? left.join("; ") : true;
  };
  const before = clean();
  if (before !== true) {
    result.failures.push(`a Sump is already there before the scenario: ${before}`);
    result.leftover = true;
    return result;
  }
  let ctx;
  let tunnel;
  let sumpRow;
  try {
    if (s.setup) await s.setup(env);
    if (s.sump === "vm") tunnel = await R.openTunnel(env.vmIp);
    // `noDocker`: this computer has no Docker, and cannot get it; the app
    // has only the .tar.gz image file and SSH to the host.
    // `refuseDocker`: Docker is here, refused at the first start's question;
    // a spy on the app's PATH notes any docker it would still run.
    const gzOnly = s.noDocker || s.refuseDocker;
    const imageFile = s.oldImage ? OLD_GZ : gzOnly ? IMAGE_GZ : IMAGE_FILE;
    const image = gzOnly ? undefined : IMAGE;
    ctx = await A.launch(dir, say, R.KEY, imageFile, {
      noDocker: s.noDocker,
      refuseDocker: s.refuseDocker,
      spyDocker: s.refuseDocker,
      keepFirstStartSump: s.firstStartSump ? `scn-${s.id}` : null,
      env: s.appEnv,
    });
    // `firstStartSump`: the scenario fills in the New Log Sump… the first
    // start opened, and creates its project itself.
    if (!s.firstStartSump) {
      await A.createProject(ctx, `scn-${s.id}`);
      await ctx.shot("1-project");
    }
    // `install: false`: the scenario installs (or fails to) itself.
    if (s.install !== false && !s.firstStartSump) {
      sumpRow =
        s.sump === "vm"
          ? await A.newLogSump(ctx, { host: "127.0.0.1", user: "ubuntu", port: R.TUNNEL_PORT, image, imageFile })
          : await A.newLogSump(ctx, { host: R.HOST, user: R.USER, image, imageFile });
      await ctx.shot("2-sump");
    }
    const t = new Steps(ctx, env, say);
    t.imageFile = imageFile;
    t.sumpRow = sumpRow;
    // A scenario that installs its own Sump hands its row over for the uninstall.
    t.onSump = (row) => {
      sumpRow = row;
    };
    try {
      await s.run(t);
    } catch (error) {
      t.failures.push(`stopped: ${error.message}`);
      say(`STOPPED: ${error.message}`);
      await ctx.shot("failure");
      await A.dismissDialogs(ctx).catch(() => {});
    }
    result.failures.push(...t.failures);
    result.notes.push(...t.notes);
    await ctx.shot("3-end");
  } catch (error) {
    result.failures.push(`stopped: ${error.message}`);
    say(`STOPPED: ${error.message}`);
    await ctx?.shot("failure");
  } finally {
    if (sumpRow) {
      try {
        await A.uninstall(ctx, sumpRow);
      } catch (error) {
        result.failures.push(`uninstall: ${error.message}`);
        say(`UNINSTALL FAILED: ${error.message}`);
      }
    }
    await ctx?.close();
    tunnel?.close();
    // Docker refused: not one docker run by the app, uninstall included.
    if (s.refuseDocker && ctx) {
      const calls = ctx.dockerCallsAtClose ?? [];
      say(`docker runs by the app: ${calls.length}${calls.length ? ` (${calls.slice(0, 3).join("; ")})` : ""}`);
      if (calls.length) result.failures.push(`the app ran docker ${calls.length} time(s) while refused: ${calls[0]}`);
    }
    try {
      if (s.cleanup) await s.cleanup(env);
    } catch (error) {
      result.notes.push(`cleanup: ${error.message}`);
    }
  }
  const after = clean();
  if (after !== true) {
    result.failures.push(`a Sump is left behind: ${after}`);
    result.leftover = true;
  }
  say(result.failures.length ? `FAILED (${result.failures.length})` : "PASSED");
  return result;
}

/** Whether `s` is one of `wanted` (ids like A01, or group letters like B). */
const chosen = (s, wanted) => wanted.length === 0 || wanted.some((w) => s.id === w || s.id.startsWith(w));

async function main() {
  if (flag("--list")) {
    for (const s of scenarios)
      console.log(`${s.id}  [${s.sump}${s.noDocker ? "; no Docker here" : ""}${s.needs ? `; ${s.needs.join(", ")}` : ""}]  ${s.title}`);
    return 0;
  }
  const list = scenarios.filter((s) => chosen(s, picked));
  const needs = new Set(list.flatMap((s) => [...(s.needs ?? []), ...(s.sump === "vm" ? ["vm"] : [])]));
  if (flag("--setup")) {
    R.syncFixtures();
    console.log(R.fx("image"));
    if (needs.has("vm")) console.log(R.fx("vm-up"));
    if (needs.has("logsump")) console.log(R.fx("logsump-image"));
    console.log(R.fx("status"));
    return 0;
  }
  if (flag("--teardown") || flag("--purge")) {
    R.syncFixtures();
    console.log(R.fx(flag("--purge") ? "purge" : "clean"));
    return 0;
  }
  let running = "";
  try {
    running = execFileSync("pgrep", ["-fl", "Electron.app/Contents/MacOS/Electron"], { encoding: "utf8" });
  } catch {
    // pgrep exits 1 when nothing matches
  }
  // The desktop app's runs share its data folders with an app left open;
  // VS Code's have throwaway ones, so an open desktop app is only noted.
  if (running.trim() && A.surface() === "vscode") {
    console.log(`an Electron app is running; VS Code's run leaves it be:\n${running}`);
  } else if (running.trim()) {
    console.error(`an Electron app is running; close it first:\n${running}`);
    return 2;
  }
  mkdirSync(OUT, { recursive: true });
  const awake = R.stayAwake();
  process.on("exit", () => awake.release());
  R.syncFixtures();
  const env = fixturesEnv(needs.has("vm"));
  if (list.some((s) => s.oldImage)) OLD_GZ = makeOldImageGz();
  if (list.some((s) => s.noDocker || s.refuseDocker)) {
    IMAGE_GZ ??= makeImageGz();
    env.imageGz = IMAGE_GZ;
    // The image the file holds, by its manifest: removed from the host after
    // each scenario, so that the next one loads it again from the file.
    const manifest = JSON.parse(execFileSync("tar", ["-xzOf", IMAGE_GZ, "manifest.json"], { encoding: "utf8" }));
    env.imageGzTag = manifest[0]?.RepoTags?.[0];
    console.log(`no-Docker image file: ${IMAGE_GZ} (${env.imageGzTag})`);
  }
  console.log(`${list.length} scenario(s) in ${A.surface() === "vscode" ? `VS Code, from ${process.env.SCN_VSIX}` : "the desktop app"}; output in ${OUT}`);
  const results = [];
  for (const s of list) {
    const r = await runOne(s, env);
    results.push(r);
    writeFileSync(path.join(OUT, "summary.json"), JSON.stringify(results, null, 2));
    if (r.leftover) {
      console.error(`stopping: ${s.id} left a Sump behind`);
      break;
    }
  }
  const rows = results.map(
    (r) =>
      `| ${r.id} | ${r.skipped ? "skipped" : r.failures.length ? "failed" : "passed"} | ${r.title} | ${[r.skipped, ...r.failures, ...r.notes].filter(Boolean).join("; ").replaceAll("|", "\\|")} |`,
  );
  A.forgetVsCode();
  const md = [`# Scenario run (${A.surface() === "vscode" ? `VS Code, ${path.basename(process.env.SCN_VSIX)}` : "desktop app"})`, "", "| Id | Result | Scenario | Details |", "| --- | --- | --- | --- |", ...rows, ""].join("\n");
  writeFileSync(path.join(OUT, "summary.md"), md);
  console.log(`\n${md}`);
  return results.some((r) => r.failures.length) ? 1 : 0;
}

process.exit(await main());
