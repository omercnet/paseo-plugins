import type { PluginHostProps } from "@getpaseo/plugin/client";
import { StyleSheet } from "react-native";

/** Fields and buttons of the confirmed mutation forms. */
export function createFormStyles(theme: PluginHostProps["theme"]) {
  return StyleSheet.create({
    primaryButton: {
      minHeight: 36,
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "center",
      gap: 6,
      paddingHorizontal: 12,
      borderRadius: 7,
      backgroundColor: theme.colors.accent,
    },
    primaryButtonText: { color: theme.colors.accentForeground, fontSize: 12, fontWeight: "700" },
    secondaryButton: {
      minHeight: 36,
      alignItems: "center",
      justifyContent: "center",
      paddingHorizontal: 12,
      borderRadius: 7,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.colors.border,
      backgroundColor: theme.colors.surface1,
    },
    secondaryButtonText: { color: theme.colors.foreground, fontSize: 12, fontWeight: "600" },
    pressed: { opacity: 0.72 },
    disabled: { opacity: 0.42 },
    modalBody: { gap: 14 },
    modalCopy: { color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 18 },
    modalActions: { flexDirection: "row", justifyContent: "flex-end", flexWrap: "wrap", gap: 8 },
    field: { gap: 6 },
    fieldLabel: { color: theme.colors.foreground, fontSize: 11, fontWeight: "700" },
    textInput: {
      minHeight: 40,
      paddingHorizontal: 11,
      paddingVertical: 9,
      color: theme.colors.foreground,
      borderRadius: 7,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.colors.border,
      backgroundColor: theme.colors.surface1,
    },
    lockedNotice: {
      flexDirection: "row",
      alignItems: "flex-start",
      gap: 8,
      padding: 10,
      borderRadius: 7,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.colors.statusWarning,
    },
    lockedText: { flex: 1, color: theme.colors.statusWarning, fontSize: 11, lineHeight: 16 },
    errorText: { color: theme.colors.statusDanger, fontSize: 11 },
  });
}
