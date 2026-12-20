import type { PluginTheme } from "@getpaseo/plugin";
import { type PluginSurfaceProps, useRpc } from "@getpaseo/plugin/client";
import { SettingsSection } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { Text, View } from "react-native";
import {
  type AnalyticsDashboard as AnalyticsDashboardData,
  type AnalyticsWarning,
  type DailyAnalytics,
  getContextModeAnalyticsDashboard,
  type IndexedSourceAnalytics,
  type SessionAnalytics,
} from "../shared/analytics";
import { type ResumeSessionInput, resumeContextModeSession } from "../shared/knowledge";
import { ActionButton, Card, ErrorText, Pending, StatusPill, type StatusTone } from "./controls";
import {
  ForgetSessionButton,
  ForgetSourceButton,
  presentKnowledgeOutput,
} from "./knowledge-section";
import { useMessages } from "./messages";

const DEFAULT_DAY_LIMIT = 14;
const DEFAULT_SOURCE_LIMIT = 20;

function createFormatters(locale: string) {
  const integerFormatter = new Intl.NumberFormat(locale, { maximumFractionDigits: 0 });
  const compactFormatter = new Intl.NumberFormat(locale, {
    maximumFractionDigits: 1,
    notation: "compact",
  });
  const percentFormatter = new Intl.NumberFormat(locale, {
    maximumFractionDigits: 1,
    minimumFractionDigits: 0,
  });
  const dateFormatter = new Intl.DateTimeFormat(locale, { month: "short", day: "numeric" });
  const timestampFormatter = new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeStyle: "short",
  });

  function formatInteger(value: number): string {
    return integerFormatter.format(value);
  }

  function formatCompact(value: number): string {
    return compactFormatter.format(value);
  }

  function formatBytes(value: number): string {
    if (value < 1_024) return `${formatInteger(value)} B`;
    if (value < 1_048_576) return `${(value / 1_024).toFixed(1)} KB`;
    if (value < 1_073_741_824) return `${(value / 1_048_576).toFixed(1)} MB`;
    return `${(value / 1_073_741_824).toFixed(1)} GB`;
  }

  function formatDate(value: string, includeTime = false): string {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return value;
    return includeTime ? timestampFormatter.format(date) : dateFormatter.format(date);
  }
  return { formatInteger, formatCompact, formatDate, formatBytes, percentFormatter };
}

const formats = new Map<string, ReturnType<typeof createFormatters>>();

function formatters(locale: string) {
  const existing = formats.get(locale);
  if (existing) return existing;
  const value = createFormatters(locale);
  formats.set(locale, value);
  return value;
}

type Completeness = AnalyticsDashboardData["completeness"];

const tones: Record<Completeness, StatusTone> = {
  complete: "success",
  partial: "warning",
  unsupported: "danger",
};

