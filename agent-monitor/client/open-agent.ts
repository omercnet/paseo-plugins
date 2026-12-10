import type { PluginSurfaceProps, PluginWorkspaceLayout } from "@getpaseo/plugin/client";

type Navigation = NonNullable<PluginSurfaceProps["navigation"]>;

export type WorkspaceLayoutFor = (workspaceId: string) => PluginWorkspaceLayout;

/**
 * Navigation whose `openAgent` puts the agent's chat in its workspace's side pane. The layout
 * handle only reaches the plugin's own host, so agents elsewhere, agents with no known workspace,
 * and a layout that refuses the open fall back to the plain open. The workspace is shown only when
 * the caller is not already in it, so a monitor panel stays beside the chat it opened.
 */
export function besideNavigation(
  navigation: Navigation,
  options: {
    hostId: string;
    /** The workspace the monitor is mounted in, when it is a panel. */
    currentWorkspaceId?: string;
    workspaceOf(agentId: string): string | null;
    layoutFor: WorkspaceLayoutFor;
  },
): Navigation {
  return {
    ...navigation,
    openAgent(input) {
      const workspaceId = options.workspaceOf(input.agentId);
      const local = !input.serverId || input.serverId === options.hostId;
      if (workspaceId && local) {
        let opened = false;
        try {
          options
            .layoutFor(workspaceId)
            .open(
              { panelId: "paseo/agent", params: { agentId: input.agentId } },
              { placement: { type: "beside" } },
            );
          opened = true;
        } catch {
          // The layout does not know this workspace yet; open the agent the usual way.
        }
        if (opened) {
          if (workspaceId !== options.currentWorkspaceId) {
            navigation.openWorkspace({ workspaceId, serverId: input.serverId });
          }
          return;
        }
      }
      navigation.openAgent(input);
    },
  };
}
