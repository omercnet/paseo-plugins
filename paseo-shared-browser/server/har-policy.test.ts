/** HAR start and stop are not failed by a navigation that happens while they run. */
import { expect, it } from "vitest";
import { type BrowserRuntimeClient, SessionManager } from "./browser-policy";

it("applies a HAR stop the user navigates during, where an inspection is rejected", async () => {
  let navigations = 0;
  let url = "https://before.invalid/";
  const navigateDuring = (operation: string) => {
    navigations++;
    url = `https://moved-${navigations}.invalid/`;
    return { ran: operation };
  };
  const client: BrowserRuntimeClient = {
    connect: async () => ({ epoch: 1 }),
    ensureWorkspace: async (workspaceId) => ({
      workspaceId,
      runtimeId: "r".repeat(32),
      createdAt: 1,
    }),
    requestWorkspace: async (_workspaceId, operation) => {
      if (operation === "identity") return { userAgent: "Fixture" };
      if (operation === "state") {
        return {
          url,
          title: "Page",
          canGoBack: false,
          canGoForward: false,
          inputGeneration: `0:${navigations}`,
        };
      }
      if (operation === "inspect.logs" || operation === "har.stop")
        return navigateDuring(operation);
      return null;
    },
    archiveWorkspace: async () => {},
    closeWorkspace: async () => {},
    disconnect() {},
  };
  let counter = 0;
  const manager = new SessionManager({
    client,
    validateWorkspace: async () => true,
    issueToken: () => String(++counter).padStart(32, "0"),
  });
  try {
    await manager.connect();
    const { viewerToken } = await manager.attach("owned", "Viewer");

    await expect(manager.inspect(viewerToken, "inspect.logs", {})).rejects.toThrow(
      /changed during inspection/,
    );
    await expect(manager.sessionOperation(viewerToken, "har.stop", {})).resolves.toEqual({
      ran: "har.stop",
    });
  } finally {
    await manager.disconnect();
  }
});
