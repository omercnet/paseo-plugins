import { describe, expect, test } from "vitest";
import { type MonitorSettingsState, settingsAreReady } from "../client/settings-state";
import {
  DEFAULT_BUCKET_OPTIONS,
  DEFAULT_SETTINGS,
  initialBucket,
  monitorSettings,
  stalledAt,
} from "../shared/monitor-settings";

describe("monitor settings document", () => {
  test("is host-scoped and supplies a complete default document", () => {
    expect(monitorSettings.id).toBe("monitor");
    expect(monitorSettings.scope).toBe("host");
    expect(monitorSettings.version).toBe(1);
    expect(monitorSettings.schema.parse({})).toEqual(DEFAULT_SETTINGS);
    expect(DEFAULT_BUCKET_OPTIONS.map(({ id }) => id)).toEqual([
      "all",
      "attention",
      "running",
      "idle",
      "closed",
    ]);
  });

  test("accepts complete typed overrides and rejects invalid values", () => {
    expect(
      monitorSettings.schema.parse({
        grouping: "compact",
        agentSort: "title",
        density: "compact",
        defaultBucket: "closed",
        floatPinned: false,
        showAge: false,
        hideClosedUnlessFiltered: true,
      }),
    ).toEqual({
      ...DEFAULT_SETTINGS,
      grouping: "compact",
      agentSort: "title",
      density: "compact",
      defaultBucket: "closed",
      floatPinned: false,
      showAge: false,
      hideClosedUnlessFiltered: true,
    });
    expect(() => monitorSettings.schema.parse({ grouping: "galaxy" })).toThrow();
  });
});

describe("settings readiness", () => {
  test("allows the roster only for a ready settings document", () => {
    expect(settingsAreReady({ status: "loading" } as unknown as MonitorSettingsState)).toBe(false);
    expect(settingsAreReady({ status: "error" } as unknown as MonitorSettingsState)).toBe(false);
    expect(settingsAreReady({ status: "invalid" } as unknown as MonitorSettingsState)).toBe(false);
    expect(settingsAreReady({ status: "ready" } as unknown as MonitorSettingsState)).toBe(true);
  });
});

describe("initialBucket", () => {
  test("maps all and explicit defaults", () => {
    expect(initialBucket({ ...DEFAULT_SETTINGS, defaultBucket: "all" })).toBe(null);
    expect(initialBucket({ ...DEFAULT_SETTINGS, defaultBucket: "attention" })).toBe("attention");
    expect(initialBucket({ ...DEFAULT_SETTINGS, defaultBucket: "closed" })).toBe("closed");
  });
});

describe("stalledAt", () => {
  const running = {
    status: "running",
    updatedAt: "2026-01-01T00:00:00.000Z",
    pendingPermissions: [],
  };

  test("adds the quiet window to the last activity of a running agent", () => {
    expect(stalledAt(running, 10)).toBe(Date.parse(running.updatedAt) + 10 * 60_000);
  });

  test("is off at 0 minutes, between turns, and while a permission waits", () => {
    expect(stalledAt(running, 0)).toBeNull();
    expect(stalledAt({ ...running, status: "idle" }, 10)).toBeNull();
    expect(stalledAt({ ...running, pendingPermissions: [{}] }, 10)).toBeNull();
  });
});
