import { homedir } from "node:os";
import { describe, expect, test } from "vitest";
import { type OmpModelsRun, resolveListOmpModels } from "../server/omp-models";
import { currentOmpEnvironment, withOmpStore } from "../server/paths";
import type { BoundedRun } from "../server/provider-diagnostics";
import {
  listOmpModels,
  type OmpModelCandidate,
  OmpModelListResultSchema,
} from "../shared/omp-models";

const MODEL = {
  provider: "anthropic",
  id: "claude-sonnet-4-5",
  name: "Claude Sonnet 4.5",
  reasoning: true,
  thinking: { efforts: ["low", "high"], defaultLevel: "high" },
  input: ["text", "image"],
  contextWindow: 200_000,
};

interface RunHarness {
  run: OmpModelsRun;
  calls: Array<{ cwd: string; request: string; profile?: string }>;
}

/** A fake OMP that prints its ready frame, an unrelated event, then the given response. */
function createRunHarness(response: unknown = { success: true, data: { models: [MODEL] } }) {
  const harness: RunHarness = {
    calls: [],
    async run(cwd, request) {
      harness.calls.push({ cwd, request, profile: currentOmpEnvironment().OMP_PROFILE });
      const { id } = JSON.parse(request) as { id: string };
      const stdout = [
        JSON.stringify({ type: "ready", protocolVersion: 1 }),
        "not json",
        JSON.stringify({ type: "available_commands_update", commands: [] }),
        JSON.stringify({
          id,
          type: "response",
          command: "get_available_models",
          ...(response as object),
        }),
      ].join("\n");
      return {
        outcome: "exited",
        stdout,
        truncated: false,
        exitCode: 0,
        signal: null,
        spawnErrorCode: null,
        cleanupFailed: false,
      } satisfies BoundedRun;
    },
  };
  return harness;
}

function bytes(value: string): number {
  return Buffer.byteLength(value, "utf8");
}

describe("OMP model catalog contract", () => {
  test("rejects unknown input fields and bounds every candidate collection", () => {
    expect(listOmpModels.input.safeParse({ unexpected: true }).success).toBe(false);

    const candidate: OmpModelCandidate = {
      selector: "provider/model",
      provider: "provider",
      id: "model",
      reasoning: false,
      input: [],
      thinkingLevels: [],
    };
    expect(
      OmpModelListResultSchema.safeParse({ models: Array(4_096).fill(candidate) }).success,
    ).toBe(true);
    expect(
      OmpModelListResultSchema.safeParse({ models: Array(4_097).fill(candidate) }).success,
    ).toBe(false);
    expect(
      OmpModelListResultSchema.safeParse({
        models: [{ ...candidate, provider: "p".repeat(257) }],
      }).success,
    ).toBe(false);
    expect(
      OmpModelListResultSchema.safeParse({
        models: [{ ...candidate, input: Array(17).fill("text") }],
      }).success,
    ).toBe(false);
    expect(
      OmpModelListResultSchema.safeParse({
        models: [{ ...candidate, thinkingLevels: Array(17).fill("high") }],
      }).success,
    ).toBe(false);
    expect(
      OmpModelListResultSchema.safeParse({
        models: [{ ...candidate, contextWindow: 100_000_001 }],
      }).success,
    ).toBe(false);
  });
});

