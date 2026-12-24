/**
 * "Never use Docker on this computer" (REQ-000122-sJpO9KMY,
 * br-CONN-000010-sJpO9KMY, br-CONN-000006-sJpO9KMY): the kept choice and the
 * first start's question (TEST-000379-sJpO9KMY); no `docker` started here
 * while it is on, by the runner, the startup plan, a local install, the image
 * copy over SSH or the local Sump's log follow (TEST-000380-sJpO9KMY).
 */
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const spawned: string[] = [];
vi.mock("node:child_process", async (original) => {
  const real = await original<typeof import("node:child_process")>();
  return {
    ...real,
    spawn: vi.fn((command: string, args: string[], options?: object) => {
      spawned.push(command);
      return real.spawn(command, args, options ?? {});
    }),
  };
});

const { spawn } = await import("node:child_process");
const { dockerFollow } = await import("../../ownlog/follow.js");
const policy = await import("../dockerpolicy.js");
const { provisionLocal } = await import("../local.js");
const { startupPlan } = await import("../plan.js");
const { hasLocalImage, streamImageOverSsh } = await import("../remote.js");
const { runCommand } = await import("../runner.js");
type RemoteShell = import("../ssh.js").RemoteShell;

/** Settings parts in memory. */
function memorySettings(initial: Record<string, unknown> = {}) {
  const parts: Record<string, unknown> = { ...initial };
  return {
    parts,
    part: (key: string) => parts[key],
    setPart: (key: string, value: unknown) => {
      parts[key] = value;
    },
  };
}

beforeEach(() => {
  spawned.length = 0;
  policy.refuseDocker(false);
});
afterEach(() => policy.refuseDocker(false));

describe("TEST-000379-sJpO9KMY: the choice and the first start's question", () => {
  it("is off until chosen, and asked only on a first start never answered", () => {
    const settings = memorySettings();
    let first = true;
    const deps = { settings, firstStart: () => first };
    expect(policy.loadDockerPolicy(settings)).toBe(false);
    expect(policy.dockerChoice(deps)).toEqual({ refused: false, ask: true, noSump: true });
    first = false;
    expect(policy.dockerChoice(deps)).toEqual({ refused: false, ask: false, noSump: false });
    first = true;
    expect(policy.setDockerChoice(false, deps)).toEqual({
      refused: false,
      ask: false,
      noSump: true,
    });
    expect(settings.parts.docker).toEqual({ refused: false });
  });

  it("runs no docker before the first start's question is answered", () => {
    const settings = memorySettings();
    expect(policy.loadDockerPolicy(settings)).toBe(false);
    expect(policy.dockerRefused()).toBe(true); // held: never chosen
    policy.releaseUnlessAsking({ settings, firstStart: () => true });
    expect(policy.dockerRefused()).toBe(true); // the question is asked
    policy.setDockerChoice(false, { settings, firstStart: () => true });
    expect(policy.dockerRefused()).toBe(false); // answered: Docker allowed
  });

  it("allows Docker at once when Sumps are known and the choice was never made", () => {
    const settings = memorySettings();
    policy.loadDockerPolicy(settings);
    policy.releaseUnlessAsking({ settings, firstStart: () => false });
    expect(policy.dockerRefused()).toBe(false);
    policy.loadDockerPolicy(memorySettings({ docker: { refused: true } }));
    policy.releaseUnlessAsking({
      settings: memorySettings({ docker: { refused: true } }),
      firstStart: () => false,
    });
    expect(policy.dockerRefused()).toBe(true); // chosen: kept
  });

  it("keeps the choice across restarts and turns the switch on at load", () => {
    const settings = memorySettings();
    const log = vi.fn();
    policy.setDockerChoice(true, { settings, firstStart: () => true, log });
    expect(log).toHaveBeenCalledWith("Docker is now refused on this computer");
    policy.refuseDocker(false); // a restart
    expect(policy.loadDockerPolicy(memorySettings(settings.parts))).toBe(true);
    expect(policy.dockerRefused()).toBe(true);
  });

  it("refuses anything but true or false, and reads a damaged setting as never chosen", () => {
    const settings = memorySettings({ docker: { refused: "yes" } });
    const deps = { settings, firstStart: () => true };
    expect(() => policy.setDockerChoice("on", deps)).toThrow(/true or false/);
    expect(policy.parseDockerPart(settings.part("docker"))).toBeUndefined();
    expect(policy.dockerChoice(deps).ask).toBe(true);
  });

  it("answers docker:get and docker:set", async () => {
    const handlers = new Map<string, (event: never, message: unknown) => unknown>();
    const settings = memorySettings();
    policy.registerDockerPolicyIpc(
      { handle: (channel, listener) => handlers.set(channel, listener) },
      { settings, firstStart: () => true },
    );
    expect(await handlers.get(policy.DOCKER_GET_CHANNEL)?.({} as never, undefined)).toEqual({
      refused: false,
      ask: true,
      noSump: true,
    });
    expect(await handlers.get(policy.DOCKER_SET_CHANNEL)?.({} as never, true)).toEqual({
      ok: true,
      refused: true,
      ask: false,
      noSump: true,
    });
    expect(await handlers.get(policy.DOCKER_SET_CHANNEL)?.({} as never, 1)).toMatchObject({
      ok: false,
    });
  });
});

