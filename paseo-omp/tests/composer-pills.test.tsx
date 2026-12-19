import type { PluginClientContext, PluginComposerPillItemProps } from "@getpaseo/plugin/client";
import { beforeEach, describe, expect, test, vi } from "vitest";

const state = vi.hoisted(() => ({
  provider: "omp" as string | null,
  version: { major: 19, minor: 8, patch: 3, prerelease: null } as {
    major: number;
    minor: number;
    patch: number;
    prerelease: string | null;
  } | null,
  controls: "attached" as string | undefined,
  save: vi.fn(),
  toast: { show: vi.fn(), error: vi.fn() },
}));

vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useMemo: (factory: () => unknown) => factory(),
}));
vi.mock("@getpaseo/plugin/client", () => ({
  useAgent: (_agentId: string, select: (agent: object) => unknown) =>
    state.provider === null
      ? null
      : select({ provider: state.provider, model: "anthropic/example", status: "idle" }),
  useRpc: (contract: { name: string }) =>
    contract.name === "paseo-omp.save-brief" ? state.save : vi.fn(),
  useSettings: () => ({
    status: "ready",
    values: {
      mcp: true,
      hub: true,
      memory: true,
      quota: true,
      brief: true,
    },
  }),
}));
vi.mock("@getpaseo/plugin/client/ui", () => ({
  ComposerPill: "ComposerPill",
  useToast: () => state.toast,
}));
vi.mock("@tanstack/react-query", () => ({
  // Mirrors the shared cache: rows recorded by an OMP agent are visible to every caller.
  useQuery: (options: { queryKey: unknown[] }) =>
    options.queryKey[1] === "provider-health"
      ? { data: { binary: { version: state.version } } }
      : options.queryKey[1] === "subagent-controls"
        ? { data: state.controls ? { controls: state.controls } : undefined }
        : options.queryKey[1] === "providers"
          ? {
              data: {
                providers: [
                  { id: "omp" },
                  { id: "omp-team-alpha", store: { profile: "team-alpha" } },
                ],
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

function pill(id: string, provider: string | null) {
  state.provider = provider;
  const items: Item[] = [];
  registerComposerPills({
    addComposerPillItem: (item: Item) => {
      items.push(item);
      return () => {};
    },
  } as unknown as Pick<PluginClientContext, "addComposerPillItem">);
  const found = items.find((item) => item.id === id);
  if (!found) throw new Error(`Missing ${id} pill`);
  return found.Component({
    agentId: "agent",
    workspaceId: "workspace",
    theme: { colors: {} },
    openPopover: vi.fn(),
  } as unknown as PluginComposerPillItemProps);
}

const quotaPill = (provider: string | null) => pill("quota", provider);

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

describe("brief composer pill", () => {
  const press = async (): Promise<void> => {
    const element = pill("brief", "omp") as { props: { onPress(): Promise<void> } } | null;
    if (!element) throw new Error("The brief pill is hidden");
    await element.props.onPress();
  };

  beforeEach(() => {
    state.version = { major: 19, minor: 8, patch: 3, prerelease: null };
    state.controls = "attached";
    state.save.mockReset();
    state.toast.show.mockReset();
    state.toast.error.mockReset();
  });

  test("saves a brief for the agent and shows the saved path", async () => {
    state.save.mockResolvedValue({ savedPath: "/sessions/artifacts/1.md" });
    await press();
    expect(state.save).toHaveBeenCalledWith({ agentId: "agent" });
    expect(state.toast.show).toHaveBeenCalledWith("Brief saved to /sessions/artifacts/1.md", {
      variant: "success",
    });
  });

  test("says so when OMP has no task to brief", async () => {
    state.save.mockResolvedValue({ savedPath: null });
    await press();
    expect(state.toast.show).toHaveBeenCalledWith(
      "No brief saved: the session has no recorded task yet.",
    );
    expect(state.toast.error).not.toHaveBeenCalled();
  });

  test("shows the plugin's error text when the request fails", async () => {
    state.save.mockRejectedValue(Object.assign(new Error("rpc"), { userMessage: "Not attached" }));
    await press();
    expect(state.toast.error).toHaveBeenCalledWith("Not attached");
  });

  test("is hidden below OMP 19.8.3, without controls, and off OMP", () => {
    expect(pill("brief", "omp")).not.toBeNull();
    state.version = { major: 19, minor: 8, patch: 2, prerelease: null };
    expect(pill("brief", "omp")).toBeNull();
    state.version = null;
    expect(pill("brief", "omp")).toBeNull();
    state.version = { major: 19, minor: 8, patch: 3, prerelease: null };
    expect(pill("brief", "codex")).toBeNull();
  });

  test.each(["off", "reload", "wrapped", "unsupported", undefined])(
    "is hidden for an agent whose controls status is %s",
    (controls) => {
      state.controls = controls;
      expect(pill("brief", "omp")).toBeNull();
    },
  );
});