function createStyles(theme: PluginTheme, compact: boolean) {
  return {
    root: { gap: 16 },
    grow: { flex: 1 },
    row: { flexDirection: "row" as const, alignItems: "center" as const, gap: 8 },
    headline: {
      color: theme.colors.foreground,
      fontSize: compact ? 28 : 36,
      fontWeight: "500" as const,
      lineHeight: compact ? 32 : 40,
    },
    caption: { color: theme.colors.foregroundMuted, fontSize: 12, fontWeight: "500" as const },
    emphasis: { color: theme.colors.foreground, fontSize: 14, fontWeight: "500" as const },
    subtitle: { color: theme.colors.foregroundMuted, fontSize: 13, lineHeight: 18 },
    metricGrid: { flexDirection: "row" as const, flexWrap: "wrap" as const, gap: 8 },
    metric: {
      minWidth: compact ? 112 : 136,
      flexBasis: compact ? 112 : 136,
      flexGrow: 1,
      gap: 4,
      borderWidth: 1,
      borderColor: theme.colors.border,
      borderRadius: 8,
      paddingHorizontal: 12,
      paddingVertical: 8,
      backgroundColor: theme.colors.surface1,
    },
    metricValue: { color: theme.colors.foreground, fontSize: 18, fontWeight: "500" as const },
    label: { color: theme.colors.foregroundMuted, fontSize: 12 },
    listRow: {
      flexDirection: "row" as const,
      alignItems: "center" as const,
      gap: 8,
      minHeight: 32,
    },
    rowTitle: { color: theme.colors.foreground, fontSize: 13 },
    rowValue: { color: theme.colors.foreground, fontSize: 12 },
    divider: { height: 1, backgroundColor: theme.colors.border },
    timelineDate: { color: theme.colors.foregroundMuted, fontSize: 12, width: 48 },
    timelineTrack: {
      flex: 1,
      height: 8,
      borderRadius: 999,
      overflow: "hidden" as const,
      backgroundColor: theme.colors.surface2,
    },
    timelineFill: {
      height: "100%" as const,
      minWidth: 2,
      borderRadius: 999,
      backgroundColor: theme.colors.accent,
    },
    timelineValue: {
      color: theme.colors.foreground,
      fontSize: 12,
      width: compact ? 56 : 76,
      textAlign: "right" as const,
    },
    stack: { gap: 8 },
    meta: { color: theme.colors.foregroundMuted, fontSize: 12, textAlign: "right" as const },
    raw: {
      color: theme.colors.foreground,
      fontFamily: "monospace",
      fontSize: 12,
      lineHeight: 16,
    },
  };
}

type DashboardStyles = ReturnType<typeof createStyles>;

interface AnalyticsDashboardProps extends Pick<PluginSurfaceProps, "theme" | "host" | "layout"> {
  health?: ReactNode;
  display?: "full" | "hero" | "details";
}

export function AnalyticsDashboard({
  theme,
  host,
  layout,
  health,
  display = "full",
}: AnalyticsDashboardProps) {
  const { t } = useMessages();
  const showHero = display !== "details";
  const showDetails = display !== "hero";
  const loadDashboard = useRpc(getContextModeAnalyticsDashboard);
  const dashboard = useQuery({
    queryKey: ["context-mode", host.id, "analytics-dashboard"],
    queryFn: () => loadDashboard({}),
  });
  const styles = createStyles(theme, layout.compact);
  const heroHealth = showHero ? health : null;

  if (dashboard.isPending) {
    return (
      <View style={styles.root}>
        {heroHealth}
        <Pending theme={theme} label={t("analytics.loading")} />
      </View>
    );
  }

  if (dashboard.isError) {
    return (
      <View style={styles.root}>
        {heroHealth}
        <Card theme={theme}>
          <ErrorText theme={theme} error={dashboard.error} />
          <ActionButton
            theme={theme}
            accessibilityLabel={t("analytics.retryLabel")}
            disabled={dashboard.isFetching}
            label={dashboard.isFetching ? t("analytics.retrying") : t("analytics.retry")}
            onPress={() => void dashboard.refetch()}
          />
        </Card>
      </View>
    );
  }

  const data = dashboard.data;
  return (
    <View style={styles.root}>
      {showHero ? <Hero data={data} health={health} styles={styles} theme={theme} /> : null}
      {showDetails ? (
        <DashboardDetails data={data} host={host} styles={styles} theme={theme} />
      ) : null}
    </View>
  );
}

interface DashboardPartProps {
  data: AnalyticsDashboardData;
  styles: DashboardStyles;
  theme: PluginTheme;
}

interface HeroProps extends DashboardPartProps {
  health: ReactNode;
}

