import type { PluginTheme } from "@getpaseo/plugin";
import { type PluginScreenProps, useActionHandler, usePaseo } from "@getpaseo/plugin/client";
import { Modal, ScrollView, useToast } from "@getpaseo/plugin/client/ui";
import type { HostSummary } from "@getpaseo/protocol/hosts";
import { useEffect, useMemo, useState } from "react";
import { Text, View } from "react-native";
import { ADD_ACTION, errorMessage, HOST_SCREEN_ID, hostName, useHostDirectory } from "./hosts";
import { Action, HostForm, HostHeader, makeStyles, type Styles } from "./parts";

function HostCard({
  host,
  via,
  styles,
  theme,
  busy,
  onToggle,
  onOpen,
}: {
  host: HostSummary;
  via: string;
  styles: Styles;
  theme: PluginTheme;
  busy: boolean;
  onToggle(): void;
  onOpen(): void;
}) {
  const name = hostName(host);
  return (
    <View style={styles.card} accessibilityLabel={`Connected host ${name}`}>
      <HostHeader host={host} via={via} styles={styles} theme={theme} />
      <View style={styles.row}>
        <Action
          label={host.enabled ? "Disable" : "Enable"}
          accessibilityLabel={`${host.enabled ? "Disable" : "Enable"} ${name}`}
          onPress={onToggle}
          disabled={busy}
          style={styles.button}
          textStyle={styles.buttonText}
        />
        <Action
          label="Details"
          accessibilityLabel={`Details for ${name}`}
          onPress={onOpen}
          disabled={busy}
          style={styles.button}
          textStyle={styles.buttonText}
        />
      </View>
    </View>
  );
}

export function ConnectedHostsScreen({
  theme,
  layout,
  host: selected,
  params,
  openScreen,
}: PluginScreenProps) {
  const paseo = usePaseo();
  const toast = useToast();
  const { directory, error, retry } = useHostDirectory(paseo);
  const styles = useMemo(() => makeStyles(theme, layout.compact), [theme, layout.compact]);
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  // The "Add connected host" action opens this screen with `add`, or reaches it here when shown.
  useEffect(() => {
    if (params.add) setAdding(true);
  }, [params.add]);
  useActionHandler(ADD_ACTION, () => setAdding(true));

  async function run(registrationId: string, action: () => Promise<unknown>, done: string) {
    setBusy((current) => new Set(current).add(registrationId));
    try {
      await action();
      toast.show(done, { variant: "success" });
    } catch (cause) {
      toast.error(errorMessage(cause));
    } finally {
      setBusy((current) => {
        const next = new Set(current);
        next.delete(registrationId);
        return next;
      });
    }
  }

  const self = directory?.self.label ?? selected.label;
  const hosts = directory?.hosts ?? [];
  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      <View style={styles.row}>
        <Text style={[styles.title, { flex: 1 }]}>Connected hosts</Text>
        <Action
          label="Add host"
          onPress={() => setAdding(true)}
          disabled={!directory}
          style={styles.primary}
          textStyle={styles.primaryText}
        />
      </View>
      <Text style={styles.muted}>
        Hosts saved on {self}. Agents here can delegate to them. This is the daemon's own registry,
        separate from Settings → Hosts, which lists the hosts this app connects to.
      </Text>
      {error ? (
        <View style={styles.card}>
          <Text accessibilityRole="alert" style={styles.error}>
            {error}
          </Text>
          <Action
            label="Retry"
            onPress={retry}
            style={styles.button}
            textStyle={styles.buttonText}
          />
        </View>
      ) : null}
      {!directory && !error ? <Text style={styles.muted}>Loading connected hosts...</Text> : null}
      {directory && hosts.length === 0 ? (
        <View style={styles.card}>
          <Text style={styles.name}>No connected hosts yet</Text>
          <Text style={styles.muted}>
            Add another daemon to start agents and workspaces on it from this one. The app asks once
            per host before it runs that host's plugins.
          </Text>
        </View>
      ) : null}
      {hosts.map((host) => (
        <HostCard
          key={host.registrationId}
          host={host}
          via={self}
          styles={styles}
          theme={theme}
          busy={busy.has(host.registrationId)}
          onToggle={() =>
            run(
              host.registrationId,
              () => paseo.hosts.update(host.registrationId, { enabled: !host.enabled }),
              host.enabled ? "Host disabled" : "Host enabled",
            )
          }
          onOpen={() =>
            openScreen({ screenId: HOST_SCREEN_ID, params: { id: host.registrationId } })
          }
        />
      ))}

      <Modal title="Add host" open={adding} onOpenChange={setAdding}>
        <Modal.Content>
          {adding ? (
            <HostForm
              styles={styles}
              theme={theme}
              onCancel={() => setAdding(false)}
              onDone={(message) => {
                toast.show(message, { variant: "success" });
                setAdding(false);
              }}
            />
          ) : null}
        </Modal.Content>
      </Modal>
    </ScrollView>
  );
}
