import type { QueryClient, QueryKey } from "@tanstack/react-query";
import type { BeadsSnapshot } from "../shared/beads";
import {
  beadsSnapshotQueryKey,
  type ReadyBeadsSummary,
  type ReadyBeadsWorkspace,
  summarizeReadyBeads,
} from "./beads-view";

/** How many ready beads the popover lists; the sidebar count covers all of them. */
export const READY_LIST_LIMIT = 10;
/** The panel's polling interval: a snapshot an open panel just read is reused, not refetched. */
const SNAPSHOT_FRESH_MS = 10_000;
/** A workspace without Beads is rechecked this rarely: it seldom changes and each check runs bd. */
const NO_BEADS_FRESH_MS = 5 * 60_000;
/** How long a successful read vouches for the database a workspace reads. */
const DATABASE_MEMORY_MS = 10 * 60_000;

/** How long a workspace snapshot stays fresh in the shared cache. */
export function snapshotFreshMs(snapshot: BeadsSnapshot | undefined): number {
  return snapshot?.state === "not_initialized" ? NO_BEADS_FRESH_MS : SNAPSHOT_FRESH_MS;
}

/**
 * The database a workspace was last confirmed to read, or null when nothing vouches for it. The
 * cache cannot decide this on its own: `gcTime` only drops queries nobody observes, and an open
 * panel keeps a failing query's old data indefinitely. So the data must not be invalidated (a
 * failed refresh keeps the old data but flags it) and must be recent.
 */
function confirmedDatabase(queryClient: QueryClient, queryKey: QueryKey): string | null {
  const state = queryClient.getQueryState<BeadsSnapshot>(queryKey);
  if (!state || state.isInvalidated) return null;
  if (Date.now() - state.dataUpdatedAt > DATABASE_MEMORY_MS) return null;
  return state.data?.databaseId ?? null;
}

/** One page of the host's workspace list, as `paseo.workspaces.list` returns it. */
export interface ReadyBeadsWorkspacePage {
  entries: readonly ReadyBeadsWorkspace[];
  pageInfo: { nextCursor: string | null; hasMore: boolean };
}

export interface ReadyBeadsScan {
  hostId: string;
  /** Stops the scan from starting more workspace reads once its query is cancelled. */
  signal: AbortSignal;
  queryClient: QueryClient;
  /** `cursor` is null for the first page. */
  listWorkspaces(cursor: string | null): Promise<ReadyBeadsWorkspacePage>;
  loadSnapshot(input: { workspaceId: string }): Promise<BeadsSnapshot>;
}

/**
 * Reads each workspace's Beads snapshot through the cache the panel polls, and summarizes the
 * ready beads. A workspace is skipped only when it is confirmed to read a database that this scan
 * has read, so the first scan reads every workspace and learns which ones share a database (git
 * worktrees do), and later scans read each database once and reuse that read for the rest. A
 * workspace that cannot be read counts as failed. Every page of the workspace list is scanned.
 */
export async function scanReadyBeads({
  hostId,
  signal,
  queryClient,
  listWorkspaces,
  loadSnapshot,
}: ReadyBeadsScan): Promise<ReadyBeadsSummary> {
  const readDatabases = new Map<string, BeadsSnapshot>();
  const loaded: { workspace: ReadyBeadsWorkspace; snapshot: BeadsSnapshot | null }[] = [];
  let cursor: string | null = null;
  // ponytail: one workspace at a time so bd load stays flat. Add a small pool if the count lags on
  // hosts with many Beads projects.
  do {
    const page: ReadyBeadsWorkspacePage = await listWorkspaces(cursor);
    for (const workspace of page.entries) {
      if (signal.aborted) throw new Error("The ready beads scan was cancelled.");
      const queryKey = beadsSnapshotQueryKey(hostId, workspace.id);
      const knownDatabase = confirmedDatabase(queryClient, queryKey);
      const shared = knownDatabase ? readDatabases.get(knownDatabase) : undefined;
      if (shared) {
        loaded.push({ workspace, snapshot: shared });
        continue;
      }
      // fetchQuery, not query(): the host app's query-core (5.90) has no query().
      const snapshot = await queryClient
        .fetchQuery({
          queryKey,
          queryFn: () => loadSnapshot({ workspaceId: workspace.id }),
          staleTime: (query) => snapshotFreshMs(query.state.data),
          gcTime: DATABASE_MEMORY_MS, // storage cleanup only; confirmedDatabase enforces the age
        })
        .catch(() => null);
      if (snapshot?.databaseId) readDatabases.set(snapshot.databaseId, snapshot);
      loaded.push({ workspace, snapshot });
    }
    cursor = page.pageInfo.hasMore ? page.pageInfo.nextCursor : null;
  } while (cursor);
  return summarizeReadyBeads(loaded, READY_LIST_LIMIT);
}
