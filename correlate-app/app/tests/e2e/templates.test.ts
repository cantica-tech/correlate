/**
 * Sump Templates… in the running app (TEST-000365-sJpO9KMY,
 * REQ-000115-sJpO9KMY): the templates kept in `~/.correlate/templates.yaml`
 * are listed from the File menu, a rename and a port are saved to the file,
 * a name already used is refused, and a template is deleted after a
 * confirmation. Each test has its own home; no Sump is needed.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Page } from "playwright-core";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { parse, stringify } from "yaml";
import { buildBundles, headless, start } from "./harness.js";

let home: string;
beforeAll(() => buildBundles(), 60_000);
beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), "correlate-templates-"));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

/** A template as Save as Template… keeps it. */
const template = (id: string, name: string) => ({
  id,
  name,
  createdAt: "2026-12-19T10:00:00.000Z",
  image: { kind: "default" },
  sumpPort: 8765,
  sshPort: 22,
  selfFollowed: { containers: ["api"], services: [] },
  streams: [
    {
      kind: "ssh",
      target: "ops@db1",
      port: 22,
      private: false,
      followed: { containers: ["pg"], services: [] },
    },
  ],
  events: [{ name: "cpu high", stream: "self" }],
});

/** Open Sump Templates… from the File menu. */
async function openTemplates(main: Page): Promise<void> {
  await main.locator('#menubar [data-menu="file"] > .menu-label').click();
  await main.locator('#menubar [data-action="sump-templates"]').click();
  await main.locator("#dlg-templates").waitFor();
}

describe.skipIf(headless)("Sump Templates… in the app", () => {
  it("TEST-000365-sJpO9KMY: lists, renames, refuses a used name and deletes templates", async () => {
    const data = path.join(home, ".correlate");
    const file = path.join(data, "templates.yaml");
    mkdirSync(data, { recursive: true });
    writeFileSync(
      file,
      stringify({ version: 1, templates: [template("tpl-a", "api"), template("tpl-w", "web")] }),
    );
    const { app, main } = await start(home);
    try {
      await openTemplates(main);
      const select = main.locator("#tpl-select");
      await expect.poll(() => select.locator("option").allTextContents()).toEqual(["api", "web"]);
      await select.selectOption("tpl-w");
      await expect.poll(() => main.locator("#tpl-name").inputValue()).toBe("web");
      expect(await main.locator("#tpl-streams").textContent()).toContain("SSH ops@db1:22");

      // A name already used is refused; nothing is saved.
      await main.locator("#tpl-name").fill("API");
      await main.locator("#tpl-save").click();
      await expect
        .poll(() => main.locator("#tpl-error").textContent())
        .toBe("There is already a template named API.");
      // A rename and a port are saved to the file.
      await main.locator("#tpl-name").fill("web 2");
      await main.locator("#tpl-sump-port").fill("9000");
      await main.locator("#tpl-save").click();
      await expect
        .poll(() => {
          const doc = parse(readFileSync(file, "utf8")) as {
            templates: { id: string; name: string; sumpPort: number }[];
          };
          return doc.templates.find((t) => t.id === "tpl-w");
        })
        .toMatchObject({ name: "web 2", sumpPort: 9000 });

      // Deleted after a confirmation.
      await select.selectOption("tpl-a");
      await main.locator("#tpl-delete").click();
      await main.locator("#tpl-delete-confirm").click();
      await expect.poll(() => select.locator("option").allTextContents()).toEqual(["web 2"]);
      const doc = parse(readFileSync(file, "utf8")) as { templates: { id: string }[] };
      expect(doc.templates.map((t) => t.id)).toEqual(["tpl-w"]);
    } finally {
      await app.close();
    }
  }, 120_000);
});
