// @vitest-environment jsdom
/**
 * TEST-000399-sJpO9KMY (FR-000398-sJpO9KMY, br-PROJ-000001-sJpO9KMY): the
 * setup wizard's pages check their answers before Next, keep them going
 * Back, fill the stream and event pages from a Sump template, offer no
 * install here when Docker is refused, and sum up every step in order.
 * TEST-000400-sJpO9KMY (FR-000399-sJpO9KMY): Set Up shows each step's state;
 * a failed step is shown with its reason, its page opened, and Resume runs
 * from it. TEST-000432-sJpO9KMY (br-CONN-000006-sJpO9KMY): an install here
 * is offered only once Docker answered. TEST-000401-sJpO9KMY (FR-000400-sJpO9KMY): a script opens the
 * wizard at its first page missing a value, or its summary, and nothing runs
 * until Set Up; Save as Setup Script… sends the answers but no secret.
 * TEST-000457-sJpO9KMY (FR-000453-sJpO9KMY): Install Now makes the project
 * and its Sump, whose containers are then ticked in its own list.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SetupScript, SetupStep, ShellBridge, SumpTemplate } from "../bridge.js";
import { pageFor, SetupWizard, summaryOf } from "../SetupWizard.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
  this.setAttribute("open", "");
};
HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
  this.removeAttribute("open");
};

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const $ = <T extends Element = HTMLElement>(selector: string) =>
  document.querySelector(selector) as T | null;

/** Set an input's value as a user would. */
function type(input: HTMLInputElement | null, value: string) {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  set?.call(input, value);
  input?.dispatchEvent(new Event("input", { bubbles: true }));
}

/** The dialog's button labelled `label`. */
function button(label: string): HTMLButtonElement | undefined {
  return [...document.querySelectorAll<HTMLButtonElement>("#dlg-setup-wizard button")].find(
    (b) => b.textContent === label,
  );
}

const click = async (label: string) => act(async () => button(label)?.click());
/** Leave the Log Sump page with nothing installed yet. */
const later = () => click("Install Later");
const page = () => $("#setup-pages [aria-current=step]")?.textContent;
const error = () => ($("#setup-error")?.hidden ? "" : $("#setup-error")?.textContent);

const followed = { containers: ["web"], services: [] };
const template: SumpTemplate = {
  id: "tpl-1",
  name: "Web hosts",
  createdAt: "2026-12-24T00:00:00Z",
  image: { kind: "registry", ref: "ghcr.io/x/sump:1" },
  sumpPort: 8800,
  sshPort: 2222,
  selfFollowed: followed,
  streams: [{ kind: "ssh", target: "db", port: 22, followed }],
  events: [{ name: "Errors", stream: "self" }],
};

/** The wizard over a fake bridge. */
async function opened(
  options: {
    refused?: boolean;
    /** Whether Docker answers here (it does, unless told otherwise). */
    plan?: () => Promise<{ docker: boolean }>;
    from?: { script: SetupScript; ask: string[]; notes: string[] };
    run?: (steps: SetupStep[]) => Promise<unknown>;
    /** What the Sump answers, once installed. */
    request?: (m: { method: string; path: string; body?: unknown }) => Promise<unknown>;
  } = {},
) {
  let progress: (steps: SetupStep[]) => void = () => {};
  const done = (s: SetupStep[]) => s.map((x) => ({ ...x, state: "done" as const }));
  const run = vi.fn(async ({ script }: { script: SetupScript }) => {
    const steps = summaryOf(script).map((label, i) => ({
      key: `k${i}`,
      label,
      state: "waiting" as const,
    }));
    return options.run ? options.run(steps) : { ok: true, end: "done", steps: done(steps) };
  });
  const resume = vi.fn(async ({ script }: { script: SetupScript }) => {
    const steps = summaryOf(script).map((label, i) => ({
      key: `k${i}`,
      label,
      state: "done" as const,
    }));
    return { ok: true, end: "done", steps };
  });
  const save = vi.fn(async () => ({ ok: true, file: "/x/Shop.setup.yaml" }));
  const say = vi.fn();
  const bridge = {
    sump: {
      request: options.request ?? vi.fn(),
      chooseFile: async () => "/keys/id",
      plan: options.plan ?? (async () => ({ docker: !options.refused })),
    },
    status: { add: vi.fn() },
    templates: { list: async () => ({ ok: true, value: [template] }) },
    store: { get: async () => ({ projects: [{ id: "p1", name: "Other" }] }) },
    preferences: { docker: async () => ({ refused: options.refused ?? false, ask: false }) },
    setup: {
      run,
      resume,
      save,
      stop: vi.fn(async () => ({ ok: true })),
      open: vi.fn(),
      onProgress: (l: (s: SetupStep[]) => void) => {
        progress = l;
        return () => {};
      },
    },
  } as unknown as ShellBridge;
  await act(async () =>
    root.render(
      <SetupWizard bridge={bridge} open onClose={() => {}} from={options.from ?? null} say={say} />,
    ),
  );
  const stop = bridge.setup?.stop;
  return {
    run,
    resume,
    save,
    say,
    stop,
    progress: (s: SetupStep[]) => act(async () => progress(s)),
  };
}