function Hero({ data, health, styles, theme }: HeroProps) {
  const { t, locale } = useMessages();
  const { percentFormatter, formatCompact } = formatters(locale);

  const savedPercent = percentFormatter.format(data.totals.savingsPercent);
  const showNotice = data.completeness !== "complete" || data.warnings.length > 0;
  return (
    <>
      <View
        accessible
        accessibilityLabel={t("analytics.hero", {
          saved: data.totals.savedTokens,
          percent: savedPercent,
        })}
      >
        <Card theme={theme}>
          <View style={styles.row}>
            <Text style={[styles.caption, styles.grow]}>{t("analytics.lifetime")}</Text>
            {data.completeness === "complete" ? null : (
              <StatusPill
                theme={theme}
                label={t(`analytics.${data.completeness}`)}
                tone={tones[data.completeness]}
              />
            )}
          </View>
          <View style={{ gap: 4 }}>
            <Text style={styles.headline}>{formatCompact(data.totals.savedTokens)}</Text>
            <Text style={styles.emphasis}>{t("analytics.tokens")}</Text>
            <Text style={styles.subtitle}>
              {t("analytics.impact", { count: data.totals.sessions, percent: savedPercent })}
            </Text>
          </View>
        </Card>
      </View>
      {health}
      {showNotice ? <AnalyticsNotice data={data} styles={styles} theme={theme} /> : null}
    </>
  );
}

function AnalyticsNotice({ data, styles, theme }: DashboardPartProps) {
  const { t } = useMessages();
  const [expanded, setExpanded] = useState(false);

  return (
    <View
      accessibilityRole="alert"
      style={{
        gap: 8,
        borderWidth: 1,
        borderColor: theme.colors.statusWarning,
        borderRadius: 8,
        padding: 12,
        backgroundColor: theme.colors.surface1,
      }}
    >
      <View style={styles.row}>
        <Text style={[styles.rowTitle, styles.grow]}>
          {t(`analytics.${data.completeness}Notice`)}
        </Text>
        {data.warnings.length > 0 ? (
          <ActionButton
            theme={theme}
            variant="outline"
            expanded={expanded}
            accessibilityLabel={
              expanded ? t("analytics.hideWarnings") : t("analytics.showWarnings")
            }
            label={
              expanded
                ? t("analytics.hide")
                : t("analytics.details", { count: data.warnings.length })
            }
            onPress={() => setExpanded((value) => !value)}
          />
        ) : null}
      </View>
      {expanded
        ? data.warnings.map((warning) => (
            <WarningLine
              key={`${warning.code}:${warning.project ?? ""}:${warning.message}`}
              warning={warning}
              styles={styles}
            />
          ))
        : null}
    </View>
  );
}

interface WarningLineProps {
  warning: AnalyticsWarning;
  styles: DashboardStyles;
}

function WarningLine({ warning, styles }: WarningLineProps) {
  return <Text style={styles.subtitle}>{`${warning.code}: ${warning.message}`}</Text>;
}

interface DashboardDetailsProps extends DashboardPartProps {
  host: PluginSurfaceProps["host"];
}

function isEmptyDashboard(data: AnalyticsDashboardData): boolean {
  const noTotals = data.totals.sessions === 0 && data.totals.toolCalls === 0;
  const noBreakdowns =
    data.byAgent.length === 0 &&
    data.byProject.length === 0 &&
    data.byCategory.length === 0 &&
    data.byDay.length === 0;
  const noLists = data.sources.length === 0 && data.recentSessions.length === 0;
  return noTotals && noBreakdowns && noLists;
}

function DashboardDetails({ data, host, styles, theme }: DashboardDetailsProps) {
  const { t } = useMessages();
  if (isEmptyDashboard(data)) {
    const unsupported = data.completeness === "unsupported";
    const title = unsupported ? t("analytics.unsupportedNotice") : t("analytics.empty");
    const hint = unsupported ? t("analytics.update") : t("analytics.emptyHint");
    return (
      <Card theme={theme}>
        <Text style={styles.emphasis}>{title}</Text>
        <Text style={styles.subtitle}>{hint}</Text>
      </Card>
    );
  }
  const part = { data, styles, theme };
  return (
    <>
      <AtAGlance {...part} />
      <SavingsOverTime {...part} />
      <AgentBreakdown {...part} />
      <ProjectBreakdown {...part} />
      {data.recentSessions.length > 0 ? <RecentSessions {...part} host={host} /> : null}
      <CategoryBreakdown {...part} />
      <KnowledgeSources {...part} host={host} />
    </>
  );
}

