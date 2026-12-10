import type { PluginHostProps } from "@getpaseo/plugin/client";
import { Icon, type PluginIconProps } from "@getpaseo/plugin/client/ui";
import type { ComponentType } from "react";
import { View } from "react-native";
import { type QuotaSeverity, quotaProviderIconName } from "./quota-state";

export function quotaProviderIcon(
  provider: string | null,
  severity: QuotaSeverity,
  colors: PluginHostProps["theme"]["colors"],
): ComponentType<PluginIconProps> {
  function ProviderIcon({ size, color }: PluginIconProps) {
    const severityColor =
      severity === "danger"
        ? colors.statusDanger
        : severity === "warning"
          ? colors.statusWarning
          : severity === "ok"
            ? colors.statusSuccess
            : color;
    return (
      <View style={{ width: size, height: size, alignItems: "center", justifyContent: "center" }}>
        <Icon name={quotaProviderIconName(provider)} size={size} color={severityColor} />
      </View>
    );
  }
  return ProviderIcon;
}
