/**
 * The release workflow publishes only on a tag (FR-000222-sJpO9KMY,
 * br-BUILD-000008): a manual run builds everything and publishes nothing. Its
 * PUBLISH guards are read here from `.github/workflows/release.yml`, so a
 * step or permission that would write without them fails in CI.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const here = path.dirname(fileURLToPath(import.meta.url));
const workflowFile = path.resolve(here, "../../../.github/workflows/release.yml");
const packageFile = path.resolve(here, "../package.json");

/** One step of a job, as far as these checks read it. */
interface Step {
  name?: string;
  if?: string;
  uses?: string;
  run?: string;
  with?: Record<string, unknown>;
  env?: Record<string, unknown>;
}

/** One job, as far as these checks read it. */
interface Job {
  if?: string;
  permissions?: Record<string, string>;
  steps: Step[];
}

/** The workflow, as far as these checks read it. */
interface Workflow {
  on: Record<string, unknown>;
  permissions: Record<string, string>;
  env: Record<string, string>;
  jobs: Record<string, Job>;
}

/** The condition that a run is a `v*` tag push. */
const TAG_RUN = "github.event_name == 'push' && startsWith(github.ref, 'refs/tags/v')";
/** The step guard on the workflow's PUBLISH flag. */
const PUBLISHING = "env.PUBLISH == 'true'";

/** An expression's text, without `${{ }}` and with spaces collapsed. */
const expr = (value: unknown) =>
  String(value ?? "")
    .replace(/^\$\{\{\s*|\s*\}\}$/g, "")
    .replace(/\s+/g, " ")
    .trim();

/** Whether a job runs only on a tag. */
const tagOnly = (job: Job) => expr(job.if) === TAG_RUN || expr(job.if) === PUBLISHING;
/** Whether a step runs only when publishing. */
const publishingOnly = (step: Step) => expr(step.if) === PUBLISHING || expr(step.if) === TAG_RUN;
/** The permissions a job writes with. */
const writes = (permissions: Record<string, string> = {}) =>
  Object.entries(permissions)
    .filter(([, level]) => level === "write")
    .map(([scope]) => scope);

const workflow = parse(readFileSync(workflowFile, "utf8")) as Workflow;

describe("TEST-000222-sJpO9KMY: the release workflow publishes only on a tag", () => {
  it("TEST-000222-sJpO9KMY: runs on a v* tag or by hand, and PUBLISH is true only on the tag", () => {
    expect(Object.keys(workflow.on).sort()).toEqual(["push", "workflow_dispatch"]);
    expect(workflow.on.push).toEqual({ tags: ["v*"] });
    expect(expr(workflow.env.PUBLISH)).toBe(TAG_RUN);
  });

  it("TEST-000222-sJpO9KMY: only reads by default, and writes releases only in a tag-only job", () => {
    expect(writes(workflow.permissions)).toEqual([]);
    for (const [name, job] of Object.entries(workflow.jobs)) {
      const scopes = writes(job.permissions);
      if (tagOnly(job)) continue;
      // A job that also runs by hand may hold only the packages scope, and
      // then only for steps guarded below.
      expect(
        scopes.filter((s) => s !== "packages"),
        `job ${name}`,
      ).toEqual([]);
    }
    const releasing = Object.entries(workflow.jobs).filter(([, job]) =>
      job.steps.some((s) => /\bgh release\b/.test(s.run ?? "")),
    );
    expect(releasing.map(([name]) => name)).toEqual(["release"]);
    for (const [, job] of releasing) expect(tagOnly(job)).toBe(true);
  });

  it("TEST-000222-sJpO9KMY: in a job that also runs by hand, every writing step is guarded on PUBLISH", () => {
    let total = 0;
    for (const [name, job] of Object.entries(workflow.jobs)) {
      if (tagOnly(job)) continue;
      let guarded = 0;
      for (const step of job.steps) {
        const label = `job ${name}, step ${step.name ?? step.uses ?? step.run}`;
        const uses = step.uses ?? "";
        if (uses.startsWith("docker/login-action@")) {
          expect(publishingOnly(step), label).toBe(true);
          guarded++;
        }
        if (uses.startsWith("docker/build-push-action@") && !publishingOnly(step)) {
          expect(expr(step.with?.push), label).toBe(PUBLISHING);
          guarded++;
        }
        if (step.run && !publishingOnly(step)) {
          expect(step.run, label).not.toMatch(
            /\bgh release\b|\bdocker push\b|--push\b|\bnpm publish\b|--publish (?!never)/,
          );
          // No step that runs by hand is handed a token that could publish.
          expect(Object.keys(step.env ?? {}), label).not.toContain("GH_TOKEN");
          expect(Object.keys(step.env ?? {}), label).not.toContain("GITHUB_TOKEN");
        }
      }
      // The packages scope is held only for its login and push, both guarded.
      if (writes(job.permissions).includes("packages")) expect(guarded, `job ${name}`).toBe(2);
      total += guarded;
    }
    expect(total).toBeGreaterThan(0);
  });

  it("TEST-000222-sJpO9KMY: the installers' build never publishes them itself", () => {
    const pkg = JSON.parse(readFileSync(packageFile, "utf8")) as {
      scripts: Record<string, string>;
      build: { publish?: unknown };
    };
    expect(pkg.scripts.package).toMatch(/--publish never\b/);
    expect(pkg.build.publish).toBeNull();
  });
});