function AtAGlance({ data, styles, theme }: DashboardPartProps) {
  const { t, locale } = useMessages();
  const { formatInteger } = formatters(locale);
  const [expanded, setExpanded] = useState(false);
  const { totals } = data;
  return (
    <SettingsSection title={t("analytics.summary")}>
      <View style={styles.stack}>
        <View style={styles.metricGrid}>
          <Metric
            label={t("analytics.agents")}
            value={formatInteger(totals.agents)}
            styles={styles}
          />
          <Metric
            label={t("analytics.sessions")}
            value={formatInteger(totals.sessions)}
            styles={styles}
          />
          <Metric
            label={t("analytics.toolCalls")}
            value={formatInteger(totals.toolCalls)}
            styles={styles}
          />
          <Metric
            label={t("analytics.indexedSources")}
            value={formatInteger(totals.indexedSources)}
            styles={styles}
          />
        </View>
        <ActionButton
          theme={theme}
          variant="outline"
          expanded={expanded}
          accessibilityLabel={expanded ? t("analytics.hideDetails") : t("analytics.showDetails")}
          label={expanded ? t("analytics.less") : t("analytics.more")}
          onPress={() => setExpanded((value) => !value)}
        />
        {expanded ? <MoreDetail data={data} styles={styles} theme={theme} /> : null}
      </View>
    </SettingsSection>
  );
}

function MoreDetail({ data, styles, theme }: DashboardPartProps) {
  const { t, locale } = useMessages();
  const { formatInteger, formatBytes, formatCompact, formatDate } = formatters(locale);
  const { totals } = data;
  const bytes = totals.byteAccounting;
  const lastActivity = totals.lastActivityAt
    ? formatDate(totals.lastActivityAt, true)
    : t("analytics.none");
  const version = data.contextModeVersion ? ` · Context Mode ${data.contextModeVersion}` : "";
  return (
    <>
      <View style={styles.metricGrid}>
        <Metric label={t("analytics.last")} value={lastActivity} styles={styles} />
        <Metric
          label={t("analytics.projects")}
          value={formatInteger(totals.projects)}
          styles={styles}
        />
        <Metric
          label={t("analytics.events")}
          value={formatInteger(totals.events)}
          styles={styles}
        />
        <Metric
          label={t("analytics.input")}
          value={formatCompact(totals.inputTokens)}
          styles={styles}
        />
        <Metric
          label={t("analytics.output")}
          value={formatCompact(totals.outputTokens)}
          styles={styles}
        />
        <Metric
          label={t("analytics.indexedChunks")}
          value={formatInteger(totals.indexedChunks)}
          styles={styles}
        />
      </View>
      <Card theme={theme}>
        <Text style={styles.rowTitle}>{t("analytics.bytes")}</Text>
        <Text style={styles.subtitle}>
          {t("analytics.accounting", {
            saved: formatBytes(bytes.savedBytes),
            returned: formatBytes(bytes.returnedBytes),
            produced: formatBytes(bytes.producedBytes),
          })}
        </Text>
        <Text style={styles.label}>
          {t("analytics.indexed", { size: formatBytes(bytes.indexedBytes) })}
          {version}
        </Text>
      </Card>
    </>
  );
}

interface ShowMoreToggleProps {
  theme: PluginTheme;
  total: number;
  limit: number;
  initialLimit: number;
  step: number;
  onLimitChange(limit: number): void;
  moreLabel(next: number): string;
  moreAccessibilityLabel(remaining: number): string;
  lessLabel: string;
  lessAccessibilityLabel: string;
}

/** Grows a capped list by `step`, then offers to collapse it back once it is fully shown. */
function ShowMoreToggle({
  theme,
  total,
  limit,
  initialLimit,
  step,
  onLimitChange,
  moreLabel,
  moreAccessibilityLabel,
  lessLabel,
  lessAccessibilityLabel,
}: ShowMoreToggleProps) {
  const remaining = total - limit;
  if (remaining > 0) {
    return (
      <ActionButton
        theme={theme}
        variant="outline"
        accessibilityLabel={moreAccessibilityLabel(remaining)}
        label={moreLabel(Math.min(step, remaining))}
        onPress={() => onLimitChange(Math.min(total, limit + step))}
      />
    );
  }
  if (limit > initialLimit && total > initialLimit) {
    return (
      <ActionButton
        theme={theme}
        variant="outline"
        accessibilityLabel={lessAccessibilityLabel}
        label={lessLabel}
        onPress={() => onLimitChange(initialLimit)}
      />
    );
  }
  return null;
}

