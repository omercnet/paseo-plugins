import { type PluginScreenProps, usePaseo } from "@getpaseo/plugin/client";
import { Modal, ScrollView, useToast } from "@getpaseo/plugin/client/ui";
import { useMemo, useState } from "react";
import { Text, View } from "react-native";
import { errorMessage, hostName, SCREEN_ID, useHostDirectory } from "./hosts";
import { Action, Chips, HostForm, HostHeader, makeStyles } from "./parts";

/** One saved host, opened with `params.id` set to its registration ID. */
export function ConnectedHostScreen({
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
  const [busy, setBusy] = useState(false);
  const [removing, setRemoving] = useState(false);
  // Bumped to reset the edit form after a save or cancel.
  const [formKey, setFormKey] = useState(0);
  const host = directory?.hosts.find((entry) => entry.registrationId === params.id);
  const self = directory?.self.label ?? selected.label;
  const back = () => openScreen({ screenId: SCREEN_ID });

  async function run(action: () => Promise<unknown>, done: string, after?: () => void) {
    setBusy(true);
    try {
      await action();
      toast.show(done, { variant: "success" });
      after?.();
    } catch (cause) {
      toast.error(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      <View style={styles.row}>
        <Action
          label="All hosts"
          onPress={back}
          style={styles.button}
          textStyle={styles.buttonText}
        />
      </View>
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
      {!directory && !error ? <Text style={styles.muted}>Loading host...</Text> : null}
      {directory && !host ? (
        <Text style={styles.muted}>This host is no longer saved on {self}.</Text>
      ) : null}
      {host ? (
        <>
          <View style={styles.card} accessibilityLabel={`Connected host ${hostName(host)}`}>
            <HostHeader host={host} via={self} styles={styles} theme={theme} />
            <Text style={styles.mono}>
              Server {host.serverId ?? "not learned yet"} | Source {host.source.id}
            </Text>
            {host.lastOnlineAt ? (
              <Text style={styles.muted}>
                Last online {new Date(host.lastOnlineAt).toLocaleString()}
              </Text>
            ) : null}
            {/* COMPAT(connectedClients): Paseo 0.19+ daemons report this; older ones omit it. */}
            {host.connectedAt ? (
              <Text style={styles.muted}>
                Connected since {new Date(host.connectedAt).toLocaleString()}
              </Text>
            ) : null}
            {host.nextRetryAt && host.status !== "online" ? (
              <Text style={styles.muted}>
                Next retry {new Date(host.nextRetryAt).toLocaleString()}
              </Text>
            ) : null}
            <Chips
              items={Object.entries(host.metadata).map(([key, value]) => `${key}=${value}`)}
              styles={styles}
            />
            <View style={styles.row}>
              <Action
                label={host.enabled ? "Disable" : "Enable"}
                onPress={() =>
                  run(
                    () => paseo.hosts.update(host.registrationId, { enabled: !host.enabled }),
                    host.enabled ? "Host disabled" : "Host enabled",
                  )
                }
                disabled={busy}
                style={styles.button}
                textStyle={styles.buttonText}
              />
              <Action
                label="Remove"
                onPress={() => setRemoving(true)}
                disabled={busy}
                style={styles.danger}
                textStyle={styles.dangerText}
              />
            </View>
          </View>
          <View style={styles.card}>
            <Text style={styles.label}>Edit</Text>
            <HostForm
              key={formKey}
              host={host}
              styles={styles}
              theme={theme}
              onCancel={() => setFormKey((key) => key + 1)}
              onDone={(message) => {
                toast.show(message, { variant: "success" });
                setFormKey((key) => key + 1);
              }}
            />
          </View>
        </>
      ) : null}

      <Modal title="Remove host" open={removing && !!host} onOpenChange={setRemoving}>
        <Modal.Content>
          <View style={{ gap: 12 }}>
            <Text style={styles.body}>
              Remove {host ? hostName(host) : "this host"} from {self}? Agents already running on it
              keep running on their own daemon, but this daemon can no longer reach them. If another
              process registered this host, it can add it again. Disable the host instead to keep it
              saved and switched off.
            </Text>
            <View style={[styles.row, { justifyContent: "flex-end" }]}>
              <Action
                label="Cancel"
                onPress={() => setRemoving(false)}
                style={styles.button}
                textStyle={styles.buttonText}
              />
              <Action
                label="Remove host"
                onPress={() => {
                  setRemoving(false);
                  if (host) {
                    const id = host.registrationId;
                    void run(() => paseo.hosts.remove(id), "Host removed", back);
                  }
                }}
                style={styles.danger}
                textStyle={styles.dangerText}
              />
            </View>
          </View>
        </Modal.Content>
      </Modal>
    </ScrollView>
  );
}
