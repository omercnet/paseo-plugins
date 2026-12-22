import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { isOmpGoalMessage } from "../shared/goal";
import { isOmpLoopMessage, OMP_LOOP_MAX_ITERATIONS } from "../shared/loop";

/** The JSONL request ids the proxy gives OMP; Paseo's own are `req_<n>`. */
export const OMP_PROXY_REQUEST_ID_PREFIX = "paseo-omp-proxy:";
/** The OMP RPC commands the plugin may send into a session, and nothing else. */
export const OMP_PROXY_COMMANDS = ["get_subagents", "cancel_subagent", "steer_subagent"] as const;
/** The only `prompt` texts that cross: OMP's plan mode switch, which it handles as a local command. */
export const OMP_PLAN_MESSAGES = ["/plan on", "/plan off"] as const;
/** The `get_state` fields an answer keeps; the rest carries the system prompt and tool schemas. */
export const OMP_STATE_FIELDS = [
  "planModeEnabled",
  "extendedContextEnabled",
  "advisorEnabled",
  "advisors",
  "loop",
  "goal",
] as const;

/**
 * A Node script Paseo starts in place of `omp --mode rpc-ui`. It starts OMP itself and copies both
 * pipes through, a whole line at a time, so it can write a plugin command between two of Paseo's
 * lines and keep OMP's answer, which carries a `paseo-omp-proxy:` id, out of Paseo's stream. Once
 * OMP is ready it connects to the endpoint the plugin server publishes, and reconnects when the
 * plugin restarts.
 */
