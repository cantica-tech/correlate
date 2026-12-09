/**
 * br-PROJ-000002-sJpO9KMY: the store's format, version 1 (design section
 * 11.2), read strictly; a newer version told apart; br-PROJ-000004: a Sump
 * in two projects is refused.
 */
import { describe, expect, it } from "vitest";
import {
  emptyStore,
  parseStore,
  type StoreData,
  StoreFormatError,
  type StoreProject,
  writeStore,
} from "../schema.js";

function sample(): StoreData {
  return {
    ...emptyStore(),
    projects: [
      {
        id: "prj-1",
        name: "Payments",
        created: "2026-12-09T15:04:00.000Z",
        sumps: [
          {
            id: "sump-3c1f",
            label: "deploy@docker-host",
            state: "active",
            streams: [{ id: "str-api", name: "api" }],
            events: [{ id: "evt-7", name: "high latency" }],
          },
        ],
        selectedSump: "sump-3c1f",
        metrics: [{ id: "met-91", path: "incidents/checkout.recording", tracks: {} }],
        external: [
          {
            id: "ext-2",
            path: "/Users/me/old/run.recording",
            folder: "incidents",
            tracks: { api: { delaySecs: -2.5, hidden: true } },
          },
        ],
      },
    ],
    session: { panels: ["prj-1"], tabs: [{ kind: "project", id: "prj-1" }], active: 0 },
  };
}

describe("br-PROJ-000002-sJpO9KMY: store.yaml version 1", () => {
  it("reads back what it writes", () => {
    const data = sample();
    const text = writeStore(data);
    expect(text).toMatch(/^schema: correlate-store\nversion: 1\n/);
    expect(parseStore(text)).toEqual(data);
  });

  it("tells a newer store apart, to keep it as it is", () => {
    const text = writeStore(sample()).replace("version: 1", "version: 2");
    expect(() => parseStore(text)).toThrow(StoreFormatError);
    try {
      parseStore(text);
    } catch (error) {
      expect((error as StoreFormatError).newer).toBe(true);
      expect((error as Error).message).toContain("newer");
    }
  });

  it.each([
    ["not YAML", "schema: [unclosed"],
    ["another schema", "schema: something-else\nversion: 1\n"],
    ["no version", "schema: correlate-store\n"],
    ["an old version", "schema: correlate-store\nversion: 0\n"],
    ["a duplicate key", "schema: correlate-store\nversion: 1\nversion: 1\n"],
    ["aliases", "schema: correlate-store\nversion: 1\nprojects: &a []\nmigrated: *a\n"],
    [
      "a project without a name",
      "schema: correlate-store\nversion: 1\nprojects:\n  - id: p\n    created: x\n",
    ],
  ])("refuses %s, never newer", (_what, text) => {
    try {
      parseStore(text);
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(StoreFormatError);
      expect((error as StoreFormatError).newer).toBe(false);
    }
  });

  it("br-PROJ-000004-sJpO9KMY: refuses a Sump listed in two projects", () => {
    const data = sample();
    const second = {
      ...structuredClone(data.projects[0] as StoreProject),
      id: "prj-2",
      name: "Billing",
    };
    data.projects.push(second);
    expect(() => parseStore(writeStore(data))).toThrow(/sump/i);
  });
});
