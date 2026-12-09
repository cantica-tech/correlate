import { describe, expect, it } from "vitest";
import { SECTIONS, SEPARATOR } from "../../../renderer/src/shell/sections.js";
import { SECTIONS as SECTION_IDS, SIDEBAR_ACTIONS } from "../sidebar.js";

// REQ-000021-sJpO9KMY: the main process knows exactly the sidebar's actions
// and sections, so the detached window can ask for any entry and nothing else.

describe("REQ-000021-sJpO9KMY: the sidebar's actions", () => {
  it("are the renderer's entries, Preferences, About and Quit, and the project panels' own", () => {
    const entries = SECTIONS.flatMap((s) =>
      s.entries.filter((e) => e !== SEPARATOR).map((e) => e.action),
    );
    // The panels (correlate-sidebar Phase 2): the selected project's Sump, the
    // live view, and the File menu's New and Load asked of the sidebar.
    const panels = ["use-selected-sump", "show-live", "ask-new-project", "ask-load-project"];
    expect([...entries, "preferences", "about", "quit", ...panels]).toEqual([...SIDEBAR_ACTIONS]);
    expect(SECTIONS.map((s) => s.id)).toEqual([...SECTION_IDS]);
  });
});
