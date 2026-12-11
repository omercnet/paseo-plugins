import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  ompProfileProviders,
  ompProviderIdForProfile,
  planOmpProviderConfig,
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

function plan(
  current: Record<string, unknown>,
  profiles: readonly string[],
  managed: readonly string[] = [],
  enableOmp = false,
) {
  return planOmpProviderConfig(config(current), profiles, {
    enableOmp,
    managed: new Set(managed),
    environment,
  });
}

beforeEach(() => {
  for (const name of ["OMP_PROFILE", "PI_PROFILE", "PI_CODING_AGENT_DIR", "PI_CONFIG_DIR"]) {
    vi.stubEnv(name, undefined);
  }
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe("planOmpProviderConfig", () => {
  test("creates a provider for each profile whose id is free, and nothing once it is there", () => {
    expect(plan({}, ["work", "home"])).toEqual({
      patch: { providers: { "omp-work": written("work"), "omp-home": written("home") } },
      created: ["omp-work", "omp-home"],
      managed: ["omp-home", "omp-work"],
      conflicts: [],
    });
    expect(plan({ providers: { "omp-work": written("work") } }, ["work"], ["omp-work"])).toEqual({
      patch: undefined,
      created: [],
      managed: ["omp-work"],
      conflicts: [],
    });
  });

  test("puts back the label and store env of a provider it created, keeping the rest", () => {
    const drifted = {
      ...written("work"),
      label: "Mine",
      enabled: false,
      env: { OMP_PROFILE: "other", EXTRA: "1" },
    };
    expect(plan({ providers: { "omp-work": drifted } }, ["work"], ["omp-work"]).patch).toEqual({
      providers: {
        "omp-work": { ...written("work"), env: { EXTRA: "1", ...written("work").env } },
      },
    });
  });

  test("never changes or removes a provider it did not create, and reports it", () => {
    const handMade = { extends: "omp", label: "My work", env: { OMP_PROFILE: "work", X: "1" } };
    const providers = {
      "omp-work": handMade,
      "omp-gone": written("gone"),
      "omp-home": { extends: "claude", label: "Not OMP" },
    };
    expect(plan({ providers }, ["work", "home"])).toEqual({
      patch: undefined,
      created: [],
      managed: [],
      conflicts: [
        {
          id: "omp-work",
          reason:
            "OMP profile work gets no provider: omp-work exists and paseo-omp did not create it",
        },
        {
          id: "omp-home",
          reason:
            "OMP profile home gets no provider: omp-home exists and paseo-omp did not create it",
        },
      ],
    });
  });

  test("removes the providers it created once their profile is gone, edited or not", () => {
    const result = plan(
      {
        providers: {
          "omp-gone": written("gone"),
          "omp-edited": { ...written("edited"), enabled: false, command: ["omp", "--verbose"] },
          "omp-work": written("work"),
        },
      },
      ["work"],
      ["omp-edited", "omp-gone", "omp-never-written", "omp-work"],
    );
    expect(result.patch).toEqual({ removeProviders: ["omp-edited", "omp-gone"] });
    expect(result.managed).toEqual(["omp-work"]);
  });

  test("maps a profile name with dots or underscores to a valid id and keeps its store", () => {
    expect(plan({}, ["team.prod", "work_2"]).patch).toEqual({
      providers: { "omp-team-prod": written("team.prod"), "omp-work-2": written("work_2") },
    });
    expect(
      plan({ providers: { "omp-team-prod": written("team.prod") } }, [], ["omp-team-prod"]).patch,
    ).toEqual({ removeProviders: ["omp-team-prod"] });
  });

  test("gives a colliding id to the profile already named so, and reports the others", () => {
    expect(
      ompProfileProviders(["team-prod", "team.prod", "team_prod", "a.b", "a_b"], environment),
    ).toEqual({
      providers: [{ profile: "team-prod", id: "omp-team-prod", entry: written("team-prod") }],
      skipped: ["team.prod", "team_prod", "a.b", "a_b"],
    });
    const result = plan({}, ["a.b", "a_b", "solo"]);
    expect(result.patch).toEqual({ providers: { "omp-solo": written("solo") } });
    expect(result.conflicts.map(({ id }) => id)).toEqual(["omp-a-b", "omp-a-b"]);
  });

  test("keeps profile providers out of the removed omp-plugin namespace", () => {
    expect(
      ["plugin", "plugin-x", "plugin.y", "plugins", "work"].map(ompProviderIdForProfile),
    ).toEqual([
      "omp-profile-plugin",
      "omp-profile-plugin-x",
      "omp-profile-plugin-y",
      "omp-plugins",
      "omp-work",
    ]);
    const first = plan({}, ["plugin", "plugin-x"]);
    expect(first.patch).toEqual({
      providers: {
        "omp-profile-plugin": written("plugin"),
        "omp-profile-plugin-x": written("plugin-x"),
      },
    });
    // Stable on the next sync: nothing it created looks like a legacy entry.
    expect(
      plan({ providers: first.patch?.providers }, ["plugin", "plugin-x"], first.managed).patch,
    ).toBeUndefined();
    // A profile named like the remapped id keeps it.
    expect(ompProfileProviders(["plugin", "profile-plugin"], environment).skipped).toEqual([
      "plugin",
    ]);
  });

  test("enables omp only when asked and not already on", () => {
    expect(plan({}, [], [], true).patch).toEqual({ providers: { omp: { enabled: true } } });
    expect(plan({ providers: { omp: { enabled: true } } }, [], [], true).patch).toBeUndefined();
    expect(plan({ providers: { omp: { enabled: false } } }, []).patch).toBeUndefined();
  });

  test("moves omp-plugin references to the ids discovery gives their profiles", () => {
    const result = plan(
      {
        providers: {
          "omp-plugin": { enabled: true },
          "omp-plugin-team.prod": { enabled: false },
          claude: { enabled: true },
        },
        metadataGeneration: {
          instructions: "kept",
          providers: [
            { provider: "omp-plugin", model: "omp:model:abc", thinkingOptionId: "low" },
            { provider: "omp-plugin-team.prod", model: "anthropic/claude" },
            { provider: "claude", model: "omp:model:untouched" },
          ],
        },
        agentProfiles: [
          {
            id: "reviewer",
            name: "Reviewer",
            provider: "omp-plugin-team.prod",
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
      },
      ["team.prod"],
    );
    expect(result.patch).toEqual({
      providers: { "omp-team-prod": written("team.prod") },
      removeProviders: ["omp-plugin", "omp-plugin-team.prod"],
      metadataGeneration: {
        providers: [
          { provider: "omp", thinkingOptionId: "low" },
          { provider: "omp-team-prod", model: "anthropic/claude" },
          { provider: "claude", model: "omp:model:untouched" },
        ],
      },
      agentProfiles: [
        {
          id: "reviewer",
          name: "Reviewer",
          provider: "omp-team-prod",
          modeId: "ask",
          options: { smolModel: "x/small", sessionDir: "/sessions" },
          notes: "kept",
        },
        { id: "plain", name: "Plain", provider: "omp" },
        { id: "other", name: "Other", provider: "claude", model: "omp:model:untouched" },
      ],
    });
    expect(result.conflicts).toEqual([]);
  });

  test("leaves an omp-plugin reference it cannot map as it is, and reports it", () => {
    const unmapped = {
      providers: {
        "omp-plugin-gone": { enabled: false },
        "omp-work": { extends: "omp", label: "My work" },
      },
      metadataGeneration: { providers: [{ provider: "omp-plugin-gone", model: "omp:model:a" }] },
      agentProfiles: [
        { id: "a", name: "A", provider: "omp-plugin-gone" },
        { id: "b", name: "B", provider: "omp-plugin-work" },
      ],
    };
    // `omp-work` is the user's, so `omp-plugin-work` has nowhere to go either.
    const result = plan(unmapped, ["work"]);
    expect(result.patch).toBeUndefined();
    expect(result.conflicts).toEqual([
      {
        id: "omp-work",
        reason:
          "OMP profile work gets no provider: omp-work exists and paseo-omp did not create it",
      },
      {
        id: "omp-plugin-gone",
        reason: "Left unchanged: OMP profile gone has no provider on this host",
      },
      {
        id: "omp-plugin-work",
        reason: "Left unchanged: OMP profile work has no provider on this host",
      },
    ]);
  });

  test("rewrites the whole agent profile list only while a mappable reference is in it", () => {
    const agentProfiles = [
      { id: "a", name: "A", provider: "omp-plugin" },
      { id: "b", name: "B", provider: "omp-plugin-gone" },
    ];
    expect(plan({ agentProfiles }, []).patch).toEqual({
      agentProfiles: [{ id: "a", name: "A", provider: "omp" }, agentProfiles[1]],
    });
    expect(plan({ agentProfiles: [agentProfiles[1]] }, []).patch).toBeUndefined();
  });
});

describe("syncOmpProviderConfig", () => {
  const directories: string[] = [];
  afterEach(async () => {
    vi.restoreAllMocks();
    await Promise.all(directories.splice(0).map((path) => rm(path, { recursive: true })));
  });

  /** A fresh plugin process: module state is gone, only files remain. */
  async function plugin() {
    vi.resetModules();
    return import("../server/omp-providers");
  }

  async function fixture(profiles: readonly string[] = []) {
    const home = await mkdtemp(join(tmpdir(), "paseo-omp-sync-"));
    directories.push(home);
    for (const profile of profiles) {
      await mkdir(join(home, ".omp", "profiles", profile), { recursive: true });
    }
    const statePath = join(home, ".paseo", "plugin-data", "paseo-omp", "provider-state.json");
    return {
      env: { HOME: home, PASEO_HOME: join(home, ".paseo") },
      statePath,
      entry: (profile: string) => ({
        extends: "omp",
        label: `OMP · ${profile}`,
        env: {
          OMP_PROFILE: profile,
          PI_CODING_AGENT_DIR: join(home, ".omp", "profiles", profile, "agent"),
        },
      }),
      state: async () => JSON.parse(await readFile(statePath, "utf8")),
      removeProfile: (profile: string) =>
        rm(join(home, ".omp", "profiles", profile), { recursive: true }),
    };
  }

  function merge(current: Record<string, unknown>, patch: Record<string, unknown>) {
    const next = { ...current };
    for (const [key, value] of Object.entries(patch)) {
      const old = next[key];
      next[key] =
        value &&
        typeof value === "object" &&
        !Array.isArray(value) &&
        old &&
        typeof old === "object"
          ? merge(old as Record<string, unknown>, value as Record<string, unknown>)
          : value;
    }
    return next;
  }

  /** A daemon config owner as Paseo 0.20.3 applies patches: deep merge, lists replaced whole. */
  function host(initial: Record<string, unknown>) {
    let current = initial;
    const patches: Record<string, unknown>[] = [];
    let gets = 0;
    let failNext = false;
    const paseo = {
      config: {
        get: async () => {
          gets += 1;
          return { config: current };
        },
        patch: async (patch: Record<string, unknown>) => {
          if (failNext) {
            failNext = false;
            throw new Error("patch refused");
          }
          patches.push(patch);
          const { removeProviders = [], ...rest } = patch as { removeProviders?: string[] };
          const next = merge(current, rest);
          const providers = { ...(next.providers as Record<string, unknown>) };
          for (const id of removeProviders) delete providers[id];
          current = { ...next, providers };
          return { config: current };
        },
      },
    };
    return {
      paseo: paseo as never,
      patches,
      gets: () => gets,
      current: () => current,
      failNextPatch: () => {
        failNext = true;
      },
      edit: (change: (config: Record<string, unknown>) => Record<string, unknown>) => {
        current = change(current);
      },
    };
  }

  const empty = () => ({ providers: {}, metadataGeneration: { providers: [] } });

  test("enables omp the first time only, so turning it off later sticks", async () => {
    const { syncOmpProviderConfig } = await plugin();
    const fx = await fixture(["work"]);
    const fake = host(empty());

    await syncOmpProviderConfig(fake.paseo, fx.env);
    expect(fake.patches).toEqual([
      { providers: { omp: { enabled: true }, "omp-work": fx.entry("work") } },
    ]);
    expect(await fx.state()).toEqual({ version: 1, nativeOmpEnabled: true, managed: ["omp-work"] });

    await syncOmpProviderConfig(fake.paseo, fx.env);
    expect(fake.patches).toHaveLength(1);

    fake.edit((config) => merge(config, { providers: { omp: { enabled: false } } }));
    await (await plugin()).syncOmpProviderConfig(fake.paseo, fx.env);
    expect(fake.patches).toHaveLength(1);
  });

  test("concurrent callers share one run", async () => {
    const { syncOmpProviderConfig } = await plugin();
    const fx = await fixture();
    const fake = host(empty());
    await Promise.all([
      syncOmpProviderConfig(fake.paseo, fx.env),
      syncOmpProviderConfig(fake.paseo, fx.env),
    ]);
    expect(fake.gets()).toBe(1);
    expect(fake.patches).toHaveLength(1);
  });

  test("owns only what it created, across plugin restarts", async () => {
    const fx = await fixture(["work", "home"]);
    const handMade = { extends: "omp", label: "Home by hand", env: { OMP_PROFILE: "home" } };
    const fake = host({ ...empty(), providers: { omp: { enabled: true }, "omp-home": handMade } });
    vi.spyOn(console, "warn").mockImplementation(() => {});

    await (await plugin()).syncOmpProviderConfig(fake.paseo, fx.env);
    expect(fake.patches).toEqual([{ providers: { "omp-work": fx.entry("work") } }]);

    // The user relabels both entries, then both profiles go, in a new plugin process.
    fake.edit((config) =>
      merge(config, {
        providers: { "omp-work": { label: "Mine" }, "omp-home": { label: "Ours" } },
      }),
    );
    const restarted = await plugin();
    await restarted.syncOmpProviderConfig(fake.paseo, fx.env);
    expect(fake.patches[1]).toEqual({ providers: { "omp-work": fx.entry("work") } });
    await fx.removeProfile("work");
    await fx.removeProfile("home");
    await restarted.syncOmpProviderConfig(fake.paseo, fx.env);
    expect(fake.patches[2]).toEqual({ removeProviders: ["omp-work"] });
    expect(fake.current().providers).toEqual({
      omp: { enabled: true },
      "omp-home": { ...handMade, label: "Ours" },
    });
    expect(await fx.state()).toEqual({ version: 1, nativeOmpEnabled: true, managed: [] });
  });

  test("records a new id before patching, so a failed patch is retried as its own", async () => {
    const { syncOmpProviderConfig } = await plugin();
    const fx = await fixture(["work"]);
    const fake = host({ ...empty(), providers: { omp: { enabled: true } } });
    fake.failNextPatch();
    await expect(syncOmpProviderConfig(fake.paseo, fx.env)).rejects.toThrow("patch refused");
    expect(await fx.state()).toEqual({
      version: 1,
      nativeOmpEnabled: false,
      managed: ["omp-work"],
    });
    await syncOmpProviderConfig(fake.paseo, fx.env);
    expect(fake.patches).toEqual([{ providers: { "omp-work": fx.entry("work") } }]);
    expect(await fx.state()).toEqual({ version: 1, nativeOmpEnabled: true, managed: ["omp-work"] });
  });

  test("stops at an unreadable state file instead of guessing ownership", async () => {
    const { syncOmpProviderConfig } = await plugin();
    const fx = await fixture(["work"]);
    await mkdir(join(fx.statePath, ".."), { recursive: true });
    await writeFile(fx.statePath, "{ not json");
    const fake = host(empty());
    await expect(syncOmpProviderConfig(fake.paseo, fx.env)).rejects.toThrow(
      "provider-state.json is unreadable",
    );
    expect(fake.patches).toEqual([]);
  });

  test("reports each conflict once per process and through the provider list", async () => {
    const { syncOmpProviderConfig, resolveListOmpProviders } = await plugin();
    const fx = await fixture(["a.b", "a_b", "work"]);
    const fake = host({
      ...empty(),
      providers: { omp: { enabled: true }, "omp-work": { extends: "omp", label: "Mine" } },
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await syncOmpProviderConfig(fake.paseo, fx.env);
    await syncOmpProviderConfig(fake.paseo, fx.env);
    const reported = [
      {
        id: "omp-a-b",
        reason: "OMP profile a.b gets no provider: another profile maps to the same id",
      },
      {
        id: "omp-a-b",
        reason: "OMP profile a_b gets no provider: another profile maps to the same id",
      },
      {
        id: "omp-work",
        reason:
          "OMP profile work gets no provider: omp-work exists and paseo-omp did not create it",
      },
    ];
    expect(warn.mock.calls).toEqual(
      reported.map(({ id, reason }) => [`paseo-omp: ${id}: ${reason}`]),
    );
    expect(fake.patches).toEqual([]);
    expect((await resolveListOmpProviders(fake.paseo)).conflicts).toEqual(reported);
  });

  test("migrates the lists from the config it reads, and leaves later edits alone", async () => {
    const { syncOmpProviderConfig } = await plugin();
    const fx = await fixture();
    const fake = host({
      ...empty(),
      providers: { omp: { enabled: true }, "omp-plugin": { enabled: true } },
      agentProfiles: [
        { id: "a", name: "A", provider: "omp-plugin" },
        { id: "b", name: "B", provider: "omp-plugin-gone" },
      ],
    });
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await syncOmpProviderConfig(fake.paseo, fx.env);
    expect(fake.current().agentProfiles).toEqual([
      { id: "a", name: "A", provider: "omp" },
      { id: "b", name: "B", provider: "omp-plugin-gone" },
    ]);
    fake.edit((config) => ({
      ...config,
      agentProfiles: [{ id: "c", name: "C", provider: "omp-plugin-gone" }],
    }));
    await syncOmpProviderConfig(fake.paseo, fx.env);
    expect(fake.patches).toHaveLength(1);
    expect(fake.current().agentProfiles).toEqual([
      { id: "c", name: "C", provider: "omp-plugin-gone" },
    ]);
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
