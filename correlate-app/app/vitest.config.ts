/**
 * Vitest configuration: unit tests live in `tests/` folders next to the code
 * they test; `tests/` at the top holds cross-cutting suites such as the cttc
 * bug corpus (`tests/regression/cttc/`).
 */
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // The Mac stays awake while tests run: sleep fails the desktop-app ones.
    globalSetup: ["tests/awake.ts"],
    // Milliseconds a test may take. CI's Windows machines stop for some 5 s at
    // times, for every process at once, which failed tests that write files and
    // take 0.3 s otherwise; a test that hangs still fails. Elsewhere, Vitest's own 5 s.
    testTimeout: process.platform === "win32" ? 20_000 : 5_000,
    include: [
      "renderer/src/**/tests/*.test.{ts,tsx}",
      "main/src/**/tests/*.test.ts",
      "tests/**/*.test.ts",
      "vscode/tests/*.test.ts",
    ],
  },
});
