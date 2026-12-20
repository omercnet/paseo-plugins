import type { PluginTheme } from "@getpaseo/plugin";
import { type PluginSurfaceProps, useRpc } from "@getpaseo/plugin/client";
import { ScrollView, SettingsSection, TextInput } from "@getpaseo/plugin/client/ui";
import { useIsMutating, useMutation, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { Text, View } from "react-native";
import {
  type FetchAndIndexInput,
  fetchAndIndexContextMode,
  type IndexPathInput,
  indexContextModePath,
  type KnowledgeDestination,
  type KnowledgeToolResult,
  type PurgeKnowledgeInput,
  purgeContextModeKnowledge,
  type SearchKnowledgeInput,
  type SearchKnowledgeResult,
  type SearchPage,
  sameDestination,
  searchContextModeKnowledge,
} from "../shared/knowledge";
import { CONTEXT_MODE_PROVIDERS, IN_PROCESS_PROVIDERS } from "../shared/providers";
import { ActionButton, Card, type ChoiceOption, Choices, ErrorText, Pending } from "./controls";
import { type Translate, useMessages } from "./messages";
import type { KnowledgeScope } from "./screen-scope";

/** Used until the integration audit reports the configured providers. */
export const BUILTIN_KNOWLEDGE_PROVIDERS: readonly string[] = CONTEXT_MODE_PROVIDERS.map(
  ({ provider }) => provider,
);

/** Built-in providers by name; configured providers (for example `claude-work`) by their id. */
export function providerLabel(id: string): string {
  const entry = [...CONTEXT_MODE_PROVIDERS, ...IN_PROCESS_PROVIDERS].find(
    ({ provider }) => provider === id,
  );
  return entry ? entry.label : id;
}

type SearchScope = SearchKnowledgeInput["scope"];
type SearchSort = SearchKnowledgeInput["sort"];
type PurgeScope = PurgeKnowledgeInput["scope"];

/** What `ctx_purge` removes per scope: a session purge also deletes the sources that session indexed. */
function consequence(scope: PurgeScope, t: Translate) {
  switch (scope) {
    case "session":
      return t("knowledge.removeSession");
    case "source":
      return t("knowledge.removeSource");
    case "project":
      return t("knowledge.removeProject");
  }
}

type PurgeTarget =
  | { scope: "project" }
  | { scope: "session"; sessionId: string }
  | { scope: "source"; source: string };
type ForgetTarget = Exclude<PurgeTarget, { scope: "project" }>;

interface MoreResultsInput {
  request: SearchKnowledgeInput;
  page: SearchPage;
}

function knowledgeMutationKey(hostId: string) {
  return ["context-mode", hostId, "knowledge"] as const;
}

function useRefreshAnalytics(hostId: string): () => Promise<void> {
  const queryClient = useQueryClient();
  return () =>
    queryClient.invalidateQueries({ queryKey: ["context-mode", hostId, "analytics-dashboard"] });
}

function describePurgeTarget(target: PurgeTarget, t: Translate): string {
  if (target.scope === "session") return t("knowledge.targetSession", { id: target.sessionId });
  if (target.scope === "source") return t("knowledge.targetSource", { name: target.source });
  return t("knowledge.all");
}

/** Drops agent-only footers (the More results button pages instead) and tool-name prefixes. */
export function presentKnowledgeOutput(output: string): string {
  return output
    .split(/\r?\n/)
    .filter((line) => !/^[Mm]ore: ctx_search\(/.test(line))
    .map((line) => line.replace(/^ctx_[a-z_]+: /, ""))
    .join("\n")
    .trim();
}

function createStyles(theme: PluginTheme) {
  return {
    muted: { color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 16 },
    fieldLabel: { color: theme.colors.foregroundMuted, fontSize: 12, fontWeight: "500" as const },
    cardTitle: { color: theme.colors.foreground, fontSize: 14, fontWeight: "500" as const },
    actions: { flexDirection: "row" as const, flexWrap: "wrap" as const, gap: 8 },
    result: {
      gap: 8,
      padding: 12,
      borderWidth: 1,
      borderColor: theme.colors.border,
      borderRadius: 8,
      backgroundColor: theme.colors.surface0,
    },
    metaRow: { flexDirection: "row" as const, alignItems: "flex-start" as const, gap: 8 },
    metaLabel: { width: 56, color: theme.colors.foregroundMuted, fontSize: 12 },
    metaValue: { flex: 1, color: theme.colors.foreground, fontSize: 12 },
    output: {
      color: theme.colors.foreground,
      fontFamily: "monospace",
      fontSize: 12,
      lineHeight: 16,
    },
  };
}

interface FieldProps {
  theme: PluginTheme;
  label: string;
  value: string;
  onChangeText(value: string): void;
  placeholder: string;
  accessibilityLabel: string;
  maxLength: number;
  disabled?: boolean;
}

function Field({
  theme,
  label,
  value,
  onChangeText,
  placeholder,
  accessibilityLabel,
  maxLength,
  disabled = false,
}: FieldProps) {
  const styles = createStyles(theme);
  return (
    <View style={{ gap: 4 }}>
      <Text style={styles.fieldLabel}>{label}</Text>
      <TextInput
        accessibilityLabel={accessibilityLabel}
        autoCapitalize="none"
        autoCorrect={false}
        editable={!disabled}
        maxLength={maxLength}
        onChangeText={onChangeText}
        placeholder={placeholder}
        placeholderTextColor={theme.colors.foregroundMuted}
        style={{
          minHeight: 32,
          width: "100%",
          borderWidth: 1,
          borderColor: theme.colors.border,
          borderRadius: 8,
          paddingHorizontal: 12,
          paddingVertical: 8,
          color: theme.colors.foreground,
          backgroundColor: theme.colors.surface0,
          fontSize: 14,
        }}
        value={value}
      />
    </View>
  );
}

interface WorkflowCardProps {
  theme: PluginTheme;
  title: string;
  description: string;
  children: ReactNode;
}

function WorkflowCard({ theme, title, description, children }: WorkflowCardProps) {
  const styles = createStyles(theme);
  return (
    <Card theme={theme}>
      <View style={{ gap: 4 }}>
        <Text accessibilityRole="header" style={styles.cardTitle}>
          {title}
        </Text>
        <Text style={styles.muted}>{description}</Text>
      </View>
      {children}
    </Card>
  );
}

interface LabeledChoicesProps<Value extends string> {
  theme: PluginTheme;
  label: string;
  options: readonly ChoiceOption<Value>[];
  value: Value | null;
  onChange(value: Value): void;
  accessibilityLabel(option: ChoiceOption<Value>): string;
  disabled?: boolean;
}

function LabeledChoices<Value extends string>({ label, ...choices }: LabeledChoicesProps<Value>) {
  return (
    <View style={{ gap: 4 }}>
      <Text style={createStyles(choices.theme).fieldLabel}>{label}</Text>
      <Choices {...choices} />
    </View>
  );
}

interface OutputFrameProps {
  theme: PluginTheme;
  output: string;
  emptyLabel: string;
}

function OutputFrame({ theme, output, emptyLabel }: OutputFrameProps) {
  return (
    <ScrollView nestedScrollEnabled style={{ maxHeight: 220 }}>
      <Text selectable style={createStyles(theme).output}>
        {presentKnowledgeOutput(output) || emptyLabel}
      </Text>
    </ScrollView>
  );
}

interface ResultPanelProps {
  theme: PluginTheme;
  result: KnowledgeToolResult | undefined;
  pending: boolean;
  error: unknown;
  emptyLabel: string;
  source?: string;
}

function ResultPanel({ theme, result, pending, error, emptyLabel, source }: ResultPanelProps) {
  const { t } = useMessages();
  const styles = createStyles(theme);
  if (pending) return <Pending theme={theme} label={t("knowledge.working")} />;
  if (error) return <ErrorText theme={theme} error={error} />;
  if (!result) return null;
  return (
    <View accessibilityLiveRegion="polite" style={styles.result}>
      <View style={styles.metaRow}>
        <Text style={styles.metaLabel}>{t("knowledge.agent")}</Text>
        <Text selectable style={styles.metaValue}>
          {providerLabel(result.provider)}
        </Text>
      </View>
      {source ? (
        <View style={styles.metaRow}>
          <Text style={styles.metaLabel}>{t("knowledge.source")}</Text>
          <Text selectable style={styles.metaValue}>
            {source}
          </Text>
        </View>
      ) : null}
      <OutputFrame theme={theme} output={result.output} emptyLabel={emptyLabel} />
    </View>
  );
}

interface ConfirmPanelProps {
  theme: PluginTheme;
  message: string;
  confirmLabel: string;
  pendingLabel: string;
  pending: boolean;
  confirmAccessibilityLabel?: string;
  onConfirm(): void;
  onCancel(): void;
}

/** The review step before a permanent delete: the only place a destructive button appears. */
function ConfirmPanel({
  theme,
  message,
  confirmLabel,
  pendingLabel,
  pending,
  confirmAccessibilityLabel,
  onConfirm,
  onCancel,
}: ConfirmPanelProps) {
  const { t } = useMessages();
  const styles = createStyles(theme);
  return (
    <View
      accessibilityRole="alert"
      style={{
        gap: 8,
        padding: 12,
        borderWidth: 1,
        borderColor: theme.colors.statusDanger,
        borderRadius: 8,
        backgroundColor: theme.colors.surface0,
      }}
    >
      <Text style={styles.muted}>{message}</Text>
      <View style={styles.actions}>
        <ActionButton
          theme={theme}
          variant="destructive"
          accessibilityLabel={confirmAccessibilityLabel}
          disabled={pending}
          label={pending ? pendingLabel : confirmLabel}
          onPress={onConfirm}
        />
        <ActionButton
          theme={theme}
          disabled={pending}
          label={t("knowledge.cancel")}
          onPress={onCancel}
        />
      </View>
    </View>
  );
}

export interface KnowledgeSectionProps extends Pick<PluginSurfaceProps, "theme" | "host"> {
  initialScope?: KnowledgeScope;
  /** Paseo provider ids Context Mode supports: the built-ins plus configured providers extending one. */
  providers: readonly string[];
}

function initialProvider(scope: KnowledgeScope | undefined, providers: readonly string[]) {
  if (!scope) return providers.includes("claude") ? "claude" : null;
  if (scope.provider !== null && providers.includes(scope.provider)) return scope.provider;
  return null;
}

function scopeNote(scope: KnowledgeScope | undefined, providers: readonly string[], t: Translate) {
  if (scope?.note) return t(`knowledge.${scope.note}`);
  if (!scope?.provider || providers.includes(scope.provider)) return null;
  return t("knowledge.unsupported", { provider: scope.provider });
}

export function KnowledgeSection({ theme, host, initialScope, providers }: KnowledgeSectionProps) {
  const { t } = useMessages();
  const styles = createStyles(theme);
  const note = scopeNote(initialScope, providers, t);
  const [provider, setProvider] = useState<string | null>(() =>
    initialProvider(initialScope, providers),
  );
  const [projectPath, setProjectPath] = useState(initialScope?.projectPath ?? "");
  const [managementExpanded, setManagementExpanded] = useState(false);
  const busy = useIsMutating({ mutationKey: knowledgeMutationKey(host.id) }) > 0;
  const trimmedPath = projectPath.trim();
  const destination: KnowledgeDestination | null =
    provider !== null && trimmedPath ? { provider, projectPath: trimmedPath } : null;
  const destinationNote = destination
    ? t("knowledge.destination", {
        path: destination.projectPath,
        agent: providerLabel(destination.provider),
      })
    : t("knowledge.select");
  const providerOptions = providers.map((id) => ({ value: id, label: providerLabel(id) }));
  // Results belong to the agent they were recorded as, so a new agent starts the workflows fresh.
  const workflowKey = provider ?? "none";

  return (
    <SettingsSection title={t("knowledge.title")} info={t("knowledge.info")}>
      <View style={{ gap: 16 }}>
        <Card theme={theme}>
          {note ? <Text style={styles.muted}>{note}</Text> : null}
          <LabeledChoices
            theme={theme}
            label={t("knowledge.agent")}
            disabled={busy}
            accessibilityLabel={(option) => t("knowledge.agentLabel", { name: option.label })}
            onChange={setProvider}
            options={providerOptions}
            value={provider}
          />
          <Field
            theme={theme}
            accessibilityLabel={t("knowledge.projectPath")}
            label={t("knowledge.path")}
            disabled={busy}
            maxLength={4_096}
            onChangeText={setProjectPath}
            placeholder="/absolute/path/to/project"
            value={projectPath}
          />
          <Text accessibilityLiveRegion="polite" style={styles.muted}>
            {destinationNote}
          </Text>
        </Card>

        <SearchCard
          key={`search:${workflowKey}`}
          theme={theme}
          hostId={host.id}
          destination={destination}
        />

        <ActionButton
          theme={theme}
          variant="outline"
          disabled={busy}
          expanded={managementExpanded}
          label={managementExpanded ? t("knowledge.hide") : t("knowledge.manage")}
          onPress={() => setManagementExpanded((expanded) => !expanded)}
        />

        {managementExpanded ? (
          <SourceManagement
            key={`sources:${workflowKey}`}
            theme={theme}
            hostId={host.id}
            destination={destination}
          />
        ) : null}
      </View>
    </SettingsSection>
  );
}

interface WorkflowProps {
  theme: PluginTheme;
  hostId: string;
  destination: KnowledgeDestination | null;
}

/** Result panel state for a mutation, shown only while its destination is still selected. */
function forDestination(
  mutation: {
    variables?: KnowledgeDestination;
    data?: KnowledgeToolResult;
    error: unknown;
    isPending: boolean;
  },
  destination: KnowledgeDestination | null,
) {
  return sameDestination(mutation.variables, destination)
    ? { result: mutation.data, error: mutation.error, pending: mutation.isPending }
    : { result: undefined, error: null, pending: false };
}

function SearchCard({ theme, hostId, destination }: WorkflowProps) {
  const { t } = useMessages();
  const searchScopes: readonly ChoiceOption<SearchScope>[] = [
    { value: "worktree", label: t("knowledge.worktree") },
    { value: "project", label: t("knowledge.project") },
  ];

  /** Timeline is upstream's oldest-first order. */
  const searchSorts: readonly ChoiceOption<SearchSort>[] = [
    { value: "relevance", label: t("knowledge.relevance") },
    { value: "timeline", label: t("knowledge.timeline") },
  ];
  const styles = createStyles(theme);
  const searchKnowledge = useRpc(searchContextModeKnowledge);
  const [query, setQuery] = useState("");
  const [source, setSource] = useState("");
  const [scope, setScope] = useState<SearchScope>("worktree");
  const [sort, setSort] = useState<SearchSort>("relevance");
  const [extraPages, setExtraPages] = useState<SearchKnowledgeResult[]>([]);
  const search = useMutation({
    mutationKey: knowledgeMutationKey(hostId),
    mutationFn: (request: SearchKnowledgeInput) => searchKnowledge(request),
    onMutate: () => setExtraPages([]),
  });
  const moreResults = useMutation({
    mutationKey: knowledgeMutationKey(hostId),
    mutationFn: ({ request, page }: MoreResultsInput) => searchKnowledge({ ...request, page }),
    onSuccess: (result) => setExtraPages((pages) => [...pages, result]),
  });
  const request = search.variables;
  // Results stay with the project they came from; editing the path hides them but keeps the form.
  const current = sameDestination(request, destination);
  const lastPage = extraPages.at(-1) ?? search.data;
  const nextPage = lastPage?.next ?? null;
  const trimmedQuery = query.trim();
  const canSearch = destination !== null && trimmedQuery.length > 0;

  function startSearch() {
    if (!destination) return;
    const trimmedSource = source.trim();
    moreResults.reset();
    search.mutate({
      ...destination,
      queries: [trimmedQuery],
      scope,
      sort,
      ...(trimmedSource ? { source: trimmedSource } : {}),
    });
  }

  function loadMore() {
    if (request && nextPage) moreResults.mutate({ request, page: nextPage });
  }

  return (
    <WorkflowCard
      theme={theme}
      title={t("knowledge.search")}
      description={t("knowledge.searchInfo")}
    >
      <Field
        theme={theme}
        accessibilityLabel={t("knowledge.searchQuery")}
        label={t("knowledge.query")}
        maxLength={1_024}
        onChangeText={setQuery}
        placeholder={t("knowledge.queryHint")}
        value={query}
      />
      <Field
        theme={theme}
        accessibilityLabel={t("knowledge.searchFilter")}
        label={t("knowledge.filter")}
        maxLength={512}
        onChangeText={setSource}
        placeholder={t("knowledge.filterHint")}
        value={source}
      />
      <LabeledChoices<SearchScope>
        theme={theme}
        label={t("knowledge.scope")}
        accessibilityLabel={(option) =>
          t("knowledge.searchScope", { scope: option.label.toLowerCase() })
        }
        onChange={setScope}
        options={searchScopes}
        value={scope}
      />
      <LabeledChoices<SearchSort>
        theme={theme}
        label={t("knowledge.order")}
        accessibilityLabel={(option) => t("knowledge.sort", { order: option.label.toLowerCase() })}
        onChange={setSort}
        options={searchSorts}
        value={sort}
      />
      <ActionButton
        theme={theme}
        variant="primary"
        disabled={!canSearch || search.isPending || moreResults.isPending}
        label={search.isPending ? t("knowledge.searching") : t("knowledge.submit")}
        onPress={startSearch}
      />
      <ResultPanel
        theme={theme}
        emptyLabel={t("knowledge.noMatch")}
        {...forDestination(search, destination)}
        source={request?.source}
      />
      {current
        ? extraPages.map((page, pageIndex) => (
            <View
              key={`${page.completedAt}:${pageIndex}`}
              accessibilityLiveRegion="polite"
              style={styles.result}
            >
              <Text style={styles.metaLabel}>Page {pageIndex + 2}</Text>
              <OutputFrame theme={theme} output={page.output} emptyLabel={t("knowledge.end")} />
            </View>
          ))
        : null}
      {current && nextPage && !search.isPending ? (
        <ActionButton
          theme={theme}
          accessibilityLabel={t("knowledge.moreResults")}
          disabled={moreResults.isPending}
          label={moreResults.isPending ? t("knowledge.loading") : t("knowledge.more")}
          onPress={loadMore}
        />
      ) : null}
      {current ? <ErrorText theme={theme} error={moreResults.error} /> : null}
    </WorkflowCard>
  );
}

function SourceManagement(props: WorkflowProps) {
  return (
    <>
      <IndexPathCard {...props} />
      <IndexUrlCard {...props} />
      <PurgeCard {...props} />
    </>
  );
}

function IndexPathCard({ theme, hostId, destination }: WorkflowProps) {
  const { t } = useMessages();
  const indexPath = useRpc(indexContextModePath);
  const refreshAnalytics = useRefreshAnalytics(hostId);
  const [path, setPath] = useState("");
  const index = useMutation({
    mutationKey: knowledgeMutationKey(hostId),
    mutationFn: (input: IndexPathInput) => indexPath(input),
    onSuccess: refreshAnalytics,
  });
  const target = path.trim();

  function submit() {
    if (destination) index.mutate({ ...destination, path: target });
  }

  return (
    <WorkflowCard
      theme={theme}
      title={t("knowledge.indexLocal")}
      description={t("knowledge.localInfo")}
    >
      <Field
        theme={theme}
        accessibilityLabel={t("knowledge.localPath")}
        label={t("knowledge.local")}
        maxLength={4_096}
        onChangeText={setPath}
        placeholder="/absolute/path/to/docs"
        value={path}
      />
      <ActionButton
        theme={theme}
        disabled={!destination || !target || index.isPending}
        label={index.isPending ? t("knowledge.indexing") : t("knowledge.indexPath")}
        onPress={submit}
      />
      <ResultPanel
        theme={theme}
        emptyLabel={t("knowledge.noReport")}
        {...forDestination(index, destination)}
        source={index.variables?.path}
      />
    </WorkflowCard>
  );
}

function IndexUrlCard({ theme, hostId, destination }: WorkflowProps) {
  const { t } = useMessages();
  const fetchAndIndex = useRpc(fetchAndIndexContextMode);
  const refreshAnalytics = useRefreshAnalytics(hostId);
  const [url, setUrl] = useState("");
  const fetch = useMutation({
    mutationKey: knowledgeMutationKey(hostId),
    mutationFn: (input: FetchAndIndexInput) => fetchAndIndex(input),
    onSuccess: refreshAnalytics,
  });
  const target = url.trim();

  function submit() {
    if (destination) fetch.mutate({ ...destination, url: target });
  }

  return (
    <WorkflowCard
      theme={theme}
      title={t("knowledge.indexUrlTitle")}
      description={t("knowledge.urlInfo")}
    >
      <Field
        theme={theme}
        accessibilityLabel={t("knowledge.fetchUrl")}
        label="URL"
        maxLength={4_096}
        onChangeText={setUrl}
        placeholder="https://docs.example.com/guide"
        value={url}
      />
      <ActionButton
        theme={theme}
        disabled={!destination || !target || fetch.isPending}
        label={fetch.isPending ? t("knowledge.indexing") : t("knowledge.indexUrl")}
        onPress={submit}
      />
      <ResultPanel
        theme={theme}
        emptyLabel={t("knowledge.noReport")}
        {...forDestination(fetch, destination)}
        source={fetch.variables?.url}
      />
    </WorkflowCard>
  );
}

function purgeTargetFor(
  scope: PurgeScope | null,
  sessionId: string,
  source: string,
): PurgeTarget | null {
  if (scope === "project") return { scope };
  if (scope === "session" && sessionId) return { scope, sessionId };
  if (scope === "source" && source) return { scope, source };
  return null;
}

function PurgeCard({ theme, hostId, destination }: WorkflowProps) {
  const { t } = useMessages();
  const purgeScopes: readonly ChoiceOption<PurgeScope>[] = [
    { value: "project", label: t("knowledge.project") },
    { value: "session", label: t("knowledge.session") },
    { value: "source", label: t("knowledge.source") },
  ];
  const purgeKnowledge = useRpc(purgeContextModeKnowledge);
  const refreshAnalytics = useRefreshAnalytics(hostId);
  const [scope, setScope] = useState<PurgeScope | null>(null);
  const [sessionId, setSessionId] = useState("");
  const [source, setSource] = useState("");
  // The armed review names one exact destination and target; editing either disarms it.
  const [armedFor, setArmedFor] = useState<string | null>(null);
  const purge = useMutation({
    mutationKey: knowledgeMutationKey(hostId),
    mutationFn: (input: PurgeKnowledgeInput) => purgeKnowledge(input),
    onSuccess: refreshAnalytics,
    onSettled: () => setArmedFor(null),
  });
  const target = purgeTargetFor(scope, sessionId.trim(), source.trim());
  const reviewKey = JSON.stringify([destination, target]);
  const armed = armedFor === reviewKey;

  function changeScope(next: PurgeScope) {
    setScope(next);
    purge.reset();
  }

  function confirm() {
    if (destination && target) purge.mutate({ ...destination, confirm: true, ...target });
  }

  return (
    <WorkflowCard theme={theme} title={t("knowledge.purge")} description={t("knowledge.purgeInfo")}>
      <LabeledChoices
        theme={theme}
        label={t("knowledge.scope")}
        accessibilityLabel={(option) =>
          t("knowledge.purgeScope", { scope: option.label.toLowerCase() })
        }
        onChange={changeScope}
        options={purgeScopes}
        value={scope}
      />
      {scope === "session" ? (
        <Field
          theme={theme}
          accessibilityLabel={t("knowledge.sessionIdLabel")}
          label={t("knowledge.sessionId")}
          maxLength={256}
          onChangeText={setSessionId}
          placeholder={t("knowledge.sessionHint")}
          value={sessionId}
        />
      ) : null}
      {scope === "source" ? (
        <Field
          theme={theme}
          accessibilityLabel={t("knowledge.sourceLabel")}
          label={t("knowledge.sourceName")}
          maxLength={512}
          onChangeText={setSource}
          placeholder={t("knowledge.sourceHint")}
          value={source}
        />
      ) : null}
      {armed && destination && target ? (
        <ConfirmPanel
          theme={theme}
          message={t("knowledge.reviewPurge", {
            target: describePurgeTarget(target, t),
            path: destination.projectPath,
            effect: consequence(target.scope, t),
          })}
          confirmLabel={t("knowledge.confirmPurge")}
          pendingLabel={t("knowledge.purging")}
          pending={purge.isPending}
          onConfirm={confirm}
          onCancel={() => setArmedFor(null)}
        />
      ) : (
        <ActionButton
          theme={theme}
          variant="outline"
          disabled={!destination || !target || purge.isPending}
          label={t("knowledge.review")}
          onPress={() => setArmedFor(reviewKey)}
        />
      )}
      <ResultPanel
        theme={theme}
        emptyLabel={t("knowledge.purged")}
        {...forDestination(purge, destination)}
      />
    </WorkflowCard>
  );
}

interface ForgetButtonProps extends Pick<PluginSurfaceProps, "theme" | "host"> {
  provider: string;
  projectPath: string;
}

interface ForgetProps extends ForgetButtonProps {
  target: ForgetTarget;
}

/** Per-row "Forget" with the same review-then-confirm step as purge. */
function ForgetButton({ theme, host, provider, projectPath, target }: ForgetProps) {
  const { t } = useMessages();
  const purgeKnowledge = useRpc(purgeContextModeKnowledge);
  const refreshAnalytics = useRefreshAnalytics(host.id);
  const [armed, setArmed] = useState(false);
  const forget = useMutation({
    mutationKey: knowledgeMutationKey(host.id),
    mutationFn: (input: PurgeKnowledgeInput) => purgeKnowledge(input),
    onSuccess: refreshAnalytics,
    onSettled: () => setArmed(false),
  });
  const targetLabel = describePurgeTarget(target, t);
  const mutedStyle = createStyles(theme).muted;

  if (forget.isSuccess) return <Text style={mutedStyle}>{t("knowledge.forgotten")}</Text>;
  return (
    <View style={{ gap: 4 }}>
      {armed ? (
        <ConfirmPanel
          theme={theme}
          message={t("knowledge.reviewForget", {
            target: targetLabel,
            path: projectPath,
            effect: consequence(target.scope, t),
          })}
          confirmAccessibilityLabel={t("knowledge.confirmTarget", { target: targetLabel })}
          confirmLabel={t("knowledge.confirmForget")}
          pendingLabel={t("knowledge.forgetting")}
          pending={forget.isPending}
          onConfirm={() => forget.mutate({ provider, projectPath, confirm: true, ...target })}
          onCancel={() => setArmed(false)}
        />
      ) : (
        <ActionButton
          theme={theme}
          variant="outline"
          accessibilityLabel={t("knowledge.forgetTarget", { target: targetLabel })}
          label={t("knowledge.forget")}
          onPress={() => setArmed(true)}
        />
      )}
      <ErrorText theme={theme} error={forget.error} />
    </View>
  );
}

interface ForgetSourceButtonProps extends ForgetButtonProps {
  source: string;
}

/** Forgets one indexed source from the project store. */
export function ForgetSourceButton({ source, ...props }: ForgetSourceButtonProps) {
  return <ForgetButton {...props} target={{ scope: "source", source }} />;
}

interface ForgetSessionButtonProps extends ForgetButtonProps {
  sessionId: string;
}

/** Forgets one recorded session's events from the project store. */
export function ForgetSessionButton({ sessionId, ...props }: ForgetSessionButtonProps) {
  return <ForgetButton {...props} target={{ scope: "session", sessionId }} />;
}
