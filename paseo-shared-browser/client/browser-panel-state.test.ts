import { describe, expect, it } from "vitest";
import {
  browserPanelStateSchema,
  DEFAULT_BROWSER_PANEL_STATE,
  isUrlRequestReady,
} from "./browser-panel-state";

describe("persisted browser panel state", () => {
  it("round-trips a remembered tab and display mode", () => {
    const state = { scaleMode: "actual", selectedTabId: "page-2" };
    expect(browserPanelStateSchema.parse(state)).toEqual(state);
  });

  it("accepts its own default", () => {
    expect(browserPanelStateSchema.safeParse(DEFAULT_BROWSER_PANEL_STATE).success).toBe(true);
  });

  it("rejects state that a newer or older plugin version could have written", () => {
    expect(browserPanelStateSchema.safeParse(undefined).success).toBe(false);
    expect(
      browserPanelStateSchema.safeParse({ scaleMode: "zoom", selectedTabId: null }).success,
    ).toBe(false);
    expect(browserPanelStateSchema.safeParse({ scaleMode: "fit", selectedTabId: 3 }).success).toBe(
      false,
    );
  });
});

describe("requested url readiness", () => {
  const ready = {
    viewerToken: "viewer",
    hasState: true,
    mutationPending: false,
    viewingExpired: false,
    selectedTabId: null,
    stateTabId: "page-1",
  };

  it("opens the address once the panel can take control", () => {
    expect(isUrlRequestReady(ready)).toBe(true);
  });

  it("keeps the address while the viewer is expired", () => {
    expect(isUrlRequestReady({ ...ready, viewingExpired: true })).toBe(false);
  });

  it("waits for the selected tab and any pending mutation", () => {
    expect(isUrlRequestReady({ ...ready, selectedTabId: "page-2" })).toBe(false);
    expect(isUrlRequestReady({ ...ready, mutationPending: true })).toBe(false);
    expect(isUrlRequestReady({ ...ready, viewerToken: null })).toBe(false);
  });
});
