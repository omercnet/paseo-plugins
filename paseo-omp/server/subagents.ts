import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { RpcInput, RpcOutput } from "@getpaseo/plugin";
import type {
  PluginHookContext,
  PluginServerContext,
  PluginSettingsState,
} from "@getpaseo/plugin/server";
import { z } from "zod";
import { controlOmpGoal, OmpGoalStateSchema } from "../shared/goal";
import { controlOmpLoop, OmpLoopStateSchema } from "../shared/loop";
import {
  cancelOmpSubagent,
  getOmpSessionCapabilities,
  getOmpSubagentControls,
  MAX_OMP_SUBAGENT_STRIP_ENTRIES,
  OMP_BACKGROUND_SUBAGENT_KIND,
  OMP_BRIEF_PATH_MAX_LENGTH,
  OMP_SUBAGENT_DESCRIPTION_MAX_LENGTH,
  OMP_SUBAGENT_STRIP_KIND,
  type OmpSubagentControls,
  type OmpSubagentStrip,
  saveOmpBrief,
  setOmpPlanMode,
  steerOmpSubagent,
  subagentControlSettings,
} from "../shared/subagents";
import { SerialMutationQueue } from "./mutation-queue";
import { isOmpProviderId } from "./omp-providers";
import {
  OMP_GET_STATE,
  OMP_LOCAL_HANDOFF,
  type OmpProxyCommand,
  OmpProxyTimeoutError,
  OmpRpcControlServer,
  ompPlanCommand,
} from "./omp-rpc-control";
import { installOmpRpcProxy, type OmpRpcProxyFiles, ompRpcProxyFiles } from "./omp-rpc-proxy";
import { paseoHomeDir } from "./paths";
import { OmpPublicError } from "./security";

type Paseo = PluginHookContext["paseo"];
type Strip = OmpSubagentStrip["subagents"];

const MAX_ANCHORS = 64;
const ROSTER_REFRESH_DELAY_MS = 300;

/** Paseo's native `omp` maps OMP's `task` tool to a `sub_agent` card; nothing else. */
const TaskCallSchema = z.object({
  type: z.literal("tool_call"),
  name: z.literal("task"),
  callId: z.string().min(1).max(256),
  status: z.string(),
  detail: z.object({
    type: z.literal("sub_agent"),
    subAgentType: z.string().optional(),
    description: z.string().optional(),
  }),
});
const TimelineEventSchema = z.object({
  event: z.object({ type: z.literal("timeline"), item: z.unknown() }),
});

/** OMP's `get_subagents` answer, reduced to what a strip shows. */
const RosterSchema = z.object({
  subagents: z
    .array(
      z.object({
        id: z.string().min(1).max(256),
        agent: z.string().min(1),
        description: z.string().optional(),
        assignment: z.string().optional(),
        status: z.string(),
        parentToolCallId: z.string().optional(),
      }),
    )
    .max(1_024),
});
type RosterEntry = z.infer<typeof RosterSchema>["subagents"][number];

/** A subagent no tool call started, such as OMP's `/tan` agent. It can outlive the turn. */
const isBackground = (entry: RosterEntry) => entry.parentToolCallId === undefined;

interface Anchor {
  agent: string;
  description: string | null;
  since: number;
  running: boolean;
}

interface AgentStrips {
  anchors: Map<string, Anchor>;
  live: RosterEntry[];
  firstSeen: Map<string, number>;
  /** Background subagents whose row is showing. */
  background: Set<string>;
  published: Map<string, string>;
  /** Counts roster requests, so only the latest one's answer lands. */
  rosterRequests: number;
  /** A roster refresh is due or unanswered. */
  checking: boolean;
  append: Promise<void>;
  /** Set while a turn runs. */
  unsubscribe?: () => void;
  refresh?: ReturnType<typeof setTimeout>;
}

export interface OmpSubagentChannel {
  controls(agentId: string): OmpSubagentControls;
  request(agentId: string, command: OmpProxyCommand): Promise<unknown> | undefined;
}

const text = (value: string | undefined, limit: number) => {
  const trimmed = value?.trim();
  return trimmed ? trimmed.slice(0, limit) : null;
};

/**
 * Publishes one plugin row per `task` call of an OMP agent's turn, listing its running subagents.
 * The calls come from Paseo's own timeline; when the plugin's proxy runs the agent's OMP process,
 * OMP's roster adds every subagent of the call with the handle that steers or stops it. A live
 * subagent without a parent call gets its own row, and is watched until it finishes.
 */