export function ompRpcProxyScript(endpointPath: string): string {
  return `// Written by the paseo-omp plugin. Paseo starts OMP through this file; see server/omp-rpc-proxy.ts.
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { connect } from "node:net";

const ENDPOINT = ${JSON.stringify(endpointPath)};
const ID_PREFIX = ${JSON.stringify(OMP_PROXY_REQUEST_ID_PREFIX)};
const COMMANDS = new Set(${JSON.stringify(OMP_PROXY_COMMANDS)});
const PLAN_MESSAGES = new Set(${JSON.stringify(OMP_PLAN_MESSAGES)});
const isLoopMessage = ${isOmpLoopMessage.toString()};
const LOOP_MAX = ${OMP_LOOP_MAX_ITERATIONS};
const isGoalMessage = ${isOmpGoalMessage.toString()};
const STATE_FIELDS = ${JSON.stringify(OMP_STATE_FIELDS)};
const OWN_RESPONSE = Buffer.from('"' + ID_PREFIX);
const READY = Buffer.from('"ready"');
const SUBAGENT_EVENTS = [Buffer.from('"subagent_lifecycle"'), Buffer.from('"subagent_progress"')];
// OMP's own answers are small; a longer line is Paseo's and passes through without buffering,
// unless its head shows it answers one of the proxy's own requests: that line is dropped.
const MAX_INSPECTED_LINE = 1024 * 1024;
const OWN_ID_HEAD = 4096;
const OWN_ID = /"id":"(${OMP_PROXY_REQUEST_ID_PREFIX}\\d+)"/;
const MAX_CONTROL_LINE = 64 * 1024;
const AGENT_ID = process.env.PASEO_AGENT_ID ?? "";

const [command, ...args] = process.argv.slice(2);
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(command, args, { env, stdio: ["pipe", "pipe", "inherit"] });
let exiting = false;
child.on("error", (error) => {
  process.stderr.write("paseo-omp: could not start " + command + ": " + error.message + "\\n");
  finish(127, null);
});
child.on("close", (code, signal) => finish(code, signal));
for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"]) {
  process.on(signal, () => child.kill(signal));
}

// Paseo -> OMP. A plugin command waits while Paseo is midway through a line.
let midLine = false;
let inputEnded = false;
const queued = [];
child.stdin.on("error", () => {});
child.stdin.on("drain", () => process.stdin.resume());
process.stdin.on("data", (chunk) => {
  const last = chunk.lastIndexOf(10);
  if (last === -1) {
    midLine = true;
    toOmp(chunk);
    return;
  }
  toOmp(chunk.subarray(0, last + 1));
  for (const line of queued.splice(0)) toOmp(line);
  midLine = last + 1 < chunk.length;
  if (midLine) toOmp(chunk.subarray(last + 1));
});
process.stdin.on("end", () => {
  inputEnded = true;
  child.stdin.end();
});
function toOmp(bytes) {
  if (!child.stdin.write(bytes)) process.stdin.pause();
}
function inject(line) {
  if (midLine) queued.push(line);
  else toOmp(line);
}

// OMP -> Paseo, one whole line at a time.
let parts = [];
let partBytes = 0;
let passthrough = false;
let dropping = false;
let ready = false;
process.stdout.on("error", () => {});
process.stdout.on("drain", () => child.stdout.resume());
child.stdout.on("data", (chunk) => {
  let start = 0;
  while (start < chunk.length) {
    const newline = chunk.indexOf(10, start);
    const end = newline === -1 ? chunk.length : newline + 1;
    const piece = chunk.subarray(start, end);
    start = end;
    if (dropping) {
      if (newline !== -1) dropping = false;
      continue;
    }
    if (passthrough) {
      toPaseo(piece);
      if (newline !== -1) passthrough = false;
      continue;
    }
    if (newline === -1) {
      parts.push(piece);
      partBytes += piece.length;
      if (partBytes > MAX_INSPECTED_LINE) {
        const own = Buffer.concat(parts).subarray(0, OWN_ID_HEAD).toString("latin1").match(OWN_ID);
        if (own) {
          tooLarge(own[1]);
          dropping = true;
        } else {
          for (const part of parts) toPaseo(part);
          passthrough = true;
        }
        parts = [];
        partBytes = 0;
      }
      continue;
    }
    const line = parts.length > 0 ? Buffer.concat([...parts, piece]) : piece;
    parts = [];
    partBytes = 0;
    if (!keep(line)) toPaseo(line);
  }
});
function tooLarge(ompId) {
  const pending = inflight.get(ompId);
  if (pending === undefined) return;
  inflight.delete(ompId);
  send({ type: "response", id: pending.id, success: false, error: "reply too large" });
}
function toPaseo(bytes) {
  if (!process.stdout.write(bytes)) child.stdout.pause();
}
function parse(line) {
  try {
    return JSON.parse(line.toString("utf8"));
  } catch {
    return undefined;
  }
}
/** Takes OMP's answer to a plugin command out of the stream; watches the rest. */
function keep(line) {
  if (line.includes(OWN_RESPONSE)) {
    const message = parse(line);
    if (message?.type === "response" && typeof message.id === "string" && message.id.startsWith(ID_PREFIX)) {
      answer(message);
      return true;
    }
  }
  if (!ready && line.includes(READY) && parse(line)?.type === "ready") {
    ready = true;
    connectControl();
  }
  if (SUBAGENT_EVENTS.some((marker) => line.includes(marker))) changed();
  return false;
}

// Plugin server <-> proxy.
let control = null;
let retry = null;
let changeTimer = null;
let nextId = 0;
const inflight = new Map();
function send(message) {
  control?.write(JSON.stringify(message) + "\\n");
}
function connectControl() {
  if (control || exiting || !AGENT_ID) return;
  let endpoint;
  try {
    endpoint = JSON.parse(readFileSync(ENDPOINT, "utf8"));
  } catch {
    reconnectLater();
    return;
  }
  if (typeof endpoint?.path !== "string" || typeof endpoint?.token !== "string") {
    reconnectLater();
    return;
  }
  const socket = connect(endpoint.path);
  control = socket;
  socket.unref();
  socket.setEncoding("utf8");
  let buffered = "";
  socket.on("connect", () => send({ type: "hello", token: endpoint.token, agentId: AGENT_ID }));
  socket.on("data", (text) => {
    buffered += text;
    for (let newline = buffered.indexOf("\\n"); newline !== -1; newline = buffered.indexOf("\\n")) {
      const line = buffered.slice(0, newline);
      buffered = buffered.slice(newline + 1);
      request(line);
    }
    if (buffered.length > MAX_CONTROL_LINE) socket.destroy();
  });
  socket.on("error", () => {});
  socket.on("close", () => {
    if (control !== socket) return;
    control = null;
    inflight.clear();
    reconnectLater();
  });
}
function reconnectLater() {
  if (retry || exiting) return;
  retry = setTimeout(() => {
    retry = null;
    connectControl();
  }, 2000);
  retry.unref();
}
function request(line) {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return;
  }
  if (message?.type !== "request" || !Number.isSafeInteger(message.id)) return;
  const commandType = message.command?.type;
  // Only exact local commands cross, never a general prompt or a model handoff.
  const fields = Object.keys(message.command ?? {}).length;
  const handoff = commandType === "handoff" && message.command.local === true && fields === 2;
  const state = commandType === "get_state" && fields === 1;
  const plan = commandType === "prompt" && fields === 2 && PLAN_MESSAGES.has(message.command.message);
  const loop = commandType === "prompt" && fields === 2 && isLoopMessage(message.command.message, LOOP_MAX);
  const goal = commandType === "prompt" && fields === 2 && isGoalMessage(message.command.message);
  if (!(COMMANDS.has(commandType) || handoff || state || plan || loop || goal) || inputEnded) {
    send({ type: "response", id: message.id, success: false, error: "refused" });
    return;
  }
  nextId += 1;
  const ompId = ID_PREFIX + nextId;
  inflight.set(ompId, { id: message.id, state });
  inject(JSON.stringify({ ...message.command, id: ompId }) + "\\n");
}
function answer(message) {
  const pending = inflight.get(message.id);
  if (pending === undefined) return;
  inflight.delete(message.id);
  let data = message.data;
  if (pending.state && message.success === true) {
    const state = data !== null && typeof data === "object" ? data : {};
    data = Object.fromEntries(STATE_FIELDS.filter((field) => field in state).map((field) => [field, state[field]]));
    const pick = (value, keys) => value !== null && typeof value === "object" ? Object.fromEntries(keys.filter((key) => key in value).map((key) => [key, value[key]])) : value;
    // The goal carries its own id and timestamps; the UI shows only these.
    if (data.goal !== null && typeof data.goal === "object") {
      data.goal = pick(data.goal, ["enabled", "mode", "goal"]);
      if ("goal" in data.goal) data.goal.goal = pick(data.goal.goal, ["status", "objective", "tokenBudget", "tokensUsed", "timeUsedSeconds"]);
    }
    // The loop's nested objects can carry more than the UI shows, such as the loop's prompt.
    if (data.loop !== null && typeof data.loop === "object") {
      data.loop = pick(data.loop, ["state", "limit", "condition"]);
      if ("limit" in data.loop) data.loop.limit = pick(data.loop.limit, ["kind", "initial", "remaining", "durationMs", "deadlineMs"]);
      if ("condition" in data.loop) data.loop.condition = pick(data.loop.condition, ["command", "until"]);
    }
  }
  send({ type: "response", id: pending.id, success: message.success === true, data, error: message.error });
}
function changed() {
  if (changeTimer || !control) return;
  changeTimer = setTimeout(() => {
    changeTimer = null;
    send({ type: "changed" });
  }, 200);
  changeTimer.unref();
}

function finish(code, signal) {
  if (exiting) return;
  exiting = true;
  control?.destroy();
  for (const part of parts) process.stdout.write(part);
  process.stdout.write("", () => {
    if (signal) {
      process.removeAllListeners(signal);
      process.kill(process.pid, signal);
    }
    process.exit(code ?? 1);
  });
}
`;
}

