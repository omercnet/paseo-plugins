import type { PluginClientContext } from "@getpaseo/plugin/client";
import { describe, expect, test } from "vitest";
import contribute from "../index.client";

type ThemeDefinition = Parameters<PluginClientContext["addTheme"]>[0];

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const themes: ThemeDefinition[] = [];
const cleanup = contribute({
  addTheme(theme: ThemeDefinition) {
    themes.push(theme);
  },
} as unknown as PluginClientContext);

describe("Dracula theme contributions", () => {
  test("registers one dark and one light theme with unique ids and a cleanup", () => {
    expect(themes.map((t) => t.appearance)).toEqual(["dark", "light"]);
    expect(new Set(themes.map((t) => t.id)).size).toBe(themes.length);
    expect(new Set(themes.map((t) => t.name)).size).toBe(themes.length);
    expect(cleanup()).toBeUndefined();
  });

  test.each(themes.map((t) => [t.name, t] as const))("%s meets WCAG contrast", (_, { colors }) => {
    for (const hex of Object.values(colors)) expect(hex).toMatch(/^#[0-9A-F]{6}$/);
    const surfaces = [colors.background, colors.raised, colors.control];
    for (const surface of surfaces) {
      expect(contrast(colors.foreground, surface)).toBeGreaterThanOrEqual(7);
      expect(contrast(colors.mutedForeground, surface)).toBeGreaterThanOrEqual(4.5);
    }
    expect(colors.mutedForeground).not.toBe(colors.foreground);
    const accent = colors.accent ?? colors.foreground;
    expect(contrast(accent, colors.background)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(colors.ring, colors.background)).toBeGreaterThanOrEqual(3);
    expect(contrast(colors.ring, colors.raised)).toBeGreaterThanOrEqual(3);
  });
});
