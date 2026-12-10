import type { PluginTheme } from "@getpaseo/plugin";
import { usePaseo } from "@getpaseo/plugin/client";
import { Icon, TextInput } from "@getpaseo/plugin/client/ui";
import type { HostSummary } from "@getpaseo/protocol/hosts";
import { useState } from "react";
import { Pressable, Text, type TextStyle, View, type ViewStyle } from "react-native";
import {
  buildAddInput,
  buildUpdatePatch,
  errorMessage,
  formatMetadata,
  hostChips,
  hostName,
  normalizeConnection,
} from "./hosts";

const STATUS_LABEL: Record<HostSummary["status"], string> = {
  online: "Online",
  connecting: "Connecting",
  offline: "Offline, retrying",
  error: "Error",
  disabled: "Disabled",
};

function statusColor(theme: PluginTheme, status: HostSummary["status"]) {
  const colors = theme.colors;
  if (status === "online") return colors.statusSuccess;
  if (status === "error") return colors.statusDanger;
  if (status === "disabled") return colors.foregroundMuted;
  return colors.statusWarning;
}

type StyleKey =
  | "screen"
  | "content"
  | "title"
  | "muted"
  | "card"
  | "row"
  | "name"
  | "body"
  | "mono"
  | "error"
  | "button"
  | "primary"
  | "danger"
  | "buttonText"
  | "primaryText"
  | "dangerText"
  | "input"
  | "chip"
  | "dot"
  | "field"
  | "label";
export type Styles = Record<StyleKey, ViewStyle & TextStyle>;

export function makeStyles(theme: PluginTheme, compact: boolean): Styles {
  const c = theme.colors;
  const button = {
    minHeight: compact ? 44 : 40,
    paddingHorizontal: 14,
    borderRadius: 10,
    alignItems: "center" as const,
    justifyContent: "center" as const,
    borderWidth: 1,
    borderColor: c.border,
    backgroundColor: c.surface2,
  };
  return {
    screen: { flex: 1, backgroundColor: c.surface0 },
    content: { padding: compact ? 16 : 24, gap: 12, maxWidth: 880, width: "100%" as const },
    title: { color: c.foreground, fontSize: compact ? 20 : 24, fontWeight: "600" as const },
    muted: { color: c.foregroundMuted, fontSize: 13, lineHeight: 18 },
    card: {
      gap: 8,
      padding: 14,
      borderRadius: 12,
      borderWidth: 1,
      borderColor: c.border,
      backgroundColor: c.surface1,
    },
    row: {
      flexDirection: "row" as const,
      alignItems: "center" as const,
      gap: 8,
      flexWrap: "wrap" as const,
    },
    name: { color: c.foreground, fontSize: 16, fontWeight: "600" as const, flexShrink: 1 },
    body: { color: c.foreground, fontSize: 13 },
    mono: { color: c.foregroundMuted, fontSize: 12 },
    error: { color: c.statusDanger, fontSize: 13 },
    button,
    primary: { ...button, backgroundColor: c.accent, borderColor: c.accent },
    danger: { ...button, borderColor: c.statusDanger },
    buttonText: { color: c.foreground, fontSize: 14 },
    primaryText: { color: c.accentForeground, fontSize: 14, fontWeight: "600" as const },
    dangerText: { color: c.statusDanger, fontSize: 14 },
    input: {
      minHeight: 40,
      borderRadius: 10,
      borderWidth: 1,
      borderColor: c.border,
      backgroundColor: c.surface0,
      color: c.foreground,
      paddingHorizontal: 12,
      paddingVertical: 8,
      fontSize: 14,
    },
    chip: {
      paddingHorizontal: 8,
      paddingVertical: 2,
      borderRadius: 999,
      borderWidth: 1,
      borderColor: c.border,
    },
    dot: { width: 8, height: 8, borderRadius: 4 },
    field: { gap: 4 },
    label: { color: c.foreground, fontSize: 13, fontWeight: "600" as const },
  };
}

