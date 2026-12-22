import {
  type PluginSurfaceProps,
  type SettingsState,
  useRpc,
  useSettings,
} from "@getpaseo/plugin/client";
import {
  Loading,
  SettingsAction,
  SettingsCard,
  SettingsInput,
  SettingsSection,
  SettingsSelect,
  SettingsSwitch,
  useToast,
} from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { Text, View } from "react-native";
import {
  describeFallbackStatus,
  labelPrefixesProblem,
  parseFallbackRuleInput,
  watchFallbackBoundary,
} from "../shared/routed-labels";
import {
  type AutoLaunchMode,
  type CheckoutBackend,
  type CwdMode,
  DEFAULT_PR_RADAR_SETTINGS,
  type PrRadarSettings,
  PrRadarSettingsSchema,
  prRadarSettings,
} from "../shared/settings";
import { listLocalDirs } from "../shared/viewer-scope";
import {
  type ComboOption,
  ComboSelect,
  dedupeOptions,
  EFFORT_OPTIONS,
  useAgentLaunchOptions,
} from "./agent-launch-options";
import {
  createSettingsSaveQueue,
  editFieldDraft,
  fallbackRuleAdder,
  finishFieldSave,
  initFieldState,
  removeFallbackRule,
  resyncFieldToServer,
  type SettingsPatch,
  type SettingsSaveOptions,
  syncFieldFromServer,
  type UncontrolledFieldState,
} from "./settings-save";

type ReadySettings = Extract<SettingsState<typeof prRadarSettings.schema>, { status: "ready" }>;

const CWD_MODE_OPTIONS: readonly { label: string; value: CwdMode }[] = [
  { label: "Worktree (CWD-WORKTREE)", value: "CWD-WORKTREE" },
  { label: "Base checkout (CWD-BASE)", value: "CWD-BASE" },
];

const CHECKOUT_BACKEND_OPTIONS: readonly { label: string; value: CheckoutBackend }[] = [
  { label: "Legacy (PR Radar worktrees)", value: "legacy" },
  { label: "Paseo (opt-in)", value: "paseo" },
];

const AUTO_LAUNCH_OPTIONS: readonly { label: string; value: AutoLaunchMode }[] = [
  { label: "Always prompt before starting", value: "prompt" },
  { label: "Auto-launch when local checkout exists", value: "existing_only" },
  { label: "Auto-launch (clone & create worktree if needed)", value: "existing_or_clone" },
];

const GITHUB_HOST_OPTIONS: readonly ComboOption[] = [
  { label: "github.com (gh default)", value: "" },
];

const KNOWN_ROUTING_SCRIPTS: readonly ComboOption[] = [
  {
    label: "None (use static defaults above)",
    value: "",
  },
  {
    label: "User config example: ~/.config/pr-radar/route.py",
    value: "~/.config/pr-radar/route.py",
  },
];

