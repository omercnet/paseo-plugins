import { type PluginChatFooterItemProps, useAgent, useRpc } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { Pressable, Text } from "react-native";
import { getContextModeIntegrationAudit, LAUNCH_MARKER } from "../shared/contracts";
import { useMessages } from "./messages";

const FOOTER_REFRESH_MS = 60_000;

/**
 * Says why Context Mode is off for an agent that should have it, such as an outdated Claude Code.
 * Renders nothing otherwise; the composer pill is the way into Context Mode.
 */
export function ContextModeChatFooter({
  agentId,
  host,
  theme,
  openScreen,
}: PluginChatFooterItemProps) {
  const { t } = useMessages();
  const provider = useAgent(agentId, (agent) => agent.provider);
  const marked = useAgent(agentId, (agent) => agent.metadata[LAUNCH_MARKER] === true);
  const loadAudit = useRpc(getContextModeIntegrationAudit);
  const audit = useQuery({
    queryKey: ["context-mode", host.id, "integration"],
    queryFn: () => loadAudit({}),
    refetchInterval: FOOTER_REFRESH_MS,
    staleTime: FOOTER_REFRESH_MS,
    enabled: marked === true,
  });
  const warning = audit.data?.providers.find(
    (row) => row.provider === provider && row.activation === "mcp",
  )?.warning;
  if (!marked || !warning) return null;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t("health.warning", { warning })}
      onPress={() => openScreen({ screenId: "context-mode", params: { section: "setup" } })}
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        paddingHorizontal: 16,
        paddingVertical: 8,
      }}
    >
      <Icon name="TriangleAlert" size={14} color={theme.colors.statusWarning} />
      <Text style={{ flex: 1, color: theme.colors.foregroundMuted, fontSize: 12 }}>{warning}</Text>
    </Pressable>
  );
}
