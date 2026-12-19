// @vitest-environment jsdom
/**
 * Sump templates in the window (FEAT-000096-sJpO9KMY), rendered:
 * Save as Template… sends the Sump and the name, a refusal kept in the
 * dialog (TEST-000363-sJpO9KMY); New Log Sump… started from a template fills
 * its image and ports and sends the template (TEST-000364-sJpO9KMY); Sump
 * Templates… lists, changes and deletes them (TEST-000365-sJpO9KMY).
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ShellBridge, SumpTemplate, TemplatesBridge } from "../bridge.js";
import { EMPTY_FORM, NewSumpDialog, provisionFor, withTemplate } from "../NewSumpDialog.js";
import { SaveTemplateDialog } from "../projects/SaveTemplateDialog.js";
import { streamText, TemplatesDialog } from "../TemplatesDialog.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
  this.setAttribute("open", "");
};
HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
  this.removeAttribute("open");
};

const WEB: SumpTemplate = {
  id: "tpl-1",
  name: "web",
  createdAt: "2026-12-19T10:00:00Z",
  image: { kind: "registry", ref: "ghcr.io/x/sump:1" },
  sumpPort: 8800,
  sshPort: 2022,
  selfFollowed: null,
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
function type(input: HTMLInputElement | HTMLSelectElement, value: string) {
  const proto = Object.getPrototypeOf(input);
  Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(input, value);
  input.dispatchEvent(
    new Event(input instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }),
  );
}

function templatesBridge(over: Partial<TemplatesBridge> = {}): TemplatesBridge {
  return {
    list: vi.fn(async () => ({ ok: true as const, value: [structuredClone(WEB)] })),
    save: vi.fn(async (r) => ({ ok: true as const, value: { ...WEB, name: r.name } })),
    update: vi.fn(async (r) => ({ ok: true as const, value: { ...WEB, ...r.change } })),
    remove: vi.fn(async () => ({ ok: true as const, value: undefined })),
    ...over,
  };
}

describe("TEST-000363-sJpO9KMY: Save as Template…", () => {
  it("sends the Sump and the name, and keeps a refusal in the dialog", async () => {
    const templates = templatesBridge({
      save: vi
        .fn()
        .mockResolvedValueOnce({ ok: false, message: "There is already a template named db1." })
        .mockResolvedValueOnce({ ok: true, value: { ...WEB, name: "db" } }),
    });
    const onClose = vi.fn();
    const say = vi.fn();
    const bridge = { templates } as unknown as ShellBridge;
    await act(async () =>
      root.render(
        <SaveTemplateDialog
          bridge={bridge}
          sump={{ id: "s1", label: "db1" }}
          onClose={onClose}
          say={say}
        />,
      ),
    );
    const name = $<HTMLInputElement>("#save-template-name");
    expect(name?.value).toBe("db1");
    await act(async () => $<HTMLButtonElement>("#save-template-ok")?.click());
    expect(templates.save).toHaveBeenCalledWith({ sump: "s1", name: "db1" });
    expect($("#save-template-error")?.textContent).toBe("There is already a template named db1.");
    expect(onClose).not.toHaveBeenCalled();
    await act(async () => type(name as HTMLInputElement, "db"));
    await act(async () => $<HTMLButtonElement>("#save-template-ok")?.click());
    expect(templates.save).toHaveBeenLastCalledWith({ sump: "s1", name: "db" });
    expect(say).toHaveBeenCalledWith("Template db saved from db1");
    expect(onClose).toHaveBeenCalled();
  });
});

describe("TEST-000364-sJpO9KMY: New Log Sump… from a template", () => {
  it("fills the image and ports, and sends the template", () => {
    const form = withTemplate({ ...EMPTY_FORM, user: "ops", host: "db2" }, WEB);
    expect(form).toMatchObject({
      template: "tpl-1",
      port: 2022,
      sumpPort: 8800,
      imageMode: "registry",
      imageRef: "ghcr.io/x/sump:1",
    });
    expect(provisionFor(form)).toMatchObject({
      sshTarget: "ops@db2",
      sshPort: 2022,
      sumpPort: 8800,
      image: { kind: "registry", ref: "ghcr.io/x/sump:1" },
      template: "tpl-1",
    });
    const none = withTemplate(form, undefined);
    const request = provisionFor(none);
    expect(typeof request !== "string" && "template" in request).toBe(false);
    expect(typeof request !== "string" && "sumpPort" in request).toBe(false);
  });

  it("offers the templates, and sends the one chosen", async () => {
    const provisionRemote = vi.fn(async () => ({ ok: true as const, id: "s2" }));
    const add = vi.fn(async () => {});
    const bridge = {
      templates: templatesBridge(),
      sump: { provisionRemote, identityKey: async () => ({ ok: true, publicKey: "k" }) },
      status: { add },
    } as unknown as ShellBridge;
    await act(async () => root.render(<NewSumpDialog bridge={bridge} open onClose={() => {}} />));
    const select = $<HTMLSelectElement>("#gw-template");
    expect([...(select?.options ?? [])].map((o) => o.textContent)).toEqual(["None", "web"]);
    await act(async () => type(select as HTMLSelectElement, "tpl-1"));
    expect($<HTMLInputElement>("#gw-ssh-port")?.value).toBe("2022");
    expect($<HTMLInputElement>("#gw-image-ref")?.value).toBe("ghcr.io/x/sump:1");
    await act(async () => type($<HTMLInputElement>("#gw-ssh-user") as HTMLInputElement, "ops"));
    await act(async () => type($<HTMLInputElement>("#gw-ssh-host") as HTMLInputElement, "db2"));
    await act(async () => $<HTMLButtonElement>("#gw-btn-connect")?.click());
    expect(provisionRemote).toHaveBeenCalledWith(
      expect.objectContaining({ template: "tpl-1", sumpPort: 8800, sshPort: 2022 }),
    );
    expect(add).toHaveBeenCalledWith("Setting template web up on db2…");
  });

  it("shows no template choice when there is none", async () => {
    const bridge = {
      templates: templatesBridge({ list: vi.fn(async () => ({ ok: true as const, value: [] })) }),
      sump: {},
      status: { add: vi.fn() },
    } as unknown as ShellBridge;
    await act(async () => root.render(<NewSumpDialog bridge={bridge} open onClose={() => {}} />));
    expect($("#gw-template")).toBeNull();
  });
});

describe("TEST-000365-sJpO9KMY: Sump Templates…", () => {
  async function open(templates: TemplatesBridge) {
    const say = vi.fn();
    const bridge = { templates, sump: {} } as unknown as ShellBridge;
    await act(async () =>
      root.render(<TemplatesDialog bridge={bridge} open onClose={() => {}} say={say} />),
    );
    return say;
  }

  it("lists the templates with what they hold", async () => {
    await open(templatesBridge());
    expect($<HTMLSelectElement>("#tpl-select")?.value).toBe("tpl-1");
    expect($<HTMLInputElement>("#tpl-name")?.value).toBe("web");
    expect($<HTMLInputElement>("#tpl-ssh-port")?.value).toBe("2022");
    expect($<HTMLInputElement>("#tpl-sump-port")?.value).toBe("8800");
    expect($("#tpl-streams")?.textContent).toContain(streamText(WEB.streams[0] as never));
    expect($("#tpl-events")?.textContent).toContain("cpu high, on self");
  });

  it("saves a rename, a port, a stream's Private and a removed event", async () => {
    const templates = templatesBridge();
    const say = await open(templates);
    await act(async () => type($<HTMLInputElement>("#tpl-name") as HTMLInputElement, "web 2"));
    await act(async () => type($<HTMLInputElement>("#tpl-sump-port") as HTMLInputElement, "9000"));
    await act(async () => $<HTMLInputElement>('#tpl-streams input[type="checkbox"]')?.click());
    await act(async () => $<HTMLButtonElement>("#tpl-events button")?.click());
    await act(async () => $<HTMLButtonElement>("#tpl-save")?.click());
    expect(templates.update).toHaveBeenCalledWith({
      id: "tpl-1",
      change: {
        name: "web 2",
        image: WEB.image,
        sumpPort: 9000,
        sshPort: 2022,
        streams: [{ ...WEB.streams[0], private: true }],
        events: [],
      },
    });
    expect(say).toHaveBeenCalledWith("Template web 2 saved");
  });

  it("shows a refusal and keeps the change", async () => {
    const templates = templatesBridge({
      update: vi.fn(async () => ({ ok: false as const, message: "the Sump port must be 1-65535" })),
    });
    await open(templates);
    await act(async () => type($<HTMLInputElement>("#tpl-sump-port") as HTMLInputElement, "0"));
    await act(async () => $<HTMLButtonElement>("#tpl-save")?.click());
    expect($("#tpl-error")?.textContent).toBe("the Sump port must be 1-65535");
    expect($<HTMLInputElement>("#tpl-sump-port")?.value).toBe("0");
  });

  it("deletes after a confirmation", async () => {
    const templates = templatesBridge();
    const say = await open(templates);
    await act(async () => $<HTMLButtonElement>("#tpl-delete")?.click());
    expect(templates.remove).not.toHaveBeenCalled();
    await act(async () => $<HTMLButtonElement>("#tpl-delete-confirm")?.click());
    expect(templates.remove).toHaveBeenCalledWith({ id: "tpl-1" });
    expect(say).toHaveBeenCalledWith("Template web deleted");
  });

  it("says when there is no template", async () => {
    await open(templatesBridge({ list: vi.fn(async () => ({ ok: true as const, value: [] })) }));
    expect($("#tpl-empty")?.textContent).toContain("Save as Template…");
  });
});
