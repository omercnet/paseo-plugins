import type { PluginTheme } from "@getpaseo/plugin";
import { type PluginSurfaceProps, useRpc, useSettings } from "@getpaseo/plugin/client";
import { Icon, Loading, ProviderIcon, ScrollView, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Text, View } from "react-native";
import {
  type BinaryStatus,
  getContextModeIntegrationAudit,
  getContextModeStatus,
  type IntegrationAudit,
  type ProviderIntegration,
} from "../shared/contracts";
import { contextModeSettings } from "../shared/settings";
import { AnalyticsDashboard } from "./analytics-dashboard";
import {
  ActionButton,
  Card,
  type ChoiceOption,
  Choices,
  ErrorText,
  Pending,
  StatusPill,
  type StatusTone,
} from "./controls";
import { DiagnosticsSection } from "./diagnostics-section";
import { BUILTIN_KNOWLEDGE_PROVIDERS, KnowledgeSection, providerLabel } from "./knowledge-section";
import { type Translate, useMessages } from "./messages";
import { ScopedKnowledgeSection } from "./scoped-knowledge-section";
import { parseScreenParams, type ScreenParams, type SurfaceTab } from "./screen-scope";

interface ContextModeSurfaceProps extends PluginSurfaceProps {
  onOpenSettings(): void;
  params?: Record<string, string>;
}

interface Presentation {
  label: string;
  tone: StatusTone;
}

function statusPresentation(status: BinaryStatus, t: Translate): Presentation {
  if (status.state === "ready") return { label: t("surface.connected"), tone: "success" };
  if (status.code === "not-installed") return { label: t("surface.notInstalled"), tone: "warning" };
  if (status.code === "unsupported") return { label: t("surface.unsupported"), tone: "warning" };
  return { label: t("surface.unavailable"), tone: "warning" };
}

/** Providers the panel can search and index for: those Context Mode serves over MCP. */
function supportedProviders(audit: IntegrationAudit | undefined): ProviderIntegration[] {
  if (!audit) return [];
  return audit.providers.filter(({ platform }) => platform !== null);
}

/** Coverage also counts hosts running their own Context Mode, like Pi's extension. */
function coveredProviders(audit: IntegrationAudit | undefined): ProviderIntegration[] {
  if (!audit) return [];
  return audit.providers.filter(
    ({ platform, activation }) => platform !== null || activation === "native",
  );
}