function SavingsOverTime({ data, styles, theme }: DashboardPartProps) {
  const { t } = useMessages();
  const [dayLimit, setDayLimit] = useState(DEFAULT_DAY_LIMIT);
  const visibleDays = data.byDay.slice(-dayLimit).reverse();
  const dailySavings = visibleDays.map((day) => day.savedTokens);
  const maxDailySavings = Math.max(1, ...dailySavings);
  return (
    <SettingsSection title={t("analytics.timeline")}>
      <Card theme={theme}>
        {data.byDay.length === 0 ? (
          <Text style={styles.subtitle}>{t("analytics.noDates")}</Text>
        ) : null}
        {visibleDays.map((day) => (
          <DayRow key={day.date} day={day} max={maxDailySavings} styles={styles} />
        ))}
        <ShowMoreToggle
          theme={theme}
          total={data.byDay.length}
          limit={Math.min(dayLimit, data.byDay.length)}
          initialLimit={DEFAULT_DAY_LIMIT}
          step={30}
          onLimitChange={setDayLimit}
          moreLabel={() => t("analytics.history")}
          moreAccessibilityLabel={(remaining) => t("analytics.remainingDays", { count: remaining })}
          lessLabel={t("analytics.days", { count: DEFAULT_DAY_LIMIT })}
          lessAccessibilityLabel={t("analytics.recent")}
        />
      </Card>
    </SettingsSection>
  );
}

interface DayRowProps {
  day: DailyAnalytics;
  max: number;
  styles: DashboardStyles;
}

function DayRow({ day, max, styles }: DayRowProps) {
  const { t, locale } = useMessages();
  const { formatDate, formatCompact } = formatters(locale);
  const formattedDate = formatDate(day.date);
  const percent = Math.max(2, Math.round((day.savedTokens / max) * 100));
  const width: `${number}%` = `${percent}%`;
  return (
    <View
      accessible
      accessibilityLabel={t("analytics.day", {
        date: formattedDate,
        calls: t("analytics.calls", { count: day.calls }),
        saved: t("analytics.tokensSaved", { count: day.savedTokens }),
      })}
      style={styles.listRow}
    >
      <Text style={styles.timelineDate}>{formattedDate}</Text>
      <View style={styles.timelineTrack}>
        <View style={[styles.timelineFill, { width }]} />
      </View>
      <Text style={styles.timelineValue}>{formatCompact(day.savedTokens)}</Text>
    </View>
  );
}

interface DividedProps {
  index: number;
  styles: DashboardStyles;
  children: ReactNode;
}

/** A card row; rows after the first carry the divider. */
function Divided({ index, styles, children }: DividedProps) {
  return (
    <View style={styles.stack}>
      {index > 0 ? <View style={styles.divider} /> : null}
      {children}
    </View>
  );
}

