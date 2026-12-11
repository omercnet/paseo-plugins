import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { DaemonClient, type WaitForFinishResult } from "@getpaseo/client/internal/daemon-client";

const url = process.env.PASEO_CANARY_URL ?? "ws://127.0.0.1:6768/ws";
const password = process.env.PASEO_CANARY_PASSWORD;
const cwd = process.env.PASEO_CANARY_CWD ?? "/workspace/paseo-plugins";
const expectedOmpVersion = process.env.PASEO_CANARY_OMP_VERSION ?? "18.1.15";
const plugin = "paseo-omp";
// The image seeds the OMP profile `canary`; the plugin derives this provider from it.
const profileProvider = "omp-canary";
const mockModel = "canary-mock/deterministic";

if (!password) throw new Error("PASEO_CANARY_PASSWORD is required");

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function ago(timestamp: string | null | undefined): string {
  return timestamp ? `${((Date.now() - Date.parse(timestamp)) / 1000).toFixed(1)}s ago` : "never";
}

// Mock turns settle in milliseconds, so a timeout means a stalled turn. Say where it stalled.
function describeAgent(result: WaitForFinishResult): string {
  const agent = result.final;
  if (!agent) return "no agent snapshot";
  return [
    `agent ${agent.id} on ${agent.provider} ${agent.status}`,
    agent.activeTurn ? `turn started ${ago(agent.activeTurn.startedAt)}` : "no active turn",
    `last update ${ago(agent.updatedAt)}`,
    `${agent.pendingPermissions.length} pending permissions`,
    ...(agent.lastError ? [`last error: ${agent.lastError}`] : []),
  ].join(", ");
}

function assertFinished(result: WaitForFinishResult, expected: string): void {
  assert(
    result.status === "idle",
    `Expected idle result, received ${result.status}: ${result.error ?? result.lastMessage ?? "no detail"} (${describeAgent(result)})`,
  );
  assert(result.error === null, `Agent failed: ${result.error ?? "unknown error"}`);
  assert(result.lastMessage === expected, `Expected ${expected}, received ${result.lastMessage}`);
}

async function until<T>(
  read: () => Promise<T>,
  done: (value: T) => boolean,
  message: (value: T) => string,
  timeoutMs = 30_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let value = await read();
  while (!done(value)) {
    if (Date.now() > deadline) throw new Error(message(value));
    await sleep(250);
    value = await read();
  }
  return value;
}

async function connectCanaryClient(): Promise<DaemonClient> {
  const deadline = Date.now() + 60_000;
  let lastError: unknown;
  while (Date.now() < deadline) {
    const candidate = new DaemonClient({
      url,
      password,
      clientId: `paseo-omp-canary-${randomUUID()}`,
      clientType: "cli",
      appVersion: "0.20.3",
      reconnect: { enabled: false },
    });
    try {
      await candidate.connect();
      const catalog = await candidate.getPluginCatalog();
      if (catalog.some((entry) => entry.id === plugin)) return candidate;
      lastError = new Error(`${plugin} is not registered yet`);
    } catch (error) {
      lastError = error;
    }
    await candidate.close().catch(() => undefined);
    await sleep(250);
  }
  throw new Error(`Paseo canary did not become ready: ${String(lastError)}`);
}

const client = await connectCanaryClient();
const createdAgentIds: string[] = [];
const summary: Record<string, unknown> = {};

function rpc<T>(method: string, input: unknown): Promise<T> {
  return client.invokePluginRpc(plugin, `${plugin}.${method}`, input) as Promise<T>;
}

async function createOmpAgent(provider: string, initialPrompt: string): Promise<string> {
  const agent = await client.createAgent({
    provider,
    cwd,
    model: mockModel,
    modeId: "full",
    initialPrompt,
  });
  createdAgentIds.push(agent.id);
  return agent.id;
}

async function deleteTrackedAgent(agentId: string): Promise<void> {
  await client.deleteAgent(agentId);
  const index = createdAgentIds.indexOf(agentId);
  if (index >= 0) createdAgentIds.splice(index, 1);
}