export function Action({
  label,
  onPress,
  style,
  textStyle,
  disabled,
  accessibilityLabel,
}: {
  label: string;
  onPress(): void;
  style: object;
  textStyle: object;
  disabled?: boolean;
  /** Defaults to `label`; set it when several buttons share a label. */
  accessibilityLabel?: string;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ disabled: !!disabled }}
      disabled={disabled}
      onPress={onPress}
      style={[style, disabled && { opacity: 0.5 }]}
    >
      <Text style={textStyle}>{label}</Text>
    </Pressable>
  );
}

export function Chips({ items, styles }: { items: string[]; styles: Styles }) {
  if (items.length === 0) return null;
  return (
    <View style={styles.row}>
      {items.map((item) => (
        <View key={item} style={styles.chip}>
          <Text style={styles.mono}>{item}</Text>
        </View>
      ))}
    </View>
  );
}

/** Status dot, name and status, the safe connection description and the daemon reaching it. */
export function HostHeader({
  host,
  via,
  styles,
  theme,
}: {
  host: HostSummary;
  via: string;
  styles: Styles;
  theme: PluginTheme;
}) {
  const color = statusColor(theme, host.status);
  return (
    <>
      <View style={styles.row}>
        <View style={[styles.dot, { backgroundColor: color }]} />
        <Text style={styles.name}>{hostName(host)}</Text>
        <Text style={{ color, fontSize: 12 }}>{STATUS_LABEL[host.status]}</Text>
      </View>
      <Text style={styles.mono}>
        {host.targetDescription} via {via}
      </Text>
      <Chips items={hostChips(host)} styles={styles} />
      {host.error ? (
        <Text style={styles.error}>
          {host.error.message} ({host.error.code})
        </Text>
      ) : null}
    </>
  );
}

function Field({
  styles,
  theme,
  label,
  hint,
  ...input
}: {
  styles: Styles;
  theme: PluginTheme;
  label: string;
  hint?: string;
  value: string;
  onChangeText(text: string): void;
  placeholder?: string;
  multiline?: boolean;
}) {
  return (
    <View style={styles.field}>
      <Text style={styles.label}>{label}</Text>
      <TextInput
        accessibilityLabel={label}
        autoCapitalize="none"
        autoCorrect={false}
        placeholderTextColor={theme.colors.foregroundMuted}
        style={[styles.input, input.multiline && { minHeight: 72, textAlignVertical: "top" }]}
        {...input}
      />
      {hint ? <Text style={styles.muted}>{hint}</Text> : null}
    </View>
  );
}