function AgentBreakdown({ data, styles, theme }: DashboardPartProps) {
  const { t, locale } = useMessages();
  const { formatCompact, percentFormatter } = formatters(locale);
  return (
    <SettingsSection title={t("analytics.agents")}>
      <Card theme={theme}>
        {data.byAgent.length === 0 ? (
          <Text style={styles.subtitle}>{t("analytics.noAgents")}</Text>
        ) : null}
        {data.byAgent.map((agent, index) => (
          <Divided key={agent.agent} index={index} styles={styles}>
            <View
              accessible
              accessibilityLabel={t("analytics.agentLabel", {
                agent: agent.agent,
                projects: t("analytics.projectCount", { count: agent.projects }),
                sessions: t("analytics.sessionCount", { count: agent.sessions }),
                calls: t("analytics.toolCount", { count: agent.toolCalls }),
                saved: t("analytics.tokensSaved", { count: agent.savedTokens }),
                percent: percentFormatter.format(agent.savingsPercent),
              })}
              style={styles.listRow}
            >
              <View style={styles.grow}>
                <Text style={styles.rowTitle}>{agent.agent}</Text>
                <Text style={styles.label}>
                  {t("analytics.agentStats", {
                    projects: t("analytics.projectCount", { count: agent.projects }),
                    sessions: t("analytics.sessionCount", { count: agent.sessions }),
                    calls: t("analytics.calls", { count: agent.toolCalls }),
                  })}
                </Text>
              </View>
              <SavedValue
                value={t("analytics.saved", { value: formatCompact(agent.savedTokens) })}
                percent={agent.savingsPercent}
                styles={styles}
              />
            </View>
          </Divided>
        ))}
      </Card>
    </SettingsSection>
  );
}

interface SavedValueProps {
  value: string;
  percent: number;
  styles: DashboardStyles;
}

function SavedValue({ value, percent, styles }: SavedValueProps) {
  const { t, locale } = useMessages();
  const { percentFormatter } = formatters(locale);
  return (
    <View>
      <Text style={styles.rowValue}>{value}</Text>
      <Text style={styles.meta}>
        {t("analytics.reduction", { percent: percentFormatter.format(percent) })}
      </Text>
    </View>
  );
}

function ProjectBreakdown({ data, styles, theme }: DashboardPartProps) {
  const { t, locale } = useMessages();
  const { formatBytes } = formatters(locale);
  const truncated = data.totals.projects > data.byProject.length;
  return (
    <SettingsSection title={t("analytics.projects")}>
      <Card theme={theme}>
        {data.byProject.length === 0 ? (
          <Text style={styles.subtitle}>{t("analytics.noProjects")}</Text>
        ) : null}
        {data.byProject.map((project, index) => {
          const worktrees =
            project.worktrees > 1 ? t("analytics.worktrees", { count: project.worktrees }) : "";
          return (
            <Divided key={project.path} index={index} styles={styles}>
              <View
                accessible
                accessibilityLabel={t("analytics.projectLabel", {
                  path: project.path,
                  sessions: t("analytics.sessionCount", { count: project.sessions }),
                  calls: t("analytics.toolCount", { count: project.toolCalls }),
                  sources: t("analytics.indexedCount", { count: project.indexedSources }),
                  saved: t("analytics.tokensSaved", { count: project.savedTokens }),
                })}
                style={styles.listRow}
              >
                <View style={styles.grow}>
                  <Text style={styles.rowTitle}>{project.path}</Text>
                  <Text style={styles.label}>
                    {t("analytics.projectStats", {
                      sessions: t("analytics.sessionCount", { count: project.sessions }),
                      calls: t("analytics.calls", { count: project.toolCalls }),
                      sources: t("analytics.sourceCount", { count: project.indexedSources }),
                    })}
                    {worktrees && ` · ${worktrees}`}
                  </Text>
                </View>
                <SavedValue
                  value={t("analytics.saved", {
                    value: formatBytes(project.byteAccounting.savedBytes),
                  })}
                  percent={project.savingsPercent}
                  styles={styles}
                />
              </View>
            </Divided>
          );
        })}
        {truncated ? (
          <Text style={styles.label}>
            {t("analytics.top", { shown: data.byProject.length, total: data.totals.projects })}
          </Text>
        ) : null}
      </Card>
    </SettingsSection>
  );
}

interface HostPartProps extends DashboardPartProps {
  host: PluginSurfaceProps["host"];
}

function RecentSessions({ data, host, styles, theme }: HostPartProps) {
  const { t } = useMessages();
  return (
    <SettingsSection title={t("analytics.recentSessions")}>
      <Card theme={theme}>
        {data.recentSessions.map((session, index) => (
          <Divided
            key={`${session.agent}:${session.projectPath}:${session.sessionId}`}
            index={index}
            styles={styles}
          >
            <RecentSessionRow host={host} session={session} styles={styles} theme={theme} />
          </Divided>
        ))}
      </Card>
    </SettingsSection>
  );
}

