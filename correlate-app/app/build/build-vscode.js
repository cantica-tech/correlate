#!/usr/bin/env node
/**
 * Builds the VS Code extension into `vscode/dist/`, a folder VS Code can run
 * and `vsce` can package (REQ-000133-sJpO9KMY, FR-000420-sJpO9KMY): the app's
 * `main.cjs` and `preload.cjs` as they are, with `vscode/src/electron.ts` and
 * `vscode/src/page.ts` in Electron's place, the app's renderer, and the
 * extension around them. Its manifest gets the app's version, so there is no
 * second one to keep (br-BUILD-000007-sJpO9KMY). It has no native add-on:
 * `ssh2` does without its own, so one build serves every system.
 */
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { copyGuides } from "./build-help.js";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const SOURCE = path.join(ROOT, "vscode");
const OUT = path.join(SOURCE, "dist");

/** Run another of these build scripts. @param {string} script @param {string[]} args */
const run = (script, ...args) =>
  execFileSync(process.execPath, [path.join(ROOT, "build", script), ...args], { stdio: "inherit" });

/** @type {import("esbuild").BuildOptions} */
const node = {
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node22",
  // ssh2's optional add-ons: it goes on without them.
  external: ["vscode", "*.node", "cpu-features"],
  logLevel: "warning",
};

/** Build everything. */
async function main() {
  rmSync(OUT, { recursive: true, force: true });
  mkdirSync(path.join(OUT, "page"), { recursive: true });
  // Where vsce puts the VSIX: it does not make the folder on a fresh checkout.
  mkdirSync(path.join(ROOT, "dist"), { recursive: true });
  run("build-main.js");
  run("build-renderer.js");
  await Promise.all([
    build({
      ...node,
      entryPoints: [path.join(SOURCE, "src/extension.ts")],
      outfile: path.join(OUT, "extension.js"),
    }),
    build({
      ...node,
      entryPoints: [path.join(ROOT, "main.cjs")],
      outfile: path.join(OUT, "main.cjs"),
      alias: { electron: path.join(SOURCE, "src/electron.ts") },
    }),
    build({
      entryPoints: [path.join(ROOT, "preload.cjs")],
      outfile: path.join(OUT, "page/preload.js"),
      bundle: true,
      format: "iife",
      alias: { electron: path.join(SOURCE, "src/page.ts") },
      logLevel: "warning",
    }),
  ]);
  for (const name of ["bundle.js", "bundle.css"])
    copyFileSync(path.join(ROOT, "renderer/dist", name), path.join(OUT, "page", name));
  // The activity bar's icon is the app's own correlator icon, framed to its
  // drawing so that it fills the button as VS Code's own icons do.
  const correlator = readFileSync(path.join(ROOT, "renderer/src/icons/correlator.svg"), "utf8");
  if (!correlator.includes('viewBox="0 0 64 64"'))
    throw new Error("correlator.svg's viewBox changed: frame the activity bar icon again");
  writeFileSync(
    path.join(OUT, "activity.svg"),
    correlator.replace('viewBox="0 0 64 64"', 'viewBox="12 10.5 42 42"'),
  );
  copyFileSync(path.join(ROOT, "resources/icon.png"), path.join(OUT, "icon.png"));
  copyFileSync(path.join(SOURCE, "README.md"), path.join(OUT, "README.md"));
  // The guides, for its Help command (REQ-000140-sJpO9KMY).
  copyGuides(path.join(OUT, "help"));
  // The license and its notice go with the extension.
  for (const name of ["LICENSE", "NOTICE"])
    copyFileSync(path.join(ROOT, "../..", name), path.join(OUT, name));
  const { version } = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8"));
  const manifest = JSON.parse(readFileSync(path.join(SOURCE, "package.json"), "utf8"));
  writeFileSync(
    path.join(OUT, "package.json"),
    `${JSON.stringify({ ...manifest, version }, null, 2)}\n`,
  );
  // Everything here is the extension's: vsce has nothing to leave out.
  writeFileSync(path.join(OUT, ".vscodeignore"), "");
  // The build's stamp, for About (REQ-000051-sJpO9KMY).
  run("stamp.js", version, OUT);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
