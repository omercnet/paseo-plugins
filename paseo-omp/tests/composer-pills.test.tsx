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
  capabilities: undefined as
    | {
        planMode: boolean;
        extendedContext: boolean;
        advisorsEnabled: boolean;
        advisors: number;
        loop?: { state: "waiting" | "running" | "paused" } | null;
      }
    | undefined,
  save: vi.fn(),
  setPlan: vi.fn(),
  refetch: vi.fn(),
  toast: { show: vi.fn(), error: vi.fn() },
}));

vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useMemo: (factory: () => unknown) => factory(),
  useRef: (current: unknown) => ({ current }),
  useState: (initial: unknown) => [initial, vi.fn()],
}));
vi.mock("@getpaseo/plugin/client", () => ({
  useAgent: (_agentId: string, select: (agent: object) => unknown) =>
    state.provider === null
      ? null
      : select({ provider: state.provider, model: "anthropic/example", status: "idle" }),
  useRpc: (contract: { name: string }) =>
    contract.name === "paseo-omp.save-brief"
      ? state.save
      : contract.name === "paseo-omp.set-plan-mode"
        ? state.setPlan
        : vi.fn(),
  useSettings: () => ({
    status: "ready",
    values: {
      mcp: true,
      hub: true,
      memory: true,
      quota: true,
      brief: true,
      session: true,
      plan: true,
    },
  }),
}));
vi.mock("@getpaseo/plugin/client/ui", () => ({
  ComposerPill: "ComposerPill",
  SettingsAction: "SettingsAction",
  SettingsCard: "SettingsCard",
  SettingsInput: "SettingsInput",
  useToast: () => state.toast,
}));
vi.mock("@tanstack/react-query", () => ({
  useMutation: () => ({ isPending: false, mutateAsync: vi.fn() }),
  // Mirrors the shared cache: rows recorded by an OMP agent are visible to every caller.
  useQuery: (options: { queryKey: unknown[]; enabled?: boolean }) =>
    options.queryKey[1] === "provider-health"
      ? { data: { binary: { version: state.version } } }
      : options.queryKey[1] === "subagent-controls"
        ? { data: state.controls ? { controls: state.controls } : undefined }
        : options.queryKey[1] === "session-capabilities"
          ? // Like the real query, the last answer stays cached after the query is disabled.
            { data: state.capabilities, refetch: state.refetch }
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
vi.mock("../client/popover-frame", () => ({ PopoverFrame: "PopoverFrame" }));
vi.mock("../client/provider-icon", () => ({ quotaProviderIcon: () => "Gauge" }));
vi.mock("../client/hub-popover", () => ({ HubPopover: () => null }));
vi.mock("../client/mcp-popover", () => ({ McpPopover: () => null }));
vi.mock("../client/memory-popover", () => ({ MemoryPopover: () => null }));

import { LoopPopover, registerComposerPills } from "../client/composer-pills";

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

describe("session capability pills", () => {
  const props = (id: string) =>
    (pill(id, "omp") as { props: Record<string, unknown> } | null)?.props;

  const pressPlan = async (): Promise<void> => {
    const element = pill("plan", "omp") as { props: { onPress(): Promise<void> } } | null;
    if (!element) throw new Error("The plan pill is hidden");
    await element.props.onPress();
  };

  beforeEach(() => {
    state.version = { major: 19, minor: 8, patch: 3, prerelease: null };
    state.controls = "attached";
    state.capabilities = {
      planMode: false,
      extendedContext: true,
      advisorsEnabled: true,
      advisors: 2,
    };
    state.setPlan.mockReset();
    state.refetch.mockReset();
    state.toast.show.mockReset();
    state.toast.error.mockReset();
  });

  test("the status pill lists only the capabilities that are on", () => {
    expect(props("session")?.label).toBe("Advisors 2, Extended context");
    state.capabilities = {
      planMode: true,
      extendedContext: false,
      advisorsEnabled: true,
      advisors: 0,
    };
    expect(props("session")?.label).toBe("Plan, Advisors");
    state.capabilities = {
      planMode: false,
      extendedContext: false,
      advisorsEnabled: false,
      advisors: 0,
    };
    expect(pill("session", "omp")).toBeNull();
  });

  test("both pills are hidden below OMP 19.8.3, when not attached, and off OMP", () => {
    for (const id of ["session", "plan"]) {
      expect(pill(id, "omp")).not.toBeNull();
      state.version = { major: 19, minor: 8, patch: 2, prerelease: null };
      expect(pill(id, "omp")).toBeNull();
      state.version = null;
      expect(pill(id, "omp")).toBeNull();
      state.version = { major: 19, minor: 8, patch: 3, prerelease: null };
      for (const controls of ["off", "reload", "wrapped", "unsupported", undefined]) {
        state.controls = controls;
        expect(pill(id, "omp")).toBeNull();
      }
      state.controls = "attached";
      expect(pill(id, "codex")).toBeNull();
    }
  });

  test("the plan pill shows the mode and turns it on", async () => {
    expect(props("plan")?.label).toBe("Plan: off");
    state.setPlan.mockResolvedValue({ planMode: true });
    await pressPlan();
    expect(state.setPlan).toHaveBeenCalledWith({ agentId: "agent", enabled: true });
    expect(state.toast.show).not.toHaveBeenCalled();
    expect(state.refetch).toHaveBeenCalled();
  });

  test("the status pill shows loop state only on OMP 19.8.7+ with controls attached", () => {
    const base = { planMode: false, extendedContext: true, advisorsEnabled: true, advisors: 2 };
    state.capabilities = { ...base, loop: { state: "paused" } };
    expect(props("session")?.label).toBe("Advisors 2, Extended context");
    state.version = { major: 19, minor: 8, patch: 7, prerelease: null };
    expect(props("session")?.label).toBe("Advisors 2, Extended context, Loop: paused");
    state.controls = "off";
    expect(pill("session", "omp")).toBeNull();
  });

  test("the loop view offers Start only while the loop is off", () => {
    state.version = { major: 19, minor: 8, patch: 7, prerelease: null };
    const labels = (node: unknown): string[] => {
      const element = node as { props?: { label?: string; children?: unknown } } | null;
      const children = element?.props?.children;
      return [
        ...(element?.props?.label ? [element.props.label] : []),
        ...(Array.isArray(children) ? children.flatMap(labels) : children ? labels(children) : []),
      ];
    };
    const view = () =>
      LoopPopover({
        agentId: "agent",
        theme: { colors: {} },
        layout: { compact: false },
      } as never);
    const base = { planMode: false, extendedContext: true, advisorsEnabled: true, advisors: 2 };
    state.capabilities = { ...base, loop: null };
    expect(labels(view())).toContain("Arm bounded loop");
    expect(labels(view())).not.toContain("End loop mode");
    for (const loop of ["waiting", "running", "paused"] as const) {
      state.capabilities = { ...base, loop: { state: loop } };
      expect(labels(view())).not.toContain("Arm bounded loop");
      expect(labels(view())).toContain("End loop mode");
    }
  });

  test("both pills drop their cached state once the attachment is lost", () => {
    for (const id of ["session", "plan"]) {
      state.controls = "attached";
      state.capabilities = {
        planMode: true,
        extendedContext: true,
        advisorsEnabled: true,
        advisors: 1,
      };
      expect(pill(id, "omp")).not.toBeNull();
      state.controls = "off";
      expect(pill(id, "omp")).toBeNull();
    }
  });

  test("the plan pill sends one request for presses made while one is in flight", async () => {
    const { promise, resolve: finish } = Promise.withResolvers<{ planMode: boolean }>();
    state.setPlan.mockReturnValue(promise);
    const element = pill("plan", "omp") as { props: { onPress(): Promise<void> } };
    const first = element.props.onPress();
    await element.props.onPress();
    expect(state.setPlan).toHaveBeenCalledTimes(1);
    finish({ planMode: true });
    await first;
    state.setPlan.mockResolvedValue({ planMode: true });
    await element.props.onPress();
    expect(state.setPlan).toHaveBeenCalledTimes(2);
  });

  test("the plan pill turns the mode off when it is on", async () => {
    state.capabilities = {
      planMode: true,
      extendedContext: false,
      advisorsEnabled: false,
      advisors: 0,
    };
    expect(props("plan")?.label).toBe("Plan: on");
    state.setPlan.mockResolvedValue({ planMode: false });
    await pressPlan();
    expect(state.setPlan).toHaveBeenCalledWith({ agentId: "agent", enabled: false });
  });

  test("the plan pill says so when OMP leaves the mode unchanged or the request fails", async () => {
    state.setPlan.mockResolvedValue({ planMode: false });
    await pressPlan();
    expect(state.toast.show).toHaveBeenCalledWith(expect.stringContaining("unchanged"));
    state.setPlan.mockRejectedValue(
      Object.assign(new Error("rpc"), { userMessage: "Not attached" }),
    );
    await pressPlan();
    expect(state.toast.error).toHaveBeenCalledWith("Not attached");
    expect(state.refetch).toHaveBeenCalledTimes(2);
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
