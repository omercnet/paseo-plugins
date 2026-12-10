import type {
  PluginClientContext,
  PluginPopoverProps,
  PluginSidebarItemProps,
} from "@getpaseo/plugin/client";
import { ScrollView, SidebarRow } from "@getpaseo/plugin/client/ui";
import { useState, useSyncExternalStore } from "react";
import { Text, View } from "react-native";
import { Button } from "./button";
import { describeRefresh, type WorkspaceSummary } from "./workspace-summary";

export function registerWorkspaceFooter(client: PluginClientContext, summary: WorkspaceSummary) {
  // Popovers are a raw bounded canvas: own padding, and a flexible ScrollView between fixed rows.
  function Popover({ theme }: PluginPopoverProps) {
    const entries = useSyncExternalStore(summary.subscribe, summary.getSnapshot);
    const [pending, setPending] = useState(false);
    const [message, setMessage] = useState<string | null>(null);
    async function refreshAll() {
      setPending(true);
      setMessage(null);
      try {
        setMessage(describeRefresh(await summary.refreshAll()));
      } catch (error) {
        setMessage(`Refresh failed: ${error instanceof Error ? error.message : String(error)}`);
      } finally {
        setPending(false);
      }
    }
    return (
      <View style={{ flex: 1, minHeight: 0, padding: 16, gap: 12 }}>
        <Text style={{ color: theme.colors.foreground, fontWeight: "600" }}>Behind their base</Text>
        <Text style={{ color: theme.colors.foregroundMuted }}>
          Refresh all fetches each source repository, fast-forwards each clean source checkout to
          its upstream, then rechecks. Worktree branches are not updated, so they can stay listed.
        </Text>
        <ScrollView style={{ flex: 1 }} contentContainerStyle={{ gap: 12 }}>
          {entries.map((entry) => (
            <View key={entry.id} style={{ gap: 4 }}>
              <Text style={{ color: theme.colors.foreground }}>{entry.directory}</Text>
              <Text style={{ color: theme.colors.foregroundMuted }}>
                {entry.behindBy} {entry.behindBy === 1 ? "commit" : "commits"} behind{" "}
                {entry.remoteRef}
              </Text>
            </View>
          ))}
          {!entries.length && (
            <Text style={{ color: theme.colors.foregroundMuted }}>
              No workspaces behind their base.
            </Text>
          )}
        </ScrollView>
        {message && <Text style={{ color: theme.colors.foregroundMuted }}>{message}</Text>}
        <Button
          theme={theme}
          label={pending ? "Refreshing..." : "Refresh all"}
          disabled={pending || !entries.length}
          onPress={() => {
            void refreshAll();
          }}
        />
      </View>
    );
  }
  function Footer({ theme, openPopover }: PluginSidebarItemProps) {
    const entries = useSyncExternalStore(summary.subscribe, summary.getSnapshot);
    return (
      <SidebarRow
        icon="GitPullRequest"
        label="Behind base"
        onPress={() => openPopover(Popover)}
        trailing={<Text style={{ color: theme.colors.foregroundMuted }}>{entries.length}</Text>}
      />
    );
  }
  return client.addSidebarFooterItem({
    id: "workspace-freshness",
    title: "Behind base",
    Component: Footer,
  });
}