export function ContextModeSurface({
  theme,
  host,
  layout,
  onOpenSettings,
  params,
}: ContextModeSurfaceProps) {
  const { t } = useMessages();
  const settings = useSettings(contextModeSettings);
  const loadStatus = useRpc(getContextModeStatus);
  const loadIntegrationAudit = useRpc(getContextModeIntegrationAudit);
  const queryClient = useQueryClient();
  const toast = useToast();
  const screenParams = parseScreenParams(params ?? {});
  const settingsReady = settings.status === "ready";
  const refreshInterval = settingsReady ? settings.values.refreshIntervalMs : 15_000;
  const statusKey = ["context-mode", host.id, "status"] as const;
  const integrationKey = ["context-mode", host.id, "integration"] as const;
  const status = useQuery({
    queryKey: statusKey,
    queryFn: () => loadStatus({ fresh: false }),
    refetchInterval: refreshInterval,
    enabled: settingsReady,
  });
  const integration = useQuery({
    queryKey: integrationKey,
    queryFn: () => loadIntegrationAudit({}),
    refetchInterval: refreshInterval,
    enabled: settingsReady,
  });
  const refresh = useMutation({
    mutationFn: async () => {
      const nextStatus = await loadStatus({ fresh: true });
      const nextIntegration = await loadIntegrationAudit({});
      return { nextStatus, nextIntegration };
    },
    onSuccess({ nextStatus, nextIntegration }) {
      queryClient.setQueryData(statusKey, nextStatus);
      queryClient.setQueryData(integrationKey, nextIntegration);
      void queryClient.invalidateQueries({
        queryKey: ["context-mode", host.id, "analytics-dashboard"],
      });
      toast.show(t("surface.refreshed"), { variant: "success" });
    },
  });
  const contentStyle = {
    padding: layout.compact ? 16 : 24,
    gap: layout.compact ? 16 : 24,
    width: "100%" as const,
    maxWidth: 920,
    alignSelf: "center" as const,
  };
  const titleStyle = { color: theme.colors.foreground, fontSize: 20, fontWeight: "500" as const };

  if (settings.status === "loading") return <Loading />;

  if (settings.status !== "ready") {
    return (
      <View style={[{ flex: 1, backgroundColor: theme.colors.surface0 }, contentStyle]}>
        <Text style={titleStyle}>Context Mode</Text>
        <ErrorText theme={theme} error={settings.error} />
        <ActionButton theme={theme} label={t("surface.reload")} onPress={settings.reload} />
      </View>
    );
  }

  const supported = supportedProviders(integration.data).map(({ provider }) => provider);
  const knowledgeProviders = supported.length > 0 ? supported : BUILTIN_KNOWLEDGE_PROVIDERS;
  const paramsKey = JSON.stringify([
    host.id,
    screenParams.section,
    screenParams.agentId,
    screenParams.workspaceId,
  ]);

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: theme.colors.surface0 }}
      contentContainerStyle={contentStyle}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
        <Icon name="Gauge" size={24} color={theme.colors.accent} />
        <View style={{ flex: 1, gap: 4 }}>
          <Text style={titleStyle}>Context Mode</Text>
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>
            {t("surface.subtitle", { host: host.label })}
          </Text>
        </View>
      </View>

      <AnalyticsDashboard
        display="hero"
        health={
          <HealthStrip
            theme={theme}
            audit={integration.data}
            status={status.data}
            pending={status.isPending || integration.isPending}
            error={status.error ?? integration.error ?? refresh.error}
            refreshing={refresh.isPending}
            onRefresh={() => refresh.mutate()}
            onOpenSettings={onOpenSettings}
          />
        }
        host={host}
        layout={layout}
        theme={theme}
      />

      {/* Keyed by the params so opening the screen with new params selects their section again. */}
      <SurfaceTabs
        key={paramsKey}
        host={host}
        layout={layout}
        theme={theme}
        screenParams={screenParams}
        providers={knowledgeProviders}
        providersLoading={integration.isLoading}
      />
    </ScrollView>
  );
}

interface SurfaceTabsProps extends Pick<PluginSurfaceProps, "host" | "layout" | "theme"> {
  screenParams: ScreenParams;
  providers: readonly string[];
  providersLoading: boolean;
}

function SurfaceTabs({
  host,
  layout,
  theme,
  screenParams,
  providers,
  providersLoading,
}: SurfaceTabsProps) {
  const { t } = useMessages();
  const tabs: readonly ChoiceOption<SurfaceTab>[] = [
    { value: "savings", label: t("surface.savings") },
    { value: "knowledge", label: t("surface.knowledge") },
    { value: "setup", label: t("surface.diagnostics") },
  ];
  const [activeTab, setActiveTab] = useState<SurfaceTab>(screenParams.section);
  const hidden = { display: "none" as const };
  return (
    <>
      <Choices<SurfaceTab>
        theme={theme}
        role="tab"
        options={tabs}
        value={activeTab}
        onChange={setActiveTab}
        accessibilityLabel={(tab) => tab.label}
      />
      <View style={activeTab === "savings" ? null : hidden}>
        <AnalyticsDashboard display="details" host={host} layout={layout} theme={theme} />
      </View>
      {activeTab === "knowledge" ? (
        <KnowledgePanel
          host={host}
          layout={layout}
          theme={theme}
          screenParams={screenParams}
          providers={providers}
          providersLoading={providersLoading}
        />
      ) : null}
      <View style={activeTab === "setup" ? null : hidden}>
        <DiagnosticsSection key={host.id} theme={theme} />
      </View>
    </>
  );
}

function KnowledgePanel({
  host,
  theme,
  screenParams,
  providers,
  providersLoading,
}: SurfaceTabsProps) {
  const { t } = useMessages();
  if (providersLoading) return <Pending theme={theme} label={t("surface.loading")} />;
  if (screenParams.agentId || screenParams.workspaceId) {
    return (
      <ScopedKnowledgeSection
        params={screenParams}
        host={host}
        theme={theme}
        providers={providers}
      />
    );
  }
  return <KnowledgeSection key={host.id} host={host} theme={theme} providers={providers} />;
}