export class OmpSubagentStrips {
  private readonly agents = new Map<string, AgentStrips>();

  constructor(
    private readonly paseo: () => Paseo | undefined,
    private readonly channel: OmpSubagentChannel,
    private readonly now: () => number = Date.now,
  ) {}

  async observe(agentId: string): Promise<void> {
    const paseo = this.paseo();
    if (!paseo) return;
    const state = this.agents.get(agentId) ?? this.watch(agentId);
    if (state.unsubscribe) return;
    const subscription = paseo.agents
      .ref(agentId)
      .timeline.subscribe((event) => this.timelineEvent(agentId, event));
    state.unsubscribe = subscription;
    // A rejection that lands after the turn ended must leave a newer turn's watch alone.
    await subscription.ready.catch(() => {
      if (this.agents.get(agentId) === state && state.unsubscribe === subscription)
        this.endTurn(agentId, state);
    });
  }

  /** The turn ended: task rows empty out, and only live background subagents stay watched. */
  finish(agentId: string): void {
    const state = this.agents.get(agentId);
    if (!state) return;
    for (const anchor of state.anchors.values()) anchor.running = false;
    state.live = state.live.filter(isBackground);
    this.publish(agentId, state);
    this.endTurn(agentId, state);
  }

  /** The agent's proxy is gone, so its background subagents can no longer be reached. */
  detached(agentId: string): void {
    const state = this.agents.get(agentId);
    if (!state) return;
    this.dropBackground(agentId, state);
    if (!state.unsubscribe) this.forget(agentId);
  }

  close(agentId: string): void {
    this.detached(agentId);
    this.finish(agentId);
  }

  /** OMP reported subagent activity, or the agent's proxy connected. */
  rosterChanged(agentId: string): void {
    // A `/tan` agent can start after the turn that asked for it ended.
    const state =
      this.agents.get(agentId) ??
      (this.channel.controls(agentId) === "attached" ? this.watch(agentId) : undefined);
    if (!state || state.refresh) return;
    state.checking = true;
    state.refresh = setTimeout(() => {
      state.refresh = undefined;
      void this.refreshRoster(agentId, state);
    }, ROSTER_REFRESH_DELAY_MS);
  }

  clear(): void {
    for (const agentId of [...this.agents.keys()]) this.forget(agentId);
  }

  private watch(agentId: string): AgentStrips {
    const state: AgentStrips = {
      anchors: new Map(),
      live: [],
      firstSeen: new Map(),
      background: new Set(),
      published: new Map(),
      rosterRequests: 0,
      checking: false,
      append: Promise.resolve(),
    };
    this.agents.set(agentId, state);
    return state;
  }

  private endTurn(agentId: string, state: AgentStrips): void {
    state.unsubscribe?.();
    state.unsubscribe = undefined;
    state.anchors.clear();
    this.forgetIfIdle(agentId, state);
  }

  private forgetIfIdle(agentId: string, state: AgentStrips): void {
    if (state.unsubscribe) return;
    const attached = this.channel.controls(agentId) === "attached";
    if (!attached || !(state.checking || state.live.some(isBackground))) this.forget(agentId);
  }

  private forget(agentId: string): void {
    const state = this.agents.get(agentId);
    if (!state) return;
    this.agents.delete(agentId);
    clearTimeout(state.refresh);
    state.unsubscribe?.();
  }

  private timelineEvent(agentId: string, event: unknown): void {
    const state = this.agents.get(agentId);
    const timeline = TimelineEventSchema.safeParse(event);
    if (!state || !timeline.success) return;
    const call = TaskCallSchema.safeParse(timeline.data.event.item);
    if (!call.success) return;
    const { callId, status, detail } = call.data;
    const anchor = state.anchors.get(callId);
    if (!anchor && state.anchors.size >= MAX_ANCHORS) return;
    state.anchors.set(callId, {
      agent: text(detail.subAgentType, 256) ?? "task",
      description: text(detail.description, OMP_SUBAGENT_DESCRIPTION_MAX_LENGTH),
      since: anchor?.since ?? this.now(),
      running: status === "running",
    });
    this.publish(agentId, state);
    this.rosterChanged(agentId);
  }