function CategoryBreakdown({ data, styles, theme }: DashboardPartProps) {
  const { t, locale } = useMessages();
  const { formatCompact } = formatters(locale);
  return (
    <SettingsSection title={t("analytics.categories")}>
      <Card theme={theme}>
        {data.byCategory.length === 0 ? (
          <Text style={styles.subtitle}>{t("analytics.noCategories")}</Text>
        ) : null}
        {data.byCategory.map((category, index) => (
          <Divided key={category.category} index={index} styles={styles}>
            <View
              accessible
              accessibilityLabel={t("analytics.category", {
                category: category.category,
                events: t("analytics.eventCount", { count: category.count }),
                saved: t("analytics.tokensSaved", { count: category.savedTokens }),
              })}
              style={styles.listRow}
            >
              <Text style={[styles.rowTitle, styles.grow]}>{category.category}</Text>
              <Text style={styles.label}>{t("analytics.calls", { count: category.count })}</Text>
              <Text style={styles.rowValue}>
                {t("analytics.saved", { value: formatCompact(category.savedTokens) })}
              </Text>
            </View>
          </Divided>
        ))}
      </Card>
    </SettingsSection>
  );
}

function KnowledgeSources({ data, host, styles, theme }: HostPartProps) {
  const { t } = useMessages();
  const [sourceLimit, setSourceLimit] = useState(DEFAULT_SOURCE_LIMIT);
  const visibleSources = data.sources.slice(0, sourceLimit);
  return (
    <SettingsSection title={t("analytics.sources")}>
      <Card theme={theme}>
        {data.sources.length === 0 ? (
          <Text style={styles.subtitle}>{t("analytics.noSources")}</Text>
        ) : null}
        {visibleSources.map((source, index) => (
          <Divided
            key={`${source.agent}:${source.projectPath}:${source.source}:${source.indexedAt ?? ""}`}
            index={index}
            styles={styles}
          >
            <SourceRow host={host} source={source} styles={styles} theme={theme} />
          </Divided>
        ))}
        <ShowMoreToggle
          theme={theme}
          total={data.sources.length}
          limit={visibleSources.length}
          initialLimit={DEFAULT_SOURCE_LIMIT}
          step={100}
          onLimitChange={setSourceLimit}
          moreLabel={(next) => t("analytics.next", { count: next })}
          moreAccessibilityLabel={(remaining) => t("analytics.remaining", { remaining })}
          lessLabel={t("analytics.first", { count: DEFAULT_SOURCE_LIMIT })}
          lessAccessibilityLabel={t("analytics.collapse")}
        />
      </Card>
    </SettingsSection>
  );
}

interface SourceRowProps extends Pick<PluginSurfaceProps, "theme" | "host"> {
  source: IndexedSourceAnalytics;
  styles: DashboardStyles;
}

function SourceRow({ host, source, styles, theme }: SourceRowProps) {
  const { t, locale } = useMessages();
  const { formatBytes, formatDate } = formatters(locale);
  const indexedAt = source.indexedAt ? ` · ${formatDate(source.indexedAt, true)}` : "";
  return (
    <View style={styles.stack}>
      <View
        accessible
        accessibilityLabel={t("analytics.sourceLabel", {
          source: source.source,
          agent: source.agent,
          path: source.projectPath,
          chunks: t("analytics.chunks", { count: source.chunks }),
          kind: t(`analytics.kind.${source.kind}`),
        })}
        style={styles.listRow}
      >
        <View style={styles.grow}>
          <Text numberOfLines={2} style={styles.rowTitle}>
            {source.source}
          </Text>
          <Text style={styles.label}>
            {source.agent} · {formatBytes(source.indexedBytes)}
            {indexedAt}
          </Text>
          <Text style={styles.label}>{source.projectPath}</Text>
        </View>
        <View>
          <Text style={[styles.label, styles.caption]}>{t(`analytics.kind.${source.kind}`)}</Text>
          <Text style={styles.meta}>{t("analytics.chunks", { count: source.chunks })}</Text>
        </View>
      </View>
      {source.provider ? (
        <ForgetSourceButton
          theme={theme}
          host={host}
          provider={source.provider}
          projectPath={source.projectPath}
          source={source.source}
        />
      ) : null}
    </View>
  );
}

