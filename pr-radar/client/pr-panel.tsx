import { openExternalUrl, type PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { Loading } from "@getpaseo/plugin/client/ui";
import { useEffect } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { z } from "zod";
import { BUCKET_TITLES, checkSummary, openPullRequestUrl } from "./radar";
import { bucketColor } from "./screen-state";
import { useRadar } from "./use-radar";

/** One tab per PR: `pr` is the radar row id (`owner/repo#123`). */
export const prPanelParams = z.object({ pr: z.string().min(1) });

export function PrPanel({
  params,
  tab,
  theme,
  host,
  openScreen,
}: PluginWorkspacePanelProps<z.output<typeof prPanelParams>>) {
  const { rows, loading } = useRadar(host.id, 30, false);
  const row = rows.find(({ id }) => id === params.pr);
  const { setTitle } = tab;
  const title = row?.number ? `${row.repository}#${row.number}` : params.pr;
  useEffect(() => setTitle(title), [setTitle, title]);

  const muted = { color: theme.colors.foregroundMuted, fontSize: 13 };
  if (!row) {
    if (loading) return <Loading />;
    return (
      <View style={{ flex: 1, padding: 20, backgroundColor: theme.colors.surface0 }}>
        <Text style={muted}>{params.pr} is not in the current PR Radar queue.</Text>
      </View>
    );
  }
  const facts = [
    checkSummary(row),
    `Review: ${row.reviewDecision?.replace("_", " ") ?? "none"}`,
    `Mergeable: ${row.mergeable.toLowerCase()}${row.mergeStateStatus ? ` (${row.mergeStateStatus.toLowerCase()})` : ""}`,
    row.headRefName && row.baseRefName ? `${row.headRefName} → ${row.baseRefName}` : null,
    row.agents.length ? `Agents: ${row.agents.map(({ title: name }) => name).join(", ")}` : null,
  ].filter((fact): fact is string => Boolean(fact));
  const button = {
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: theme.colors.border,
  };
  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: theme.colors.surface0 }}
      contentContainerStyle={{ padding: 20, gap: 12 }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <View
          style={{
            width: 10,
            height: 10,
            borderRadius: 5,
            backgroundColor: bucketColor(row.bucket, theme.colors),
          }}
        />
        <Text style={{ color: theme.colors.foreground, fontWeight: "700" }}>
          {BUCKET_TITLES[row.bucket]} · {row.reason}
        </Text>
      </View>
      <Text style={{ color: theme.colors.foreground, fontSize: 18, fontWeight: "700" }}>
        {row.title}
      </Text>
      {facts.map((fact) => (
        <Text key={fact} style={muted}>
          {fact}
        </Text>
      ))}
      {row.changes.length ? (
        <Text style={{ color: theme.colors.statusSuccess, fontSize: 13 }}>
          Updated · {row.changes.join(" · ")}
        </Text>
      ) : null}
      {row.checks.map((check) => (
        <Text key={check.name} style={muted}>
          {check.status} · {check.name}
        </Text>
      ))}
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        <Pressable
          accessibilityRole="link"
          onPress={() => void openPullRequestUrl(row.url, openExternalUrl).catch(() => undefined)}
          style={button}
        >
          <Text style={{ color: theme.colors.foreground }}>Open PR</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          onPress={() => openScreen({ screenId: "radar", params: { pr: row.id } })}
          style={button}
        >
          <Text style={{ color: theme.colors.foreground }}>Open in PR Radar</Text>
        </Pressable>
      </View>
    </ScrollView>
  );
}
