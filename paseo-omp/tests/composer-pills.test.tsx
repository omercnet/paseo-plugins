import type { PluginClientContext, PluginComposerPillItemProps } from "@getpaseo/plugin/client";
import { describe, expect, test, vi } from "vitest";

const state = vi.hoisted(() => ({ provider: "omp" as string | null }));

vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useMemo: (factory: () => unknown) => factory(),
}));
vi.mock("@getpaseo/plugin/client", () => ({
  useAgent: (_agentId: string, select: (agent: object) => unknown) =>
    state.provider === null
      ? null
      : select({ provider: state.provider, model: "anthropic/example", status: "idle" }),
  useRpc: () => vi.fn(),
  useSettings: () => ({
    status: "ready",
    values: { mcp: true, hub: true, memory: true, quota: true },
  }),
}));
vi.mock("@getpaseo/plugin/client/ui", () => ({ ComposerPill: "ComposerPill" }));
vi.mock("@tanstack/react-query", () => ({
  // Mirrors the shared cache: rows recorded by an OMP agent are visible to every caller.
  useQuery: (options: { queryKey: unknown[] }) =>
    options.queryKey[1] === "providers"
      ? {
          data: {
            providers: [{ id: "omp" }, { id: "omp-team-alpha", store: { profile: "team-alpha" } }],
          },
        }
      : options.queryKey[1] === "quotas"
        ? {
            data: {
              quotas: [
                {
                  provider: "anthropic",
                  accountKey: "account",
                  limitId: "five-hour",
                  email: null,
                  accountId: null,
                  accountService: null,
                  label: "Five hour",
                  windowLabel: "5h",
                  usedFraction: 0.5,
                  status: "ok",
                  resetsAt: null,
                  recordedAt: 1,
                },
              ],
            },
          }
        : { data: undefined },
}));
vi.mock("react-native", () => ({ Text: "Text", View: "View" }));
vi.mock("../client/provider-icon", () => ({ quotaProviderIcon: () => "Gauge" }));
vi.mock("../client/hub-popover", () => ({ HubPopover: () => null }));
vi.mock("../client/mcp-popover", () => ({ McpPopover: () => null }));
vi.mock("../client/memory-popover", () => ({ MemoryPopover: () => null }));

import { registerComposerPills } from "../client/composer-pills";

type Item = { id: string; Component: (props: PluginComposerPillItemProps) => unknown };

function quotaPill(provider: string | null) {
  state.provider = provider;
  const items: Item[] = [];
  registerComposerPills({
    addComposerPillItem: (item: Item) => {
      items.push(item);
      return () => {};
    },
  } as unknown as Pick<PluginClientContext, "addComposerPillItem">);
  const quota = items.find((item) => item.id === "quota");
  if (!quota) throw new Error("Missing quota pill");
  return quota.Component({
    agentId: "agent",
    workspaceId: "workspace",
    theme: { colors: {} },
    openPopover: vi.fn(),
  } as unknown as PluginComposerPillItemProps);
}

describe("quota composer pill", () => {
  test("shows recorded quotas on OMP agents", () => {
    expect(quotaPill("omp")).not.toBeNull();
    expect(quotaPill("omp-team-alpha")).not.toBeNull();
  });

  test("stays hidden on non-OMP agents that share the quota cache", () => {
    expect(quotaPill("codex")).toBeNull();
    expect(quotaPill("claude")).toBeNull();
    expect(quotaPill(null)).toBeNull();
  });
});
