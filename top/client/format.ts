import type { PluginTheme } from "@getpaseo/plugin";

export type Level = "ok" | "warn" | "hot";

export function loadLevel(percent: number | null): Level {
  if (percent === null) return "ok";
  if (percent >= 90) return "hot";
  return percent >= 70 ? "warn" : "ok";
}

export function levelColor(theme: PluginTheme, percent: number | null): string {
  const level = loadLevel(percent);
  if (level === "hot") return theme.colors.statusDanger;
  return level === "warn" ? theme.colors.statusWarning : theme.colors.foregroundMuted;
}

/** Like `levelColor`, but a healthy value is green; for dials that should look alive. */
export function zoneColor(theme: PluginTheme, percent: number): string {
  const color = levelColor(theme, percent);
  return color === theme.colors.foregroundMuted ? theme.colors.statusSuccess : color;
}
