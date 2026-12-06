/** The client starts a supervisor when none is reachable, including after the one it was using has died. */
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { RUNTIME_PROTOCOL_VERSION } from "./runtime-protocol";
import type { SupervisorPaths } from "./supervisor";
import { SupervisorClient } from "./supervisor-client";

let root: string;
let paths: SupervisorPaths;
let server: Server | null = null;
const sockets = new Set<Socket>();

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "psp-"));
  await mkdir(root, { recursive: true });
  paths = {
    root,
    // Windows cannot listen on a socket file in a temp directory; use a named pipe like the real supervisor.
    socket:
      process.platform === "win32"
        ? String.raw`\\.\pipe\paseo-shared-browser-test-${process.pid}`
        : join(root, "s.sock"),
    token: join(root, "runtime.token"),
    endpoint: join(root, "runtime.json"),
    lock: join(root, "startup.lock"),
  };
});

afterEach(async () => {
  await stopFakeSupervisor();
  await rm(root, { recursive: true, force: true });
});

/** Answers bridge requests with a valid lease, like the real supervisor's claim and heartbeat. */
async function startFakeSupervisor(): Promise<void> {
  const listening = createServer((socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
      for (const line of chunk.split("\n").filter(Boolean)) {
        const request = JSON.parse(line) as { id: string; bridgeId: string };
        const lease = {
          bridgeId: request.bridgeId,
          epoch: 1,
          heartbeatIntervalMs: 60_000,
          expiresAt: Date.now() + 120_000,
        };
        socket.write(`${JSON.stringify({ id: request.id, ok: true, result: lease })}\n`);
      }
    });
  });
  server = listening;
  await new Promise<void>((resolve) => listening.listen(paths.socket, resolve));
  await writeFile(paths.token, "token\n", { mode: 0o600 });
  await writeFile(
    paths.endpoint,
    JSON.stringify({ version: RUNTIME_PROTOCOL_VERSION, socket: paths.socket }),
    { mode: 0o600 },
  );
}

async function stopFakeSupervisor(): Promise<void> {
  for (const socket of sockets) socket.destroy();
  const closing = server;
  server = null;
  if (closing) await new Promise<void>((resolve) => closing.close(() => resolve()));
  await rm(paths.endpoint, { force: true });
  await rm(paths.token, { force: true });
  await rm(paths.socket, { force: true });
}

it("launches a supervisor on the first connect and again after it has died", async () => {
  const launch = vi.fn(startFakeSupervisor);
  const client = new SupervisorClient({ bridgeId: "launch-test", paths, launch });
  try {
    await client.connect();
    expect(launch).toHaveBeenCalledTimes(1);

    await stopFakeSupervisor();
    await vi.waitFor(() => expect((client as unknown as { socket: unknown }).socket).toBeNull());

    await client.connect();
    expect(launch).toHaveBeenCalledTimes(2);
  } finally {
    client.disconnect();
  }
});

it("reports the missing supervisor when it has no way to launch one", async () => {
  const client = new SupervisorClient({ bridgeId: "no-launch-test", paths });
  await expect(client.connect()).rejects.toMatchObject({ code: "ENOENT" });
});