type SettingsRead = { status: string; revision: string; values: Record<string, unknown> };

async function writeMaxSessions(maxSessions: number): Promise<void> {
  const current = (await client.invokePluginRpc(
    plugin,
    "settings.provider-launch.read",
    {},
  )) as SettingsRead;
  assert(current.status === "ready", `Launch settings are ${current.status}`);
  const saved = (await client.invokePluginRpc(plugin, "settings.provider-launch.write", {
    revision: current.revision,
    values: { ...current.values, maxSessions },
  })) as { status: string };
  assert(saved.status === "saved", `Saving maxSessions ${maxSessions} returned ${saved.status}`);
}

try {
  // The plugin's own OMP probe, against the binary the image pins.
  const health = await rpc<{
    binary?: { version?: { major: number; minor: number; patch: number } | null };
    rpcUi?: { supported?: boolean | null };
  }>("get-provider-health", { force: true });
  const version = health.binary?.version;
  const actualOmpVersion = version ? `${version.major}.${version.minor}.${version.patch}` : null;
  assert(
    actualOmpVersion === expectedOmpVersion,
    `Expected OMP ${expectedOmpVersion}, got ${actualOmpVersion}`,
  );
  assert(health.rpcUi?.supported === true, "OMP rpc-ui health probe did not pass");
  summary.omp = actualOmpVersion;

  // The image seeds 5.x `omp-plugin` config. Listing providers runs syncOmpProviderConfig.
  const seeded = (await client.getDaemonConfig()).config;
  const seededLegacy = Object.keys(seeded.providers).filter((id) => id.startsWith("omp-plugin"));
  assert(seededLegacy.length > 0, "The daemon dropped the seeded omp-plugin provider entry");
  const listed = await rpc<{ providers: { id: string; store?: { profile?: string } }[] }>(
    "list-providers",
    {},
  );
  const listedIds = listed.providers.map((entry) => entry.id);
  assert(listedIds.includes("omp"), `list-providers is missing omp: ${listedIds.join(", ")}`);
  assert(
    listed.providers.some(
      (entry) => entry.id === profileProvider && entry.store?.profile === "canary",
    ),
    `list-providers is missing ${profileProvider}: ${JSON.stringify(listed.providers)}`,
  );
  const stores = await rpc<{ profiles: string[] }>("list-stores", {});
  assert(stores.profiles.includes("canary"), `list-stores: ${stores.profiles.join(", ")}`);

  const { config } = await client.getDaemonConfig();
  assert(config.providers.omp?.enabled === true, "The plugin did not enable native omp");
  const derived = config.providers[profileProvider] as
    | { extends?: string; env?: Record<string, string> }
    | undefined;
  assert(
    derived?.extends === "omp" && derived.env?.OMP_PROFILE === "canary",
    `Derived provider entry is wrong: ${JSON.stringify(derived)}`,
  );
  const legacy = Object.keys(config.providers).filter((id) => id.startsWith("omp-plugin"));
  assert(legacy.length === 0, `Legacy provider entries remain: ${legacy.join(", ")}`);
  const profile = config.agentProfiles?.find((entry) => entry.id === "canary-legacy");
  assert(
    profile?.provider === "omp" && profile.model === undefined,
    `Legacy agent profile was not moved to omp: ${JSON.stringify(profile)}`,
  );
  const metadata = config.metadataGeneration.providers;
  assert(
    metadata.length === 1 && metadata[0]?.provider === "omp" && metadata[0].model === undefined,
    `Legacy metadata generation was not moved to omp: ${JSON.stringify(metadata)}`,
  );
  summary.config = { seededLegacy, providers: listedIds };

  // The registry applies the patch live; both providers must become usable without a restart.
  await until(
    () => client.listAvailableProviders(),
    (payload) =>
      ["omp", profileProvider].every((id) =>
        payload.providers.some((entry) => entry.provider === id && entry.available),
      ),
    (payload) => `Providers did not become available: ${JSON.stringify(payload.providers)}`,
  );
  const models = await client.listProviderModels("omp", { cwd });
  assert(!models.error, `Model discovery failed: ${models.error}`);
  assert(
    models.models?.some((model) => model.id === mockModel),
    `Mock model is missing from omp: ${JSON.stringify(models.models?.map((model) => model.id))}`,
  );

  // A turn on native omp and one on the derived profile provider, both against the mock LLM.
  const primary = await createOmpAgent("omp", "Reply normally for the deterministic canary.");
  assertFinished(await client.waitForFinish(primary, 120_000), "CANARY_MOCK_OK");
  const profiled = await createOmpAgent(profileProvider, "Reply from the canary profile.");
  assertFinished(await client.waitForFinish(profiled, 120_000), "CANARY_MOCK_OK");
  assert(
    (await client.fetchAgent(profiled))?.agent.provider === profileProvider,
    `The profile agent does not run on ${profileProvider}`,
  );
  summary.turns = ["omp", profileProvider];

  // The session limit hook refuses an open past maxSessions; two OMP agents are open now.
  await writeMaxSessions(2);
  let refusal: string | null = null;
  try {
    const extra = await createOmpAgent("omp", "This open must be refused.");
    const result = await client.waitForFinish(extra, 30_000);
    refusal = result.error ?? result.final?.lastError ?? null;
  } catch (error) {
    refusal = error instanceof Error ? error.message : String(error);
  }
  await writeMaxSessions(32);
  assert(
    refusal?.includes("OMP session limit reached"),
    `An open past the session limit was not refused: ${refusal}`,
  );
  summary.sessionLimit = true;
  await deleteTrackedAgent(profiled);

  // OMP's task tool on native omp; the plugin appends its read-only subagent strip after the turn.
  const parent = await createOmpAgent("omp", "CANARY_SUBAGENT");
  assertFinished(await client.waitForFinish(parent, 120_000), "CANARY_SUBAGENT_OK");
  await until(
    () => client.fetchAgentTimeline(parent, { direction: "tail", limit: 200 }),
    (timeline) => JSON.stringify(timeline.entries).includes("omp-subagents"),
    (timeline) =>
      `The subagent strip row is missing: ${JSON.stringify(timeline.entries.map(({ item }) => item.type))}`,
    10_000,
  );
  summary.subagentStrip = true;

  // A Hub service the agent's OMP session owns stops when the agent closes.
  const hubAgent = await createOmpAgent("omp", "CANARY_HUB_START");
  assertFinished(await client.waitForFinish(hubAgent, 120_000), "CANARY_HUB_OK");
  type Processes = { processes?: { name?: string; state?: string; owner?: string | null }[] };
  const hubProcess = (await rpc<Processes>("list-processes", { cwd })).processes?.find((entry) =>
    entry.name?.startsWith("canary-sleeper-"),
  );
  assert(hubProcess?.state === "running" && hubProcess.name, "The canary Hub service is missing");
  const hubLog = await rpc<{ content?: string }>("tail-log", { cwd, name: hubProcess.name });
  assert(typeof hubLog.content === "string", "Hub log content is missing");
  await deleteTrackedAgent(hubAgent);
  await until(
    () => rpc<Processes>("list-processes", { cwd }),
    (result) =>
      !result.processes?.some(
        (entry) => entry.name === hubProcess.name && entry.state === "running",
      ),
    () => `Closing the owning agent left Hub service ${hubProcess.name} running`,
    15_000,
  );
  summary.hubCleanup = { owner: hubProcess.owner ?? null };

  const rpcResults = await Promise.all([
    rpc("list-memory", { cwd }),
    rpc("list-config", {}),
    rpc("list-quotas", {}),
  ]);
  summary.pluginRpcs = rpcResults.map((result) => Object.keys(result as Record<string, unknown>));

  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
} finally {
  for (const agentId of createdAgentIds.reverse()) {
    await client.deleteAgent(agentId).catch(() => undefined);
  }
  await client.close();
}