describe("resolveListOmpModels", () => {
  const withModels = (models: unknown[]) => createRunHarness({ success: true, data: { models } });

  test("asks OMP for its models once, from the daemon home by default", async () => {
    const harness = createRunHarness();

    await resolveListOmpModels({}, harness.run);

    expect(harness.calls).toHaveLength(1);
    expect(harness.calls[0]?.cwd).toBe(homedir());
    expect(JSON.parse(harness.calls[0]?.request ?? "")).toMatchObject({
      type: "get_available_models",
    });
    expect(harness.calls[0]?.request.endsWith("\n")).toBe(true);
  });

  test("lists a registry-scale catalog that exceeds the former 256-model result limit", async () => {
    const harness = withModels(
      Array.from({ length: 1_500 }, (_, index) => ({ ...MODEL, id: `model-${index}` })),
    );

    const result = await resolveListOmpModels({}, harness.run);

    expect(result.models).toHaveLength(1_500);
    expect(OmpModelListResultSchema.parse(result)).toEqual(result);
  });

  test("keeps included-price metadata, and nothing for models without it", async () => {
    const cost = { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 };
    const harness = withModels([
      { ...MODEL, id: "pass", pricingStatus: "included", cost: { ...cost, longContext: {} } },
      { ...MODEL, id: "bad", pricingStatus: "bogus", cost: { input: "2" } },
      MODEL,
    ]);

    const { models } = await resolveListOmpModels({}, harness.run);

    expect(models.map((model) => model.id)).toEqual(["pass", "bad", MODEL.id]);
    expect(models[0]).toMatchObject({ pricingStatus: "included", cost });
    expect(Object.keys(models[0]?.cost ?? {}).sort()).toEqual(Object.keys(cost).sort());
    for (const plain of models.slice(1)) {
      expect(plain).not.toHaveProperty("pricingStatus");
      expect(plain).not.toHaveProperty("cost");
    }
    expect(OmpModelListResultSchema.parse({ models })).toEqual({ models });
  });

  test("runs OMP inside the selected store without mutating process.env", async () => {
    const harness = createRunHarness();
    const ambientProfile = process.env.OMP_PROFILE;

    await withOmpStore({ profile: "team-models" }, () => resolveListOmpModels({}, harness.run));

    expect(harness.calls[0]?.profile).toBe("team-models");
    expect(process.env.OMP_PROFILE).toBe(ambientProfile);
  });

  test("passes the selected cwd to OMP", async () => {
    const harness = createRunHarness();

    await resolveListOmpModels({ cwd: "/workspace/project" }, harness.run);

    expect(harness.calls[0]?.cwd).toBe("/workspace/project");
  });

  test.each(["relative/project", "/workspace/\0project"])(
    "rejects the cwd %j without starting OMP",
    async (cwd) => {
      const harness = createRunHarness();

      await expect(resolveListOmpModels({ cwd }, harness.run)).rejects.toThrow(
        "The workspace path is invalid.",
      );
      expect(harness.calls).toEqual([]);
    },
  );

  test("maps concrete OMP metadata to bounded picker candidates", async () => {
    const harness = withModels([
      MODEL,
      { provider: "openai", id: "gpt-5", contextWindow: null },
      { provider: "", id: "dropped" },
      "not a model",
    ]);

    const result = await resolveListOmpModels({}, harness.run);

    expect(result).toEqual({
      models: [
        {
          selector: "anthropic/claude-sonnet-4-5",
          provider: "anthropic",
          id: "claude-sonnet-4-5",
          name: "Claude Sonnet 4.5",
          reasoning: true,
          input: ["text", "image"],
          contextWindow: 200_000,
          thinkingLevels: ["low", "high"],
        },
        {
          selector: "openai/gpt-5",
          provider: "openai",
          id: "gpt-5",
          reasoning: false,
          input: [],
          contextWindow: null,
          thinkingLevels: [],
        },
      ],
    });
    expect(OmpModelListResultSchema.parse(result)).toEqual(result);
  });

  test("bounds native model strings to the public byte limits", async () => {
    const harness = withModels([
      {
        provider: "p".repeat(400),
        id: "m".repeat(400),
        name: "n".repeat(400),
        input: ["i".repeat(400)],
        thinking: { efforts: ["t".repeat(100)] },
      },
    ]);

    const result = await resolveListOmpModels({}, harness.run);
    const [model] = result.models;

    expect(model).toBeDefined();
    expect(bytes(model?.provider ?? "")).toBeLessThanOrEqual(256);
    expect(bytes(model?.id ?? "")).toBeLessThanOrEqual(256);
    expect(bytes(model?.name ?? "")).toBeLessThanOrEqual(256);
    expect(bytes(model?.input[0] ?? "")).toBeLessThanOrEqual(256);
    expect(bytes(model?.thinkingLevels[0] ?? "")).toBeLessThanOrEqual(32);
    expect(OmpModelListResultSchema.parse(result)).toEqual(result);
  });

  test("fails publicly when OMP refuses the request", async () => {
    const harness = createRunHarness({ success: false, error: "catalog unavailable" });

    await expect(resolveListOmpModels({}, harness.run)).rejects.toThrow(
      "Could not list OMP models.",
    );
  });

  test("fails publicly when OMP exits without answering", async () => {
    const run: OmpModelsRun = async () => ({
      outcome: "timeout",
      stdout: JSON.stringify({ type: "ready" }),
      truncated: false,
      exitCode: null,
      signal: "SIGKILL",
      spawnErrorCode: null,
      cleanupFailed: false,
    });

    await expect(resolveListOmpModels({}, run)).rejects.toThrow("Could not list OMP models.");
  });
});
