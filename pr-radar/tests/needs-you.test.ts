import { describe, expect, test } from "vitest";
import { githubNeedsYou } from "../shared/needs-you";

const clean = {
  mergeable: "MERGEABLE",
  mergeStateStatus: "CLEAN",
  checksStatus: "success",
  reviewDecision: "pending",
} as const;

describe("githubNeedsYou", () => {
  test.each([
    ["a review request with checks done", { role: "reviewer" }, "Review requested"],
    ["a review request with checks running", { role: "reviewer", checksStatus: "pending" }, null],
    ["a review request on a failing PR", { role: "reviewer", checksStatus: "failure" }, null],
    ["a clean PR of yours", { role: "author" }, null],
    ["your PR with failing checks", { role: "author", checksStatus: "failure" }, "Checks failing"],
    ["your PR with a conflict", { role: "author", mergeable: "CONFLICTING" }, "Merge conflict"],
  ] as const)("%s", (_name, overrides, expected) => {
    expect(githubNeedsYou({ ...clean, ...overrides })).toBe(expected);
  });
});
