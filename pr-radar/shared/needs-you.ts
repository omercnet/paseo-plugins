import type { GitHubInboxItem } from "./viewer-scope";

type PullRequestState = Pick<
  GitHubInboxItem,
  "mergeable" | "mergeStateStatus" | "checksStatus" | "reviewDecision"
>;

export function actionableBlocker(pr: PullRequestState): string | null {
  if (pr.mergeable === "CONFLICTING" || pr.mergeStateStatus === "DIRTY") return "Merge conflict";
  if (pr.checksStatus === "failure") return "Checks failing";
  if (pr.reviewDecision === "changes_requested") return "Changes requested";
  return null;
}

/**
 * Why a PR needs the viewer, from GitHub facts alone. The server has no agent state, so this is
 * the part of the radar's classification it can notify on: a review request with checks done, or
 * a blocker on the viewer's own PR.
 */
export function githubNeedsYou(item: PullRequestState & Pick<GitHubInboxItem, "role">) {
  if (item.checksStatus === "pending") return null;
  if (item.role === "author") return actionableBlocker(item);
  return item.reviewDecision === "pending" && !actionableBlocker(item) ? "Review requested" : null;
}
