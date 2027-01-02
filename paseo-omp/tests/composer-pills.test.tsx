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
        advisorReviewing?: boolean;
        loop?: { state: "waiting" | "running" | "paused" } | null;
        goal?: { enabled: boolean; mode: string; goal: Record<string, unknown> } | null;
      }
    | undefined,
  save: vi.fn(),
  setPlan: vi.fn(),
  refetch: vi.fn(),
  control: vi.fn(),
  goalControl: vi.fn(),
  open: vi.fn(),
  limit: undefined as string | undefined,
  // Refs of one loop view, kept by call order across renders like useState; null elsewhere.
  refs: null as { current: unknown }[] | null,
  refCalls: 0,
  mutations: [] as Promise<unknown>[],
  toast: { show: vi.fn(), error: vi.fn() },
}));

vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useMemo: (factory: () => unknown) => factory(),
  useRef: (current: unknown) => {
    if (!state.refs) return { current };
    state.refs[state.refCalls] ??= { current };
    return state.refs[state.refCalls++];
  },
  // The loop view's iteration limit is the only state; keep it across renders of one test.
  useState: (initial: string) => [
    state.limit ?? initial,
    (value: string) => {
      state.limit = value;
    },
  ],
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
        : contract.name === "paseo-omp.control-loop"
          ? state.control
          : contract.name === "paseo-omp.control-goal"
            ? state.goalControl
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
  // Runs the callbacks the way react-query does around one mutation.
  useMutation: (options: {
    mutationFn(input: unknown): Promise<unknown>;
    onSuccess(result: unknown, input: unknown): void;
    onError(cause: unknown): void;
    onSettled(): Promise<void>;
  }) => ({
    isPending: false,
    mutateAsync: (input: unknown) => {
      const run = async () => {
        try {
          const result = await options.mutationFn(input);
          options.onSuccess(result, input);
          return result;
        } catch (cause) {
          options.onError(cause);
          throw cause;
        } finally {
          await options.onSettled();
        }
      };
      const mutation = run();
      state.mutations.push(mutation);
      return mutation;
    },
  }),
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