describe("TEST-000380-sJpO9KMY: no docker here while Docker is refused", () => {
  it("the runner ends a docker command at once, without starting it; others still run", async () => {
    policy.refuseDocker(true);
    const r = await runCommand("docker", ["version"]);
    expect(r).toEqual({
      code: null,
      stdout: "",
      stderr: policy.DOCKER_REFUSED_MESSAGE,
      timedOut: false,
    });
    expect(spawned).toEqual([]);
    const node = await runCommand(process.execPath, ["-e", "process.stdout.write('hi')"]);
    expect(node.stdout).toBe("hi");
  });

  it("the startup plan offers a remote Sump only, without asking Docker", async () => {
    const run = vi.fn();
    policy.refuseDocker(true);
    const plan = await startupPlan(undefined, run);
    expect(plan).toMatchObject({ firstRun: true, docker: false, offers: ["remote"] });
    expect(run).not.toHaveBeenCalled();
  });

  it("a local Sump is refused with a clear error, nothing run", async () => {
    policy.refuseDocker(true);
    const run = vi.fn();
    const ctx = { run, lifecycle: { get: () => undefined } } as unknown as Parameters<
      typeof provisionLocal
    >[0];
    expect(await provisionLocal(ctx)).toEqual({
      ok: false,
      step: "check Docker",
      message: policy.DOCKER_REFUSED_MESSAGE,
    });
    expect(run).not.toHaveBeenCalled();
  });

  /** A host shell that records what it was asked. */
  function shell(): RemoteShell & { asked: string[] } {
    const asked: string[] = [];
    return {
      asked,
      hostKey: "SHA256:host",
      exec: async (command) => {
        asked.push(command);
        return { code: 0, stdout: "", stderr: "", timedOut: false };
      },
      probePort: async () => "open" as const,
      close: () => {},
    };
  }
  const image = "ghcr.io/cantica-tech/correlate-sump:0.0.0-missing";

  it("an image the host cannot pull is not copied from here; the advice names the host's ways", async () => {
    policy.refuseDocker(true);
    const host = shell();
    const hasImage = vi.fn(async () => true as const);
    const failed = streamImageOverSsh(host, image, "manifest unknown", { hasImage });
    await expect(failed).rejects.toMatchObject({ step: "get the Sump's image" });
    const reason = await failed.catch((e: { reason: string }) => e.reason);
    expect(reason).toContain("cannot be copied from this computer");
    expect(reason).toContain("a .tar or .tar.gz image file");
    expect(reason).not.toMatch(/Pull or build/);
    expect(hasImage).not.toHaveBeenCalled();
    expect(host.asked).toEqual([]);
    expect(spawned).toEqual([]);
  });

  it("without Docker here the advice is the same, not to pull or build here", async () => {
    const host = shell();
    const failed = streamImageOverSsh(host, image, "manifest unknown", {
      hasImage: async () => "no-docker",
    });
    const reason = await failed.catch((e: { reason: string }) => e.reason);
    expect(reason).toMatch(/this computer has no Docker to copy it over SSH\. Choose another/);
    expect(reason).not.toMatch(/Pull or build/);
    expect(host.asked).toEqual([]);
  });

  it("asking for a local image starts no docker", async () => {
    policy.refuseDocker(true);
    expect(await hasLocalImage(image)).toBe("no-docker");
    expect(spawned).toEqual([]);
  });

  it("the local Sump's log is not looked for, and a follow running ends", async () => {
    policy.refuseDocker(true);
    expect(await dockerFollow.container()).toBeNull();
    expect(spawned).toEqual([]);

    policy.refuseDocker(false);
    const child = Object.assign(new EventEmitter(), {
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      kill: vi.fn(),
    });
    vi.mocked(spawn).mockImplementationOnce(() => child as never);
    const onEnd = vi.fn();
    dockerFollow.follow("c0ffee", () => {}, onEnd);
    policy.refuseDocker(true);
    expect(child.kill).toHaveBeenCalled();
    child.emit("close", null);
    expect(onEnd).toHaveBeenCalled();
  });
});