const shellQuote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;

/**
 * The launch wrap: a POSIX shell script that sends OMP's RPC mode through the proxy and starts
 * anything else Paseo wraps for the agent, such as its stdio MCP servers, unchanged. The proxy runs
 * on the plugin's own Node; an Electron build is Node only with `ELECTRON_RUN_AS_NODE`, which
 * Paseo strips from every launch environment, so the script sets it for the proxy alone.
 */
export function ompRpcLauncherScript(nodePath: string, proxyPath: string): string {
  return `#!/bin/sh
# Written by the paseo-omp plugin: starts OMP's RPC mode behind the subagent control proxy.
rpc=
prev=
for arg do
  case "$prev $arg" in "--mode rpc"|"--mode rpc-ui") rpc=1 ;; esac
  case "$arg" in --mode=rpc|--mode=rpc-ui) rpc=1 ;; esac
  prev=$arg
done
[ -n "$rpc" ] || exec "$@"
ELECTRON_RUN_AS_NODE=1 exec ${shellQuote(nodePath)} ${shellQuote(proxyPath)} "$@"
`;
}

export interface OmpRpcProxyFiles {
  directory: string;
  endpoint: string;
  launcher: string;
}

export function ompRpcProxyFiles(directory: string): OmpRpcProxyFiles {
  return {
    directory,
    endpoint: join(directory, "endpoint.json"),
    launcher: join(directory, "omp-rpc-launcher.sh"),
  };
}

async function writeIfChanged(path: string, content: string): Promise<void> {
  const current = await readFile(path, "utf8").catch(() => undefined);
  if (current !== content) await writeFile(path, content, { mode: 0o600 });
}

/**
 * Writes the launcher and proxy into the plugin's private directory. Their paths and content stay
 * the same between plugin restarts, so the wrap an agent opened with matches the next open's and
 * Paseo does not reopen the agent for it.
 */
export async function installOmpRpcProxy(
  files: OmpRpcProxyFiles,
  nodePath: string = process.execPath,
): Promise<void> {
  await mkdir(files.directory, { recursive: true, mode: 0o700 });
  await chmod(files.directory, 0o700);
  const proxy = join(files.directory, "omp-rpc-proxy.mjs");
  await writeIfChanged(proxy, ompRpcProxyScript(files.endpoint));
  await writeIfChanged(files.launcher, ompRpcLauncherScript(nodePath, proxy));
}