  private async refreshRoster(agentId: string, state: AgentStrips): Promise<void> {
    const request = ++state.rosterRequests;
    const reply = await this.channel
      .request(agentId, { type: "get_subagents" })
      ?.catch(() => undefined);
    if (this.agents.get(agentId) !== state || request !== state.rosterRequests) return;
    state.checking = state.refresh !== undefined;
    const roster = RosterSchema.safeParse(reply);
    if (!roster.success) {
      // Without an answer nothing says when a background subagent ends; OMP's next event restores it.
      this.dropBackground(agentId, state);
      this.forgetIfIdle(agentId, state);
      return;
    }
    state.live = roster.data.subagents.filter(
      (entry) => entry.status === "running" || entry.status === "pending",
    );
    for (const entry of state.live) {
      if (!state.firstSeen.has(entry.id)) state.firstSeen.set(entry.id, this.now());
    }
    this.publish(agentId, state);
    this.forgetIfIdle(agentId, state);
  }

  private dropBackground(agentId: string, state: AgentStrips): void {
    state.live = state.live.filter((entry) => !isBackground(entry));
    this.publishBackground(agentId, state);
  }

  private row(state: AgentStrips, entry: RosterEntry, since: number): Strip[number] {
    return {
      id: entry.id,
      handle: entry.id,
      agent: text(entry.agent, 256) ?? "subagent",
      description: text(entry.description, OMP_SUBAGENT_DESCRIPTION_MAX_LENGTH),
      runningSince: state.firstSeen.get(entry.id) ?? since,
    };
  }

  private rows(state: AgentStrips, callId: string, anchor: Anchor): Strip {
    const children = state.live.filter((entry) => entry.parentToolCallId === callId);
    if (children.length > 0) {
      return children
        .slice(0, MAX_OMP_SUBAGENT_STRIP_ENTRIES)
        .map((entry) => this.row(state, entry, anchor.since));
    }
    if (!anchor.running) return [];
    return [
      {
        id: `task:${callId}`,
        handle: null,
        agent: anchor.agent,
        description: anchor.description,
        runningSince: anchor.since,
      },
    ];
  }

  private publish(agentId: string, state: AgentStrips): void {
    for (const [callId, anchor] of state.anchors) {
      this.publishStrip(
        agentId,
        state,
        OMP_SUBAGENT_STRIP_KIND,
        `omp:subagents:${callId}`,
        this.rows(state, callId, anchor),
      );
    }
    this.publishBackground(agentId, state);
  }

  private publishBackground(agentId: string, state: AgentStrips): void {
    const live = state.live.filter(isBackground).slice(0, MAX_OMP_SUBAGENT_STRIP_ENTRIES);
    const rows = new Map<string, Strip>([...state.background].map((id) => [id, []]));
    for (const entry of live) {
      const description = entry.description ?? entry.assignment;
      rows.set(entry.id, [this.row(state, { ...entry, description }, this.now())]);
    }
    state.background = new Set(live.map((entry) => entry.id));
    for (const [id, subagents] of rows) {
      this.publishStrip(
        agentId,
        state,
        OMP_BACKGROUND_SUBAGENT_KIND,
        `omp:background-subagent:${id}`,
        subagents,
      );
    }
  }

  private publishStrip(
    agentId: string,
    state: AgentStrips,
    kind: string,
    id: string,
    subagents: Strip,
  ): void {
    const paseo = this.paseo();
    if (!paseo) return;
    const data: OmpSubagentStrip = { controls: this.channel.controls(agentId), subagents };
    const payload = JSON.stringify(data);
    const previous = state.published.get(id);
    if (previous === payload || (previous === undefined && subagents.length === 0)) return;
    state.published.set(id, payload);
    state.append = state.append
      .then(() =>
        paseo.agents
          .ref(agentId)
          .timeline.append({ type: "plugin", id, kind, version: 1, data })
          .then(() => undefined),
      )
      .catch((error: unknown) => {
        console.error("paseo-omp: could not update a subagent strip", error);
      });
  }
}

type SubagentOperation = "cancel" | "steer" | "brief" | "state" | "plan" | "loop" | "goal";

const OPERATION_FAILURES: Record<SubagentOperation, string> = {
  cancel: "OMP could not cancel the subagent",
  steer: "OMP did not accept the message. The subagent may have finished or refused it",
  brief: "OMP could not save the brief. This agent may need to be reopened after a plugin update",
  state: "OMP could not report the session state",
  plan: "OMP could not change plan mode",
  loop: "OMP could not change loop mode",
  goal: "OMP could not change the goal",
};

