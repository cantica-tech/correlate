import { describe, expect, it } from "vitest";
import { SIDEBAR_ACTIONS } from "../sidebar.js";

// REQ-000021-sJpO9KMY: the main process knows exactly the sidebar's actions,
// so the detached window can ask for any of them and nothing else. The Sump
// and Events sections are gone (correlate-sidebar Phase 3,
// REQ-000070-sJpO9KMY): their Edit and Uninstall entries became the tree's
// Update… and Delete Log Sump…, the others stay for the menus and the bar.

describe("REQ-000021-sJpO9KMY: the sidebar's actions", () => {
  it("are the menus' entries, the project panels' and the tree's node actions", () => {
    expect([...SIDEBAR_ACTIONS]).toEqual([
      "new-sump",
      "join-sump",
      "new-data-stream",
      "edit-data-streams",
      "close-data-streams",
      "remove-data-stream",
      "create-event",
      "edit-events",
      "preferences",
      "about",
      "quit",
      "use-selected-sump",
      "show-live",
      "ask-new-project",
      "ask-load-project",
      "ask-import-project",
      "ask-export-project",
      "ask-first-sump",
      "edit-sump",
      "capture-metrics",
      "take-snapshot",
      "promote-data-stream",
      "edit-event",
      "use-stream",
      "show-logs",
      "stop-collecting",
      "show-help",
    ]);
    expect(SIDEBAR_ACTIONS).not.toContain("uninstall-sump");
  });
});