/** Adds a host, or edits `host` when given. */
export function HostForm({
  host,
  styles,
  theme,
  onCancel,
  onDone,
}: {
  host?: HostSummary;
  styles: Styles;
  theme: PluginTheme;
  onCancel(): void;
  onDone(message: string): void;
}) {
  const paseo = usePaseo();
  const [connection, setConnection] = useState("");
  const [pasteNote, setPasteNote] = useState<string | null>(null);
  const seed = { label: host?.label ?? "", metadata: host ? formatMetadata(host.metadata) : "" };
  const [seeded, setSeeded] = useState(seed);
  const [label, setLabel] = useState(seed.label);
  const [metadata, setMetadata] = useState(seed.metadata);
  const [edited, setEdited] = useState({ label: false, metadata: false });
  // The form stays mounted while the saved host changes underneath it. When the saved label or
  // metadata changes, a field the user has not typed in follows the new value, so saving never
  // writes back a stale copy; a field the user typed in (even back to its old value) keeps the
  // edit, which wins on save.
  if (seed.label !== seeded.label || seed.metadata !== seeded.metadata) {
    setSeeded(seed);
    if (!edited.label) setLabel(seed.label);
    if (!edited.metadata) setMetadata(seed.metadata);
  }
  const [sourceKey, setSourceKey] = useState("");
  const mismatch = host?.error?.code === "server_id_mismatch";
  const [replaceIdentity, setReplaceIdentity] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function submit() {
    const add = host ? null : buildAddInput({ connection, label, metadata, sourceKey });
    const update = host
      ? buildUpdatePatch(host, { label, metadata, connection, replaceIdentity })
      : null;
    const invalid = [add, update].find((built) => built && !built.ok);
    if (invalid && !invalid.ok) {
      setError(invalid.error);
      return;
    }
    setError(null);
    setPending(true);
    try {
      if (add?.ok) {
        await paseo.hosts.add(add.value);
        onDone("Host added");
      } else if (host && update?.ok && Object.keys(update.value).length > 0) {
        await paseo.hosts.update(host.registrationId, update.value);
        onDone("Host updated");
      } else {
        onCancel();
      }
    } catch (cause) {
      setError(errorMessage(cause));
      setPending(false);
    }
  }

  return (
    <View style={{ gap: 12 }}>
      <Field
        styles={styles}
        theme={theme}
        label={host ? "New connection" : "Connection"}
        value={connection}
        // A paste arrives as one change of several characters; typing is left alone.
        onChangeText={(text) => {
          if (text.length - connection.length <= 1) {
            setConnection(text);
            setPasteNote(null);
            return;
          }
          const pasted = normalizeConnection(text);
          setConnection(pasted.connection);
          setPasteNote(pasted.error ?? pasted.note ?? null);
        }}
        placeholder={
          host ? "Leave blank to keep the saved connection" : "host:6767 or ssh://user@host"
        }
        hint={
          (pasteNote ? `${pasteNote} ` : "") +
          (host
            ? `Currently ${host.targetDescription}. Saved credentials are never shown.${
                mismatch
                  ? " This host reached a different daemon than the one pinned for it. Enter the connection again and tick the box below to accept the new identity."
                  : ""
              }`
            : "Saved on this daemon. Unreachable hosts are kept and retried. Pasting ssh user@host or a bare web origin fills in the matching form.")
        }
      />
      {host && connection.trim() ? (
        <Pressable
          accessibilityRole="checkbox"
          accessibilityLabel="Accept a different server identity"
          accessibilityState={{ checked: replaceIdentity }}
          onPress={() => setReplaceIdentity((value) => !value)}
          style={styles.row}
        >
          <Icon
            name={replaceIdentity ? "SquareCheck" : "Square"}
            size={18}
            color={theme.colors.foreground}
          />
          <Text style={[styles.body, { flex: 1 }]}>
            Accept a different server identity. Required when the new connection reaches another
            daemon than the one pinned for this host.
          </Text>
        </Pressable>
      ) : null}
      <Field
        styles={styles}
        theme={theme}
        label="Label"
        value={label}
        onChangeText={(text) => {
          setLabel(text);
          setEdited((fields) => ({ ...fields, label: true }));
        }}
        placeholder="Build box"
      />
      <Field
        styles={styles}
        theme={theme}
        label="Metadata"
        value={metadata}
        onChangeText={(text) => {
          setMetadata(text);
          setEdited((fields) => ({ ...fields, metadata: true }));
        }}
        placeholder="team=infra"
        hint="One key=value per line. Saving replaces the whole map."
        multiline
      />
      {host ? null : (
        <Field
          styles={styles}
          theme={theme}
          label="Source key"
          value={sourceKey}
          onChangeText={setSourceKey}
          placeholder="Optional"
          hint="Names this registration. Repeating an add with the same connection, label and metadata returns the saved entry."
        />
      )}
      {error ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {error}
        </Text>
      ) : null}
      <View style={[styles.row, { justifyContent: "flex-end" }]}>
        <Action
          label="Cancel"
          onPress={onCancel}
          disabled={pending}
          style={styles.button}
          textStyle={styles.buttonText}
        />
        <Action
          label={pending ? "Saving..." : host ? "Save changes" : "Add host"}
          onPress={submit}
          disabled={pending}
          style={styles.primary}
          textStyle={styles.primaryText}
        />
      </View>
    </View>
  );
}