// A timed-out request is not withdrawn from OMP, so its outcome is unknown rather than failed.
const OPERATION_TIMEOUTS: Record<SubagentOperation, string> = {
  cancel: "OMP did not confirm the cancellation in time. Check the subagent before retrying",
  steer: "OMP did not confirm delivery in time. The subagent may still receive the message",
  brief: "OMP did not confirm the brief in time. It may still be saved",
  state: "OMP did not report the session state in time",
  plan: "OMP did not confirm plan mode in time. It may still change",
  loop: "OMP did not confirm loop mode in time. Check its state before retrying",
  goal: "OMP did not confirm the goal change in time. Check its state before retrying",
};

async function sendToOmp(
  channel: OmpSubagentChannel,
  agentId: string,
  operation: SubagentOperation,
  command: OmpProxyCommand,
): Promise<unknown> {
  const reply = channel.request(agentId, command);
  if (!reply) throw new OmpPublicError("Subagent controls are not attached to this agent");
  try {
    return await reply;
  } catch (error) {
    if (error instanceof OmpProxyTimeoutError)
      throw new OmpPublicError(OPERATION_TIMEOUTS[operation]);
    // OMP's own error text is never forwarded; it can echo arbitrary subagent output.
    throw new OmpPublicError(OPERATION_FAILURES[operation]);
  }
}

export async function resolveCancelOmpSubagent(
  input: RpcInput<typeof cancelOmpSubagent>,
  channel: OmpSubagentChannel,
): Promise<RpcOutput<typeof cancelOmpSubagent>> {
  const reply = await sendToOmp(channel, input.agentId, "cancel", {
    type: "cancel_subagent",
    subagentId: input.subagentId,
  });
  const result = z.object({ cancelled: z.boolean() }).safeParse(reply);
  if (!result.success) throw new OmpPublicError(OPERATION_FAILURES.cancel);
  return { cancelled: result.data.cancelled };
}

export async function resolveSteerOmpSubagent(
  input: RpcInput<typeof steerOmpSubagent>,
  channel: OmpSubagentChannel,
): Promise<RpcOutput<typeof steerOmpSubagent>> {
  await sendToOmp(channel, input.agentId, "steer", {
    type: "steer_subagent",
    subagentId: input.subagentId,
    message: input.message,
  });
  return { accepted: true };
}

export async function resolveSaveOmpBrief(
  input: RpcInput<typeof saveOmpBrief>,
  channel: OmpSubagentChannel,
): Promise<RpcOutput<typeof saveOmpBrief>> {
  const reply = await sendToOmp(channel, input.agentId, "brief", OMP_LOCAL_HANDOFF);
  const result = z
    .object({ savedPath: z.string().min(1).max(OMP_BRIEF_PATH_MAX_LENGTH) })
    .nullable()
    .safeParse(reply);
  if (!result.success) throw new OmpPublicError(OPERATION_FAILURES.brief);
  return { savedPath: result.data?.savedPath ?? null };
}

const SessionStateSchema = z.object({
  planModeEnabled: z.boolean(),
  extendedContextEnabled: z.boolean(),
  advisorEnabled: z.boolean(),
  advisors: z.array(
    z.object({
      model: z.unknown().optional(),
      reviewing: z.boolean().optional().catch(undefined),
    }),
  ),
  loop: OmpLoopStateSchema.nullable().optional(),
  goal: OmpGoalStateSchema.nullable().optional(),
});

async function readSessionState(channel: OmpSubagentChannel, agentId: string) {
  const state = SessionStateSchema.safeParse(
    await sendToOmp(channel, agentId, "state", OMP_GET_STATE),
  );
  if (!state.success) throw new OmpPublicError(OPERATION_FAILURES.state);
  return state.data;
}

export async function resolveGetOmpSessionCapabilities(
  input: RpcInput<typeof getOmpSessionCapabilities>,
  channel: OmpSubagentChannel,
): Promise<RpcOutput<typeof getOmpSessionCapabilities>> {
  const state = await readSessionState(channel, input.agentId);
  return {
    planMode: state.planModeEnabled,
    extendedContext: state.extendedContextEnabled,
    advisorsEnabled: state.advisorEnabled,
    advisors: state.advisors.filter((advisor) => advisor.model).length,
    ...(state.advisors.some((advisor) => advisor.model && advisor.reviewing)
      ? { advisorReviewing: true }
      : {}),
    ...(state.loop !== undefined ? { loop: state.loop } : {}),
    ...(state.goal !== undefined ? { goal: state.goal } : {}),
  };
}

