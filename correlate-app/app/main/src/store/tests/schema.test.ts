/**
 * br-PROJ-000002-sJpO9KMY: the store's format, version 2 (design section
 * 11.2; hierarchical-sumps section 9.4), read strictly, version 1 read as 2;
 * a newer version told apart; br-PROJ-000004: a Sump in two projects is
 * refused, and a sub-Sump is in its parent's project (FR-000323-sJpO9KMY).
 */
import { describe, expect, it } from "vitest";
import {
  emptyStore,
  hierarchyProblem,
  parseStore,
  parseStoreVersioned,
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

describe("br-PROJ-000002-sJpO9KMY: store.yaml version 2", () => {
  it("reads back what it writes", () => {
    const data = sample();
    const text = writeStore(data);
    expect(text).toMatch(/^schema: correlate-store\nversion: 2\n/);
    expect(parseStore(text)).toEqual(data);
  });

  it("tells a newer store apart, to keep it as it is", () => {
    const text = writeStore(sample()).replace("version: 2", "version: 3");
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

/** The sample with a parent Sump and its sub-Sump in Payments. */
function withChild(): StoreData {
  const data = sample();
  const project = data.projects[0] as StoreProject;
  project.sumps.push({
    id: "sump-9a07",
    label: "web1 (sub-Sump)",
    state: "active",
    streams: [],
    events: [],
    parent: "sump-3c1f",
    child: "ch-5e1a9c03b7d2",
  });
  return data;
}

describe("TEST-000323-sJpO9KMY: store.yaml version 2 carries sub-Sumps under their parent", () => {
  it("TEST-000323-sJpO9KMY: reads back a sub-Sump's parent and child id", () => {
    const data = withChild();
    const text = writeStore(data);
    expect(text).toContain("parent: sump-3c1f");
    expect(text).toContain("child: ch-5e1a9c03b7d2");
    expect(parseStore(text)).toEqual(data);
  });

  it("TEST-000323-sJpO9KMY: reads a version-1 store as version 2, nothing else changed", () => {
    const v2 = writeStore(sample());
    const v1 = v2.replace("version: 2", "version: 1");
    const read = parseStoreVersioned(v1);
    expect(read.from).toBe(1);
    expect(read.data).toEqual(sample());
    expect(read.data.version).toBe(2);
    expect(writeStore(read.data)).toBe(v2);
  });

  it.each([
    [
      "a parent not in the same project",
      (d: StoreData) => {
        const child = (d.projects[0] as StoreProject).sumps[1];
        if (child) child.parent = "sump-elsewhere";
      },
      /parent sump-elsewhere outside the project/,
    ],
    [
      "a parent that itself has a parent",
      (d: StoreData) => {
        const p = d.projects[0] as StoreProject;
        p.sumps.push({
          id: "sump-deeper",
          label: "web2 (sub-Sump)",
          state: "active",
          streams: [],
          events: [],
          parent: "sump-9a07",
          child: "ch-000000000001",
        });
      },
      /that itself has a parent/,
    ],
    [
      "a selected Sump that has a parent",
      (d: StoreData) => {
        (d.projects[0] as StoreProject).selectedSump = "sump-9a07";
      },
      /selected Sump web1 \(sub-Sump\) is a sub-Sump/,
    ],
    [
      "a sub-Sump without its child id",
      (d: StoreData) => {
        const child = (d.projects[0] as StoreProject).sumps[1];
        if (child) delete child.child;
      },
      /no child id/,
    ],
  ])("TEST-000323-sJpO9KMY: refuses %s, saying why, never newer", (_what, spoil, why) => {
    const data = withChild();
    spoil(data);
    try {
      parseStore(writeStore(data));
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(StoreFormatError);
      expect((error as StoreFormatError).newer).toBe(false);
      expect((error as Error).message).toMatch(why);
    }
    expect(hierarchyProblem(data.projects[0] as StoreProject)).toMatch(why);
  });
});

describe("TEST-000341-sJpO9KMY: an orphaned sub-Sump in store.yaml", () => {
  /** The sample, with a sub-Sump whose parent left: orphaned, no parent. */
  function withOrphan(): StoreData {
    const data = sample();
    (data.projects[0] as StoreProject).sumps.push({
      id: "sump-9a07",
      label: "web1 (sub-Sump)",
      state: "orphaned",
      streams: [],
      events: [],
      remote: { target: "ops@web1", sshPort: 22, sumpPort: 8775 },
    });
    return data;
  }

  it("TEST-000341-sJpO9KMY: parseStore accepts an orphaned sub-Sump without a parent, still version 2", () => {
    const data = withOrphan();
    const text = writeStore(data);
    expect(text).toContain("state: orphaned");
    expect(text).toContain("version: 2");
    expect(parseStore(text)).toEqual(data);
  });

  it("TEST-000341-sJpO9KMY: parseStore refuses one that has both a parent and the state orphaned", () => {
    const data = withChild();
    const child = (data.projects[0] as StoreProject).sumps[1];
    if (child) child.state = "orphaned";
    expect(() => parseStore(writeStore(data))).toThrow(
      /Sump web1 \(sub-Sump\) is orphaned but has a parent/,
    );
    expect(hierarchyProblem(data.projects[0] as StoreProject)).toMatch(/orphaned but has a parent/);
  });
});
