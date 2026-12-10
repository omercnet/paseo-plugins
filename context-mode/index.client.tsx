import type { PluginClientContext, PluginScreenProps } from "@getpaseo/plugin/client";
import { ContextModeChatFooter } from "./client/chat-footer";
import { ContextModeFooter } from "./client/footer";
import { ContextModeComposerPill } from "./client/pill";
import { ContextModeSettingsScreen } from "./client/settings-screen";
import { ContextModeSurface } from "./client/surface";

export default function contribute(client: PluginClientContext) {
  function Screen(props: PluginScreenProps) {
    return (
      <ContextModeSurface {...props} onOpenSettings={() => client.openSettings("context-mode")} />
    );
  }

  const cleanups = [
    client.addComposerPillItem({
      id: "context-mode",
      title: "Open Context Mode knowledge",
      Component: ContextModeComposerPill,
    }),
    client.addSettingsScreen({
      id: "context-mode",
      title: "Context Mode settings",
      icon: "Settings",
      Component: ContextModeSettingsScreen,
    }),
    client.addScreen({ id: "context-mode", title: "Context Mode", Component: Screen }),
    client.addSidebarFooterItem({
      id: "context-mode",
      title: "Context Mode",
      Component: ContextModeFooter,
    }),
    client.addAction({
      id: "open",
      title: "Open Context Mode",
      icon: "Gauge",
      context: "global",
      run: ({ openScreen }) => openScreen({ screenId: "context-mode" }),
    }),
    client.addAction({
      id: "search-knowledge",
      title: "Search Context Mode knowledge",
      icon: "Search",
      context: "global",
      run: ({ openScreen }) =>
        openScreen({ screenId: "context-mode", params: { section: "knowledge" } }),
    }),
    client.addKeybinding({ action: "open", combo: "Mod+Shift+X" }),
    client.addCommandCenterItem({
      id: "open-context-mode",
      action: "open",
      keywords: ["context", "savings", "tokens", "doctor", "health"],
    }),
    client.addCommandCenterItem({
      id: "search-context-mode-knowledge",
      action: "search-knowledge",
      keywords: ["context", "knowledge", "search", "index", "forget"],
    }),
  ];
  // Apps before 0.20.3 have no chat footer.
  if (client.addChatFooterItem) {
    cleanups.push(
      client.addChatFooterItem({ id: "context-mode", Component: ContextModeChatFooter }),
    );
  }

  return () => {
    for (const cleanup of cleanups.reverse()) cleanup();
  };
}
