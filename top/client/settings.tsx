import { type PluginSurfaceProps, useSettings } from "@getpaseo/plugin/client";
import {
  SettingsAction,
  SettingsCard,
  SettingsSection,
  SettingsSelect,
  SettingsSwitch,
} from "@getpaseo/plugin/client/ui";
import { Text } from "react-native";
import { type TopSettings, topSettings } from "../shared/settings";

function options(pairs: ReadonlyArray<readonly [number, string]>) {
  return pairs.map(([value, label]) => ({ value: String(value), label }));
}

const CORES = options([
  [0.5, "Half a core"],
  [1, "1 core"],
  [2, "2 cores"],
  [4, "4 cores"],
]);
const SECONDS = options([
  [10, "10 seconds"],
  [30, "30 seconds"],
  [60, "1 minute"],
  [120, "2 minutes"],
  [300, "5 minutes"],
]);
const MEMORY = options([
  [10, "10%"],
  [25, "25%"],
  [50, "50%"],
  [75, "75%"],
]);
const SESSIONS = options([
  [0, "None"],
  [5, "5"],
  [10, "10"],
  [20, "20"],
  [50, "50"],
]);

export function TopSettingsScreen({ theme }: PluginSurfaceProps) {
  const settings = useSettings(topSettings);
  if (settings.status === "loading") return null;
  if (settings.status === "error") {
    return (
      <SettingsCard>
        <SettingsAction
          label="Settings could not be read"
          hint={settings.error}
          actionLabel="Retry"
          onPress={() => void settings.reload()}
        />
      </SettingsCard>
    );
  }
  if (settings.status === "invalid") {
    return (
      <SettingsCard>
        <SettingsAction
          label="Saved settings are not valid"
          hint={settings.error}
          error={settings.saveError}
          actionLabel="Reset to defaults"
          disabled={settings.saving}
          onPress={() => void settings.reset()}
        />
      </SettingsCard>
    );
  }

  const { values, revision, saving } = settings;
  function save(patch: Partial<TopSettings>) {
    void settings.save({ ...values, ...patch }, revision);
  }
  return (
    <>
      <SettingsSection title="Heavy sessions">
        <SettingsCard>
          <SettingsSelect
            label="CPU"
            hint="Cores a session keeps busy"
            value={String(values.heavyCores)}
            options={CORES}
            disabled={saving}
            onValueChange={(value) => save({ heavyCores: Number(value) })}
          />
          <SettingsSelect
            label="Held for"
            hint="Without a break, so one burst does not count"
            value={String(values.heavySeconds)}
            options={SECONDS}
            disabled={saving}
            onValueChange={(value) => save({ heavySeconds: Number(value) })}
          />
          <SettingsSelect
            label="Or memory"
            hint="Share of the host's memory, at once"
            value={String(values.heavyMemoryPercent)}
            options={MEMORY}
            disabled={saving}
            onValueChange={(value) => save({ heavyMemoryPercent: Number(value) })}
          />
          <SettingsSwitch
            label="Notify"
            hint="When one of this host's sessions turns heavy"
            value={values.notify}
            disabled={saving}
            onValueChange={(notify) => save({ notify })}
          />
        </SettingsCard>
      </SettingsSection>
      <SettingsSection title="Load by session">
        <SettingsCard>
          <SettingsSelect
            label="Sessions listed"
            hint="None stops reading process tables altogether"
            value={String(values.sessions)}
            options={SESSIONS}
            disabled={saving}
            onValueChange={(value) => save({ sessions: Number(value) })}
          />
        </SettingsCard>
      </SettingsSection>
      {settings.saveError && (
        <Text style={{ color: theme.colors.statusDanger }}>{settings.saveError}</Text>
      )}
    </>
  );
}
