import type {
  PluginClientContext,
  PluginComposerPillItemProps,
  PluginComposerPillPopoverProps,
  PluginWorkspacePanelProps,
} from "@getpaseo/plugin/client";
import { ComposerPill, ScrollView } from "@getpaseo/plugin/client/ui";
import { useEffect, useState, useSyncExternalStore } from "react";
import { Text, View } from "react-native";
import { behindCommits } from "../shared/workspace-freshness";
import { Button } from "./button";
import type { StaleWorkspace, WorkspaceSummary } from "./workspace-summary";

const PANEL_ID = "behind-commits";

function headline(entry: StaleWorkspace | undefined) {
  if (!entry) return "Worktree is up to date with its base";
  const commits = entry.behindBy === 1 ? "commit" : "commits";
  return `Worktree is ${entry.behindBy} ${commits} behind ${entry.remoteRef}`;
}

function errorText(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

export function registerBehindSurfaces(client: PluginClientContext, summary: WorkspaceSummary) {
  function useEntry(workspaceId: string) {
    return useSyncExternalStore(summary.subscribe, () =>
      summary.getSnapshot().find(({ id }) => id === workspaceId),
    );
  }

  function useRefresh(workspaceId: string) {
    const [pending, setPending] = useState(false);
    const [error, setError] = useState<string | null>(null);
    async function refresh() {
      setPending(true);
      setError(null);
      try {
        await summary.recheck(workspaceId);
      } catch (caught) {
        setError(errorText(caught));
      } finally {
        setPending(false);
      }
    }
    return { pending, error, setError, refresh };
  }

  function Popover({ workspaceId, theme, close }: PluginComposerPillPopoverProps) {
    const entry = useEntry(workspaceId);
    const { pending, error, setError, refresh } = useRefresh(workspaceId);
    return (
      <View style={{ flex: 1, minHeight: 0, padding: 16, gap: 12 }}>
        <Text style={{ color: theme.colors.foreground, fontWeight: "600" }}>{headline(entry)}</Text>
        <Text style={{ color: theme.colors.foregroundMuted }}>
          Rebase or merge the base to pick these up. Refresh fetches the base and recounts.
        </Text>
        {error && <Text style={{ color: theme.colors.statusDanger }}>{error}</Text>}
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          <Button
            theme={theme}
            label={pending ? "Refreshing..." : "Refresh"}
            disabled={pending}
            onPress={() => {
              void refresh();
            }}
          />
          <Button
            theme={theme}
            label="Show commits"
            disabled={!entry}
            onPress={() => {
              try {
                client.workspaceLayout(workspaceId).open({ panelId: PANEL_ID });
                close();
              } catch (caught) {
                setError(errorText(caught));
              }
            }}
          />
        </View>
      </View>
    );
  }

  function Pill({ workspaceId, openPopover }: PluginComposerPillItemProps) {
    const entry = useEntry(workspaceId);
    if (!entry) return null;
    return (
      <ComposerPill
        icon="GitPullRequest"
        label={`Behind · ${entry.behindBy}`}
        title={headline(entry)}
        onPress={() => openPopover(Popover)}
      />
    );
  }

  function Panel({ workspaceId, theme, tab }: PluginWorkspacePanelProps) {
    const entry = useEntry(workspaceId);
    const { setTitle } = tab;
    const [commits, setCommits] = useState<{ sha: string; subject: string }[] | null>(null);
    const { pending, error, setError, refresh } = useRefresh(workspaceId);

    useEffect(() => {
      setTitle(entry ? `Behind · ${entry.behindBy}` : null);
      if (!entry) return;
      let live = true;
      client
        .rpc(behindCommits, { workspaceDirectory: entry.directory, remoteRef: entry.remoteRef })
        .then(
          (result) => {
            if (!live) return;
            setCommits(result.commits);
            setError(null);
          },
          (caught) => {
            if (live) setError(errorText(caught));
          },
        );
      return () => {
        live = false;
      };
    }, [entry, setTitle, setError]);

    return (
      <View style={{ flex: 1, minHeight: 0, padding: 16, gap: 12 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
          <Text style={{ flex: 1, color: theme.colors.foreground, fontWeight: "600" }}>
            {headline(entry)}
          </Text>
          <Button
            theme={theme}
            label={pending ? "Refreshing..." : "Refresh"}
            disabled={pending}
            onPress={() => {
              void refresh();
            }}
          />
        </View>
        {error && <Text style={{ color: theme.colors.statusDanger }}>{error}</Text>}
        {entry && (
          <ScrollView style={{ flex: 1 }} contentContainerStyle={{ gap: 8 }}>
            {commits?.map(({ sha, subject }) => (
              <Text key={sha} style={{ color: theme.colors.foreground }}>
                <Text style={{ color: theme.colors.foregroundMuted, fontFamily: "monospace" }}>
                  {sha}
                </Text>{" "}
                {subject}
              </Text>
            ))}
            {commits && commits.length < entry.behindBy && (
              <Text style={{ color: theme.colors.foregroundMuted }}>
                Showing the newest {commits.length} of {entry.behindBy}.
              </Text>
            )}
          </ScrollView>
        )}
      </View>
    );
  }

  const cleanups = [
    client.addComposerPillItem({ id: "remote-behind", title: "Behind its base", Component: Pill }),
    client.addWorkspacePanel({
      id: PANEL_ID,
      title: "Behind commits",
      icon: "GitPullRequest",
      Component: Panel,
    }),
    client.addAction({
      id: "refresh-all",
      title: "Refresh behind workspaces",
      icon: "GitPullRequest",
      context: "global",
      async run() {
        await summary.refreshAll();
      },
    }),
    client.addKeybinding({ action: "refresh-all", combo: "Mod+Alt+Shift+R" }),
    client.addCommandCenterItem({
      id: "refresh-all",
      action: "refresh-all",
      keywords: ["fresh worktrees", "behind", "fetch", "fast-forward"],
    }),
  ];
  return () => {
    for (const cleanup of cleanups) cleanup();
  };
}
