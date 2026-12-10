import type { PluginHostProps, PluginIcon, PluginIconProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { View } from "react-native";
import { type QuotaSeverity, quotaProviderIconName } from "./quota-state";

export function quotaProviderIcon(
  provider: string | null,
  severity: QuotaSeverity,
  colors: PluginHostProps["theme"]["colors"],
): PluginIcon {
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
