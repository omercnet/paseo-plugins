import { randomBytes, timingSafeEqual } from "node:crypto";
import { chmod, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { OMP_PLAN_MESSAGES, OMP_PROXY_COMMANDS } from "./omp-rpc-proxy";

/** The one non-string command: OMP's local handoff, which neither calls a model nor changes the session. */
export const OMP_LOCAL_HANDOFF = { type: "handoff", local: true } as const;

/** A read of the session state; the proxy keeps only the capability fields of OMP's answer. */
export const OMP_GET_STATE = { type: "get_state" } as const;

/** OMP's own `/plan on|off`, sent as a prompt: a local command that calls no model. */
export const ompPlanCommand = (enabled: boolean) =>
  ({ type: "prompt", message: enabled ? "/plan on" : "/plan off" }) as const;

export type OmpProxyCommand =
  | ({ type: (typeof OMP_PROXY_COMMANDS)[number] } & Record<string, string>)
  | typeof OMP_LOCAL_HANDOFF
  | typeof OMP_GET_STATE
  | {
      type: "prompt";
      message:
        | (typeof OMP_PLAN_MESSAGES)[number]
        | "/loop off"
        | `/loop ${number}`
        | "/goal pause"
        | "/goal resume"
        | "/goal drop";
    };

/** OMP answered the command with `success: false`; `message` is OMP's own text. */
export class OmpProxyCommandError extends Error {}
export class OmpProxyTimeoutError extends Error {}

const MAX_LINE = 1024 * 1024;
const HELLO_TIMEOUT_MS = 5_000;
export const OMP_PROXY_REQUEST_TIMEOUT_MS = 10_000;

/** `sun_path` holds 104 bytes on macOS and 108 on Linux; a deeper TMPDIR cannot host the socket. */
const SOCKET_PATH_MAX = 103;

function socketRoot(): string {
  const base = tmpdir();
  const longest = join(base, "paseo-omp-XXXXXX", "control.sock");
  return Buffer.byteLength(longest) > SOCKET_PATH_MAX ? "/tmp" : base;
}

interface Pending {
  resolve(data: unknown): void;
  reject(error: Error): void;
  timer: ReturnType<typeof setTimeout>;
}

class ProxyConnection {
  private nextId = 0;
  private readonly pending = new Map<number, Pending>();

  constructor(private readonly socket: Socket) {}

  request(command: OmpProxyCommand, timeoutMs: number): Promise<unknown> {
    this.nextId += 1;
    const id = this.nextId;
    const { promise, resolve, reject } = Promise.withResolvers<unknown>();
    const timer = setTimeout(() => {
      this.pending.delete(id);
      reject(new OmpProxyTimeoutError("OMP did not answer in time"));
    }, timeoutMs);
    this.pending.set(id, { resolve, reject, timer });
    this.socket.write(`${JSON.stringify({ type: "request", id, command })}\n`);
    return promise;
  }

  settle(message: { id?: unknown; success?: unknown; data?: unknown; error?: unknown }): void {
    if (typeof message.id !== "number") return;
    const pending = this.pending.get(message.id);
    if (!pending) return;
    this.pending.delete(message.id);
    clearTimeout(pending.timer);
    if (message.success === true) pending.resolve(message.data);
    else
      pending.reject(
        new OmpProxyCommandError(typeof message.error === "string" ? message.error : "failed"),
      );
  }

  close(): void {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error("The OMP session closed"));
    }
    this.pending.clear();
    this.socket.destroy();
  }
}

function sameToken(expected: Buffer, value: unknown): boolean {
  if (typeof value !== "string") return false;
  const given = Buffer.from(value);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/**
 * The plugin end of the proxy channel. It listens on a socket in a fresh private directory and
 * publishes the socket path with a random token in `endpointPath` (mode 0600). A proxy proves it
 * read that file by sending the token, then names the Paseo agent whose OMP process it runs; the
 * newest proxy for an agent wins, as when OMP restarts with another approval mode.
 */
export class OmpRpcControlServer {
  private server: Server | undefined;
  private directory: string | undefined;
  private readonly token = randomBytes(32).toString("hex");
  private readonly agents = new Map<string, ProxyConnection>();

  constructor(
    private readonly endpointPath: string,
    private readonly events: {
      attached(agentId: string): void;
      changed(agentId: string): void;
      detached(agentId: string): void;
    },
  ) {}

  async start(): Promise<void> {
    const directory = await mkdtemp(join(socketRoot(), "paseo-omp-"));
    this.directory = directory;
    const path = join(directory, "control.sock");
    const server = createServer((socket) => this.accept(socket));
    this.server = server;
    const listening = Promise.withResolvers<void>();
    server.once("error", listening.reject);
    server.listen(path, () => {
      server.off("error", listening.reject);
      listening.resolve();
    });
    await listening.promise;
    await chmod(path, 0o600);
    const pending = `${this.endpointPath}.${process.pid}.tmp`;
    await writeFile(pending, JSON.stringify({ path, token: this.token }), { mode: 0o600 });
    await rename(pending, this.endpointPath);
  }

  async stop(): Promise<void> {
    for (const connection of this.agents.values()) connection.close();
    this.agents.clear();
    const server = this.server;
    this.server = undefined;
    if (server) {
      const closed = Promise.withResolvers<void>();
      server.close(() => closed.resolve());
      await closed.promise;
    }
    if (this.directory) await rm(this.directory, { recursive: true, force: true });
    this.directory = undefined;
  }

  isAttached(agentId: string): boolean {
    return this.agents.has(agentId);
  }

  request(
    agentId: string,
    command: OmpProxyCommand,
    timeoutMs = OMP_PROXY_REQUEST_TIMEOUT_MS,
  ): Promise<unknown> | undefined {
    return this.agents.get(agentId)?.request(command, timeoutMs);
  }

  private accept(socket: Socket): void {
    const expected = Buffer.from(this.token);
    let agentId: string | undefined;
    let connection: ProxyConnection | undefined;
    let buffered = "";
    const hello = setTimeout(() => socket.destroy(), HELLO_TIMEOUT_MS);
    socket.setEncoding("utf8");
    socket.on("error", () => {});
    socket.on("close", () => {
      clearTimeout(hello);
      connection?.close();
      if (agentId !== undefined && this.agents.get(agentId) === connection) {
        this.agents.delete(agentId);
        this.events.detached(agentId);
      }
    });
    socket.on("data", (text: string) => {
      buffered += text;
      if (buffered.length > MAX_LINE) socket.destroy();
      for (let end = buffered.indexOf("\n"); end !== -1; end = buffered.indexOf("\n")) {
        const line = buffered.slice(0, end);
        buffered = buffered.slice(end + 1);
        let message: Record<string, unknown>;
        try {
          message = JSON.parse(line);
        } catch {
          socket.destroy();
          return;
        }
        if (!connection) {
          const id = message.agentId;
          if (message.type !== "hello" || !sameToken(expected, message.token)) {
            socket.destroy();
            return;
          }
          if (typeof id !== "string" || id.length === 0 || id.length > 256) {
            socket.destroy();
            return;
          }
          clearTimeout(hello);
          agentId = id;
          connection = new ProxyConnection(socket);
          this.agents.get(id)?.close();
          this.agents.set(id, connection);
          this.events.attached(id);
        } else if (message.type === "response") {
          connection.settle(message);
        } else if (message.type === "changed" && agentId !== undefined) {
          this.events.changed(agentId);
        }
      }
    });
  }
}
