import type { PluginClientContext, PluginScreenProps } from "@getpaseo/plugin/client";
import { OmpAstEditCard } from "./client/ast-edit";
import { registerComposerPills } from "./client/composer-pills";
import { ConfigSidebarItem } from "./client/config-sidebar";
import { OmpEditDiffCard } from "./client/edit-diff";
import { OmpGeneratedImagesRow } from "./client/generated-image";
import { OmpLspDiagnosticsCard } from "./client/lsp-diagnostics";
import {
  OMP_MCP_BROWSER_SCREEN_ID,
  OmpMcpAuthorizationCard,
  OmpMcpBrowserScreen,
} from "./client/mcp-authorization";
import { OmpMemoryPanel } from "./client/memory-panel";
import { OmpConfigSurface, OmpWorkspacePanel } from "./client/omp-config-surface";
import { ompStoreKey } from "./client/omp-store-state";
import { OmpRuleNoticeRow } from "./client/rule-notice";
import {
  CONFIG_SCREEN_ID,
  configParamsFromStore,
  configScreenTitle,
  configStoreFromParams,
} from "./client/sidebar-compat";
import { OmpBackgroundSubagent, OmpSubagentStrip } from "./client/subagents-strip";
import { OmpUpdateFooter } from "./client/update-footer";
import { OMP_AST_EDIT_KIND, ompAstEditSchema, transformOmpAstEditItem } from "./shared/ast-edit";
import {
  OMP_EDIT_DIFF_KIND,
  ompEditDiffSchema,
  transformOmpEditDiffItem,
} from "./shared/edit-diff";
import {
  OMP_GENERATED_IMAGE_KIND,
  ompGeneratedImagesSchema,
  transformOmpGeneratedImageItem,
} from "./shared/generated-image";
import {
  OMP_LSP_DIAGNOSTICS_KIND,
  ompLspDiagnosticsSchema,
  transformOmpLspToolItem,
} from "./shared/lsp-diagnostics";
import {
  OMP_MCP_AUTH_TIMELINE_KIND,
  ompMcpAuthorizationTimelineSchema,
  transformOmpMcpAuthorizationMessage,
} from "./shared/mcp";
import { OMP_RULE_NOTICE_KIND, ompRuleNoticeSchema } from "./shared/rule-notices";
import {
  OMP_BACKGROUND_SUBAGENT_KIND,
  OMP_SUBAGENT_STRIP_KIND,
  ompSubagentStripSchema,
} from "./shared/subagents";

/** A param-addressable `config` screen (same id as the old sidebar item, so saved links resolve to it) and a header row that opens it. */
export function registerConfig(
  client: Pick<PluginClientContext, "addScreen" | "addSidebarHeaderItem" | "openScreen">,
): () => void {
  function ConfigScreen(props: PluginScreenProps) {
    const current = configStoreFromParams(props.params);
    return (
      <OmpConfigSurface
        {...props}
        focusRule={props.params.rule}
        focusView={props.params.view}
        store={current}
        onStoreChange={(store) => {
          // Re-selecting the current store must not push a duplicate screen onto history.
          if (ompStoreKey(store) === ompStoreKey(current)) return;
          client.openScreen({ screenId: CONFIG_SCREEN_ID, params: configParamsFromStore(store) });
        }}
      />
    );
  }
  const removers = [
    client.addScreen({ id: CONFIG_SCREEN_ID, title: configScreenTitle, Component: ConfigScreen }),
    client.addSidebarHeaderItem({
      id: CONFIG_SCREEN_ID,
      title: "OMP",
      Component: ConfigSidebarItem,
    }),
  ];
  return () => {
    for (const remove of removers.reverse()) remove();
  };
}