/** Fill the project and Sump pages to reach the streams page. */
async function toStreams() {
  await act(async () => type($<HTMLInputElement>("#setup-project"), "Shop"));
  await click("Next");
  await act(async () => type($<HTMLInputElement>("#setup-target"), "ops@shop"));
  await later();
}

describe("TEST-000399-sJpO9KMY: the setup wizard's pages", () => {
  it("refuses Next on an empty or taken project name, saying why", async () => {
    await opened();
    expect(page()).toBe("Project");
    await click("Next");
    expect(error()).toBe("Give the project a name.");
    expect(page()).toBe("Project");
    await act(async () => type($<HTMLInputElement>("#setup-project"), "other"));
    await click("Next");
    expect(error()).toBe("A project named Other already exists.");
    await act(async () => type($<HTMLInputElement>("#setup-project"), "Shop"));
    await click("Next");
    expect(page()).toBe("Log Sump");
    expect(error()).toBe("");
  });

  it("checks the Sump page and keeps every answer going Back", async () => {
    await opened();
    await act(async () => type($<HTMLInputElement>("#setup-project"), "Shop"));
    await click("Next");
    await later();
    expect(error()).toBe('The SSH target is "host" or "user@host".');
    await act(async () => type($<HTMLInputElement>("#setup-target"), "ops@shop"));
    await act(async () => $<HTMLInputElement>("#setup-private")?.click());
    await act(async () => type($<HTMLInputElement>("#setup-fluent-port"), "8765"));
    await later();
    expect(error()).toBe("The Sump port and the log input port must differ.");
    await act(async () => type($<HTMLInputElement>("#setup-fluent-port"), "5141"));
    await later();
    expect(page()).toBe("Data sources");
    await click("Back");
    await click("Back");
    expect($<HTMLInputElement>("#setup-project")?.value).toBe("Shop");
    await click("Next");
    expect($<HTMLInputElement>("#setup-target")?.value).toBe("ops@shop");
    expect($<HTMLInputElement>("#setup-private")?.checked).toBe(true);
  });

  it("fills the streams and events from a template, which can still be changed", async () => {
    await opened();
    await act(async () => type($<HTMLInputElement>("#setup-project"), "Shop"));
    await click("Next");
    const select = $<HTMLSelectElement>("#setup-template");
    await act(async () => {
      if (select) select.value = "Web hosts";
      select?.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect($<HTMLInputElement>("#setup-sump-port")?.value).toBe("8800");
    await act(async () => type($<HTMLInputElement>("#setup-target"), "ops@shop"));
    await click("Next");
    expect($("#setup-streams")?.textContent).toContain("db:22, collecting web");
    expect($<HTMLInputElement>("#setup-self-follow")?.value).toBe("web");
    await click("Remove");
    expect($("#setup-streams")?.textContent).toBe("");
    await click("Next");
    expect($("#setup-events")?.textContent).toContain("Errors (on self)");
  });

  it("adds a data source, and a log-sump one needs its API key", async () => {
    await opened();
    await toStreams();
    await act(async () => type($<HTMLInputElement>("#setup-stream-target"), "ops@db"));
    await act(async () => type($<HTMLInputElement>("#setup-stream-follow"), "api, worker"));
    await click("Add");
    expect($("#setup-streams")?.textContent).toContain("ops@db:22, collecting api, worker");
    const logsump = document.querySelector<HTMLInputElement>(
      'input[name="setup-stream-kind"]:not(:checked)',
    );
    await act(async () => logsump?.click());
    await act(async () => type($<HTMLInputElement>("#setup-stream-url"), "https://ls"));
    await act(async () => type($<HTMLInputElement>("#setup-stream-docker-host"), "h1"));
    await click("Add");
    await click("Next");
    expect(error()).toBe("Data source 2: give the log-sump's API key.");
  });

  it("offers no install on this computer when Docker is refused here", async () => {
    await opened({ refused: true });
    await act(async () => type($<HTMLInputElement>("#setup-project"), "Shop"));
    await click("Next");
    const local = $<HTMLInputElement>('input[name="setup-where"][value="local"]');
    expect(local?.disabled).toBe(true);
    expect(local?.parentElement?.textContent).toContain("Docker is not used here");
  });

  it("sums up every step that will run, in order", async () => {
    await opened();
    await toStreams();
    await act(async () => type($<HTMLInputElement>("#setup-stream-target"), "db"));
    await click("Add");
    await click("Next");
    await click("Next");
    expect(page()).toBe("Summary");
    expect([...document.querySelectorAll("#setup-steps li")].map((l) => l.textContent)).toEqual([
      "Create project Shop",
      "Install a Sump on ops@shop",
      "Add data source db:22",
    ]);
  });
});

describe("TEST-000432-sJpO9KMY: an install on this computer only when Docker answers", () => {
  const local = () => $<HTMLInputElement>('input[name="setup-where"][value="local"]');
  const label = () => local()?.parentElement?.textContent;
  const toSump = async () => {
    await act(async () => type($<HTMLInputElement>("#setup-project"), "Shop"));
    await click("Next");
  };

  it("offers it, and goes on with it, when Docker answers", async () => {
    await opened();
    await toSump();
    expect(local()?.disabled).toBe(false);
    expect(label()).toBe(" On this computer");
    await act(async () => local()?.click());
    await later();
    expect(page()).toBe("Data sources");
  });

  it("is disabled, saying why, when Docker is absent or cannot be asked; a host over SSH stays offered", async () => {
    const plan = vi.fn(async () => ({ docker: false }));
    await opened({ plan });
    await toSump();
    expect(local()?.disabled).toBe(true);
    expect(label()).toContain("Docker does not answer here");
    expect($<HTMLInputElement>('input[name="setup-where"][value="remote"]')?.disabled).toBe(false);
    plan.mockRejectedValue(new Error("gone"));
    await click("Back");
    await click("Next");
    expect(local()?.disabled).toBe(true);
  });

  it("is disabled until Docker has answered", async () => {
    let answer: (p: { docker: boolean }) => void = () => {};
    await opened({ plan: () => new Promise((resolve) => (answer = resolve)) });
    await toSump();
    expect(local()?.disabled).toBe(true);
    expect(label()).toContain("checking for Docker…");
    await act(async () => answer({ docker: true }));
    expect(local()?.disabled).toBe(false);
  });

  it("runs no script's install here without Docker, and sees Docker started meanwhile", async () => {
    const script = {
      version: 1,
      project: "Shop",
      sump: { where: "local" },
      selfFollowed: { containers: [], services: [] },
      streams: [],
      events: [],
    } as unknown as SetupScript;
    let up = false;
    const h = await opened({
      plan: async () => ({ docker: up }),
      from: { script, ask: [], notes: [] },
    });
    expect(page()).toBe("Summary");
    await click("Set Up");
    expect(h.run).not.toHaveBeenCalled();
    expect(page()).toBe("Log Sump");
    expect(error()).toContain("Docker does not answer on this computer");
    up = true;
    await click("Back");
    await click("Next");
    expect(local()?.disabled).toBe(false);
    expect(local()?.checked).toBe(true);
    await later();
    expect(page()).toBe("Data sources");
  });
});

describe("TEST-000400-sJpO9KMY: Set Up shows each step, stops at a failure and resumes", () => {
  it("runs from the summary, each step's state shown as it changes", async () => {
    const h = await opened();
    await toStreams();
    await click("Next");
    await click("Next");
    await click("Set Up");
    expect(h.run).toHaveBeenCalledWith({
      script: expect.objectContaining({ project: "Shop" }),
      secrets: { apiKeys: {} },
    });
    await h.progress([{ key: "project", label: "Create project Shop", state: "running" }]);
    expect($("#setup-steps")?.textContent).toContain("Create project Shop — running");
    expect(h.say).toHaveBeenCalledWith("Project Shop is set up");
    expect(button("Close")).toBeDefined();
  });

  it("TEST-000420-sJpO9KMY: Stop asks in a dialog of its own, then stops after the step running", async () => {
    const h = await opened({ run: () => new Promise(() => {}) });
    await toStreams();
    await click("Next");
    await click("Next");
    await click("Set Up");
    await click("Stop");
    expect($("#dlg-setup-stop")?.hasAttribute("open")).toBe(true);
    await act(async () => $("#setup-stop-cancel")?.click());
    expect($("#dlg-setup-stop")?.hasAttribute("open")).toBe(false);
    expect(h.stop).not.toHaveBeenCalled();
    await click("Stop");
    await act(async () => $("#setup-stop-confirm")?.click());
    expect(h.stop).toHaveBeenCalledOnce();
  });

  it("shows a failed step with its reason, opens its page, and Resume runs from it", async () => {
    const h = await opened({
      run: async (steps) => ({
        ok: true,
        end: "failed",
        steps: steps.map((s, i) =>
          i === 0
            ? { ...s, state: "done" }
            : i === 1
              ? { ...s, key: "sump", state: "failed", reason: "no Compose" }
              : s,
        ),
      }),
    });
    await toStreams();
    await click("Next");
    await click("Next");
    await click("Set Up");
    expect(error()).toBe("Install a Sump on ops@shop failed: no Compose");
    expect(page()).toBe("Log Sump");
    expect($<HTMLInputElement>("#setup-project")?.disabled).toBe(true);
    await act(async () => type($<HTMLInputElement>("#setup-target"), "ops@other"));
    await later();
    await click("Next");
    await click("Next");
    await click("Resume");
    expect(h.resume).toHaveBeenCalledWith(
      expect.objectContaining({
        script: expect.objectContaining({ sump: expect.objectContaining({ target: "ops@other" }) }),
      }),
    );
  });
});

describe("TEST-000401-sJpO9KMY: a script fills the wizard; Save as Setup Script…", () => {
  const script: SetupScript = {
    project: "Shop",
    sump: {
      where: "remote",
      target: "ops@shop",
      sshPort: 22,
      sumpPort: 8765,
      image: { kind: "default" },
      private: false,
    },
    selfFollowed: null,
    streams: [{ kind: "ssh", target: "db", port: 22, followed }],
    events: [],
  };

  it("opens at the first page missing a value, or the summary, and runs nothing yet", async () => {
    expect(pageFor(["project"])).toBe(0);
    expect(pageFor(["sump.target"])).toBe(1);
    expect(pageFor([])).toBe(4);
    const h = await opened({ from: { script, ask: [], notes: [] } });
    expect(page()).toBe("Summary");
    expect($("#setup-steps")?.textContent).toContain("Add data source db:22");
    expect(h.run).not.toHaveBeenCalled();
  });

  it("opens at the Sump page when its host is missing, saying a note", async () => {
    const missing = { ...script, sump: { ...script.sump, target: undefined } };
    await opened({
      from: {
        script: missing,
        ask: ["sump.target"],
        notes: ["There is no key file /k here: choose it again."],
      },
    });
    expect(page()).toBe("Log Sump");
    expect(document.body.textContent).toContain("There is no key file /k here: choose it again.");
  });

  it("saves the answers but never an API key", async () => {
    const h = await opened({ from: { script, ask: [], notes: [] } });
    await click("Save as Setup Script…");
    expect(h.save).toHaveBeenCalledWith({ script });
    expect(JSON.stringify(h.save.mock.calls)).not.toMatch(/api/i);
    expect(h.say).toHaveBeenCalledWith("Setup script saved as /x/Shop.setup.yaml");
  });
});

describe("TEST-000457-sJpO9KMY: Install Now, then the containers from the Sump's own list", () => {
  const streamsOf = (script: SetupScript) => script.streams.length;

  /** The wizard whose Sump answers, at its Log Sump page with a host given. */
  async function atSump(made: { accessKey?: string; failed?: boolean } = {}) {
    const sent: [string, string, unknown][] = [];
    const h = await opened({
      request: async (m) => {
        sent.push([m.method, m.path, m.body]);
        if (m.path === "/streams" && m.method === "GET")
          return { ok: true, value: { streams: [] } };
        if (m.path === "/streams")
          return { ok: true, value: { id: "ssh:ops@db:22", kind: "ssh", label: "ops@db" } };
        if (m.path.endsWith("/targets"))
          return {
            ok: true,
            value: {
              containers: [
                { id: "1", name: "web", image: "nginx" },
                { id: "2", name: "api", image: "api:1" },
              ],
              services: null,
              followed: { containers: [], services: [] },
            },
          };
        if (m.path === "/plugins/ssh/public-key")
          return { ok: true, value: { public_key: "ssh-ed25519 AAAA sump" } };
        return { ok: true, value: m.body ?? null };
      },
      run: async (steps) => ({
        ok: true,
        end: made.failed ? "failed" : "done",
        steps: steps.map((s, i) =>
          made.failed && i === 1
            ? { ...s, key: "sump", state: "failed", reason: "no Compose" }
            : { ...s, state: "done" },
        ),
        ...(made.accessKey ? { accessKey: made.accessKey } : {}),
      }),
    });
    await act(async () => type($<HTMLInputElement>("#setup-project"), "Shop"));
    await click("Next");
    await act(async () => type($<HTMLInputElement>("#setup-target"), "ops@shop"));
    return { ...h, sent };
  }

  it("installs the project and its Sump only, then lists its containers to tick", async () => {
    const h = await atSump();
    await click("Install Now");
    const first = h.run.mock.calls[0]?.[0].script as SetupScript;
    expect([first.project, first.selfFollowed, streamsOf(first), first.events]).toEqual([
      "Shop",
      null,
      0,
      [],
    ]);
    expect(page()).toBe("Data sources");
    expect($<HTMLElement>("#setup-self-follow")?.closest("label")?.hidden).toBe(true);
    await act(async () => $<HTMLInputElement>('#docker-targets input[value="api"]')?.click());
    await click("Next");
    await click("Next");
    expect([...document.querySelectorAll("#setup-steps li")].map((l) => l.textContent)).toEqual([
      "Create project Shop — done",
      "Install a Sump on ops@shop — done",
      "Collect api on the Sump's own host — waiting",
    ]);
    await click("Set Up");
    expect(h.run).toHaveBeenCalledOnce();
    expect(h.resume).toHaveBeenCalledWith(
      expect.objectContaining({
        script: expect.objectContaining({ selfFollowed: { containers: ["api"], services: [] } }),
      }),
    );
  });

  it("adds another host in Add Data Source…'s steps: saved in the script, not added again", async () => {
    const h = await atSump();
    await click("Install Now");
    await click("Add Data Source…");
    const dialog = () => $("#dlg-add-source");
    expect(dialog()?.hasAttribute("open")).toBe(true);
    await act(async () => type($<HTMLInputElement>("#as-target"), "ops@db"));
    await act(async () => $("#as-next")?.click());
    await act(async () => $("#as-next")?.click());
    await act(async () =>
      $<HTMLInputElement>('#dlg-add-source #docker-targets input[value="web"]')?.click(),
    );
    await act(async () => $("#as-next")?.click());
    expect(dialog()?.hasAttribute("open")).toBe(false);
    expect($("#setup-streams")?.textContent).toContain("ops@db, added, collecting web");
    // Kept: closing its steps did not take it out again.
    expect(h.sent.some(([method]) => method === "DELETE")).toBe(false);
    await click("Next");
    await click("Next");
    await click("Save as Setup Script…");
    expect(h.save).toHaveBeenCalledWith({
      script: expect.objectContaining({
        streams: [
          {
            kind: "ssh",
            target: "ops@db",
            port: 22,
            followed: { containers: ["web"], services: [] },
          },
        ],
      }),
    });
    await click("Set Up");
    expect(streamsOf(h.resume.mock.calls[0]?.[0].script as SetupScript)).toBe(0);
  });

  it("stays on the page with the reason when it fails, and goes on from the failed step", async () => {
    const h = await atSump({ failed: true });
    await click("Install Now");
    expect(page()).toBe("Log Sump");
    expect(error()).toBe("Install a Sump on ops@shop failed: no Compose");
    await act(async () => type($<HTMLInputElement>("#setup-target"), "ops@other"));
    await click("Install Now");
    expect(h.run).toHaveBeenCalledOnce();
    expect(h.resume).toHaveBeenCalledOnce();
    expect(page()).toBe("Data sources");
  });

  it("shows a private Sump's access key before it goes on", async () => {
    await atSump({ accessKey: "k3y-once" });
    await click("Install Now");
    expect(page()).toBe("Log Sump");
    expect($("#setup-access-shown")?.textContent).toContain("k3y-once");
    expect(button("Install Now")).toBeUndefined();
    await click("Next");
    expect(page()).toBe("Data sources");
    expect($("#docker-targets")?.textContent).toContain("web");
  });
});
