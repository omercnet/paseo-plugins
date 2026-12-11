import { type PluginSurfaceProps, useSettings } from "@getpaseo/plugin/client";
import {
  SettingsAction,
  SettingsCard,
  SettingsSection,
  SettingsSwitch,
} from "@getpaseo/plugin/client/ui";
import { Text } from "react-native";
import { subagentControlSettings } from "../shared/subagents";

export function SubagentControlSettingsSection({ theme }: { theme: PluginSurfaceProps["theme"] }) {
  const settings = useSettings(subagentControlSettings);
  if (settings.status === "loading") return null;
  return (
    <SettingsSection
      title="Subagent controls"
      info="Applies to all workspaces on this host, from each OMP agent's next open."
    >
      {settings.status === "ready" ? (
        <SettingsCard>
          <SettingsSwitch
            label="Steer and stop running subagents"
            hint="Paseo starts each OMP agent through the plugin's proxy. Agents that another plugin wraps, and Windows hosts, keep a read-only strip"
            value={settings.values.enabled}
            disabled={settings.saving}
            onValueChange={(enabled) => void settings.save({ enabled }, settings.revision)}
          />
          {settings.saveError ? (
            <SettingsAction
              label="Reload the saved setting"
              error={settings.saveError}
              actionLabel="Reload"
              disabled={settings.saving}
              onPress={settings.reload}
            />
          ) : null}
        </SettingsCard>
      ) : (
        <SettingsCard>
          <Text accessibilityRole="alert" style={{ color: theme.colors.statusDanger }}>
            {settings.error}
          </Text>
          <SettingsAction
            label="Read the setting again"
            actionLabel="Reload"
            onPress={settings.reload}
          />
        </SettingsCard>
      )}
    </SettingsSection>
  );
}
