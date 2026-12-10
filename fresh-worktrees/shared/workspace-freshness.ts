import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const workspaceFreshness = defineRpc({
  name: "fresh-worktrees.workspace-freshness",
  input: z.object({
    projectRootPath: z.string().min(1),
    workspaceDirectory: z.string().min(1),
    recheck: z.boolean().optional(),
    /** The workspace's recorded base ref; without it, the source checkout's current branch. */
    baseRef: z.string().min(1).optional(),
  }),
  output: z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("behind"),
      remoteRef: z.string(),
      behindBy: z.number().int().positive(),
    }),
    z.object({ kind: z.literal("current"), remoteRef: z.string() }),
    z.object({ kind: z.literal("unavailable") }),
  ]),
});

export const refreshSourceBranch = defineRpc({
  name: "fresh-worktrees.refresh-source-branch",
  input: z.object({ projectRootPath: z.string().min(1) }),
  output: z.object({
    kind: z.enum(["updated", "unchanged", "dirty", "unavailable"]),
  }),
});

export const behindCommits = defineRpc({
  name: "fresh-worktrees.behind-commits",
  input: z.object({ workspaceDirectory: z.string().min(1), remoteRef: z.string().min(1) }),
  output: z.object({ commits: z.array(z.object({ sha: z.string(), subject: z.string() })) }),
});
