import {
  type PluginChatFooterItemProps,
  type PluginClientContext,
  useAgent,
  useAgents,
} from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { Pressable, Text, View } from "react-native";
import { CREW_STATE_LABELS, CREW_STATES, crewState } from "./crew";

/** A crew summary under a parent agent's chat, with a jump to its focused Agent Crew tab. */
export function createCrewFooter(client: PluginClientContext) {
  return function CrewFooter({ agentId, theme }: PluginChatFooterItemProps) {
    const toast = useToast();
    const workspaceId = useAgent(agentId, (agent) => agent.workspaceId);
    const groups = useAgents({
      where: (agent) => agent.parentAgentId === agentId && !agent.background,
      groupBy: (agent) => crewState(agent),
    });
    if (!workspaceId || groups.length === 0) return null;

    const counts = new Map(groups.map((group) => [group.key, group.items.length]));
    const total = groups.reduce((sum, group) => sum + group.items.length, 0);
    const summary = [
      `${total} ${total === 1 ? "subagent" : "subagents"}`,
      ...CREW_STATES.filter((state) => counts.has(state)).map(
        (state) => `${counts.get(state)} ${CREW_STATE_LABELS[state].toLowerCase()}`,
      ),
    ].join(" · ");

    return (
      <View
        style={{
          marginTop: 8,
          padding: 10,
          borderRadius: 8,
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          backgroundColor: theme.colors.surface1,
        }}
      >
        <Icon name="Network" size={14} color={theme.colors.foregroundMuted} />
        <Text style={{ flex: 1, color: theme.colors.foregroundMuted, fontSize: 12 }}>
          {summary}
        </Text>
        <Pressable
          accessibilityRole="button"
          onPress={() => {
            try {
              client
                .workspaceLayout(workspaceId)
                .open(
                  { panelId: "crew", params: { rootAgentId: agentId } },
                  { placement: { type: "explorer" } },
                );
            } catch (error) {
              toast.error(error instanceof Error ? error.message : "Could not open Agent Crew");
            }
          }}
        >
          <Text style={{ color: theme.colors.accent, fontSize: 12, fontWeight: "600" }}>
            Open crew
          </Text>
        </Pressable>
      </View>
    );
  };
}
