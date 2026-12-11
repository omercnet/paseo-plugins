import { type PluginChatFooterItemProps, useAgent, useRpc } from "@getpaseo/plugin/client";
import { useQuery } from "@tanstack/react-query";
import { Pressable, Text } from "react-native";
import { getOmpUpdateStatus } from "../shared/omp-update";
import { useOmpProvider } from "./omp-store-state";
import { UPDATE_QUERY_KEY } from "./omp-update-row";
import { CONFIG_SCREEN_ID } from "./sidebar-compat";

const UPDATE_STALE_MS = 60 * 60_000;

/** Under an OMP agent's chat when a newer OMP is available; opens Diagnostics, where it installs. */
export function OmpUpdateFooter({ agentId, theme, openScreen }: PluginChatFooterItemProps) {
  const provider = useAgent(agentId, (agent) => agent.provider);
  const omp = useOmpProvider(provider) !== undefined;
  const load = useRpc(getOmpUpdateStatus);
  const status = useQuery({
    queryKey: UPDATE_QUERY_KEY,
    queryFn: () => load({}),
    enabled: omp,
    staleTime: UPDATE_STALE_MS,
  });
  if (!omp || status.data?.state !== "available") return null;
  return (
    <Pressable
      accessibilityRole="button"
      onPress={() => openScreen({ screenId: CONFIG_SCREEN_ID, params: { view: "diagnostics" } })}
      style={{ marginTop: 8, paddingVertical: 6 }}
    >
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
        {`OMP ${status.data.version} is available. Open OMP Diagnostics to update.`}
      </Text>
    </Pressable>
  );
}