/** OMP answers a refused `/plan` with text, not an error, so the answer is the mode read back. */
export async function resolveSetOmpPlanMode(
  input: RpcInput<typeof setOmpPlanMode>,
  channel: OmpSubagentChannel,
): Promise<RpcOutput<typeof setOmpPlanMode>> {
  await sendToOmp(channel, input.agentId, "plan", ompPlanCommand(input.enabled));
  const state = await readSessionState(channel, input.agentId);
  return { planMode: state.planModeEnabled };
}

// OMP has no compare-and-set for loop or goal mode, so one agent's state read and command are one step.
const modeQueues = new Map<string, { queue: SerialMutationQueue; pending: number }>();

function serializeModeChange<T>(agentId: string, operation: () => Promise<T>): Promise<T> {
  const entry = modeQueues.get(agentId) ?? { queue: new SerialMutationQueue(), pending: 0 };
  modeQueues.set(agentId, entry);
  entry.pending += 1;
  return entry.queue.run(operation).finally(() => {
    entry.pending -= 1;
    if (entry.pending === 0) modeQueues.delete(agentId);
  });
}

export async function resolveControlOmpLoop(
  input: RpcInput<typeof controlOmpLoop>,
  channel: OmpSubagentChannel,
): Promise<RpcOutput<typeof controlOmpLoop>> {
  const command = controlOmpLoop.input.parse(input);
  if (channel.controls(command.agentId) !== "attached")
    throw new OmpPublicError("Subagent controls are not attached to this agent");
  return serializeModeChange(command.agentId, async () => {
    const before = await readSessionState(channel, command.agentId);
    if (before.loop === undefined)
      throw new OmpPublicError("Loop controls require OMP 19.8.7 or newer");
    // OMP treats a count on an enabled loop as off, not a budget update.
    if (command.action === "start" && before.loop !== null)
      throw new OmpPublicError("Stop the current loop before setting a new limit");
    await sendToOmp(channel, command.agentId, "loop", {
      type: "prompt",
      message: command.action === "stop" ? "/loop off" : `/loop ${command.iterations}`,
    });
    const after = await readSessionState(channel, command.agentId);
    if (after.loop === undefined) throw new OmpPublicError(OPERATION_FAILURES.loop);
    return { loop: after.loop };
  });
}

export async function resolveControlOmpGoal(
  input: RpcInput<typeof controlOmpGoal>,
  channel: OmpSubagentChannel,
): Promise<RpcOutput<typeof controlOmpGoal>> {
  const command = controlOmpGoal.input.parse(input);
  if (channel.controls(command.agentId) !== "attached")
    throw new OmpPublicError("Subagent controls are not attached to this agent");
  return serializeModeChange(command.agentId, async () => {
    const before = await readSessionState(channel, command.agentId);
    // Older OMP runs `/goal ...` as a prompt to the model. It reports `loop` only from 19.8.7, the
    // release that added both loop and goal commands over RPC, so a missing `loop` means refuse.
    if (before.loop === undefined || before.goal === undefined)
      throw new OmpPublicError("Goal controls require OMP 19.8.7 or newer");
    if (before.goal === null) throw new OmpPublicError("This session has no goal");
    await sendToOmp(channel, command.agentId, "goal", {
      type: "prompt",
      message: `/goal ${command.action}`,
    });
    const after = await readSessionState(channel, command.agentId);
    if (after.goal === undefined) throw new OmpPublicError(OPERATION_FAILURES.goal);
    return { goal: after.goal };
  });
}

export function resolveGetOmpSubagentControls(
  input: RpcInput<typeof getOmpSubagentControls>,
  channel: OmpSubagentChannel,
): RpcOutput<typeof getOmpSubagentControls> {
  return { controls: channel.controls(input.agentId) };
}

export interface OmpSubagentOptions {
  files?: OmpRpcProxyFiles;
  platform?: NodeJS.Platform;
  nodePath?: string;
}

