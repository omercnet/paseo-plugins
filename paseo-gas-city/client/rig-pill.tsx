import {
  type PluginComposerPillItemProps,
  type PluginComposerPillPopoverProps,
  useWorkspaceLayout,
} from "@getpaseo/plugin/client";
import { ComposerPill, Icon, ScrollView } from "@getpaseo/plugin/client/react-native";
import { useMemo, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { type MappedRig, useAttentionQuery, useMappedRig, useSnapshotQuery } from "./rig-queries";
import { EMPTY_SLING_DRAFT, SlingForm } from "./sling-form";
import { FACTORY_PANEL_ID, rigStatusLabel } from "./view-model";

/** The mapped rig above the composer; its popover shows rig health and slings work. */
export function RigPill({ host, workspaceId, openPopover }: PluginComposerPillItemProps) {
  const rig = useMappedRig(host.id, workspaceId);
  if (!rig) return null;
  return (
    <ComposerPill
      icon="Factory"
      label={rig.rigName}
      title={`Gas City rig ${rig.cityName} / ${rig.rigName}`}
      onPress={() => openPopover(RigPopover)}
    />
  );
}

function RigPopover(props: PluginComposerPillPopoverProps) {
  const rig = useMappedRig(props.host.id, props.workspaceId);
  if (!rig) return null;
  return <RigPopoverBody {...props} rig={rig} />;
}

function RigPopoverBody({
  theme,
  workspaceId,
  close,
  rig,
}: PluginComposerPillPopoverProps & { rig: MappedRig }) {
  const styles = useMemo(() => createStyles(theme), [theme]);
  const workspaceLayout = useWorkspaceLayout(workspaceId);
  const snapshot = useSnapshotQuery(rig).data;
  const attentionCount = useAttentionQuery(rig).data?.items.length ?? 0;
  const [draft, setDraft] = useState(EMPTY_SLING_DRAFT);
  const status = snapshot?.rig ? rigStatusLabel(snapshot.rig) : "status loading";

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <View style={styles.header}>
        <Icon name="Factory" size={16} color={theme.colors.foreground} />
        <Text accessibilityRole="header" style={styles.title} numberOfLines={1}>
          {rig.cityName} / {rig.rigName}
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Open the Factory tab"
          onPress={() => {
            close();
            workspaceLayout.open({ panelId: FACTORY_PANEL_ID });
          }}
          style={({ pressed }) => [styles.link, pressed && styles.pressed]}
        >
          <Text style={styles.linkText}>Open Factory</Text>
        </Pressable>
      </View>
      <Text style={styles.meta}>
        {status} · {attentionCount} need attention
      </Text>
      <SlingForm
        theme={theme}
        scope={rig}
        draft={draft}
        onDraftChange={setDraft}
        onCancel={close}
        onDispatched={close}
      />
    </ScrollView>
  );
}

function createStyles(theme: PluginComposerPillPopoverProps["theme"]) {
  return StyleSheet.create({
    content: { gap: 12, padding: 14 },
    header: { flexDirection: "row", alignItems: "center", gap: 8 },
    title: { flex: 1, color: theme.colors.foreground, fontSize: 13, fontWeight: "500" },
    meta: { color: theme.colors.foregroundMuted, fontSize: 12 },
    link: { paddingVertical: 4 },
    linkText: { color: theme.colors.accent, fontSize: 12 },
    pressed: { opacity: 0.72 },
  });
}