function coverageSummary(audit: IntegrationAudit | undefined, t: Translate): string {
  const supported = coveredProviders(audit);
  if (supported.length === 0) return t("surface.unknown");
  const covered = supported.filter(({ activation }) => activation !== "disabled").length;
  return t("surface.coverage", { count: supported.length, covered });
}

interface HealthStripProps {
  theme: PluginTheme;
  audit: IntegrationAudit | undefined;
  status: BinaryStatus | undefined;
  pending: boolean;
  error: unknown;
  refreshing: boolean;
  onRefresh(): void;
  onOpenSettings(): void;
}

function HealthStrip({
  theme,
  audit,
  status,
  pending,
  error,
  refreshing,
  onRefresh,
  onOpenSettings,
}: HealthStripProps) {
  const { t } = useMessages();
  const [expanded, setExpanded] = useState(false);
  const supported = coveredProviders(audit);
  const nativeCount = supported.filter(({ activation }) => activation === "native").length;
  const mcpCount = supported.filter(({ activation }) => activation === "mcp").length;
  const offCount = supported.length - nativeCount - mcpCount;
  const presentation = status ? statusPresentation(status, t) : null;
  const version = status?.state === "ready" ? status.version : null;
  const valueStyle = { color: theme.colors.foreground, fontSize: 14 };
  const mutedStyle = { color: theme.colors.foregroundMuted, fontSize: 13 };
  const rowStyle = {
    flexDirection: "row" as const,
    alignItems: "center" as const,
    flexWrap: "wrap" as const,
    gap: 8,
  };

  return (
    <Card theme={theme}>
      <View style={rowStyle}>
        {pending ? <Pending theme={theme} label={t("surface.checking")} /> : null}
        {presentation ? (
          <StatusPill theme={theme} label={presentation.label} tone={presentation.tone} />
        ) : null}
        {version ? <Text style={valueStyle}>v{version}</Text> : null}
        <View style={{ flex: 1 }} />
        <Text style={valueStyle}>{coverageSummary(audit, t)}</Text>
      </View>

      {status?.state === "unavailable" ? <Text style={mutedStyle}>{status.message}</Text> : null}
      <ErrorText theme={theme} error={error} />

      <View style={rowStyle}>
        <ActionButton
          theme={theme}
          expanded={expanded}
          label={expanded ? t("surface.hide") : t("surface.show")}
          onPress={() => setExpanded((value) => !value)}
        />
        <ActionButton
          theme={theme}
          disabled={refreshing}
          label={refreshing ? t("surface.refreshing") : t("surface.refresh")}
          onPress={onRefresh}
        />
        <ActionButton theme={theme} label={t("surface.settings")} onPress={onOpenSettings} />
      </View>

      {expanded && audit ? (
        <View style={{ gap: 8 }}>
          {mcpCount > 0 ? <Text style={mutedStyle}>{t("surface.mcpHint")}</Text> : null}
          {audit.providers.map(({ provider, warning }) =>
            warning ? (
              <Text key={provider} style={{ color: theme.colors.statusWarning, fontSize: 13 }}>
                {warning}
              </Text>
            ) : null,
          )}
          <View style={rowStyle}>
            {audit.providers.map((provider) => (
              <ProviderCoverage key={provider.provider} provider={provider} theme={theme} />
            ))}
          </View>
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
            {t("surface.counts", { nativeCount, mcpCount, offCount })}
          </Text>
        </View>
      ) : null}
    </Card>
  );
}

interface ProviderCoverageProps {
  provider: ProviderIntegration;
  theme: PluginTheme;
}

function ProviderCoverage({ provider, theme }: ProviderCoverageProps) {
  const { t } = useMessages();
  const activationLabels: Record<ProviderIntegration["activation"], Presentation> = {
    native: { label: t("surface.native"), tone: "success" },
    mcp: { label: "MCP", tone: "success" },
    disabled: { label: t("surface.off"), tone: "neutral" },
  };

  const unsupportedLabel: Presentation = { label: t("surface.unsupported"), tone: "neutral" };
  const unsupported = provider.platform === null && provider.activation !== "native";
  const activation = unsupported ? unsupportedLabel : activationLabels[provider.activation];
  return (
    <StatusPill
      theme={theme}
      icon={<ProviderIcon provider={provider.provider} size={12} />}
      label={`${providerLabel(provider.provider)} · ${activation.label}`}
      tone={provider.warning ? "warning" : activation.tone}
    />
  );
}