/**
 * Subagent strips for every OMP agent, and, when the host turns subagent controls on, a launch
 * wrap that runs each OMP agent's RPC process behind the plugin's proxy so the strip can steer
 * and stop subagents. The wrap is skipped, with the reason on the strip, when another plugin
 * already wraps the open or the host runs Windows.
 */
export function registerOmpSubagents(
  server: Pick<PluginServerContext, "addHook" | "handle" | "registerSettings">,
  options: OmpSubagentOptions = {},
): () => Promise<void> {
  const files =
    options.files ??
    ompRpcProxyFiles(join(paseoHomeDir(), "plugin-data", "paseo-omp", "subagent-control"));
  const platform = options.platform ?? process.platform;
  const settings = server.registerSettings(subagentControlSettings);
  let enabled = false;
  let paseo: Paseo | undefined;
  /** Why the latest open of an agent ran without the proxy, when it was not the setting. */
  const skipped = new Map<string, OmpSubagentControls>();
  const control = new OmpRpcControlServer(files.endpoint, {
    attached: (agentId) => strips.rosterChanged(agentId),
    changed: (agentId) => strips.rosterChanged(agentId),
    detached: (agentId) => strips.detached(agentId),
  });
  const channel: OmpSubagentChannel = {
    controls: (agentId) =>
      control.isAttached(agentId)
        ? "attached"
        : (skipped.get(agentId) ?? (enabled ? "reload" : "off")),
    request: (agentId, command) => control.request(agentId, command),
  };
  const strips = new OmpSubagentStrips(() => paseo, channel);
  /** Installs the proxy and opens the channel the first time the host turns controls on. */
  let ready: Promise<boolean> | undefined;
  const start = () =>
    (ready ??=
      platform === "win32"
        ? Promise.resolve(false)
        : installOmpRpcProxy(files, options.nodePath)
            .then(() => control.start())
            .then(() => true)
            .catch((error: unknown) => {
              console.error("paseo-omp: subagent controls are unavailable", error);
              return false;
            }));
  const apply = (state: PluginSettingsState<typeof subagentControlSettings.schema>) => {
    enabled = state.status === "ready" && state.values.enabled;
    if (enabled) void start();
  };
  const readSettings = settings.read().then(apply);
  const removeSettingsListener = settings.subscribe(apply);
  const wrap = ["/bin/sh", files.launcher] as const;

  const removers = [
    removeSettingsListener,
    server.addHook("agent.open.before", async ({ request }, context) => {
      paseo = context.paseo;
      if (request.purpose !== "interactive") return;
      if (!(await isOmpProviderId(context.paseo, request.provider))) return;
      await readSettings;
      skipped.delete(request.agentId);
      if (!enabled) return;
      if (platform === "win32") {
        skipped.set(request.agentId, "unsupported");
        return;
      }
      if (request.wrap && !isDeepStrictEqual(request.wrap, wrap)) {
        skipped.set(request.agentId, "wrapped");
        return;
      }
      if (!(await start())) return;
      return { ...request, wrap };
    }),
    server.addHook("agent.turn.before", async ({ agent }, context) => {
      paseo = context.paseo;
      if (await isOmpProviderId(context.paseo, agent.provider)) await strips.observe(agent.id);
    }),
    server.addHook("agent.turn.after", async ({ agent }) => strips.finish(agent.id)),
    server.addHook("agent.close.after", async ({ agent }) => {
      strips.close(agent.id);
      skipped.delete(agent.id);
    }),
  ];
  server.handle(cancelOmpSubagent, (input) => resolveCancelOmpSubagent(input, channel));
  server.handle(steerOmpSubagent, (input) => resolveSteerOmpSubagent(input, channel));
  server.handle(saveOmpBrief, (input) => resolveSaveOmpBrief(input, channel));
  server.handle(getOmpSubagentControls, (input) => resolveGetOmpSubagentControls(input, channel));
  server.handle(getOmpSessionCapabilities, (input) =>
    resolveGetOmpSessionCapabilities(input, channel),
  );
  server.handle(setOmpPlanMode, (input) => resolveSetOmpPlanMode(input, channel));
  server.handle(controlOmpLoop, (input) => resolveControlOmpLoop(input, channel));
  server.handle(controlOmpGoal, (input) => resolveControlOmpGoal(input, channel));
  return async () => {
    for (const remove of removers) remove();
    strips.clear();
    skipped.clear();
    if (ready && (await ready)) await control.stop();
  };
}
