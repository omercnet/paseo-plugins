import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  OMP_GET_STATE,
  OMP_LOCAL_HANDOFF,
  OmpProxyCommandError,
  OmpProxyTimeoutError,
  OmpRpcControlServer,
  ompPlanCommand,
} from "../server/omp-rpc-control";
import { installOmpRpcProxy, ompRpcProxyFiles } from "../server/omp-rpc-proxy";
import {
  type OmpSubagentChannel,
  OmpSubagentStrips,
  registerOmpSubagents,
  resolveCancelOmpSubagent,
  resolveControlOmpGoal,
  resolveControlOmpLoop,
  resolveGetOmpSessionCapabilities,
  resolveGetOmpSubagentControls,
  resolveSaveOmpBrief,
  resolveSetOmpPlanMode,
  resolveSteerOmpSubagent,
} from "../server/subagents";
import type { OmpSubagentStrip } from "../shared/subagents";

const posix = process.platform === "win32" ? test.skip : test;
const directories: string[] = [];
const children: ChildProcessWithoutNullStreams[] = [];

afterEach(async () => {
  for (const child of children.splice(0)) child.kill("SIGKILL");
  await Promise.all(
    directories.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
});

async function tempDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "paseo-omp-subagents-"));
  directories.push(directory);
  return directory;
}

/**
 * Stands in for `omp --mode rpc-ui`: answers the subagent commands, echoes `echo` frames, and
 * prints a frame larger than the proxy inspects on `big`.
 */
const FAKE_OMP = `
import { createInterface } from "node:readline";
const write = (frame) => process.stdout.write(JSON.stringify(frame) + "\\n");
write({ type: "ready", protocolVersion: 1 });
let handoffs = 0;
for await (const line of createInterface({ input: process.stdin })) {
  const command = JSON.parse(line);
  const reply = (fields) => write({ id: command.id, type: "response", command: command.type, ...fields });
  if (command.type === "get_subagents") {
    reply({ success: true, data: { subagents: [{ id: "Worker", agent: "task", status: "running", parentToolCallId: "call-1", index: 0, lastUpdate: 1 }] } });
  } else if (command.type === "cancel_subagent") {
    reply({ success: true, data: { cancelled: command.subagentId === "Worker" } });
    write({ type: "subagent_lifecycle", payload: { id: "Worker", status: "aborted" } });
  } else if (command.type === "steer_subagent") {
    reply({ success: false, error: "Subagent not running: " + command.subagentId });
  } else if (command.type === "handoff") {
    write({ type: "handoff_seen", local: command.local, keys: Object.keys(command).sort() });
    reply({ success: true, data: handoffs++ === 0 ? { savedPath: "/s/brief.md" } : null });
  } else if (command.type === "get_state" && process.env.FAKE_BIG_STATE) {
    reply({ success: true, data: { planModeEnabled: true, systemPrompt: "secret prompt ".repeat(200000) } });
  } else if (command.type === "get_state") {
    reply({ success: true, data: { planModeEnabled: true, extendedContextEnabled: false, advisorEnabled: true, advisors: [{ name: "review", status: "ready", model: "m" }], loop: { state: "running", prompt: "secret loop prompt", limit: { kind: "iterations", initial: 3, remaining: 2, extra: 1 }, condition: { command: "make test", until: true, token: "t" } }, goal: { enabled: true, mode: "active", reason: "r", goal: { id: "goal-id-secret", objective: "ship it", status: "active", tokenBudget: 500, tokensUsed: 40, timeUsedSeconds: 3.5, createdAt: 1, updatedAt: 2, hidden: "secret goal field" } }, systemPrompt: "secret prompt", dumpTools: [{ name: "bash" }] } });
  } else if (command.type === "prompt") {
    write({ type: "prompt_seen", message: command.message, keys: Object.keys(command).sort() });
    reply({ success: true, data: { agentInvoked: false } });
  } else if (command.type === "echo") {
    write({ type: "received", line });
  } else if (command.type === "big") {
    write({ type: "big", text: "x".repeat(2 * 1024 * 1024) });
  } else if (command.type === "exit") {
    process.exit(3);
  }
}
`;

interface Running {
  child: ChildProcessWithoutNullStreams;
  frames: Array<Record<string, unknown>>;
  raw: () => string;
  exited: Promise<number | null>;
}

function launch(
  wrap: readonly string[],
  command: readonly string[],
  agentId: string,
  env: Record<string, string> = {},
): Running {
  const [executable, ...args] = [...wrap, ...command];
  const child = spawn(executable ?? "", args, {
    env: { ...process.env, PASEO_AGENT_ID: agentId, ...env },
    stdio: ["pipe", "pipe", "pipe"],
  });
  children.push(child);
  let output = "";
  const frames: Array<Record<string, unknown>> = [];
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (text: string) => {
    output += text;
    const lines = output.split("\n");
    for (const line of lines.slice(frames.length, -1)) frames.push(JSON.parse(line));
  });
  const exited = new Promise<number | null>((resolve) => child.on("close", resolve));
  return { child, frames, raw: () => output, exited };
}

