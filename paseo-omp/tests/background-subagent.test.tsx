import type { PluginTimelineItemProps } from "@getpaseo/plugin/client";
import type { ReactElement, ReactNode } from "react";
import { beforeEach, describe, expect, test, vi } from "vitest";

type Version = { major: number; minor: number; patch: number; prerelease: string | null };

const state = vi.hoisted(() => ({
  provider: "omp",
  version: null as unknown,
  strip: undefined as unknown,
  cancel: vi.fn(),
  steer: vi.fn(),
  toast: { show: vi.fn(), error: vi.fn() },
}));

vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useEffect: () => {},
  useMemo: (factory: () => unknown) => factory(),
  useState: (initial: unknown) => [
    typeof initial === "function" ? initial() : initial,
    () => undefined,
  ],
  // The strip's reducer is the only state; it is kept across renders of one test.
  useReducer: (reduce: (current: unknown, action: unknown) => unknown, initial: unknown) => [
    state.strip ?? initial,
    (action: unknown) => {
      state.strip = reduce(state.strip ?? initial, action);
    },
  ],
}));
vi.mock("@getpaseo/plugin/client", () => ({
  useAgent: (_agentId: string, select: (agent: object) => unknown) =>
    select({ provider: state.provider, cwd: "/w" }),
  useRpc: (contract: { name: string }) =>
    contract.name === "paseo-omp.cancel-subagent" ? state.cancel : state.steer,
  useSettings: () => ({ status: "ready", values: { enabled: true } }),
}));
vi.mock("@getpaseo/plugin/client/ui", () => ({
  Icon: "Icon",
  TextInput: "TextInput",
  useToast: () => state.toast,
}));
vi.mock("react-native", () => ({ Pressable: "Pressable", Text: "Text", View: "View" }));
vi.mock("../client/omp-store-state", () => ({
  useOmpProvider: (id: string) => (id === "omp" ? { id } : undefined),
  useOmpBinaryVersion: (omp: unknown) => (omp ? state.version : undefined),
}));

import { OmpBackgroundSubagent, OmpSubagentStrip } from "../client/subagents-strip";
import type { OmpSubagentStrip as StripData } from "../shared/subagents";

const TAN = {
  id: "FlakyRetry",
  handle: "FlakyRetry",
  agent: "tan",
  description: "fix the flaky retry test",
  runningSince: 1,
};

type Host = { type: string; props: Record<string, unknown> };

/** Every host element the component draws, in order. */
function draw(node: ReactNode): Host[] {
  if (Array.isArray(node)) return node.flatMap(draw);
  if (typeof node !== "object" || node === null) return [];
  const { type, props } = node as ReactElement<{ children?: ReactNode }>;
  if (typeof type === "function") return draw((type as (props: unknown) => ReactNode)(props));
  return [
    ...(typeof type === "string" ? [{ type, props: props as Record<string, unknown> }] : []),
    ...draw(props.children),
  ];
}

function render(
  Component: typeof OmpBackgroundSubagent,
  subagents: StripData["subagents"] = [TAN],
  controls: StripData["controls"] = "attached",
): Host[] {
  const props = {
    agentId: "agent-1",
    item: { type: "plugin", kind: "k", version: 1, data: { controls, subagents } },
    theme: { colors: {} },
    layout: { compact: false, platform: "web" },
  } as unknown as PluginTimelineItemProps<StripData>;
  return draw(<Component {...props} />);
}

const find = (hosts: Host[], label: string) => {
  const found = hosts.find(({ props }) => String(props.accessibilityLabel).startsWith(label));
  if (!found) throw new Error(`Missing ${label}`);
  return found.props as { onPress(): void; onChangeText(text: string): void };
};
const labels = (hosts: Host[]) =>
  hosts.flatMap(({ type, props }) =>
    type === "Pressable" ? [String(props.accessibilityLabel).split(/[ :]/)[0]] : [],
  );

const release = (patch: number, prerelease: string | null = null): Version => ({
  major: 19,
  minor: 9,
  patch,
  prerelease,
});

beforeEach(() => {
  state.provider = "omp";
  state.version = release(2);
  state.strip = undefined;
  state.cancel.mockReset().mockResolvedValue({ cancelled: true });
  state.steer.mockReset().mockResolvedValue({ accepted: true });
});

describe("background subagent row", () => {
  test("offers Steer and Stop for a /tan agent on OMP 19.9.2", () => {
    const hosts = render(OmpBackgroundSubagent);
    expect(labels(hosts)).toEqual(["Steer", "Stop"]);
    expect(hosts.map(({ props }) => props.children)).toContain("tan");
    expect(hosts.map(({ props }) => props.children)).toContain("fix the flaky retry test");
  });

  test("stops and steers only the subagent of the row", async () => {
    find(render(OmpBackgroundSubagent), "Stop").onPress();
    expect(state.cancel).not.toHaveBeenCalled();
    find(render(OmpBackgroundSubagent), "Confirm").onPress();
    await vi.waitFor(() => expect(state.strip).toEqual({ kind: "idle" }));
    expect(state.cancel.mock.calls).toEqual([[{ agentId: "agent-1", subagentId: "FlakyRetry" }]]);

    find(render(OmpBackgroundSubagent), "Steer").onPress();
    find(render(OmpBackgroundSubagent), "Message for tan").onChangeText("skip CI");
    find(render(OmpBackgroundSubagent), "Send").onPress();
    await vi.waitFor(() => expect(state.strip).toEqual({ kind: "idle" }));
    expect(state.steer.mock.calls).toEqual([
      [{ agentId: "agent-1", subagentId: "FlakyRetry", message: "skip CI" }],
    ]);
  });

  test("stays hidden on older or unknown OMP, other providers, and without controls", () => {
    for (const version of [release(1), release(2, "beta.1"), null, undefined]) {
      state.version = version;
      expect(render(OmpBackgroundSubagent)).toEqual([]);
    }
    state.version = release(2);
    expect(render(OmpBackgroundSubagent, [TAN], "reload")).toEqual([]);
    expect(render(OmpBackgroundSubagent, [])).toEqual([]);
    state.provider = "codex";
    expect(render(OmpBackgroundSubagent)).toEqual([]);
  });

  test("a task strip does not depend on the OMP version", () => {
    state.version = release(1);
    expect(labels(render(OmpSubagentStrip))).toEqual(["Steer", "Stop"]);
  });
});
