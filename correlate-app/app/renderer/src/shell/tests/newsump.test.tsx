/**
 * Add Log Sump… (REQ-000058-sJpO9KMY, FEAT-000060-sJpO9KMY): the request a form
 * makes (the SSH key and the server image chosen), what a failure says, and
 * cttc's New Gateway markup.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ShellBridge } from "../bridge.js";
import { EMPTY_FORM, failureText, NewSumpDialog, provisionFor } from "../NewSumpDialog.js";

const filled = { ...EMPTY_FORM, user: "ops", host: "box.example.org" };

describe("REQ-000058-sJpO9KMY: the Add Log Sump form", () => {
  it("asks for this version's image with the app's own key by default", () => {
    expect(provisionFor(filled)).toEqual({
      sshTarget: "ops@box.example.org",
      sshPort: 22,
      name: "box.example.org",
      image: { kind: "default" },
      switchTo: true,
    });
  });

  it("TEST-000413-sJpO9KMY: sends Keep on this host for a Sump it installs, never for a join", () => {
    expect(provisionFor({ ...filled, kept: true })).toMatchObject({ kept: true });
    expect(provisionFor(filled)).not.toHaveProperty("kept");
    expect(
      provisionFor({ ...filled, kept: true, kind: "join", sumpPort: 8766, accessKey: "k" }),
    ).not.toHaveProperty("kept");
  });

  it("sends a local image file, a registry reference, a key file or a pasted key", () => {
    expect(
      provisionFor({ ...filled, imageMode: "tarball", imagePath: "/dl/correlate-sump.tar.gz" }),
    ).toMatchObject({ image: { kind: "file", path: "/dl/correlate-sump.tar.gz" } });
    expect(
      provisionFor({ ...filled, imageMode: "registry", imageRef: " reg/sump:1 " }),
    ).toMatchObject({ image: { kind: "registry", ref: "reg/sump:1" } });
    expect(
      provisionFor({ ...filled, keyMode: "path", keyPath: "/home/ops/.ssh/id" }),
    ).toMatchObject({
      keyFile: "/home/ops/.ssh/id",
    });
    expect(provisionFor({ ...filled, keyMode: "paste", keyPaste: "-----BEGIN" })).toMatchObject({
      keyPem: "-----BEGIN",
    });
  });

  it("says what is missing before sending anything", () => {
    expect(provisionFor(EMPTY_FORM)).toMatch(/SSH username/);
    expect(provisionFor({ ...filled, port: 0 })).toMatch(/SSH port/);
    expect(provisionFor({ ...filled, imageMode: "tarball" })).toMatch(/image file/);
    expect(provisionFor({ ...filled, imageMode: "registry" })).toMatch(/image reference/);
    expect(provisionFor({ ...filled, keyMode: "path" })).toMatch(/key file/);
    expect(provisionFor({ ...filled, keyMode: "paste" })).toMatch(/Paste/);
  });

  it("says a failure's step, or a refusal as it is", () => {
    expect(
      failureText({
        ok: false,
        step: "load the image file on the host",
        message: "unexpected EOF",
      }),
    ).toBe("Could not load the image file on the host: unexpected EOF");
    expect(failureText({ ok: false, step: "check", message: "box already has a Sump" })).toBe(
      "box already has a Sump",
    );
  });

  it("is cttc's New Gateway dialog, its image choices kept", () => {
    const out = renderToStaticMarkup(
      <NewSumpDialog bridge={{ sump: {} } as ShellBridge} open={false} onClose={() => {}} />,
    );
    expect(out).toMatch(/^<dialog id="dlg-gateway-setup"/);
    for (const id of [
      "gw-ssh-user",
      "gw-ssh-host",
      "gw-ssh-port",
      "gw-key-paste",
      "gw-btn-connect",
    ]) {
      expect(out).toContain(`id="${id}"`);
    }
    expect(out).toContain("Local .tar or .tar.gz file");
    expect(out).toMatch(/id="gw-image-tarball-row" hidden=""/);
  });
});
