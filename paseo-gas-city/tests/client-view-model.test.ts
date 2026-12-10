import { describe, expect, test } from "vitest";
import {
  buildDashboardSections,
  cityQueryRoot,
  cityScreenParams,
  cityScreenTitle,
  convoyProgress,
  factoryIdentity,
  factoryTabTitle,
  itemIdentity,
  parseCityParam,
  parseSlingArguments,
  presentSection,
  refreshPresentation,
  rigAlert,
  rigStatusLabel,
  selectAvailableCity,
  sessionAccessibilityLabel,
  sessionActionsFor,
  supervisorHealth,
} from "../client/view-model";
import type { SupervisorDiscovery } from "../shared";
import {
  attentionFixture,
  cityRigSnapshotFixture,
  convoysFixture,
  eventsFixture,
  sessionsFixture,
  supervisorDiscoveryFixture,
  workFixture,
} from "./fixtures";

describe("Gas City dashboard view model", () => {
  test("prioritizes operational rows and names their actual scopes", () => {
    const sections = buildDashboardSections({
      attention: {
        ...attentionFixture,
        items: [
          attentionFixture.items[0],
          { ...attentionFixture.items[0], id: "critical", severity: "critical" },
        ],
      },
      sessions: {
        ...sessionsFixture,
        items: [
          { ...sessionsFixture.items[0], id: "stopped", running: false },
          sessionsFixture.items[0],
        ],
      },
      convoys: {
        ...convoysFixture,
        items: [
          convoysFixture.items[0],
          { ...convoysFixture.items[0], id: "blocked", blocked: true },
        ],
      },
      work: workFixture,
      events: {
        ...eventsFixture,
        items: [eventsFixture.items[0], { ...eventsFixture.items[0], sequence: 43 }],
      },
    });

    expect(sections.map(({ title }) => title)).toEqual([
      "Attention · city + rig",
      "Sessions · mapped rig",
      "Convoys · mapped rig + unattributed",
      "Work · mapped rig",
      "Recent events · city-wide",
    ]);
    expect(sections[0]?.data[0]).toMatchObject({ kind: "attention", item: { id: "critical" } });
    expect(sections[1]?.data[0]).toMatchObject({ kind: "session", item: { running: true } });
    expect(sections[2]?.data[0]).toMatchObject({ kind: "convoy", item: { id: "blocked" } });
    expect(sections[3]?.data[0]).toMatchObject({ kind: "work", item: { id: "al-123" } });
    expect(sections[4]?.data[0]).toMatchObject({ kind: "event", item: { sequence: 43 } });
  });

  test("orders equal-state rows by recency and nullable priority", () => {
    const sections = buildDashboardSections({
      attention: {
        ...attentionFixture,
        items: [
          { ...attentionFixture.items[0], id: "older", observedAt: "invalid" },
          attentionFixture.items[0],
        ],
      },
      sessions: {
        ...sessionsFixture,
        items: [
          {
            ...sessionsFixture.items[0],
            id: "older",
            createdAt: "2026-09-10T06:00:00Z",
            lastActiveAt: null,
          },
          sessionsFixture.items[0],
        ],
      },
      convoys: {
        ...convoysFixture,
        items: [
          { ...convoysFixture.items[0], id: "unprioritized", priority: null },
          convoysFixture.items[0],
        ],
      },
      work: {
        ...workFixture,
        items: [
          { ...workFixture.items[0], id: "unprioritized", priority: null },
          workFixture.items[0],
        ],
      },
      events: eventsFixture,
    });

    expect(sections[0]?.data[0]).toMatchObject({
      kind: "attention",
      item: { id: "session:al-session-1:pending" },
    });
    expect(sections[1]?.data[0]).toMatchObject({ kind: "session", item: { id: "al-session-1" } });
    expect(sections[2]?.data[0]).toMatchObject({ kind: "convoy", item: { id: "al-convoy-1" } });
    expect(sections[3]?.data[0]).toMatchObject({ kind: "work", item: { id: "al-123" } });
  });

  test("keeps every empty operational lane explicit", () => {
    const sections = buildDashboardSections({
      attention: { scope: "city", items: [], truncated: false },
      sessions: { scope: "city", items: [], truncated: false },
      convoys: { scope: "city", items: [], truncated: false },
      work: { scope: "city", items: [], truncated: false },
      events: { scope: "city", items: [], truncated: false },
    });

    expect(sections.map((section) => section.data[0])).toEqual([
      { kind: "empty", message: "No resources need attention." },
      { kind: "empty", message: "No sessions in this scope." },
      { kind: "empty", message: "No convoys in this scope." },
      { kind: "empty", message: "No work in this scope." },
      { kind: "empty", message: "No recent events." },
    ]);
  });

  test("surfaces loading, errors, refreshing, and retained stale data", () => {
    const section = buildDashboardSections({
      attention: attentionFixture,
      sessions: undefined,
      convoys: undefined,
      work: undefined,
      events: undefined,
    })[0];
    if (!section) throw new Error("Missing attention section");

    expect(
      presentSection(section, { hasData: false, isPending: true, isFetching: true, error: null })
        .data[0],
    ).toMatchObject({ kind: "status", tone: "loading" });
    expect(
      presentSection(section, {
        hasData: false,
        isPending: false,
        isFetching: false,
        error: new Error("offline"),
      }).data[0],
    ).toMatchObject({ kind: "status", tone: "error" });
    expect(
      presentSection(section, {
        hasData: true,
        isPending: false,
        isFetching: false,
        error: new Error("offline"),
      }).data[0],
    ).toEqual({ kind: "status", tone: "stale", message: "Refresh failed. Showing stale data." });
    expect(
      presentSection(section, { hasData: true, isPending: false, isFetching: true, error: null })
        .data[0],
    ).toMatchObject({ kind: "status", tone: "refreshing" });
  });

  test("presents aggregate refresh state without hiding failures", () => {
    expect(
      refreshPresentation({
        hasData: false,
        isPending: false,
        isFetching: false,
        error: new Error("offline"),
      }),
    ).toEqual({ state: "error", label: "Load failed" });
    expect(
      refreshPresentation({ hasData: true, isPending: false, isFetching: true, error: null }),
    ).toEqual({ state: "refreshing", label: "Refreshing stale data" });
    expect(
      refreshPresentation({
        hasData: true,
        isPending: false,
        isFetching: false,
        error: new Error("offline"),
      }),
    ).toEqual({ state: "stale", label: "Refresh failed · showing stale data" });
    expect(
      refreshPresentation({
        hasData: true,
        isPending: false,
        isFetching: false,
        error: null,
        refreshedAt: "invalid",
      }),
    ).toEqual({ state: "ready", label: "Live data ready" });
  });

  test("parses sling arguments without constraining generic role names", () => {
    expect(parseSlingArguments("gc-42 city/reviewer")).toEqual({
      beadId: "gc-42",
      agent: "city/reviewer",
    });
    expect(parseSlingArguments("gc-42 'review role'")).toEqual({
      beadId: "gc-42",
      agent: "review role",
    });
    expect(parseSlingArguments("gc-42 review\\ role")).toEqual({
      beadId: "gc-42",
      agent: "review role",
    });
    expect(parseSlingArguments("gc-42 one two")).toBeNull();
    expect(parseSlingArguments("gc-42 'unterminated")).toBeNull();
  });

  test("derives capability-aware actions and immediately valid city selection", () => {
    expect(sessionActionsFor(sessionsFixture.items[0])).toEqual([
      "message",
      "submit",
      "stop",
      "suspend",
      "close",
      "kill",
    ]);
    expect(
      sessionActionsFor({ ...sessionsFixture.items[0], running: false, submissionKinds: [] }),
    ).toEqual(["wake", "close"]);
    expect(
      sessionActionsFor({ ...sessionsFixture.items[0], state: "closed", running: false }),
    ).toEqual([]);
    expect(selectAvailableCity("removed", [{ name: "alpha" }, { name: "beta" }])).toBe("alpha");
    expect(selectAvailableCity("beta", [{ name: "alpha" }, { name: "beta" }])).toBe("beta");
    expect(cityQueryRoot("host-1", "http://127.0.0.1:8372", "alpha", null)).toEqual([
      "gas-city",
      "host-1",
      "http://127.0.0.1:8372",
      "alpha",
      "all-rigs",
    ]);
  });

  test("builds concise accessible session and convoy descriptions", () => {
    expect(sessionAccessibilityLabel(sessionsFixture.items[0])).toContain("Review API. running.");
    expect(convoyProgress(convoysFixture.items[0])).toBe("2 of 4 work items closed");
    expect(convoyProgress({ ...convoysFixture.items[0], totalWork: null })).toBe(
      "Progress unavailable",
    );
  });
});

