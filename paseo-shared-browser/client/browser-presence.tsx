/** Which workspaces have an open browser, and the composer pill that opens it. */
import {
  type PluginClientContext,
  type PluginComposerPillItemProps,
  useRpc,
} from "@getpaseo/plugin/client";
import { ComposerPill } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { listOpenBrowserWorkspacesRpc } from "../shared/browser";
import { PANEL_ID } from "./browser-panel-state";

const PRESENCE_POLL_MS = 5_000;

/** One shared query serves the sidebar row and every composer pill. */
export function useOpenBrowserWorkspaceIds(): readonly string[] {
  const listOpen = useRpc(listOpenBrowserWorkspacesRpc);
  const query = useQuery({
    queryKey: ["shared-browser", "presence"],
    queryFn: async () => (await listOpen({})).workspaceIds,
    refetchInterval: PRESENCE_POLL_MS,
    retry: false,
  });
  return query.data ?? [];
}

/** A pill above each agent's composer while its workspace has an open browser. */
export function contributeSharedBrowserPill(client: PluginClientContext): () => void {
  return client.addComposerPillItem({
    id: "open-shared-browser",
    title: "Shared Browser",
    Component: function SharedBrowserPill({ workspaceId }: PluginComposerPillItemProps) {
      const open = useOpenBrowserWorkspaceIds().includes(workspaceId);
      if (!open) return null;
      return (
        <ComposerPill
          icon="PanelsTopLeft"
          label="Shared Browser"
          title="Open Shared Browser"
          onPress={() => {
            client.workspaceLayout(workspaceId).open({ panelId: PANEL_ID });
          }}
        />
      );
    },
  });
}