import { GoalControls, registerComposerPills, SessionPopover } from "../client/composer-pills";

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
    openPopover: state.open,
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
    state.refs = null;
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
      planMode: false,
      extendedContext: true,
      advisorsEnabled: true,
      advisors: 2,
      advisorReviewing: true,
    };
    expect(props("session")?.label).toBe("Advisors 2, reviewing, Extended context");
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
      SessionPopover({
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

  describe("loop view", () => {
    type Node = { type?: unknown; props?: { label?: string; children?: unknown } };
    const walk = (node: unknown): Node[] => {
      if (Array.isArray(node)) return node.flatMap(walk);
      if (!node || typeof node !== "object") return [];
      const element = node as Node;
      return [element, ...walk(element.props?.children)];
    };
    const view = () => {
      state.refCalls = 0;
      return SessionPopover({
        agentId: "agent",
        theme: { colors: {} },
        layout: { compact: false },
      } as never);
    };
    const strings = (node: unknown): string[] => {
      if (typeof node === "string") return [node];
      if (Array.isArray(node)) return node.flatMap(strings);
      if (!node || typeof node !== "object") return [];
      return strings((node as Node).props?.children);
    };
    const text = () => strings(view()).join(" ");
    const field = (type: string, label: string) => {
      const found = walk(view()).find((node) => node.type === type && node.props?.label === label);
      if (!found) throw new Error(`Missing ${type} ${label}`);
      return found.props as {
        onPress(): void;
        onChangeText(value: string): void;
        disabled?: boolean;
      };
    };
    const start = () => field("SettingsAction", "Arm bounded loop");
    const stop = () => field("SettingsAction", "End loop mode");
    const base = { planMode: false, extendedContext: true, advisorsEnabled: true, advisors: 2 };
    // Every mutation the view started, including its refetch, has finished.
    const settle = () => Promise.allSettled(state.mutations);

    beforeEach(() => {
      state.refs = [];
      state.mutations = [];
      state.version = { major: 19, minor: 8, patch: 7, prerelease: null };
      state.limit = undefined;
      state.control.mockReset();
      state.open.mockReset();
      state.capabilities = { ...base, loop: null };
    });

    test("the status pill opens the loop view", () => {
      (props("session") as unknown as { onPress(): void }).onPress();
      expect(state.open).toHaveBeenCalledWith(SessionPopover);
    });

    test("the status pill does not open it when the version has no loop controls", () => {
      state.version = { major: 19, minor: 8, patch: 3, prerelease: null };
      (props("session") as unknown as { onPress(): void }).onPress();
      expect(state.open).not.toHaveBeenCalled();
    });

    test("Start sends the bounded start with the default limit and confirms it", async () => {
      state.control.mockResolvedValue({ loop: { state: "waiting" } });
      start().onPress();
      await settle();
      expect(state.control).toHaveBeenCalledWith({
        agentId: "agent",
        action: "start",
        iterations: 10,
      });
      expect(state.toast.show).toHaveBeenCalledWith("Loop armed for the next prompt", {
        variant: "success",
      });
      expect(state.refetch).toHaveBeenCalled();
    });

    test("Start sends the limit the user typed", async () => {
      state.control.mockResolvedValue({ loop: { state: "waiting" } });
      field("SettingsInput", "Iteration limit").onChangeText("3");
      expect(start().disabled).toBe(false);
      start().onPress();
      await settle();
      expect(state.control).toHaveBeenCalledWith({
        agentId: "agent",
        action: "start",
        iterations: 3,
      });
    });

    test.each(["0", "", "abc", "1001", "2.5"])(
      "Start is refused for the limit %j",
      async (value) => {
        field("SettingsInput", "Iteration limit").onChangeText(value);
        expect(start().disabled).toBe(true);
        start().onPress();
        await settle();
        expect(state.control).not.toHaveBeenCalled();
      },
    );

    test("Start says so when OMP leaves the loop off", async () => {
      state.control.mockResolvedValue({ loop: null });
      start().onPress();
      await settle();
      expect(state.toast.error).toHaveBeenCalledWith("OMP left loop mode unchanged");
      expect(state.toast.show).not.toHaveBeenCalled();
    });

    test("Stop sends stop and confirms it", async () => {
      state.capabilities = { ...base, loop: { state: "running" } };
      state.control.mockResolvedValue({ loop: null });
      stop().onPress();
      await settle();
      expect(state.control).toHaveBeenCalledWith({ agentId: "agent", action: "stop" });
      expect(state.toast.show).toHaveBeenCalledWith("Loop stopped", { variant: "success" });
      expect(state.refetch).toHaveBeenCalled();
    });

    test("Stop says so when OMP keeps the loop on", async () => {
      state.capabilities = { ...base, loop: { state: "running" } };
      state.control.mockResolvedValue({ loop: { state: "running" } });
      stop().onPress();
      await settle();
      expect(state.toast.error).toHaveBeenCalledWith("OMP left loop mode unchanged");
    });

    test("request failures show the plugin's error text and refresh the state", async () => {
      state.control.mockRejectedValue(
        Object.assign(new Error("rpc"), { userMessage: "Not attached" }),
      );
      start().onPress();
      await settle();
      expect(state.toast.error).toHaveBeenCalledWith("Not attached");
      expect(state.refetch).toHaveBeenCalled();
      state.capabilities = { ...base, loop: { state: "running" } };
      state.control.mockClear();
      stop().onPress();
      await settle();
      // The failed Start released its guard, so the Stop was sent.
      expect(state.control).toHaveBeenCalledWith({ agentId: "agent", action: "stop" });
      expect(state.toast.error).toHaveBeenCalledTimes(2);
    });

    test("Start is not offered, and cannot be sent, while a loop is active", async () => {
      state.capabilities = { ...base, loop: { state: "paused" } };
      expect(() => start()).toThrow("Missing SettingsAction");
      expect(() => field("SettingsInput", "Iteration limit")).toThrow("Missing SettingsInput");
      expect(text()).toContain("paused");
    });

    test("one request at a time", async () => {
      const { promise, resolve } = Promise.withResolvers<{ loop: object }>();
      state.control.mockReturnValue(promise);
      const action = start();
      action.onPress();
      action.onPress();
      expect(state.control).toHaveBeenCalledTimes(1);
      resolve({ loop: { state: "waiting" } });
      await settle();
    });

    test("shows the remaining budget and the loop condition", () => {
      state.capabilities = {
        ...base,
        loop: {
          state: "running",
          limit: { kind: "iterations", remaining: 4, initial: 10 },
          condition: { until: true, command: "npm test" },
        },
      } as never;
      expect(text()).toContain("4 of 10 iterations remaining");
      expect(text()).toContain("npm test");
      state.capabilities = {
        ...base,
        loop: { state: "running", limit: { kind: "duration", durationMs: 60_000, deadlineMs: 0 } },
      } as never;
      expect(text()).toContain("60s limit");
    });

    test("shows no data while the controls are detached", () => {
      state.controls = "off";
      expect(text()).toContain("unavailable");
    });
  });

  describe("goal controls", () => {
    type Node = { type?: unknown; props?: Record<string, unknown> };
    const walk = (node: unknown): Node[] => {
      if (Array.isArray(node)) return node.flatMap(walk);
      if (!node || typeof node !== "object") return [];
      const element = node as Node;
      return [element, ...walk(element.props?.children)];
    };
    const strings = (node: unknown): string[] => {
      if (typeof node === "string") return [node];
      if (Array.isArray(node)) return node.flatMap(strings);
      if (!node || typeof node !== "object") return [];
      return strings((node as Node).props?.children);
    };
    const base = { planMode: false, extendedContext: true, advisorsEnabled: true, advisors: 2 };
    const goal = (status: string) => ({
      enabled: status === "active",
      mode: "active",
      goal: {
        status,
        objective: "ship it",
        tokenBudget: 5000,
        tokensUsed: 1200,
        timeUsedSeconds: 41.6,
      },
    });
    const theme = { colors: { foreground: "f", foregroundMuted: "m" } } as never;
    const view = (status: string) => {
      state.refs = [];
      state.refCalls = 0;
      return GoalControls({ agentId: "agent", goal: goal(status), theme, refetch: state.refetch });
    };
    const action = (status: string, label: string) => {
      const found = walk(view(status)).find(
        (node) => node.type === "SettingsAction" && node.props?.label === label,
      );
      if (!found) throw new Error(`Missing ${label}`);
      return found.props as { onPress(): void };
    };
    const settle = () => Promise.allSettled(state.mutations);

    beforeEach(() => {
      state.refs = [];
      state.mutations = [];
      state.version = { major: 19, minor: 8, patch: 7, prerelease: null };
      state.limit = undefined;
      state.goalControl.mockReset();
      state.open.mockReset();
      state.capabilities = { ...base, loop: null, goal: goal("active") };
    });

    test("the status pill shows the goal only on OMP 19.8.7+ with controls attached", () => {
      expect(props("session")?.label).toBe("Advisors 2, Extended context, Loop: off, Goal: active");
      state.capabilities = { ...base, loop: null, goal: null };
      expect(props("session")?.label).toBe("Advisors 2, Extended context, Loop: off");
      state.capabilities = { ...base, loop: null, goal: goal("paused") };
      state.version = { major: 19, minor: 8, patch: 6, prerelease: null };
      expect(props("session")?.label).toBe("Advisors 2, Extended context");
      state.version = { major: 19, minor: 8, patch: 7, prerelease: null };
      state.controls = "off";
      expect(pill("session", "omp")).toBeNull();
    });

    test("the session view shows the goal controls only while a goal exists", () => {
      const render = () =>
        walk(SessionPopover({ agentId: "agent", theme, layout: { compact: false } } as never));
      expect(render().some((node) => node.type === GoalControls)).toBe(true);
      state.capabilities = { ...base, loop: null, goal: null };
      expect(render().some((node) => node.type === GoalControls)).toBe(false);
    });

    test("shows the objective and usage", () => {
      const text = strings(view("active")).join(" ");
      expect(text).toContain("active");
      expect(text).toContain("ship it");
      expect(text).toContain("1,200 of 5,000 tokens, 42s");
    });

    test("offers Pause on an active goal, Resume on a paused one, and Drop on both", () => {
      expect(() => action("active", "Pause goal")).not.toThrow();
      expect(() => action("active", "Resume goal")).toThrow("Missing");
      expect(() => action("paused", "Resume goal")).not.toThrow();
      expect(() => action("paused", "Pause goal")).toThrow("Missing");
      expect(() => action("budget-limited", "Pause goal")).toThrow("Missing");
      expect(() => action("budget-limited", "Resume goal")).toThrow("Missing");
      expect(() => action("budget-limited", "Drop goal")).not.toThrow();
    });

    test.each([
      ["active", "Pause goal", "pause", "paused", "Goal paused"],
      ["paused", "Resume goal", "resume", "active", "Goal resumed"],
    ])(
      "%s: %s sends only the named action and confirms it",
      async (status, label, name, after, message) => {
        state.goalControl.mockResolvedValue({ goal: goal(after) });
        action(status, label).onPress();
        await settle();
        expect(state.goalControl).toHaveBeenCalledWith({ agentId: "agent", action: name });
        expect(state.toast.show).toHaveBeenCalledWith(message, { variant: "success" });
        expect(state.refetch).toHaveBeenCalled();
      },
    );

    test("Drop is confirmed only when the goal is gone", async () => {
      state.goalControl.mockResolvedValue({ goal: null });
      action("active", "Drop goal").onPress();
      await settle();
      expect(state.goalControl).toHaveBeenCalledWith({ agentId: "agent", action: "drop" });
      expect(state.toast.show).toHaveBeenCalledWith("Goal dropped", { variant: "success" });
      state.toast.show.mockClear();
      state.goalControl.mockResolvedValue({ goal: goal("active") });
      action("active", "Drop goal").onPress();
      await settle();
      expect(state.toast.show).not.toHaveBeenCalled();
      expect(state.toast.error).toHaveBeenCalledWith("OMP left the goal unchanged");
    });

    test("says so when OMP leaves the status unchanged, and reports a failed request", async () => {
      state.goalControl.mockResolvedValue({ goal: goal("active") });
      action("active", "Pause goal").onPress();
      await settle();
      expect(state.toast.error).toHaveBeenCalledWith("OMP left the goal unchanged");
      state.toast.error.mockClear();
      state.goalControl.mockRejectedValue(new Error("boom"));
      action("active", "Pause goal").onPress();
      await settle();
      expect(state.toast.error).toHaveBeenCalledTimes(1);
      expect(state.refetch).toHaveBeenCalled();
    });

    test("one request at a time", async () => {
      const { promise, resolve } = Promise.withResolvers<{ goal: unknown }>();
      state.goalControl.mockReturnValue(promise);
      const press = action("active", "Pause goal");
      press.onPress();
      press.onPress();
      expect(state.goalControl).toHaveBeenCalledTimes(1);
      resolve({ goal: goal("paused") });
      await settle();
    });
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