describe("Gas City sidebar health and screens", () => {
  const available = supervisorDiscoveryFixture;
  const down = {
    ...available,
    state: "unreachable",
    supervisor: null,
    cities: [],
    diagnostics: [{ code: "unreachable", message: "connection refused", retryable: true }],
  } satisfies SupervisorDiscovery;

  test("reports healthy only for an available supervisor without diagnostics", () => {
    expect(supervisorHealth({ data: available, error: null, pending: false })).toMatchObject({
      tone: "healthy",
      badge: "1/1",
    });
    expect(
      supervisorHealth({
        data: { ...available, diagnostics: down.diagnostics },
        error: null,
        pending: false,
      }).tone,
    ).toBe("warning");
  });

  test("never reports healthy for unreachable, unconfigured, errored, or missing data", () => {
    expect(supervisorHealth({ data: down, error: null, pending: false })).toMatchObject({
      tone: "unavailable",
      badge: "offline",
      summary: "connection refused",
    });
    expect(
      supervisorHealth({
        data: { ...down, state: "not-configured", diagnostics: [] },
        error: null,
        pending: false,
      }).tone,
    ).toBe("unconfigured");
    expect(
      supervisorHealth({ data: undefined, error: new Error("rpc failed"), pending: false }),
    ).toMatchObject({ tone: "unavailable", summary: "rpc failed" });
    expect(supervisorHealth({ data: undefined, error: null, pending: true }).tone).toBe("loading");
    expect(supervisorHealth({ data: undefined, error: null, pending: false }).tone).toBe(
      "unavailable",
    );
    expect(
      supervisorHealth({
        data: { ...available, supervisor: null },
        error: null,
        pending: false,
      }).tone,
    ).toBe("unavailable");
  });

  test("a failed refresh outranks cached success", () => {
    expect(
      supervisorHealth({ data: available, error: new Error("refresh failed"), pending: false }),
    ).toMatchObject({ tone: "unavailable", badge: "error", summary: "refresh failed" });
  });

  test("counts running cities from discovery", () => {
    const data = {
      ...available,
      supervisor: { ...available.supervisor, cityCount: 3, runningCityCount: 2 },
    };
    expect(supervisorHealth({ data, error: null, pending: false })).toMatchObject({
      badge: "2/3",
      summary: "2 of 3 cities running.",
    });
  });

  test("parses the city param and derives the screen title", () => {
    expect(parseCityParam(cityScreenParams("alpha"))).toBe("alpha");
    expect(parseCityParam({})).toBeNull();
    expect(parseCityParam({ city: "  " })).toBeNull();
    expect(cityScreenTitle({ city: "alpha" })).toBe("alpha · Gas City");
    expect(cityScreenTitle({})).toBe("Gas City");
  });
});

