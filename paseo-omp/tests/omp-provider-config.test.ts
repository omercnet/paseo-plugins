import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  ompProfileProviders,
  ompProviderConfigPatch,
  syncOmpProviderConfig,
} from "../server/omp-providers";
import { assertOmpSessionCapacity } from "../server/omp-session-limit";

const HOME = "/home/fixture";
const environment = { HOME };
const agentDir = (profile: string) => join(HOME, ".omp", "profiles", profile, "agent");
const written = (profile: string) => ({
  extends: "omp",
  label: `OMP · ${profile}`,
  env: { OMP_PROFILE: profile, PI_CODING_AGENT_DIR: agentDir(profile) },
});

function config(overrides: Record<string, unknown> = {}) {
  return { providers: {}, metadataGeneration: { providers: [] }, ...overrides } as never;
}

describe("ompProviderConfigPatch", () => {
  test("writes a derived provider for each profile that has none, and nothing once present", () => {
    expect(
      ompProviderConfigPatch(config(), ["work", "home"], { enableOmp: false, environment }),
    ).toEqual({ providers: { "omp-work": written("work"), "omp-home": written("home") } });
    expect(
      ompProviderConfigPatch(config({ providers: { "omp-work": written("work") } }), ["work"], {
        enableOmp: false,
        environment,
      }),
    ).toBeUndefined();
  });

  test("rewrites a derived provider whose store env drifted, keeping its other env", () => {
    const drifted = {
      ...written("work"),
      label: "Mine",
      env: { OMP_PROFILE: "other", EXTRA: "1" },
    };
    expect(
      ompProviderConfigPatch(config({ providers: { "omp-work": drifted } }), ["work"], {
        enableOmp: false,
        environment,
      }),
    ).toEqual({
      providers: {
        "omp-work": { ...written("work"), env: { EXTRA: "1", ...written("work").env } },
      },
    });
  });

  test("leaves an omp-<profile> id that is not an omp provider alone", () => {
    const foreign = { extends: "claude", label: "Not OMP" };
    expect(
      ompProviderConfigPatch(config({ providers: { "omp-work": foreign } }), ["work"], {
        enableOmp: false,
        environment,
      }),
    ).toBeUndefined();
  });

  test("maps a profile name with dots or underscores to a valid id and keeps its store", () => {
    expect(
      ompProviderConfigPatch(config(), ["team.prod", "work_2"], { enableOmp: false, environment }),
    ).toEqual({
      providers: { "omp-team-prod": written("team.prod"), "omp-work-2": written("work_2") },
    });
    // The entry it wrote is recognized by the profile its env names, so it is removed once gone.
    expect(
      ompProviderConfigPatch(config({ providers: { "omp-team-prod": written("team.prod") } }), [], {
        enableOmp: false,
        environment,
      }),
    ).toEqual({ removeProviders: ["omp-team-prod"] });
  });

  test("gives a colliding id to the profile already named so, and skips the others", () => {
    expect(
      ompProfileProviders(["team-prod", "team.prod", "team_prod", "a.b", "a_b"], environment),
    ).toEqual({
      providers: [{ id: "omp-team-prod", entry: written("team-prod") }],
      skipped: ["team.prod", "team_prod", "a.b", "a_b"],
    });
    expect(
      ompProviderConfigPatch(config(), ["a.b", "a_b", "solo"], { enableOmp: false, environment }),
    ).toEqual({ providers: { "omp-solo": written("solo") } });
  });

  test("removes only unchanged entries it wrote for profiles that are gone", () => {
    const patch = ompProviderConfigPatch(
      config({
        providers: {
          "omp-gone": written("gone"),
          "omp-gone-off": { ...written("gone-off"), enabled: false },
          "omp-edited": { ...written("edited"), command: ["omp", "--verbose"] },
          "omp-relabeled": { ...written("relabeled"), label: "Mine" },
          "omp-work": written("work"),
        },
      }),
      ["work"],
      { enableOmp: false, environment },
    );
    expect(patch).toEqual({ removeProviders: ["omp-gone", "omp-gone-off"] });
  });

  test("enables omp only when asked and not already on", () => {
    expect(ompProviderConfigPatch(config(), [], { enableOmp: true, environment })).toEqual({
      providers: { omp: { enabled: true } },
    });
    expect(
      ompProviderConfigPatch(config({ providers: { omp: { enabled: true } } }), [], {
        enableOmp: true,
        environment,
      }),
    ).toBeUndefined();
    expect(
      ompProviderConfigPatch(config({ providers: { omp: { enabled: false } } }), [], {
        enableOmp: false,
        environment,
      }),
    ).toBeUndefined();
  });

  test("drops omp-plugin providers and points agent profiles and metadata generation at omp", () => {
    const patch = ompProviderConfigPatch(
      config({
        providers: {
          "omp-plugin": { enabled: true },
          "omp-plugin-work": { enabled: false },
          claude: { enabled: true },
        },
        metadataGeneration: {
          instructions: "kept",
          providers: [
            { provider: "omp-plugin", model: "omp:model:abc", thinkingOptionId: "low" },
            { provider: "omp-plugin-work", model: "anthropic/claude" },
            { provider: "claude", model: "omp:model:untouched" },
          ],
        },
        agentProfiles: [
          {
            id: "reviewer",
            name: "Reviewer",
            provider: "omp-plugin-work",
            model: "omp:model:abc",
            modeId: "ask",
            options: {
              command: ["omp"],
              env: { A: "1" },
              params: { smolModel: "x/small", sessionDir: "/sessions" },
            },
            featureValues: { inheritEnv: ["B"] },
            notes: "kept",
          },
          { id: "plain", name: "Plain", provider: "omp-plugin" },
          { id: "other", name: "Other", provider: "claude", model: "omp:model:untouched" },
        ],
      }),
      ["work"],
      { enableOmp: false, environment },
    );
    expect(patch).toEqual({
      providers: { "omp-work": written("work") },
      removeProviders: ["omp-plugin", "omp-plugin-work"],
      metadataGeneration: {
        providers: [
          { provider: "omp", thinkingOptionId: "low" },
          { provider: "omp-work", model: "anthropic/claude" },
          { provider: "claude", model: "omp:model:untouched" },
        ],
      },
      agentProfiles: [
        {
          id: "reviewer",
          name: "Reviewer",
          provider: "omp-work",
          modeId: "ask",
          options: { smolModel: "x/small", sessionDir: "/sessions" },
          notes: "kept",
        },
        { id: "plain", name: "Plain", provider: "omp" },
        { id: "other", name: "Other", provider: "claude", model: "omp:model:untouched" },
      ],
    });
  });
});

