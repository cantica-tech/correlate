#!/usr/bin/env node
/**
 * Bundles `renderer/src/entry.tsx` into `renderer/dist/bundle.js` for the
 * Electron window to load, and the help window's pages into
 * `renderer/dist/help/` (`build-help.js`). Pass `--watch` to rebuild on every change.
 * Same esbuild shape as correlator's `build/build-renderer.js`.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build, context } from "esbuild";
import { buildPages } from "./build-help.js";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const watch = process.argv.includes("--watch");

/**
 * esbuild options: one IIFE bundle with the automatic React JSX runtime.
 * @type {import("esbuild").BuildOptions}
 */
const options = {
  entryPoints: [path.join(ROOT, "renderer/src/entry.tsx")],
  outfile: path.join(ROOT, "renderer/dist/bundle.js"),
  bundle: true,
  format: "iife",
  jsx: "automatic",
  jsxImportSource: "react",
  sourcemap: true,
  logLevel: "info",
};

/** Build once, or watch and rebuild until interrupted. */
async function main() {
  await buildPages(path.join(ROOT, "renderer/dist/help"));
  if (watch) {
    const ctx = await context(options);
    await ctx.watch();
    console.log("[build-renderer] watching for changes...");
  } else {
    await build(options);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
