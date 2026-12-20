import type { PluginTheme } from "@getpaseo/plugin";
import { type PluginSurfaceProps, type SettingsState, useSettings } from "@getpaseo/plugin/client";
import {
  Loading,
  SettingsAction,
  SettingsCard,
  SettingsInput,
  SettingsRow,
  SettingsSection,
  SettingsSelect,
  SettingsSwitch,
} from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Text, View } from "react-native";
import {
  type ContextModeSettings,
  ContextModeSettingsSchema,
  contextModeSettings,
} from "../shared/settings";
import { type ChoiceOption, ErrorText } from "./controls";
import { useMessages } from "./messages";

type ReadySettings = Extract<SettingsState<typeof contextModeSettings.schema>, { status: "ready" }>;
type RefreshInterval = ContextModeSettings["refreshIntervalMs"];
type RefreshValue = `${RefreshInterval}`;
type RuntimeChoice = "bundled" | "own";

const REFRESH_INTERVALS: Record<RefreshValue, RefreshInterval> = {
  "5000": 5_000,
  "15000": 15_000,
  "30000": 30_000,
  "60000": 60_000,
};

function refreshValue(interval: RefreshInterval): RefreshValue {
  return `${interval}`;
}

interface ReadyContextModeSettingsProps {
  settings: ReadySettings;
  theme: PluginTheme;
}

function ReadyContextModeSettings({ settings, theme }: ReadyContextModeSettingsProps) {
  const { t } = useMessages();
  const savedPath = settings.values.binaryPath;
  const [runtime, setRuntime] = useState<RuntimeChoice>(savedPath === null ? "bundled" : "own");
  const [binaryPath, setBinaryPath] = useState(savedPath ?? "");
  const textStyle = { color: theme.colors.foreground };
  const mutedStyle = { color: theme.colors.foregroundMuted };

  function save(patch: Partial<ContextModeSettings>) {
    void settings.save({ ...settings.values, ...patch }, settings.revision);
  }

  function chooseRuntime(next: RuntimeChoice) {
    setRuntime(next);
    if (next === "bundled" && savedPath !== null) save({ binaryPath: null });
  }

  const normalizedPath = binaryPath.trim();
  const pathChanged = normalizedPath !== savedPath;
  const pathResult = ContextModeSettingsSchema.safeParse({
    ...settings.values,
    binaryPath: normalizedPath,
  });
  const pathError =
    pathResult.success || normalizedPath === ""
      ? null
      : pathResult.error.issues
          .map((issue) =>
            issue.code === "custom"
              ? t("settings.absolute")
              : issue.code === "too_big"
                ? t("settings.tooLong", { limit: String(issue.maximum) })
                : issue.message,
          )
          .join(" ");
  const canSavePath = !settings.saving && pathChanged && pathResult.success;

  return (
    <View style={{ gap: 16 }}>
      <SettingsSection title={t("settings.runtime")} info={t("settings.runtimeInfo")}>
        <SettingsCard>
          <SettingsSelect
            label={t("settings.runtime")}
            value={runtime}
            options={
              [
                { label: t("settings.bundled"), value: "bundled" },
                { label: t("settings.own"), value: "own" },
              ] satisfies readonly ChoiceOption<RuntimeChoice>[]
            }
            disabled={settings.saving}
            onValueChange={chooseRuntime}
          />
          {runtime === "own" ? (
            <>
              <SettingsInput
                label={t("settings.path")}
                hint={t("settings.pathHint")}
                error={pathChanged ? pathError : null}
                initialValue={binaryPath}
                onChangeText={setBinaryPath}
                placeholder="/usr/local/bin/context-mode"
                disabled={settings.saving}
              />
              <SettingsAction
                label={t("settings.use")}
                actionLabel={t("settings.save")}
                disabled={!canSavePath}
                onPress={() => save({ binaryPath: normalizedPath })}
              />
            </>
          ) : null}
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={t("settings.activation")} info={t("settings.activationInfo")}>
        <SettingsCard>
          <SettingsSwitch
            label={t("settings.auto")}
            hint={t("settings.autoHint")}
            value={settings.values.autoInject}
            disabled={settings.saving}
            onValueChange={(autoInject) => save({ autoInject })}
          />
          <SettingsSwitch
            label={t("settings.native")}
            hint={t("settings.nativeHint")}
            value={settings.values.preferNativeIntegrations}
            disabled={settings.saving || !settings.values.autoInject}
            onValueChange={(preferNativeIntegrations) => save({ preferNativeIntegrations })}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={t("settings.display")}>
        <SettingsCard>
          <SettingsSelect
            label={t("settings.interval")}
            value={refreshValue(settings.values.refreshIntervalMs)}
            options={Object.values(REFRESH_INTERVALS).map((ms) => ({
              label: t("settings.seconds", { count: ms / 1000 }),
              value: refreshValue(ms),
            }))}
            disabled={settings.saving}
            onValueChange={(value) => save({ refreshIntervalMs: REFRESH_INTERVALS[value] })}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={t("settings.storage")}>
        <SettingsCard>
          <SettingsRow label={t("settings.location")} hint={t("settings.locationHint")}>
            <Text style={textStyle}>{t("settings.perProject")}</Text>
          </SettingsRow>
          <SettingsRow label={t("settings.binary")}>
            <Text selectable style={mutedStyle}>
              {savedPath ?? t("settings.included")}
            </Text>
          </SettingsRow>
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={t("settings.persistence")}>
        <SettingsCard>
          <SettingsRow label={t("settings.settings")} hint={t("settings.shared")}>
            <Text style={textStyle}>
              {settings.saving ? t("settings.saving") : t("settings.saved")}
            </Text>
          </SettingsRow>
          <SettingsAction
            label={t("settings.defaults")}
            actionLabel={t("settings.reset")}
            disabled={settings.saving}
            onPress={() => void settings.reset()}
          />
          {settings.saveError ? (
            <SettingsAction
              label={t("settings.reloadSaved")}
              error={settings.saveError}
              actionLabel={t("settings.reload")}
              disabled={settings.saving}
              onPress={settings.reload}
            />
          ) : null}
        </SettingsCard>
      </SettingsSection>
    </View>
  );
}

export function ContextModeSettingsScreen({ theme }: PluginSurfaceProps) {
  const { t } = useMessages();
  const settings = useSettings(contextModeSettings);

  if (settings.status === "loading") return <Loading />;
  if (settings.status !== "ready") {
    return (
      <SettingsSection title={t("menu.settings")}>
        <ErrorText theme={theme} error={settings.error} />
        <SettingsCard>
          <SettingsAction
            label={t("settings.retry")}
            actionLabel={t("settings.reload")}
            onPress={settings.reload}
          />
          {settings.status === "invalid" ? (
            <SettingsAction
              label={t("settings.replace")}
              actionLabel={t("settings.reset")}
              disabled={settings.saving}
              onPress={() => void settings.reset()}
            />
          ) : null}
        </SettingsCard>
      </SettingsSection>
    );
  }

  return <ReadyContextModeSettings key={settings.revision} settings={settings} theme={theme} />;
}
