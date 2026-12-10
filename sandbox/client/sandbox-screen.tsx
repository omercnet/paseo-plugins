import type { PluginScreenProps } from "@getpaseo/plugin/client";
import {
  copyText,
  ScrollView,
  SettingsAction,
  SettingsCard,
  SettingsRow,
  SettingsSection,
} from "@getpaseo/plugin/client/ui";
import { useMemo } from "react";
import { Text } from "react-native";
import { SCREEN_ID, useSandboxes, useSandboxLogs } from "./queries";
import { createStyles, SandboxCard } from "./sandboxes-screen";
import { describeLimits } from "./view-model";

/** One sandbox: its controls, its limits, what the plugin did to it and its daemon's output. */
export function SandboxScreen({
  theme,
  layout,
  host,
  params,
  navigation,
  openScreen,
}: PluginScreenProps) {
  const id = params.id ?? "";
  const sandboxes = useSandboxes(host.id);
  const sandbox = sandboxes.data?.sandboxes.find((candidate) => candidate.id === id);
  const logs = useSandboxLogs(host.id, id, Boolean(sandbox));
  const styles = useMemo(() => createStyles(theme, layout.compact), [theme, layout.compact]);
  const output = logs.data?.output ?? "";
  return (
    <ScrollView contentContainerStyle={styles.screen}>
      {sandboxes.error ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {sandboxes.error.message}
        </Text>
      ) : null}
      {sandboxes.data && !sandbox ? (
        <SettingsSection title="Sandbox not found">
          <SettingsCard>
            <SettingsAction
              label="It was removed, or it belongs to another host"
              actionLabel="All sandboxes"
              onPress={() => openScreen({ screenId: SCREEN_ID })}
            />
          </SettingsCard>
        </SettingsSection>
      ) : null}
      {sandbox ? (
        <>
          <SandboxCard hostId={host.id} theme={theme} sandbox={sandbox} navigation={navigation} />
          <SettingsSection title="Limits">
            <SettingsCard>
              <SettingsRow
                label={describeLimits(sandbox.limits)}
                hint="Set when the sandbox was created"
              />
            </SettingsCard>
          </SettingsSection>
          <SettingsSection title="Activity">
            <SettingsCard>
              {logs.data?.activity.length ? (
                [...logs.data.activity]
                  .reverse()
                  .map((entry) => (
                    <SettingsRow
                      key={`${entry.at} ${entry.text}`}
                      label={entry.text}
                      hint={new Date(entry.at).toLocaleString()}
                    />
                  ))
              ) : (
                <SettingsRow label="Nothing since the plugin started" />
              )}
            </SettingsCard>
          </SettingsSection>
          <SettingsSection title="Daemon log">
            <SettingsCard>
              <SettingsAction
                label="The sandbox daemon's latest output"
                hint="Saved values are masked"
                error={logs.error?.message}
                actionLabel="Copy"
                disabled={!output}
                onPress={() => void copyText(output)}
              />
              <Text selectable style={styles.log}>
                {output || "No output yet"}
              </Text>
            </SettingsCard>
          </SettingsSection>
        </>
      ) : null}
    </ScrollView>
  );
}
