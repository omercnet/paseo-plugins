import { describe, expect, test } from "vitest";
import { ompStoreKey } from "../client/omp-store-state";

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
  });
});
