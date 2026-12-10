import type { PluginClientContext } from "@getpaseo/plugin/client";
import { HOST_SCREEN_ID, type HostsApi, hostName, observeDirectory } from "./hosts";

type Client = Pick<PluginClientContext, "addCommandCenterItem"> & { paseo: HostsApi };

/**
 * Keeps one Command Center row per saved host that opens its detail screen. A row is replaced only
 * when its title changes, so status updates do not churn the list. Returns the cleanup.
 *
 * Rows follow `client.paseo`, not the host picker the detail screen follows: a contribution has no
 * picker host and no signal when it changes, so the rows cannot track it. When the two differ, the
 * detail screen reports that the host is not saved on the picked daemon instead of showing a wrong one.
 */
export function followHostCommands(client: Client): () => void {
  const items = new Map<string, { title: string; remove(): void }>();
  const stop = observeDirectory(client.paseo, {
    onDirectory(directory) {
      const saved = new Set<string>();
      for (const host of directory.hosts) {
        const id = host.registrationId;
        const title = `Connected host: ${hostName(host)}`;
        saved.add(id);
        if (items.get(id)?.title === title) continue;
        items.get(id)?.remove();
        const remove = client.addCommandCenterItem({
          id: `host.${id}`,
          title,
          icon: "Server",
          keywords: ["host", host.targetDescription],
          context: "global",
          onSelect: ({ openScreen }) => openScreen({ screenId: HOST_SCREEN_ID, params: { id } }),
        });
        items.set(id, { title, remove });
      }
      for (const [id, item] of items) {
        if (saved.has(id)) continue;
        item.remove();
        items.delete(id);
      }
    },
    // Rows keep their last known hosts; the screen reports the failure.
    onError() {},
  });
  return () => {
    stop();
    for (const item of items.values()) item.remove();
    items.clear();
  };
}