describe("Gas City Factory tabs and rig alerts", () => {
  test("pins a tab only when both city and rig are given", () => {
    expect(factoryIdentity({})).toBe("mapped");
    expect(factoryIdentity({ cityName: "metro" })).toBe("mapped");
    expect(factoryIdentity({ cityName: "metro", rigName: "alpha" })).toBe("rig:metro/alpha");
  });

  test("keeps the static title for a quiet mapped tab", () => {
    expect(factoryTabTitle(null, 0)).toBeNull();
    expect(factoryTabTitle(null, 3)).toBe("Factory (3)");
    expect(factoryTabTitle("alpha", 0)).toBe("Factory: alpha");
    expect(factoryTabTitle("alpha", 2)).toBe("Factory: alpha (2)");
  });

  test("alerts only for a suspended rig or attention items", () => {
    const rig = cityRigSnapshotFixture.rig;
    expect(rigAlert(rig, 0)).toBeNull();
    expect(rigAlert(null, 0)).toBeNull();
    expect(rigAlert({ ...rig, suspended: true }, 2)).toBe("suspended, 2 need attention");
  });

  test("labels rig health and keys detail tabs by item", () => {
    const rig = cityRigSnapshotFixture.rig;
    expect(rigStatusLabel(rig)).toBe("2/3 agents running");
    expect(rigStatusLabel({ ...rig, suspended: true })).toBe("suspended");
    const work = { kind: "work", itemId: "gc-1", cityName: "metro", rigName: "alpha" } as const;
    expect(itemIdentity(work)).toBe("work:metro:gc-1");
  });
});