function ReadyPrRadarSettings({
  settings,
  theme,
}: {
  settings: ReadySettings;
  theme: PluginSurfaceProps["theme"];
}) {
  const fetchDirs = useRpc(listLocalDirs);
  const toast = useToast();
  const [dirQueryText, setDirQueryText] = useState(settings.values.sourceCodeDir);
  const [error, setError] = useState<string | null>(null);
  // Tracks the uncontrolled prefix input's mounted/synced base value, local draft and conflict
  // state. Kept in a ref alongside React state so rapid keystrokes always read the latest base.
  const [prefixField, setPrefixField] = useState<UncontrolledFieldState>(() =>
    initFieldState(settings.values.routingLabelPrefixes),
  );
  const prefixFieldRef = useRef(prefixField);
  const prefixInFlightRef = useRef(0);
  const updatePrefixField = (
    updater: (state: UncontrolledFieldState) => UncontrolledFieldState,
  ) => {
    const next = updater(prefixFieldRef.current);
    prefixFieldRef.current = next;
    setPrefixField(next);
  };
  useEffect(() => {
    updatePrefixField((state) =>
      syncFieldFromServer(
        state,
        settings.values.routingLabelPrefixes,
        prefixInFlightRef.current > 0,
      ),
    );
  }, [settings.values.routingLabelPrefixes]);
  const [ruleText, setRuleText] = useState("");
  const [ruleError, setRuleError] = useState<string | null>(null);
  const [ruleInputKey, setRuleInputKey] = useState(0);
  // The status line of each rule reads this clock, so a rule that ends (or comes within the seven
  // day cap) while the screen is open changes its text without a reload.
  const [ruleClock, setRuleClock] = useState(() => Date.now());
  useEffect(
    () =>
      watchFallbackBoundary(settings.values.routingLabelFallbacks, ruleClock, () =>
        setRuleClock(Date.now()),
      ),
    [settings.values.routingLabelFallbacks, ruleClock],
  );

  const { profileOptions, providerOptions, modelOptions, modeOptions, contextModeOptions } =
    useAgentLaunchOptions();

  const dirsQuery = useQuery({
    queryKey: ["pr-radar-settings-dirs", settings.values.sourceCodeDir, dirQueryText],
    queryFn: () =>
      fetchDirs({
        query: dirQueryText,
        repository: "",
      }),
    staleTime: 10_000,
  });

  const sourceDirOptions = useMemo<ComboOption[]>(() => {
    const suggestions = dirsQuery.data?.entries ?? [];
    return dedupeOptions([
      { label: "~/src", value: "~/src", detail: "Default" },
      { label: "~/code", value: "~/code" },
      { label: "~/projects", value: "~/projects" },
      ...suggestions.map((dir) => ({
        label: dir.label,
        value: dir.path,
        detail: dir.kind !== "dir" ? dir.kind : undefined,
      })),
    ]);
  }, [dirsQuery.data]);

  const routingScriptOptions = useMemo<ComboOption[]>(
    () => dedupeOptions([...KNOWN_ROUTING_SCRIPTS]),
    [],
  );

  const latestSettingsRef = useRef({
    values: settings.values,
    revision: settings.revision,
  });
  latestSettingsRef.current = {
    values: settings.values,
    revision: settings.revision,
  };
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const [saveQueue] = useState(() =>
    createSettingsSaveQueue<PrRadarSettings>({
      latest: () => latestSettingsRef.current,
      remember: (values) => {
        latestSettingsRef.current = { values, revision: latestSettingsRef.current.revision };
      },
      parse: (values) => {
        const parsed = PrRadarSettingsSchema.safeParse(values);
        return parsed.success
          ? { success: true, data: parsed.data }
          : {
              success: false,
              message: parsed.error.issues[0]?.message ?? "Invalid setting value.",
            };
      },
      write: (values, revision) => settingsRef.current.save(values, revision),
      report: (message) => {
        if (message !== null || !prefixFieldRef.current.conflicted) {
          setError(message);
        }
      },
      onConflict: (keys) => {
        if (keys.includes("routingLabelPrefixes")) {
          updatePrefixField((state) => ({
            ...state,
            server: latestSettingsRef.current.values.routingLabelPrefixes,
            conflicted: true,
          }));
        }
      },
    }),
  );

  // A plain patch replaces fields; a function patch is applied to the newest saved document, so
  // list edits (fallback rules) never build on a list that an in-flight save already changed.
  function savePatch(
    patch: SettingsPatch<PrRadarSettings>,
    options?: SettingsSaveOptions<PrRadarSettings>,
  ): Promise<boolean> {
    return saveQueue(patch, options);
  }

  async function savePrefixValue(next: string, base: string) {
    prefixInFlightRef.current += 1;
    try {
      const saved = await savePatch(
        { routingLabelPrefixes: next },
        { base: { routingLabelPrefixes: base } },
      );
      const serverNow = latestSettingsRef.current.values.routingLabelPrefixes;
      const conflicted = !saved && serverNow !== base;
      updatePrefixField((state) =>
        finishFieldSave({ ...state, server: serverNow }, next, saved, conflicted),
      );
      if (saved) setError(null);
    } finally {
      prefixInFlightRef.current -= 1;
    }
  }

  function handlePrefixChange(next: string) {
    const base = prefixFieldRef.current.base;
    updatePrefixField((state) => editFieldDraft(state, next));
    void savePrefixValue(next, base);
  }

  function handlePrefixResync() {
    updatePrefixField((state) =>
      resyncFieldToServer({
        ...state,
        server: latestSettingsRef.current.values.routingLabelPrefixes,
      }),
    );
    setError(null);
  }

  function handlePrefixReapply() {
    // Compare against the server value shown in the conflict notice, not latestSettingsRef, so an
    // unseen third-client edit arriving before the press still conflicts instead of being overwritten.
    const shownServer = prefixFieldRef.current.server;
    const draft = prefixFieldRef.current.draft;
    void savePrefixValue(draft, shownServer);
  }

  async function handleAddRule() {
    const parsedRule = parseFallbackRuleInput(ruleText, Date.now());
    if ("error" in parsedRule) {
      setRuleError(parsedRule.error);
      return;
    }
    setRuleError(null);
    // Whether the rule is already listed is decided inside the save queue, on the list that holds
    // every edit queued before this one, not on the rendered settings (which lag a pending save).
    const adder = fallbackRuleAdder(parsedRule.rule);
    const saved = await savePatch(adder.patch);
    if (!saved) return;
    if (adder.wasDuplicate()) {
      setRuleError(
        "A rule for this repository and end time already exists. Remove it first to change its note.",
      );
      return;
    }
    setRuleText("");
    setRuleInputKey((key) => key + 1);
  }

  async function handleReset() {
    setDirQueryText(DEFAULT_PR_RADAR_SETTINGS.sourceCodeDir);
    const saved = await savePatch(
      { ...DEFAULT_PR_RADAR_SETTINGS },
      { base: { routingLabelPrefixes: prefixFieldRef.current.base } },
    );
    if (saved) {
      updatePrefixField((state) => ({
        ...initFieldState(DEFAULT_PR_RADAR_SETTINGS.routingLabelPrefixes),
        mountKey: state.mountKey + 1,
      }));
      setError(null);
      toast.show("PR Radar settings reset to defaults.", { variant: "success" });
    }
  }

  return (
    <View style={{ gap: 20 }}>
      {error ? (
        <Text style={{ color: theme.colors.statusDanger, fontSize: 13 }}>{error}</Text>
      ) : null}

      <SettingsSection
        title="Workspace and launch"
        info="Configure where PR Radar looks for or clones repositories and whether Start New Agent prompts or launches immediately."
      >
        <SettingsCard>
          <ComboSelect
            label="Source code directory"
            hint="Default base directory for repositories and auto-clones (default: ~/src)"
            value={settings.values.sourceCodeDir}
            placeholder="~/src"
            options={sourceDirOptions}
            allowEmpty={false}
            theme={theme}
            onQueryChange={setDirQueryText}
            onSelect={(next) => {
              if (next.trim()) void savePatch({ sourceCodeDir: next.trim() });
            }}
          />
          <SettingsSelect
            label="Default workspace mode"
            hint="Start new agents in a dedicated PR worktree or the base checkout"
            value={settings.values.defaultCwdMode}
            options={CWD_MODE_OPTIONS}
            onValueChange={(value) => void savePatch({ defaultCwdMode: value })}
          />
          <SettingsSelect
            label="Checkout backend"
            hint="Legacy (default) creates PR Radar's own worktrees. Paseo (opt-in) lets Paseo create CWD-WORKTREE workspaces; CWD-BASE is unchanged."
            value={settings.values.checkoutBackend}
            options={CHECKOUT_BACKEND_OPTIONS}
            onValueChange={(value) => void savePatch({ checkoutBackend: value })}
          />
          <SettingsSelect
            label="Auto-launch behavior"
            hint="Choose when Start New Agent opens immediately without showing the chooser"
            value={settings.values.autoLaunchMode}
            options={AUTO_LAUNCH_OPTIONS}
            onValueChange={(value) => void savePatch({ autoLaunchMode: value })}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection
        title="New agent defaults"
        info="Pre-configure any agent launch settings. Type to filter options continuously or pick from the pull-down list."
      >
        <SettingsCard>
          <ComboSelect
            label="Default profile"
            hint="Paseo agent profile name (default: Model Router)"
            value={settings.values.defaultProfile}
            placeholder="Model Router"
            options={profileOptions}
            theme={theme}
            onSelect={(next) => void savePatch({ defaultProfile: next })}
          />
          <ComboSelect
            label="TUI vendor / provider"
            hint="Optional provider override (e.g. claude, codex, pi)"
            value={settings.values.defaultProvider}
            placeholder="Use profile default"
            options={providerOptions}
            theme={theme}
            onSelect={(next) => void savePatch({ defaultProvider: next })}
          />
          <ComboSelect
            label="Model"
            hint="Optional model ID or version override (e.g. sonnet, gpt-6.1-sol)"
            value={settings.values.defaultModel}
            placeholder="Use provider default"
            options={modelOptions}
            theme={theme}
            onSelect={(next) => void savePatch({ defaultModel: next })}
          />
          <SettingsSelect
            label="Reasoning effort"
            hint="Thinking / reasoning effort level"
            value={settings.values.defaultEffort}
            options={EFFORT_OPTIONS}
            onValueChange={(value) => void savePatch({ defaultEffort: value })}
          />
          <ComboSelect
            label="Permission / mode"
            hint="Optional modeId (e.g. default, bypassPermissions, plan)"
            value={settings.values.defaultModeId}
            placeholder="Use profile default"
            options={modeOptions}
            theme={theme}
            onSelect={(next) => void savePatch({ defaultModeId: next })}
          />
          <ComboSelect
            label="Context mode"
            hint="Optional contextMode option passed to the provider"
            value={settings.values.defaultContextMode}
            placeholder="Use provider default"
            options={contextModeOptions}
            theme={theme}
            onSelect={(next) => void savePatch({ defaultContextMode: next })}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection
        title="GitHub and notifications"
        info="PR Radar reads GitHub through the gh CLI on the Paseo host."
      >
        <SettingsCard>
          <SettingsSwitch
            label="Notify when a PR needs you"
            hint="A review request with checks done, or a conflict, failing checks or requested changes on your PR. Tapping opens the PR's agent, or the PR in the radar."
            value={settings.values.notifyNeedsYou}
            onValueChange={(value) => void savePatch({ notifyNeedsYou: value })}
          />
          <ComboSelect
            label="GitHub host"
            hint="Set for GitHub Enterprise (passed to gh as GH_HOST). Log in there with gh auth login --hostname <host>. Launching agents from pull requests needs this empty or github.com."
            value={settings.values.githubHost}
            placeholder="github.com"
            options={GITHUB_HOST_OPTIONS}
            theme={theme}
            onSelect={(next) => void savePatch({ githubHost: next.trim() })}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection
        title="Routing script"
        info="Optional executable script that receives PR, repo, and workspace JSON on stdin and returns provider, model, effort, and mode JSON."
      >
        <SettingsCard>
          <ComboSelect
            label="Routing script path"
            hint="Leave empty to use static defaults above (example: ~/.config/pr-radar/route.py)"
            value={settings.values.routingScriptPath}
            placeholder="~/.config/pr-radar/route.py"
            options={routingScriptOptions}
            theme={theme}
            onSelect={(next) => void savePatch({ routingScriptPath: next })}
          />
          <SettingsInput
            label="Allowed label prefixes"
            hint="Routing script labels that one of these (comma or space separated) admits keep their name. A prefix admits itself, keys that continue it with . or / (ade.kind admits ade.kind.x, not ade.kinder), and every key under a prefix that ends in . or / (ade. admits ade.anything). Prefer the narrowest prefix, such as ade.kind. Every other script label is stored as pr-radar.route.<key>. pr-radar, pr-radar.*, paseo and paseo.* are always reserved."
            key={prefixField.mountKey}
            error={
              prefixField.conflicted
                ? `Another client updated Allowed label prefixes to ${prefixField.server ? `"${prefixField.server}"` : "(empty)"}. Your edit above was not saved.`
                : labelPrefixesProblem(settings.values.routingLabelPrefixes)
            }
            initialValue={prefixField.base}
            placeholder="None: all script labels go under pr-radar.route."
            onChangeText={handlePrefixChange}
          />
          {prefixField.conflicted ? (
            <>
              <SettingsAction
                label="Load updated label prefixes"
                hint={
                  prefixField.server
                    ? `Replace your unsaved edit with "${prefixField.server}"`
                    : "Replace your unsaved edit with the empty server value"
                }
                actionLabel="Use latest"
                onPress={handlePrefixResync}
              />
              <SettingsAction
                label="Apply your label prefixes"
                hint="Save the text above over the updated server value"
                actionLabel="Re-apply edit"
                onPress={handlePrefixReapply}
              />
            </>
          ) : null}
          {settings.values.routingLabelFallbacks.map((rule) => (
            <SettingsAction
              key={`${rule.repository}-${rule.until}-${rule.note ?? ""}`}
              label={`Label fallback: ${rule.repository}`}
              hint={`${describeFallbackStatus(rule, ruleClock)}${rule.note ? ` - ${rule.note}` : ""}`}
              actionLabel="Remove"
              onPress={() =>
                void savePatch((latest) => ({
                  routingLabelFallbacks: removeFallbackRule(latest.routingLabelFallbacks, rule),
                }))
              }
            />
          ))}
          <SettingsInput
            key={ruleInputKey}
            label="Add temporary label fallback"
            hint="owner/name (or *), an ISO-8601 end time within 7 days, then an optional note, e.g. acme/api 2026-11-25T18:00Z fixing the script. While a rule is active, invalid routing script labels are skipped with a warning instead of blocking the launch."
            error={ruleError}
            initialValue=""
            placeholder="owner/name 2026-11-25T18:00Z note"
            onChangeText={setRuleText}
          />
          <SettingsAction
            label="Add fallback rule"
            actionLabel="Add rule"
            onPress={() => void handleAddRule()}
          />
          <SettingsAction
            label="Reset settings"
            hint="Restore all PR Radar settings to their defaults"
            actionLabel="Reset defaults"
            onPress={() => void handleReset()}
          />
        </SettingsCard>
      </SettingsSection>
    </View>
  );
}

export function PrRadarSettingsScreen({ theme }: PluginSurfaceProps) {
  const settings = useSettings(prRadarSettings);
  if (settings.status === "loading") return <Loading />;
  if (settings.status === "error" || settings.status === "invalid") {
    return <Text style={{ color: theme.colors.statusDanger, fontSize: 13 }}>{settings.error}</Text>;
  }
  return <ReadyPrRadarSettings settings={settings} theme={theme} />;
}