export default function contribute(client: PluginClientContext) {
  const removers = [
    client.addWorkspacePanel({
      id: "memory",
      title: "OMP Memory",
      icon: "Brain",
      locations: ["explorer"],
      Component: OmpMemoryPanel,
    }),
    client.addCommandCenterItem({
      id: "open-memory",
      title: "Open local memory",
      icon: "Brain",
      keywords: ["omp", "memory", "facts", "recall"],
      context: "workspace",
      onSelect({ openPanel }) {
        openPanel("memory", { location: "explorer" });
      },
    }),
    client.addWorkspacePanel({
      id: "workspace",
      title: "OMP",
      icon: "Settings",
      locations: ["workspace", "explorer"],
      Component: OmpWorkspacePanel,
    }),
    client.addCommandCenterItem({
      id: "open-workspace",
      title: "Open Workspace OMP",
      icon: "Settings",
      keywords: ["omp", "workspace", "config", "plugins", "diagnostics"],
      context: "workspace",
      onSelect({ openPanel }) {
        openPanel("workspace", { location: "workspace" });
      },
    }),
    registerConfig(client),
    client.addAction({
      id: "open",
      title: "Open OMP",
      icon: "Settings",
      context: "global",
      run({ openScreen }) {
        openScreen({ screenId: CONFIG_SCREEN_ID });
      },
    }),
    client.addKeybinding({ action: "open", combo: "Mod+Shift+O" }),
    client.addCommandCenterItem({
      id: "open-config",
      action: "open",
      keywords: ["omp", "config", "settings", "models", "providers", "composer", "pills"],
    }),
    registerComposerPills(client),
    // Apps older than 0.20.3 have no chat footer; requirements.app admits them for the rest.
    ...(client.addChatFooterItem
      ? [client.addChatFooterItem({ id: "omp-update", Component: OmpUpdateFooter })]
      : []),
    client.addTimelineRenderer({
      kind: OMP_MCP_AUTH_TIMELINE_KIND,
      version: 1,
      schema: ompMcpAuthorizationTimelineSchema,
      Component: (props) => (
        <OmpMcpAuthorizationCard
          {...props}
          openPaseoBrowser={(request) =>
            client.openScreen({ screenId: OMP_MCP_BROWSER_SCREEN_ID, params: { ...request } })
          }
        />
      ),
    }),
    client.addScreen({
      id: OMP_MCP_BROWSER_SCREEN_ID,
      title: "OMP MCP authorization",
      Component: OmpMcpBrowserScreen,
    }),
    client.addTimelineTransformer({
      id: "omp-mcp-authorization",
      query: { itemType: "assistant_message" },
      transform({ item }) {
        return transformOmpMcpAuthorizationMessage(item);
      },
    }),
    // The strip and rule notices stay timeline rows: each belongs to one task call or turn.
    client.addTimelineRenderer({
      kind: OMP_SUBAGENT_STRIP_KIND,
      version: 1,
      schema: ompSubagentStripSchema,
      Component: OmpSubagentStrip,
    }),
    client.addTimelineRenderer({
      kind: OMP_BACKGROUND_SUBAGENT_KIND,
      version: 1,
      schema: ompSubagentStripSchema,
      Component: OmpBackgroundSubagent,
    }),
    client.addTimelineRenderer({
      kind: OMP_RULE_NOTICE_KIND,
      version: 1,
      schema: ompRuleNoticeSchema,
      Component: (props) => (
        <OmpRuleNoticeRow
          {...props}
          openRule={(rule) => client.openScreen({ screenId: CONFIG_SCREEN_ID, params: { rule } })}
        />
      ),
    }),
    client.addTimelineRenderer({
      kind: OMP_LSP_DIAGNOSTICS_KIND,
      version: 1,
      schema: ompLspDiagnosticsSchema,
      Component: OmpLspDiagnosticsCard,
    }),
    client.addTimelineTransformer({
      id: "omp-lsp-diagnostics",
      query: { itemType: "tool_call" },
      transform({ item }) {
        return transformOmpLspToolItem(item);
      },
    }),
    client.addTimelineRenderer({
      kind: OMP_GENERATED_IMAGE_KIND,
      version: 1,
      schema: ompGeneratedImagesSchema,
      Component: OmpGeneratedImagesRow,
    }),
    client.addTimelineTransformer({
      id: "omp-generated-images",
      query: { itemType: "tool_call" },
      transform({ item }) {
        return transformOmpGeneratedImageItem(item);
      },
    }),
    client.addTimelineRenderer({
      kind: OMP_AST_EDIT_KIND,
      version: 1,
      schema: ompAstEditSchema,
      Component: OmpAstEditCard,
    }),
    client.addTimelineTransformer({
      id: "omp-ast-edit",
      query: { itemType: "tool_call" },
      transform({ item }) {
        return transformOmpAstEditItem(item);
      },
    }),
    client.addTimelineRenderer({
      kind: OMP_EDIT_DIFF_KIND,
      version: 1,
      schema: ompEditDiffSchema,
      Component: OmpEditDiffCard,
    }),
    client.addTimelineTransformer({
      id: "omp-edit-diff",
      query: { itemType: "tool_call" },
      transform({ item }) {
        return transformOmpEditDiffItem(item);
      },
    }),
  ];
  return () => {
    for (const remove of removers.reverse()) remove();
  };
}
