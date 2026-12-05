import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { createRuntimeOwner, removeSavedBodies } from "./runtime-owner";

type Owner = Awaited<ReturnType<typeof createRuntimeOwner>>;

const homes: string[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(homes.splice(0).map((home) => rm(home, { recursive: true, force: true })));
});

async function saveBody(bodies: string, runtimeId: string) {
  const directory = join(bodies, runtimeId, "tab");
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, "1.response"), "body");
  return join(bodies, runtimeId);
}

const exists = (path: string) =>
  stat(path).then(
    () => true,
    () => false,
  );

it("deletes a session's saved bodies when it stops, and a starting supervisor sweeps the rest", async () => {
  const home = await mkdtemp(join(tmpdir(), "shared-browser-bodies-"));
  homes.push(home);
  vi.stubEnv("PASEO_HOME", home);
  const bodies = join(home, "plugin-data", "shared-browser", "bodies");
  const leftover = await saveBody(bodies, "dead-supervisor-session");

  await removeSavedBodies();
  expect(await exists(leftover)).toBe(false);

  const owner: Owner = await createRuntimeOwner();
  const stopping = await saveBody(bodies, "stopping-session");
  const running = await saveBody(bodies, "running-session");
  await owner.stop({
    runtimeId: "stopping-session",
    runtime: { shutdown: async () => {} },
    tabs: new Map(),
    display: null,
  } as unknown as Parameters<Owner["stop"]>[0]);
  expect(await exists(stopping)).toBe(false);
  expect(await exists(running)).toBe(true);
});