describe("syncOmpProviderConfig", () => {
  const directories: string[] = [];
  afterEach(async () => {
    await Promise.all(directories.splice(0).map((path) => rm(path, { recursive: true })));
  });

  function host(initial: Record<string, unknown>) {
    let current = initial;
    const patches: Record<string, unknown>[] = [];
    let gets = 0;
    const paseo = {
      config: {
        get: async () => {
          gets += 1;
          return { config: current };
        },
        patch: async (patch: Record<string, unknown>) => {
          patches.push(patch);
          const { removeProviders = [], providers = {} } = patch as {
            removeProviders?: string[];
            providers?: Record<string, Record<string, unknown>>;
          };
          const next = { ...(current.providers as Record<string, Record<string, unknown>>) };
          for (const [id, entry] of Object.entries(providers)) next[id] = { ...next[id], ...entry };
          for (const id of removeProviders) delete next[id];
          current = { ...current, providers: next };
          return { config: current };
        },
      },
    };
    return {
      paseo: paseo as never,
      patches,
      gets: () => gets,
      disableOmp: () => {
        current = {
          ...current,
          providers: { ...(current.providers as object), omp: { enabled: false } },
        };
      },
    };
  }

  test("enables omp the first time only, so turning it off later sticks", async () => {
    const home = await mkdtemp(join(tmpdir(), "paseo-omp-sync-"));
    directories.push(home);
    await mkdir(join(home, ".omp", "profiles", "work"), { recursive: true });
    const env = { HOME: home, PASEO_HOME: join(home, ".paseo") };
    const fake = host({ providers: {}, metadataGeneration: { providers: [] } });

    await syncOmpProviderConfig(fake.paseo, env);
    expect(fake.patches).toEqual([
      {
        providers: {
          omp: { enabled: true },
          "omp-work": {
            extends: "omp",
            label: "OMP · work",
            env: {
              OMP_PROFILE: "work",
              PI_CODING_AGENT_DIR: join(home, ".omp", "profiles", "work", "agent"),
            },
          },
        },
      },
    ]);

    await syncOmpProviderConfig(fake.paseo, env);
    expect(fake.patches).toHaveLength(1);

    fake.disableOmp();
    await syncOmpProviderConfig(fake.paseo, env);
    expect(fake.patches).toHaveLength(1);
  });

  test("concurrent callers share one run", async () => {
    const home = await mkdtemp(join(tmpdir(), "paseo-omp-sync-"));
    directories.push(home);
    const env = { HOME: home, PASEO_HOME: join(home, ".paseo") };
    const fake = host({ providers: {}, metadataGeneration: { providers: [] } });
    await Promise.all([
      syncOmpProviderConfig(fake.paseo, env),
      syncOmpProviderConfig(fake.paseo, env),
    ]);
    expect(fake.gets()).toBe(1);
    expect(fake.patches).toHaveLength(1);
  });

  test("reports profiles skipped for a colliding id once", async () => {
    const home = await mkdtemp(join(tmpdir(), "paseo-omp-sync-"));
    directories.push(home);
    for (const profile of ["a.b", "a_b"]) {
      await mkdir(join(home, ".omp", "profiles", profile), { recursive: true });
    }
    const env = { HOME: home, PASEO_HOME: join(home, ".paseo") };
    const fake = host({
      providers: { omp: { enabled: true } },
      metadataGeneration: { providers: [] },
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await syncOmpProviderConfig(fake.paseo, env);
      await syncOmpProviderConfig(fake.paseo, env);
      expect(warn.mock.calls).toEqual([
        [
          "paseo-omp: OMP profiles a.b, a_b get no provider; another profile maps to the same provider id",
        ],
      ]);
      expect(fake.patches).toEqual([]);
    } finally {
      warn.mockRestore();
    }
  });
});

describe("assertOmpSessionCapacity", () => {
  const providers = { "omp-work": { extends: "omp", label: "OMP · work" } };
  function paseo(agents: { id: string; provider: string }[], pageSize = 200) {
    const calls: unknown[] = [];
    return {
      calls,
      context: {
        paseo: {
          config: { get: async () => ({ config: { providers } }) },
          agents: {
            list: async (options: { page: { cursor?: string } }) => {
              calls.push(options);
              const start = Number(options.page.cursor ?? 0);
              const end = start + pageSize;
              return {
                entries: agents.slice(start, end).map((agent) => ({ agent })),
                pageInfo: {
                  hasMore: end < agents.length,
                  nextCursor: end < agents.length ? String(end) : null,
                },
              };
            },
          },
        },
      } as never,
    };
  }
  const open = { agentId: "new", provider: "omp-work", purpose: "interactive" as const };

  test("counts other OMP agents with open sessions across pages", async () => {
    const host = paseo(
      [
        { id: "a", provider: "omp" },
        { id: "b", provider: "omp-work" },
        { id: "c", provider: "claude" },
        { id: "new", provider: "omp-work" },
      ],
      1,
    );
    await expect(assertOmpSessionCapacity(open, host.context, 3)).resolves.toBeUndefined();
    await expect(assertOmpSessionCapacity(open, host.context, 2)).rejects.toThrow(
      "OMP session limit reached (2 open sessions)",
    );
    expect(host.calls[0]).toEqual({
      includeBackground: true,
      filter: { statuses: ["initializing", "idle", "running"] },
      page: { limit: 200 },
    });
  });

  test("never counts for history opens or other providers", async () => {
    const host = paseo([{ id: "a", provider: "omp" }]);
    await expect(
      assertOmpSessionCapacity({ ...open, purpose: "history" }, host.context, 1),
    ).resolves.toBeUndefined();
    await expect(
      assertOmpSessionCapacity({ ...open, provider: "claude" }, host.context, 1),
    ).resolves.toBeUndefined();
    expect(host.calls).toEqual([]);
  });
});
