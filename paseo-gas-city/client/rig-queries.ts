import { useRpc, useSettings } from "@getpaseo/plugin/client";
import { useQuery } from "@tanstack/react-query";
import {
  type GasCitySettings,
  gasCitySettings,
  getCityRigSnapshot,
  listAttention,
  listConvoys,
  listSessions,
  listWork,
  resolveWorkspaceRig,
} from "../shared";
import { cityQueryRoot } from "./view-model";

/** One city or rig view. Every surface that reads it shares these query keys, so one poll. */
export interface RigScope {
  hostId: string;
  settings: GasCitySettings;
  cityName: string;
  rigName: string | null;
}

export interface MappedRig extends RigScope {
  rigName: string;
}

interface CityRigInput {
  cityName: string;
  rigName: string | null;
}

function rigQuery<Output>(
  scope: RigScope,
  part: readonly (string | number)[],
  load: (input: CityRigInput) => Promise<Output>,
) {
  const { hostId, settings, cityName, rigName } = scope;
  return {
    queryKey: [...cityQueryRoot(hostId, settings.endpointUrl, cityName, rigName), ...part],
    queryFn: () => load({ cityName, rigName }),
    refetchInterval: settings.refreshIntervalMs,
  };
}

export function useSnapshotQuery(scope: RigScope) {
  return useQuery(rigQuery(scope, ["snapshot"], useRpc(getCityRigSnapshot)));
}

export function useAttentionQuery(scope: RigScope) {
  return useQuery(rigQuery(scope, ["attention"], useRpc(listAttention)));
}

export function useSessionsQuery(scope: RigScope) {
  return useQuery(rigQuery(scope, ["sessions"], useRpc(listSessions)));
}

export function useConvoysQuery(scope: RigScope) {
  return useQuery(rigQuery(scope, ["convoys"], useRpc(listConvoys)));
}

export function useWorkQuery(scope: RigScope) {
  return useQuery(rigQuery(scope, ["work", scope.settings.eventLimit], useRpc(listWork)));
}

export function useWorkspaceMapping(
  hostId: string,
  settings: GasCitySettings | null,
  workspaceId: string,
) {
  const load = useRpc(resolveWorkspaceRig);
  return useQuery({
    queryKey: ["gas-city", hostId, settings?.endpointUrl, "workspace-mapping", workspaceId],
    queryFn: () => load({ workspaceId }),
    enabled: settings !== null,
    refetchInterval: settings?.refreshIntervalMs ?? false,
  });
}

/** The rig a workspace maps to, or null while loading, unmapped, or unconfigured. */
export function useMappedRig(hostId: string, workspaceId: string): MappedRig | null {
  const settings = useSettings(gasCitySettings);
  const values = settings.status === "ready" ? settings.values : null;
  const mapping = useWorkspaceMapping(hostId, values, workspaceId).data;
  if (!values || mapping?.state !== "mapped" || !mapping.cityName || !mapping.rigName) return null;
  return { hostId, settings: values, cityName: mapping.cityName, rigName: mapping.rigName };
}