interface RecentSessionRowProps extends Pick<PluginSurfaceProps, "theme" | "host"> {
  session: SessionAnalytics;
  styles: DashboardStyles;
}

function RecentSessionRow({ theme, host, session, styles }: RecentSessionRowProps) {
  const { t, locale } = useMessages();
  const { formatDate, formatInteger } = formatters(locale);
  const lastActivity = session.lastActivityAt
    ? formatDate(session.lastActivityAt, true)
    : t("analytics.noActivity");
  return (
    <View style={styles.stack}>
      <View
        accessible
        accessibilityLabel={t("analytics.sessionLabel", {
          id: session.sessionId,
          agent: session.agent,
          path: session.projectPath,
          events: t("analytics.eventCount", { count: session.events }),
          last: lastActivity,
        })}
        style={styles.listRow}
      >
        <View style={styles.grow}>
          <Text numberOfLines={2} style={styles.rowTitle}>
            {session.projectPath}
          </Text>
          <Text style={styles.label}>
            {session.agent} · {lastActivity}
          </Text>
          <Text selectable style={styles.label}>
            {t("analytics.session", { id: session.sessionId })}
          </Text>
        </View>
        <View>
          <Text style={styles.rowValue}>{formatInteger(session.events)}</Text>
          <Text style={styles.meta}>{t("analytics.eventUnit")}</Text>
        </View>
      </View>
      {session.provider ? (
        <>
          <ResumeState
            target={{
              provider: session.provider,
              projectPath: session.projectPath,
              sessionId: session.sessionId,
            }}
            styles={styles}
            theme={theme}
          />
          <ForgetSessionButton
            host={host}
            projectPath={session.projectPath}
            provider={session.provider}
            sessionId={session.sessionId}
            theme={theme}
          />
        </>
      ) : null}
    </View>
  );
}

interface ResumeStateProps {
  target: ResumeSessionInput;
  styles: DashboardStyles;
  theme: PluginTheme;
}

/** The `ctx_resume` block an agent would get for this session, loaded on demand. */
function ResumeState({ target, styles, theme }: ResumeStateProps) {
  const { t } = useMessages();
  const resumeSession = useRpc(resumeContextModeSession);
  const [expanded, setExpanded] = useState(false);
  const resume = useMutation({ mutationFn: (input: ResumeSessionInput) => resumeSession(input) });

  function toggle() {
    if (!expanded) resume.mutate(target);
    setExpanded(!expanded);
  }

  return (
    <>
      <ActionButton
        theme={theme}
        variant="outline"
        expanded={expanded}
        accessibilityLabel={t(expanded ? "analytics.hideState" : "analytics.showState", {
          id: target.sessionId,
        })}
        label={expanded ? t("analytics.hide") : t("analytics.resume")}
        onPress={toggle}
      />
      {expanded && resume.isPending ? (
        <Pending theme={theme} label={t("analytics.pending")} />
      ) : null}
      {expanded ? <ErrorText theme={theme} error={resume.error} /> : null}
      {expanded && resume.data ? (
        <Text selectable style={styles.raw}>
          {presentKnowledgeOutput(resume.data.output) || t("analytics.noState")}
        </Text>
      ) : null}
    </>
  );
}

interface MetricProps {
  label: string;
  value: string;
  styles: DashboardStyles;
}

function Metric({ label, value, styles }: MetricProps) {
  return (
    <View accessible accessibilityLabel={`${label}: ${value}`} style={styles.metric}>
      <Text style={styles.metricValue}>{value}</Text>
      <Text style={styles.label}>{label}</Text>
    </View>
  );
}
