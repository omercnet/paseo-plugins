import { describe, expect, test } from "vitest";
import { isOmpPluginProvider, isOmpProvider, ompStoreKey } from "../client/omp-store-state";
import { storeForProvider } from "../shared/omp-store";

describe("profile store client routing", () => {
  test("separates default, profiles and explicit directories for caches and editor identity", () => {
    expect(ompStoreKey()).toBe(ompStoreKey({}));
    expect(
      new Set([
        ompStoreKey(),
        ompStoreKey({ profile: "team-beta" }),
        ompStoreKey({ profile: "team-alpha" }),
        ompStoreKey({ agentDir: "team-beta" }),
      ]).size,
    ).toBe(4);
    expect(storeForProvider("omp-plugin-team-beta")).toEqual({ profile: "team-beta" });
    expect(storeForProvider("omp-plugin-team.prod")).toEqual({ profile: "team.prod" });
    expect(storeForProvider("omp-plugin-Work")).toBeUndefined();
    expect(isOmpPluginProvider("omp-plugin-team-beta")).toBe(true);
    expect(isOmpPluginProvider("omp-plugin")).toBe(true);
    expect(isOmpProvider("omp")).toBe(true);
    expect(isOmpPluginProvider("omp")).toBe(false);
    expect(isOmpProvider("omp-plugin-../team-beta")).toBe(false);
    expect(isOmpProvider("codex")).toBe(false);
  });
});
