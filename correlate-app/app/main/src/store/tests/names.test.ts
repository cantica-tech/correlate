/**
 * br-PROJ-000001-sJpO9KMY (ADR-000001): names valid and unique ignoring case;
 * the design's acceptance scenario 1 for the names themselves.
 */
import { describe, expect, it } from "vitest";
import { checkName, freeName, NAME_MAX, nameKey } from "../names.js";

describe("br-PROJ-000001-sJpO9KMY: project names", () => {
  it.each([
    "default",
    "DEFAULT",
    "Default",
    "a/b",
    "a\\b",
    "x:y",
    "what?",
    " x",
    "x ",
    "x.",
    ".x",
    ".",
    "..",
    "CON",
    "nul.txt",
    "com1",
    "LPT9",
    "tab\there",
    "",
    "x".repeat(NAME_MAX + 1),
  ])("refuses %j with a reason", (name) => {
    const check = checkName(name, []);
    expect(check.ok).toBe(false);
    if (!check.ok) expect(check.reason.length).toBeGreaterThan(5);
  });

  it.each(["Payments", "Zahlungsverkehr – Ü", "数据流", "a.b", "x".repeat(NAME_MAX), "console"])(
    "accepts %j",
    (name) => {
      expect(checkName(name, [])).toEqual({ ok: true, name });
    },
  );

  it("refuses a name differing from a sibling only by case, saying which", () => {
    expect(checkName("payments", ["Payments"])).toEqual({
      ok: false,
      reason: "A project named Payments already exists.",
    });
    expect(checkName("STRASSE", ["straße"]).ok).toBe(false);
  });

  it("stores names NFC and compares composed and decomposed forms as one", () => {
    const decomposed = "Café";
    const check = checkName(decomposed, []);
    expect(check).toEqual({ ok: true, name: "Café" });
    expect(checkName("Café", [decomposed]).ok).toBe(false);
    expect(nameKey(decomposed)).toBe(nameKey("CAFÉ"));
  });

  it("finds free, safe names for names the app chooses", () => {
    expect(freeName("Payments", ["payments"])).toBe("Payments (2)");
    expect(freeName("Payments", ["Payments", "Payments (2)"])).toBe("Payments (3)");
    expect(freeName("a/b: c?", [])).toBe("a_b_ c_");
    expect(freeName("  .hidden. ", [])).toBe("hidden");
    expect(freeName("default", [])).toBe("default project");
    expect(freeName("", [])).toBe("Project");
    for (const n of ["CON", "x".repeat(300), "\u0001"])
      expect(checkName(freeName(n, []), []).ok).toBe(true);
  });
});