async function until<T>(read: () => T | undefined, timeoutMs = 10_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = read();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error("Timed out");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

async function proxyFixture() {
  const directory = await tempDirectory();
  const files = ompRpcProxyFiles(join(directory, "control"));
  await installOmpRpcProxy(files);
  const fakeOmp = join(directory, "fake-omp.mjs");
  await writeFile(fakeOmp, FAKE_OMP);
  const attached: string[] = [];
  const changed: string[] = [];
  const detached: string[] = [];
  const control = new OmpRpcControlServer(files.endpoint, {
    attached: (agentId) => attached.push(agentId),
    changed: (agentId) => changed.push(agentId),
    detached: (agentId) => detached.push(agentId),
  });
  await control.start();
  return { files, fakeOmp, control, attached, changed, detached };
}

describe("OMP RPC proxy", () => {
  posix("installs private files whose wrap stays the same between installs", async () => {
    const directory = await tempDirectory();
    const files = ompRpcProxyFiles(join(directory, "control"));
    await installOmpRpcProxy(files, "/opt/node's bin/node");
    const first = await stat(files.launcher);
    await installOmpRpcProxy(files, "/opt/node's bin/node");
    expect((await stat(files.launcher)).mtimeMs).toBe(first.mtimeMs);
    expect((await stat(files.directory)).mode & 0o777).toBe(0o700);
    expect(first.mode & 0o777).toBe(0o600);
  });

  posix("injects plugin commands between Paseo's lines and keeps their answers", async () => {
    const { files, fakeOmp, control, attached, changed, detached } = await proxyFixture();
    try {
      const omp = launch(
        ["/bin/sh", files.launcher],
        [process.execPath, fakeOmp, "--mode", "rpc-ui"],
        "agent-1",
      );
      await until(() => (attached.includes("agent-1") ? true : undefined));
      expect(omp.frames[0]).toMatchObject({ type: "ready" });

      // Paseo is midway through a line: the plugin command waits for its end.
      omp.child.stdin.write('{"type":"echo","part":');
      const cancelled = control.request("agent-1", {
        type: "cancel_subagent",
        subagentId: "Worker",
      });
      await new Promise((resolve) => setTimeout(resolve, 100));
      omp.child.stdin.write('"whole"}\n');
      await expect(cancelled).resolves.toEqual({ cancelled: true });
      await until(() => omp.frames.find((frame) => frame.type === "received"));
      expect(omp.frames.find((frame) => frame.type === "received")).toEqual({
        type: "received",
        line: '{"type":"echo","part":"whole"}',
      });
      await until(() => (changed.includes("agent-1") ? true : undefined));

      await expect(control.request("agent-1", { type: "get_subagents" })).resolves.toMatchObject({
        subagents: [{ id: "Worker", parentToolCallId: "call-1" }],
      });
      await expect(
        control.request("agent-1", { type: "steer_subagent", subagentId: "Gone", message: "hi" }),
      ).rejects.toBeInstanceOf(OmpProxyCommandError);
      // Only the plugin's own commands cross; anything else is refused by the proxy.
      await expect(control.request("agent-1", { type: "abort" } as never)).rejects.toBeInstanceOf(
        OmpProxyCommandError,
      );

      // Paseo's own requests and frames too large to inspect pass through untouched.
      omp.child.stdin.write('{"type":"get_subagents","id":"req_1"}\n{"type":"big"}\n');
      const big = await until(() => omp.frames.find((frame) => frame.type === "big"));
      expect(omp.frames.find((frame) => frame.id === "req_1")).toMatchObject({ success: true });
      expect(big.text).toHaveLength(2 * 1024 * 1024);
      expect(omp.raw()).not.toContain("paseo-omp-proxy:");

      omp.child.stdin.write('{"type":"exit"}\n');
      await expect(omp.exited).resolves.toBe(3);
      await until(() => (control.isAttached("agent-1") ? undefined : true));
      expect(detached).toEqual(["agent-1"]);
    } finally {
      await control.stop();
    }
  });

  posix("sends only the exact local handoff and refuses every other handoff", async () => {
    const { files, fakeOmp, control, attached } = await proxyFixture();
    try {
      const omp = launch(
        ["/bin/sh", files.launcher],
        [process.execPath, fakeOmp, "--mode", "rpc-ui"],
        "agent-1",
      );
      await until(() => (attached.includes("agent-1") ? true : undefined));

      await expect(control.request("agent-1", OMP_LOCAL_HANDOFF)).resolves.toEqual({
        savedPath: "/s/brief.md",
      });
      // OMP answers `null` when the session has no recorded task.
      await expect(control.request("agent-1", OMP_LOCAL_HANDOFF)).resolves.toBeNull();

      for (const command of [
        { type: "handoff" },
        { type: "handoff", local: false },
        { type: "handoff", local: "true" },
        { type: "handoff", local: true, customInstructions: "focus" },
      ]) {
        await expect(control.request("agent-1", command as never)).rejects.toBeInstanceOf(
          OmpProxyCommandError,
        );
      }
      // A refused handoff never reaches OMP, where a model handoff would replace the session.
      const seen = omp.frames.filter((frame) => frame.type === "handoff_seen");
      expect(seen).toEqual([
        { type: "handoff_seen", local: true, keys: ["id", "local", "type"] },
        { type: "handoff_seen", local: true, keys: ["id", "local", "type"] },
      ]);
      omp.child.stdin.end();
    } finally {
      await control.stop();
    }
  });

  posix("reads only the capability fields of get_state and refuses every other shape", async () => {
    const { files, fakeOmp, control, attached } = await proxyFixture();
    try {
      const omp = launch(
        ["/bin/sh", files.launcher],
        [process.execPath, fakeOmp, "--mode", "rpc-ui"],
        "agent-1",
      );
      await until(() => (attached.includes("agent-1") ? true : undefined));

      // The system prompt and tool schemas in OMP's answer never leave the proxy.
      await expect(control.request("agent-1", OMP_GET_STATE)).resolves.toEqual({
        planModeEnabled: true,
        extendedContextEnabled: false,
        advisorEnabled: true,
        advisors: [{ name: "review", status: "ready", model: "m" }],
        loop: {
          state: "running",
          limit: { kind: "iterations", initial: 3, remaining: 2 },
          condition: { command: "make test", until: true },
        },
        goal: {
          enabled: true,
          mode: "active",
          goal: {
            status: "active",
            objective: "ship it",
            tokenBudget: 500,
            tokensUsed: 40,
            timeUsedSeconds: 3.5,
          },
        },
      });
      expect(omp.raw()).not.toContain("secret prompt");
      expect(omp.raw()).not.toContain("secret loop prompt");
      expect(omp.raw()).not.toContain("secret goal field");
      expect(omp.raw()).not.toContain("goal-id-secret");

      for (const command of [
        { type: "get_state", extra: true },
        { type: "get_state", id: "x" },
        undefined,
      ]) {
        await expect(control.request("agent-1", command as never)).rejects.toBeInstanceOf(
          OmpProxyCommandError,
        );
      }
      // A refused request never reaches OMP, and the proxy keeps serving after a malformed one.
      await expect(control.request("agent-1", OMP_GET_STATE)).resolves.toMatchObject({
        planModeEnabled: true,
      });
      omp.child.stdin.end();
    } finally {
      await control.stop();
    }
  });

  posix("fails a get_state whose reply is too large to inspect without forwarding it", async () => {
    const { files, fakeOmp, control, attached } = await proxyFixture();
    try {
      const omp = launch(
        ["/bin/sh", files.launcher],
        [process.execPath, fakeOmp, "--mode", "rpc-ui"],
        "agent-1",
        { FAKE_BIG_STATE: "1" },
      );
      await until(() => (attached.includes("agent-1") ? true : undefined));

      // The 3 MiB reply is dropped, so the read fails at once instead of timing out.
      await expect(control.request("agent-1", OMP_GET_STATE, 5_000)).rejects.toBeInstanceOf(
        OmpProxyCommandError,
      );
      expect(omp.raw()).not.toContain("secret prompt");
      expect(omp.raw()).not.toContain("paseo-omp-proxy:");

      // The line after the dropped one is read normally.
      await expect(control.request("agent-1", { type: "get_subagents" })).resolves.toMatchObject({
        subagents: [{ id: "Worker" }],
      });
      omp.child.stdin.end();
    } finally {
      await control.stop();
    }
  });

  posix("sends only /plan on and /plan off as prompts", async () => {
    const { files, fakeOmp, control, attached } = await proxyFixture();
    try {
      const omp = launch(
        ["/bin/sh", files.launcher],
        [process.execPath, fakeOmp, "--mode", "rpc-ui"],
        "agent-1",
      );
      await until(() => (attached.includes("agent-1") ? true : undefined));

      await expect(control.request("agent-1", ompPlanCommand(true))).resolves.toEqual({
        agentInvoked: false,
      });
      await control.request("agent-1", ompPlanCommand(false));
      await control.request("agent-1", { type: "prompt", message: "/loop off" });
      await control.request("agent-1", { type: "prompt", message: "/loop 1000" });
      for (const action of ["pause", "resume", "drop"])
        await control.request("agent-1", { type: "prompt", message: `/goal ${action}` } as never);

      for (const command of [
        { type: "prompt", message: "/plan" },
        { type: "prompt", message: "/plan on now" },
        { type: "prompt", message: "/plan  on" },
        { type: "prompt", message: "/compact" },
        { type: "prompt", message: "write the code" },
        { type: "prompt", message: "/plan on", streamingBehavior: "steer" },
        { type: "prompt", message: "/plan on", images: [] },
        { type: "prompt" },
        { type: "prompt", message: "/loop" },
        { type: "prompt", message: "/loop 0" },
        { type: "prompt", message: "/loop 01" },
        { type: "prompt", message: "/loop 1001" },
        { type: "prompt", message: "/loop 10m" },
        { type: "prompt", message: "/loop 5 fix tests" },
        { type: "prompt", message: "/loop 5 --until true" },
        { type: "prompt", message: "/loop  5" },
        { type: "prompt", message: "/loop OFF" },
        { type: "prompt", message: "/loop off now" },
        { type: "prompt", message: "/loop 5", streamingBehavior: "steer" },
        { type: "prompt", message: "/goal" },
        { type: "prompt", message: "/goal show" },
        { type: "prompt", message: "/goal ship the release" },
        { type: "prompt", message: "/goal set ship the release" },
        { type: "prompt", message: "/goal budget 100" },
        { type: "prompt", message: "/goal budget off" },
        { type: "prompt", message: "/goal pause now" },
        { type: "prompt", message: "/goal pause\n" },
        { type: "prompt", message: "/goal pause " },
        { type: "prompt", message: "/goal  pause" },
        { type: "prompt", message: "/goal PAUSE" },
        { type: "prompt", message: "/goal pause\u200b" },
        { type: "prompt", message: "x /goal drop" },
        { type: "prompt", message: "/guided-goal" },
        { type: "prompt", message: "/goal drop", streamingBehavior: "steer" },
        { type: "prompt", message: "/goal resume", images: [] },
        { type: "prompt", message: "/goal ".concat("x".repeat(20_000)) },
        { type: "prompt", message: ["/goal drop"] },
        JSON.parse('{"type":"prompt","message":"/goal drop","__proto__":{"a":1}}'),
        { type: "prompt", message: "/loop 5\n" },
        { type: "prompt", message: "/loop off " },
        { type: "prompt", message: "/loop \uff15" },
        { type: "prompt", message: "x /loop 5" },
        { type: "prompt", message: 5 },
        { type: "prompt", message: ["/loop off"] },
        JSON.parse('{"type":"prompt","message":"/loop 5","__proto__":{"a":1}}'),
      ]) {
        await expect(control.request("agent-1", command as never)).rejects.toBeInstanceOf(
          OmpProxyCommandError,
        );
      }
      const seen = omp.frames.filter((frame) => frame.type === "prompt_seen");
      expect(seen).toEqual([
        { type: "prompt_seen", message: "/plan on", keys: ["id", "message", "type"] },
        { type: "prompt_seen", message: "/plan off", keys: ["id", "message", "type"] },
        { type: "prompt_seen", message: "/loop off", keys: ["id", "message", "type"] },
        { type: "prompt_seen", message: "/loop 1000", keys: ["id", "message", "type"] },
        { type: "prompt_seen", message: "/goal pause", keys: ["id", "message", "type"] },
        { type: "prompt_seen", message: "/goal resume", keys: ["id", "message", "type"] },
        { type: "prompt_seen", message: "/goal drop", keys: ["id", "message", "type"] },
      ]);
      omp.child.stdin.end();
    } finally {
      await control.stop();
    }
  });

  posix("starts anything but OMP's RPC mode unchanged", async () => {
    const { files, attached, control } = await proxyFixture();
    try {
      const plain = launch(
        ["/bin/sh", files.launcher],
        ["/bin/sh", "-c", 'printf \'{"type":"ready"}\\n\'; exit 4'],
        "agent-2",
      );
      await expect(plain.exited).resolves.toBe(4);
      expect(plain.frames).toEqual([{ type: "ready" }]);
      expect(attached).toEqual([]);
    } finally {
      await control.stop();
    }
  });

  posix("refuses a proxy without the endpoint token", async () => {
    const { files, control, attached } = await proxyFixture();
    try {
      const { path } = JSON.parse(
        await import("node:fs/promises").then((fs) => fs.readFile(files.endpoint, "utf8")),
      );
      const { connect } = await import("node:net");
      const socket = connect(path);
      const closed = new Promise((resolve) => socket.on("close", resolve));
      socket.write(`${JSON.stringify({ type: "hello", token: "guess", agentId: "agent-3" })}\n`);
      await closed;
      expect(attached).toEqual([]);
      expect(control.isAttached("agent-3")).toBe(false);
    } finally {
      await control.stop();
    }
  });

  posix("listens under /tmp when TMPDIR is too deep for a socket path", async () => {
    const deep = join(await tempDirectory(), "d".repeat(100));
    await mkdir(deep);
    vi.stubEnv("TMPDIR", deep);
    try {
      const { files, control } = await proxyFixture();
      try {
        const { path } = JSON.parse(await readFile(files.endpoint, "utf8"));
        expect(path).toMatch(/^\/tmp\/paseo-omp-[^/]+\/control\.sock$/);
      } finally {
        await control.stop();
      }
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

type FakeEvent = { event: { type: "timeline"; item: Record<string, unknown> } };

function fakePaseo(ready: () => Promise<void> = () => Promise.resolve()) {
  const appended: Array<{ id: string; data: OmpSubagentStrip }> = [];
  const handlers = new Map<string, (event: FakeEvent) => void>();
  const unsubscribed: string[] = [];
  const paseo = {
    agents: {
      ref: (agentId: string) => ({
        timeline: {
          subscribe(handler: (event: FakeEvent) => void) {
            handlers.set(agentId, handler);
            const unsubscribe = () => unsubscribed.push(agentId);
            return Object.assign(unsubscribe, { ready: ready() });
          },
          async append(item: { id: string; data: OmpSubagentStrip }) {
            appended.push({ id: item.id, data: item.data });
            return { seq: appended.length, epoch: "e" };
          },
        },
      }),
    },
  };
  const taskCall = (agentId: string, callId: string, status: string) =>
    handlers.get(agentId)?.({
      event: {
        type: "timeline",
        item: {
          type: "tool_call",
          name: "task",
          callId,
          status,
          error: null,
          detail: { type: "sub_agent", subAgentType: "explore", description: "Map the parser" },
        },
      },
    });
  return { paseo: paseo as never, appended, unsubscribed, taskCall };
}

describe("OMP subagent strips", () => {
  test("lists a running task call from Paseo's timeline when no proxy is attached", async () => {
    const { paseo, appended, unsubscribed, taskCall } = fakePaseo();
    const channel: OmpSubagentChannel = { controls: () => "off", request: () => undefined };
    const strips = new OmpSubagentStrips(
      () => paseo,
      channel,
      () => 1_000,
    );
    await strips.observe("agent-1");
    taskCall("agent-1", "call-1", "running");
    taskCall("agent-1", "call-1", "running");
    await vi.waitFor(() => expect(appended).toHaveLength(1));
    expect(appended[0]).toEqual({
      id: "omp:subagents:call-1",
      data: {
        controls: "off",
        subagents: [
          {
            id: "task:call-1",
            handle: null,
            agent: "explore",
            description: "Map the parser",
            runningSince: 1_000,
          },
        ],
      },
    });
    taskCall("agent-1", "call-1", "completed");
    await vi.waitFor(() => expect(appended).toHaveLength(2));
    expect(appended[1]?.data.subagents).toEqual([]);
    strips.finish("agent-1");
    expect(unsubscribed).toEqual(["agent-1"]);
    expect(appended).toHaveLength(2);
  });

  test("lists every child of the call with its handle once OMP's roster answers", async () => {
    const { paseo, appended, taskCall } = fakePaseo();
    const request = vi.fn(async () => ({
      subagents: [
        { id: "A", agent: "explore", status: "running", parentToolCallId: "call-1" },
        {
          id: "B",
          agent: "review",
          description: "Check",
          status: "pending",
          parentToolCallId: "call-1",
        },
        { id: "C", agent: "nested", status: "running", parentToolCallId: "child-call" },
        { id: "D", agent: "done", status: "completed", parentToolCallId: "call-1" },
      ],
    }));
    const channel: OmpSubagentChannel = { controls: () => "attached", request };
    const strips = new OmpSubagentStrips(
      () => paseo,
      channel,
      () => 2_000,
    );
    await strips.observe("agent-1");
    taskCall("agent-1", "call-1", "running");
    await vi.waitFor(() => expect(appended).toHaveLength(2));
    expect(request).toHaveBeenCalledWith("agent-1", { type: "get_subagents" });
    expect(appended[1]?.data).toEqual({
      controls: "attached",
      subagents: [
        { id: "A", handle: "A", agent: "explore", description: null, runningSince: 2_000 },
        { id: "B", handle: "B", agent: "review", description: "Check", runningSince: 2_000 },
      ],
    });
    strips.finish("agent-1");
    await vi.waitFor(() => expect(appended).toHaveLength(3));
    expect(appended[2]?.data.subagents).toEqual([]);
  });

  test("a roster answer that a newer request overtook never lands", async () => {
    const { paseo, appended, taskCall } = fakePaseo();
    const replies: Array<PromiseWithResolvers<unknown>> = [];
    const request = vi.fn(() => {
      const reply = Promise.withResolvers<unknown>();
      replies.push(reply);
      return reply.promise;
    });
    const strips = new OmpSubagentStrips(
      () => paseo,
      { controls: () => "attached", request },
      () => 3_000,
    );
    const roster = (id: string) => ({
      subagents: [{ id, agent: "explore", status: "running", parentToolCallId: "call-1" }],
    });
    await strips.observe("agent-1");
    taskCall("agent-1", "call-1", "running");
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(1));
    strips.rosterChanged("agent-1");
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(2));
    replies[1]?.resolve(roster("newer"));
    await vi.waitFor(() =>
      expect(appended.at(-1)?.data.subagents.map((entry) => entry.id)).toEqual(["newer"]),
    );
    const published = appended.length;

    replies[0]?.resolve(roster("older"));
    await setImmediate();
    await setImmediate();

    expect(appended).toHaveLength(published);
  });

  test("a subscription that fails after its turn ended leaves the next turn's watch alone", async () => {
    const first = Promise.withResolvers<void>();
    const readies = [first.promise, Promise.resolve()];
    const { paseo, appended, unsubscribed, taskCall } = fakePaseo(
      () => readies.shift() ?? Promise.resolve(),
    );
    const strips = new OmpSubagentStrips(
      () => paseo,
      { controls: () => "off", request: () => undefined },
      () => 4_000,
    );
    const stale = strips.observe("agent-1");
    strips.finish("agent-1");
    await strips.observe("agent-1");
    first.reject(new Error("subscription closed"));
    await stale;

    expect(unsubscribed).toEqual(["agent-1"]);
    taskCall("agent-1", "call-1", "running");
    await vi.waitFor(() => expect(appended).toHaveLength(1));
  });
});

describe("background subagents", () => {
  const TAN = { id: "Tan", agent: "tan", status: "running", assignment: "fix the flaky test" };
  const CHILD = { id: "A", agent: "explore", status: "running", parentToolCallId: "call-1" };
  const NESTED = { id: "N", agent: "nested", status: "running", parentToolCallId: "tan-call" };
  const ROW = {
    id: "Tan",
    handle: "Tan",
    agent: "tan",
    description: "fix the flaky test",
    runningSince: 5_000,
  };
  const TAN_ROW = "omp:background-subagent:Tan";

  function fixture() {
    const fake = fakePaseo();
    const omp = {
      controls: "attached" as OmpSubagentStrip["controls"],
      roster: [] as object[],
    };
    const request = vi.fn(async (): Promise<unknown> => ({ subagents: omp.roster }));
    const strips = new OmpSubagentStrips(
      () => fake.paseo,
      { controls: () => omp.controls, request },
      () => 5_000,
    );
    /** OMP reports subagent activity; resolves once the strips read the roster. */
    const change = async (roster: object[]) => {
      omp.roster = roster;
      strips.rosterChanged("agent-1");
      await vi.advanceTimersByTimeAsync(300);
    };
    /** What each timeline row shows now. */
    const rows = () =>
      Object.fromEntries(
        fake.appended.map(({ id, data }) => [id, data.subagents.map((entry) => entry.id)]),
      );
    return { ...fake, omp, request, strips, change, rows };
  }

  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  test("lists a /tan agent once, beside an unchanged task strip", async () => {
    const { strips, change, rows, appended, taskCall } = fixture();
    await strips.observe("agent-1");
    taskCall("agent-1", "call-1", "running");
    await change([CHILD, TAN, NESTED]);
    expect(rows()).toEqual({ "omp:subagents:call-1": ["A"], [TAN_ROW]: ["Tan"] });
    expect(appended.find(({ id }) => id === TAN_ROW)?.data).toEqual({
      controls: "attached",
      subagents: [ROW],
    });

    // The turn ends: its strip empties and the /tan row stays as it is.
    strips.finish("agent-1");
    await change([TAN, NESTED]);
    expect(rows()).toEqual({ "omp:subagents:call-1": [], [TAN_ROW]: ["Tan"] });
    expect(appended.filter(({ id }) => id === TAN_ROW)).toHaveLength(1);

    // The next turn keeps watching it, and a second turn end does not drop it.
    await strips.observe("agent-1");
    taskCall("agent-1", "call-2", "running");
    await change([{ ...CHILD, parentToolCallId: "call-2" }, TAN]);
    strips.finish("agent-1");
    expect(rows()[TAN_ROW]).toEqual(["Tan"]);

    await change([]);
    expect(rows()[TAN_ROW]).toEqual([]);
  });

  test("finds a /tan agent that starts after the turn ended and stops when it finishes", async () => {
    const { strips, change, rows, request, unsubscribed } = fixture();
    await strips.observe("agent-1");
    strips.finish("agent-1");
    expect(unsubscribed).toEqual(["agent-1"]);
    await change([TAN]);
    expect(rows()).toEqual({ [TAN_ROW]: ["Tan"] });

    await change([{ ...TAN, status: "completed" }]);
    expect(rows()).toEqual({ [TAN_ROW]: [] });
    const asked = request.mock.calls.length;
    await vi.advanceTimersByTimeAsync(600_000);
    expect(request).toHaveBeenCalledTimes(asked);
    expect(vi.getTimerCount()).toBe(0);
  });

  test("keeps a refresh that was due when the turn ended", async () => {
    const { strips, rows, omp } = fixture();
    await strips.observe("agent-1");
    omp.roster = [TAN];
    strips.rosterChanged("agent-1");
    strips.finish("agent-1");
    await vi.advanceTimersByTimeAsync(300);
    expect(rows()).toEqual({ [TAN_ROW]: ["Tan"] });
  });

  test("ends the watch when the proxy detaches, the agent closes, or OMP stops answering", async () => {
    for (const end of ["detach", "close", "silence"] as const) {
      const { strips, change, rows, request, omp } = fixture();
      await change([TAN]);
      if (end === "silence") {
        request.mockRejectedValueOnce(new Error("timed out"));
        await change([TAN]);
      } else {
        omp.controls = "reload";
        if (end === "detach") strips.detached("agent-1");
        else strips.close("agent-1");
      }
      await vi.advanceTimersByTimeAsync(0);
      expect(rows()).toEqual({ [TAN_ROW]: [] });
      expect(vi.getTimerCount()).toBe(0);
      if (end === "silence") continue;
      const asked = request.mock.calls.length;
      await change([TAN]);
      expect(request).toHaveBeenCalledTimes(asked);
    }
  });

  test("a detach mid-turn leaves the task strip and its watch alone", async () => {
    const { strips, change, rows, omp, taskCall, unsubscribed } = fixture();
    await strips.observe("agent-1");
    taskCall("agent-1", "call-1", "running");
    await change([CHILD, TAN]);
    omp.controls = "reload";
    strips.detached("agent-1");
    await vi.advanceTimersByTimeAsync(0);
    expect(rows()).toEqual({ "omp:subagents:call-1": ["A"], [TAN_ROW]: [] });
    expect(unsubscribed).toEqual([]);
  });

  test("lists at most 64 background subagents", async () => {
    const { change, rows } = fixture();
    await change(Array.from({ length: 70 }, (_, index) => ({ ...TAN, id: `Tan${index}` })));
    expect(Object.keys(rows())).toHaveLength(64);
  });

  test("stopping one sends only its cancel_subagent", async () => {
    const request = vi.fn(() => Promise.resolve({ cancelled: true }));
    await resolveCancelOmpSubagent(
      { agentId: "agent-1", subagentId: "Tan" },
      { controls: () => "attached", request },
    );
    expect(request.mock.calls).toEqual([
      ["agent-1", { type: "cancel_subagent", subagentId: "Tan" }],
    ]);
  });
});

describe("OMP subagent commands", () => {
  const channel = (reply: Promise<unknown> | undefined): OmpSubagentChannel => ({
    controls: () => "attached",
    request: () => reply,
  });

  test("saves a brief with the local handoff command", async () => {
    const request = vi.fn(() => Promise.resolve({ savedPath: "/s/brief.md" }));
    const input = { agentId: "a" };
    await expect(
      resolveSaveOmpBrief(input, { controls: () => "attached", request }),
    ).resolves.toEqual({ savedPath: "/s/brief.md" });
    expect(request).toHaveBeenCalledWith("a", { type: "handoff", local: true });
    await expect(resolveSaveOmpBrief(input, channel(Promise.resolve(null)))).resolves.toEqual({
      savedPath: null,
    });
    await expect(resolveSaveOmpBrief(input, channel(undefined))).rejects.toThrow(
      "Subagent controls are not attached to this agent",
    );
    await expect(resolveSaveOmpBrief(input, channel(Promise.resolve({})))).rejects.toThrow(
      "OMP could not save the brief",
    );
    await expect(
      resolveSaveOmpBrief(
        input,
        channel(Promise.reject(new OmpProxyCommandError("secret session text"))),
      ),
    ).rejects.toThrow("OMP could not save the brief");
    await expect(
      resolveSaveOmpBrief(input, channel(Promise.reject(new OmpProxyTimeoutError("t")))),
    ).rejects.toThrow("OMP did not confirm the brief in time");
  });

  test("fails an overlong saved path with the plugin's own message", async () => {
    const long = Promise.resolve({ savedPath: "/".padEnd(4_097, "a") });
    await expect(resolveSaveOmpBrief({ agentId: "a" }, channel(long))).rejects.toThrow(
      "OMP could not save the brief",
    );
    const max = Promise.resolve({ savedPath: "/".padEnd(4_096, "a") });
    await expect(resolveSaveOmpBrief({ agentId: "a" }, channel(max))).resolves.toEqual({
      savedPath: "/".padEnd(4_096, "a"),
    });
  });

  const state = (overrides: Record<string, unknown> = {}) => ({
    planModeEnabled: false,
    extendedContextEnabled: true,
    advisorEnabled: true,
    advisors: [{ model: "a" }, {}, { model: "b" }],
    ...overrides,
  });

  test("reports which session capabilities are on, counting only advisors with a model", async () => {
    const request = vi.fn(() => Promise.resolve(state()));
    await expect(
      resolveGetOmpSessionCapabilities({ agentId: "a" }, { controls: () => "attached", request }),
    ).resolves.toEqual({
      planMode: false,
      extendedContext: true,
      advisorsEnabled: true,
      advisors: 2,
    });
    expect(request).toHaveBeenCalledWith("a", { type: "get_state" });
    await expect(
      resolveGetOmpSessionCapabilities({ agentId: "a" }, channel(undefined)),
    ).rejects.toThrow("Subagent controls are not attached to this agent");
    await expect(
      resolveGetOmpSessionCapabilities({ agentId: "a" }, channel(Promise.resolve({}))),
    ).rejects.toThrow("OMP could not report the session state");
    await expect(
      resolveGetOmpSessionCapabilities(
        { agentId: "a" },
        channel(Promise.reject(new OmpProxyCommandError("secret session text"))),
      ),
    ).rejects.toThrow("OMP could not report the session state");
    await expect(
      resolveGetOmpSessionCapabilities(
        { agentId: "a" },
        channel(Promise.reject(new OmpProxyTimeoutError("t"))),
      ),
    ).rejects.toThrow("OMP did not report the session state in time");
  });

  test("says an advisor is reviewing only for a counted advisor that reports true", async () => {
    const read = (...advisors: Record<string, unknown>[]) =>
      resolveGetOmpSessionCapabilities(
        { agentId: "a" },
        channel(Promise.resolve(state({ advisors }))),
      );
    const counted = { planMode: false, extendedContext: true, advisorsEnabled: true, advisors: 2 };

    await expect(
      read({ model: "a", reviewing: false }, { model: "b", reviewing: true }),
    ).resolves.toEqual({ ...counted, advisorReviewing: true });
    // Not reviewing, OMP before 19.9.2, a malformed value, and an advisor that is not counted.
    for (const advisors of [
      [
        { model: "a", reviewing: false },
        { model: "b", reviewing: false },
      ],
      [{ model: "a" }, { model: "b" }],
      [
        { model: "a", reviewing: "yes" },
        { model: "b", reviewing: null },
      ],
      [{ model: "a" }, { model: "b" }, { reviewing: true }],
    ])
      await expect(read(...advisors)).resolves.toStrictEqual(counted);
  });

  test("switches plan mode with the exact command and reports the mode read back", async () => {
    const request = vi
      .fn()
      .mockResolvedValueOnce({ agentInvoked: false })
      .mockResolvedValueOnce(state({ planModeEnabled: true }))
      .mockResolvedValueOnce({ agentInvoked: false })
      .mockResolvedValueOnce(state({ planModeEnabled: false }));
    const attached: OmpSubagentChannel = { controls: () => "attached", request };
    await expect(resolveSetOmpPlanMode({ agentId: "a", enabled: true }, attached)).resolves.toEqual(
      { planMode: true },
    );
    await expect(
      resolveSetOmpPlanMode({ agentId: "a", enabled: false }, attached),
    ).resolves.toEqual({ planMode: false });
    expect(request.mock.calls).toEqual([
      ["a", { type: "prompt", message: "/plan on" }],
      ["a", { type: "get_state" }],
      ["a", { type: "prompt", message: "/plan off" }],
      ["a", { type: "get_state" }],
    ]);
    // OMP answers a refused /plan with text: the read-back mode tells the caller it did not change.
    const refused = vi
      .fn()
      .mockResolvedValueOnce({ agentInvoked: false })
      .mockResolvedValueOnce(state({ planModeEnabled: false }));
    await expect(
      resolveSetOmpPlanMode(
        { agentId: "a", enabled: true },
        { controls: () => "attached", request: refused },
      ),
    ).resolves.toEqual({ planMode: false });
    await expect(
      resolveSetOmpPlanMode({ agentId: "a", enabled: true }, channel(undefined)),
    ).rejects.toThrow("Subagent controls are not attached to this agent");
    await expect(
      resolveSetOmpPlanMode(
        { agentId: "a", enabled: true },
        channel(Promise.reject(new OmpProxyTimeoutError("t"))),
      ),
    ).rejects.toThrow("OMP did not confirm plan mode in time");
    await expect(
      resolveSetOmpPlanMode(
        { agentId: "a", enabled: true },
        channel(Promise.reject(new OmpProxyCommandError("secret"))),
      ),
    ).rejects.toThrow("OMP could not change plan mode");
  });

  test("starts a bounded loop only from off and stops with /loop off", async () => {
    const request = vi
      .fn()
      .mockResolvedValueOnce(state({ loop: null }))
      .mockResolvedValueOnce({ agentInvoked: false })
      .mockResolvedValueOnce(
        state({
          loop: { state: "waiting", limit: { kind: "iterations", initial: 3, remaining: 3 } },
        }),
      )
      .mockResolvedValueOnce(state({ loop: { state: "waiting" } }))
      .mockResolvedValueOnce({ agentInvoked: false })
      .mockResolvedValueOnce(state({ loop: null }));
    const attached: OmpSubagentChannel = { controls: () => "attached", request };
    await expect(
      resolveControlOmpLoop({ agentId: "a", action: "start", iterations: 3 }, attached),
    ).resolves.toMatchObject({ loop: { state: "waiting" } });
    await expect(
      resolveControlOmpLoop({ agentId: "a", action: "stop" }, attached),
    ).resolves.toEqual({
      loop: null,
    });
    expect(request.mock.calls.map(([, command]) => command)).toEqual([
      { type: "get_state" },
      { type: "prompt", message: "/loop 3" },
      { type: "get_state" },
      { type: "get_state" },
      { type: "prompt", message: "/loop off" },
      { type: "get_state" },
    ]);
  });

  test("two concurrent starts on an off loop send exactly one /loop N", async () => {
    let loop: unknown = null;
    const request = vi.fn(async (_agentId: string, command: { type: string; message?: string }) => {
      await Promise.resolve();
      if (command.type === "prompt") {
        loop = { state: "waiting" };
        return { agentInvoked: false };
      }
      return state({ loop });
    });
    const attached: OmpSubagentChannel = { controls: () => "attached", request: request as never };
    const results = await Promise.allSettled([
      resolveControlOmpLoop({ agentId: "a", action: "start", iterations: 3 }, attached),
      resolveControlOmpLoop({ agentId: "a", action: "start", iterations: 4 }, attached),
    ]);
    expect(results.map((result) => result.status)).toEqual(["fulfilled", "rejected"]);
    expect(
      request.mock.calls.filter(([, command]) => command.type === "prompt").map(([, c]) => c),
    ).toEqual([{ type: "prompt", message: "/loop 3" }]);
  });

  test("caps a loop condition command before it reaches the client", async () => {
    const request = vi.fn().mockResolvedValue(
      state({
        loop: { state: "running", condition: { command: "x".repeat(500), until: false } },
      }),
    );
    const { loop } = await resolveControlOmpLoop(
      { agentId: "a", action: "stop" },
      { controls: () => "attached", request },
    );
    expect(loop?.condition?.command).toHaveLength(200);
  });

  test("refuses a new limit while a loop is on, an old OMP, and invalid limits", async () => {
    for (const loopState of ["running", "paused", "waiting"]) {
      const enabled = vi.fn().mockResolvedValue(state({ loop: { state: loopState } }));
      await expect(
        resolveControlOmpLoop(
          { agentId: "a", action: "start", iterations: 3 },
          { controls: () => "attached", request: enabled },
        ),
      ).rejects.toThrow("Stop the current loop");
      expect(enabled).toHaveBeenCalledTimes(1);
    }
    const old = vi.fn().mockResolvedValue(state());
    await expect(
      resolveControlOmpLoop(
        { agentId: "a", action: "stop" },
        { controls: () => "attached", request: old },
      ),
    ).rejects.toThrow("OMP 19.8.7");
    expect(old).toHaveBeenCalledTimes(1);
    const request = vi.fn();
    for (const input of [
      { agentId: "a", action: "start", iterations: 0 },
      { agentId: "a", action: "start", iterations: 1001 },
      { agentId: "a", action: "start", iterations: 1.5 },
      { agentId: "a", action: "start", iterations: 2, prompt: "x" },
      { agentId: "a", action: "stop", iterations: 2 },
    ]) {
      await expect(
        resolveControlOmpLoop(input as never, { controls: () => "attached", request }),
      ).rejects.toThrow();
    }
    expect(request).not.toHaveBeenCalled();
  });

  describe("goal controls", () => {
    const goal = (status: string) => ({
      enabled: status === "active",
      mode: "active",
      goal: { status, objective: "ship it", tokensUsed: 1, timeUsedSeconds: 2 },
    });

    test("sends the exact command and reports the goal OMP then has", async () => {
      const request = vi
        .fn()
        .mockResolvedValueOnce(state({ loop: null, goal: goal("active") }))
        .mockResolvedValueOnce({ agentInvoked: false })
        .mockResolvedValueOnce(state({ loop: null, goal: goal("paused") }))
        .mockResolvedValueOnce(state({ loop: null, goal: goal("paused") }))
        .mockResolvedValueOnce({ agentInvoked: false })
        .mockResolvedValueOnce(state({ loop: null, goal: null }));
      const attached: OmpSubagentChannel = { controls: () => "attached", request };
      await expect(
        resolveControlOmpGoal({ agentId: "a", action: "pause" }, attached),
      ).resolves.toMatchObject({ goal: { goal: { status: "paused" } } });
      await expect(
        resolveControlOmpGoal({ agentId: "a", action: "drop" }, attached),
      ).resolves.toEqual({ goal: null });
      expect(request.mock.calls.map(([, command]) => command)).toEqual([
        { type: "get_state" },
        { type: "prompt", message: "/goal pause" },
        { type: "get_state" },
        { type: "get_state" },
        { type: "prompt", message: "/goal drop" },
        { type: "get_state" },
      ]);
    });

    test("session capabilities carry the goal when OMP reports one and omit it otherwise", async () => {
      const read = (overrides: Record<string, unknown>) =>
        resolveGetOmpSessionCapabilities(
          { agentId: "a" },
          { controls: () => "attached", request: vi.fn().mockResolvedValue(state(overrides)) },
        );
      await expect(read({ goal: goal("paused") })).resolves.toMatchObject({ goal: goal("paused") });
      await expect(read({ goal: null })).resolves.toMatchObject({ goal: null });
      expect(await read({})).not.toHaveProperty("goal");
    });

    test("serializes controls on one agent and caps the objective", async () => {
      let current: unknown = goal("active");
      const request = vi.fn(
        async (_agentId: string, command: { type: string; message?: string }) => {
          await Promise.resolve();
          if (command.type === "prompt") {
            current = goal("paused");
            return { agentInvoked: false };
          }
          return state({
            loop: null,
            goal: {
              ...(current as object),
              goal: { ...(current as { goal: object }).goal, objective: "x".repeat(500) },
            },
          });
        },
      );
      const attached: OmpSubagentChannel = {
        controls: () => "attached",
        request: request as never,
      };
      const results = await Promise.allSettled([
        resolveControlOmpGoal({ agentId: "a", action: "pause" }, attached),
        resolveControlOmpGoal({ agentId: "a", action: "pause" }, attached),
      ]);
      expect(results.map((result) => result.status)).toEqual(["fulfilled", "fulfilled"]);
      const first = results[0];
      if (first?.status === "fulfilled") expect(first.value.goal?.goal.objective).toHaveLength(200);
      const calls = request.mock.calls.map(([, command]) => command.type);
      // Each control reads, sends, reads; the second never starts before the first finishes.
      expect(calls).toEqual([
        "get_state",
        "prompt",
        "get_state",
        "get_state",
        "prompt",
        "get_state",
      ]);
    });

    test("refuses an old OMP, a session without a goal, and invalid input before any command", async () => {
      const old = vi.fn().mockResolvedValue(state({ goal: goal("active") }));
      await expect(
        resolveControlOmpGoal(
          { agentId: "a", action: "pause" },
          { controls: () => "attached", request: old },
        ),
      ).rejects.toThrow("OMP 19.8.7");
      const noGoal = vi.fn().mockResolvedValue(state({ loop: null, goal: null }));
      await expect(
        resolveControlOmpGoal(
          { agentId: "a", action: "drop" },
          { controls: () => "attached", request: noGoal },
        ),
      ).rejects.toThrow("no goal");
      expect(old).toHaveBeenCalledTimes(1);
      expect(noGoal).toHaveBeenCalledTimes(1);
      const request = vi.fn();
      for (const input of [
        { agentId: "a", action: "set" },
        { agentId: "a", action: "budget", tokens: 5 },
        { agentId: "a", action: "pause", objective: "x" },
        { agentId: "", action: "pause" },
        { action: "pause" },
      ]) {
        await expect(
          resolveControlOmpGoal(input as never, { controls: () => "attached", request }),
        ).rejects.toThrow();
      }
      await expect(
        resolveControlOmpGoal(
          { agentId: "a", action: "pause" },
          { controls: () => "off", request },
        ),
      ).rejects.toThrow("not attached");
      expect(request).not.toHaveBeenCalled();
    });
  });

  test("reports the agent's controls status", () => {
    expect(
      resolveGetOmpSubagentControls(
        { agentId: "a" },
        { controls: () => "wrapped", request: () => undefined },
      ),
    ).toEqual({ controls: "wrapped" });
  });

  test("never forwards OMP's own error text", async () => {
    const input = { agentId: "a", subagentId: "s" };
    await expect(resolveCancelOmpSubagent(input, channel(undefined))).rejects.toThrow(
      "Subagent controls are not attached to this agent",
    );
    await expect(
      resolveCancelOmpSubagent(input, channel(Promise.resolve({ cancelled: false }))),
    ).resolves.toEqual({ cancelled: false });
    await expect(
      resolveCancelOmpSubagent(input, channel(Promise.reject(new OmpProxyTimeoutError("t")))),
    ).rejects.toThrow("OMP did not confirm the cancellation in time");
    await expect(
      resolveSteerOmpSubagent(
        { ...input, message: "focus" },
        channel(Promise.reject(new OmpProxyCommandError("secret subagent output"))),
      ),
    ).rejects.toThrow("OMP did not accept the message");
    await expect(
      resolveSteerOmpSubagent({ ...input, message: "focus" }, channel(Promise.resolve(undefined))),
    ).resolves.toEqual({ accepted: true });
  });
});

type Hooks = Record<string, (payload: never, context: never) => Promise<unknown>>;

function fakeServer(enabled: boolean) {
  const hooks: Hooks = {};
  const handlers = new Map<string, (input: never) => Promise<unknown>>();
  const server = {
    addHook(name: string, handler: Hooks[string]) {
      hooks[name] = handler;
      return () => delete hooks[name];
    },
    handle(contract: { name: string }, handler: (input: never) => Promise<unknown>) {
      handlers.set(contract.name, handler);
    },
    registerSettings: () => ({
      read: async () => ({ status: "ready", revision: "1", values: { enabled } }),
      subscribe: () => () => {},
    }),
  } as unknown as Pick<PluginServerContext, "addHook" | "handle" | "registerSettings">;
  return { server, hooks, handlers };
}

function openRequest(overrides: Record<string, unknown> = {}) {
  return {
    agentId: "agent-1",
    workspaceId: null,
    provider: "omp",
    cwd: "/w",
    reason: "create",
    purpose: "interactive",
    title: null,
    background: false,
    labels: {},
    metadata: {},
    tools: [],
    env: {},
    mcpServers: {},
    ...overrides,
  };
}

describe("subagent control registration", () => {
  posix("wraps OMP opens behind the proxy and steers through it", async () => {
    const directory = await tempDirectory();
    const files = ompRpcProxyFiles(join(directory, "control"));
    const fakeOmp = join(directory, "fake-omp.mjs");
    await writeFile(fakeOmp, FAKE_OMP);
    const { server, hooks, handlers } = fakeServer(true);
    const remove = registerOmpSubagents(server, { files });
    const context = { paseo: {}, signal: new AbortController().signal } as never;
    try {
      const open = hooks["agent.open.before"];
      const result = (await open?.({ request: openRequest() } as never, context)) as {
        wrap?: string[];
      };
      expect(result.wrap).toEqual(["/bin/sh", files.launcher]);
      await expect(
        open?.({ request: openRequest({ purpose: "history" }) } as never, context),
      ).resolves.toBeUndefined();
      await expect(
        open?.({ request: openRequest({ wrap: ["/usr/bin/sandbox"] }) } as never, context),
      ).resolves.toBeUndefined();

      const omp = launch(
        result.wrap ?? [],
        [process.execPath, fakeOmp, "--mode", "rpc-ui"],
        "agent-1",
      );
      const cancel = handlers.get("paseo-omp.cancel-subagent");
      await vi.waitFor(
        () =>
          expect(cancel?.({ agentId: "agent-1", subagentId: "Worker" } as never)).resolves.toEqual({
            cancelled: true,
          }),
        { timeout: 10_000 },
      );
      await expect(cancel?.({ agentId: "agent-2", subagentId: "Worker" } as never)).rejects.toThrow(
        "Subagent controls are not attached to this agent",
      );
      omp.child.stdin.end();
    } finally {
      await remove();
    }
  });

  test("leaves the launch alone when controls are off or cannot apply", async () => {
    const directory = await tempDirectory();
    const files = ompRpcProxyFiles(join(directory, "control"));
    const context = { paseo: {}, signal: new AbortController().signal } as never;
    const off = fakeServer(false);
    const removeOff = registerOmpSubagents(off.server, { files });
    await expect(
      off.hooks["agent.open.before"]?.({ request: openRequest() } as never, context),
    ).resolves.toBeUndefined();
    await removeOff();
    // Nothing is installed until the host turns controls on.
    await expect(stat(files.directory)).rejects.toMatchObject({ code: "ENOENT" });
    const windows = fakeServer(true);
    const removeWindows = registerOmpSubagents(windows.server, { files, platform: "win32" });
    await expect(
      windows.hooks["agent.open.before"]?.({ request: openRequest() } as never, context),
    ).resolves.toBeUndefined();
    await removeWindows();
  });
});
