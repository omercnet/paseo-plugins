import {
  type PluginChatFooterItemProps,
  useAgent,
  useWorkspaceLayout,
} from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/react-native";
import { useMemo } from "react";
import { Pressable, StyleSheet, Text } from "react-native";
import { type MappedRig, useAttentionQuery, useMappedRig, useSnapshotQuery } from "./rig-queries";
import { FACTORY_PANEL_ID, rigAlert } from "./view-model";

type Theme = PluginChatFooterItemProps["theme"];

/**
 * Shows only when the agent's rig is suspended or has attention items, so it adds no noise to the
 * composer pill, which always names the rig.
 */
export function RigFooter({ agentId, host, theme }: PluginChatFooterItemProps) {
  const workspaceId = useAgent(agentId, (agent) => agent.workspaceId);
  if (!workspaceId) return null;
  return <WorkspaceRigFooter hostId={host.id} workspaceId={workspaceId} theme={theme} />;
}

interface WorkspaceRigFooterProps {
  hostId: string;
  workspaceId: string;
  theme: Theme;
}

function WorkspaceRigFooter({ hostId, workspaceId, theme }: WorkspaceRigFooterProps) {
  const rig = useMappedRig(hostId, workspaceId);
  if (!rig) return null;
  return <RigAlert rig={rig} workspaceId={workspaceId} theme={theme} />;
}

function RigAlert({
  rig,
  workspaceId,
  theme,
}: Omit<WorkspaceRigFooterProps, "hostId"> & { rig: MappedRig }) {
  const styles = useMemo(() => createStyles(theme), [theme]);
  const workspaceLayout = useWorkspaceLayout(workspaceId);
  const snapshot = useSnapshotQuery(rig).data;
  const attentionCount = useAttentionQuery(rig).data?.items.length ?? 0;
  const alert = rigAlert(snapshot?.rig ?? null, attentionCount);
  if (!alert) return null;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Gas City rig ${rig.rigName}: ${alert}. Open the Factory tab`}
      onPress={() => workspaceLayout.open({ panelId: FACTORY_PANEL_ID })}
      style={({ pressed }) => [styles.row, pressed && styles.pressed]}
    >
      <Icon name="TriangleAlert" size={14} color={theme.colors.statusWarning} />
      <Text style={styles.text} numberOfLines={1}>
        Gas City {rig.rigName}: {alert}
      </Text>
      <Text style={styles.link}>Open Factory</Text>
    </Pressable>
  );
}

function createStyles(theme: Theme) {
  return StyleSheet.create({
    row: {
      flexDirection: "row",
      alignItems: "center",
      gap: 8,
      marginTop: 8,
      paddingHorizontal: 12,
      paddingVertical: 8,
      borderRadius: 8,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.colors.border,
    },
    text: { flex: 1, color: theme.colors.foregroundMuted, fontSize: 12 },
    link: { color: theme.colors.accent, fontSize: 12 },
    pressed: { opacity: 0.72 },
  });
}
