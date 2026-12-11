import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { resolveListOmpMemory } from "../server/memory";
import { resolveListOmpConfig } from "../server/omp-config";
import { discoverOmpProfiles, planOmpProviderConfig } from "../server/omp-providers";
import {
  ompAgentDir,
  ompCacheDir,
  ompDataDir,
  ompSessionDir,
  ompStateDir,
  withOmpStore,
} from "../server/paths";
import { resolveListOmpQuotas } from "../server/quota";
import { OmpProfileNameSchema, OmpStoreSchema } from "../shared/omp-store";

beforeEach(() => {
  for (const name of ["OMP_PROFILE", "PI_PROFILE", "PI_CODING_AGENT_DIR", "PI_CONFIG_DIR"]) {
    vi.stubEnv(name, undefined);
  }
});
const directories: string[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(
    directories.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
});
async function fixture() {
  const home = await mkdtemp(join(tmpdir(), "paseo-profile-review-"));
  directories.push(home);
  return home;
}

test("OMP 18.1.15 names agree across discovery, store selectors and provider identities", async () => {
  const home = await fixture();
  const invalid = [
    "default",
    "Team",
    "trailing.",
    "con",
    "nul",
    "prn",
    "aux",
    "con.txt",
    ...Array.from({ length: 10 }, (_, i) => `com${i}`),
    ...Array.from({ length: 10 }, (_, i) => `lpt${i}.txt`),
  ];
  for (const name of ["team.prod", "work_2", ...invalid]) {
    // These names cannot be materialized on Windows, but all are validated below.
    if (
      process.platform === "win32" &&
      (name.endsWith(".") || /^(?:con|nul|aux|prn|com[0-9]|lpt[0-9])(?:\.|$)/i.test(name))
    )
      continue;
    await mkdir(join(home, ".omp", "profiles", name), { recursive: true });
  }
  expect(await discoverOmpProfiles({ HOME: home })).toEqual(["team.prod", "work_2"]);
  expect(OmpStoreSchema.parse({ profile: " team.prod " })).toEqual({ profile: "team.prod" });
  // Daemon config ids allow only [a-z0-9-]: `.` and `_` become `-`, and a profile already named
  // like the id keeps it over the one whose name maps to it.
  const { patch } = planOmpProviderConfig(
    { providers: {}, metadataGeneration: { providers: [] } } as never,
    ["team.prod", "work_2", "team-prod"],
    { enableOmp: false, managed: new Set(), environment: { HOME: home } },
  );
  expect(patch?.providers).toEqual({
    "omp-team-prod": expect.objectContaining({
      env: expect.objectContaining({ OMP_PROFILE: "team-prod" }),
    }),
    "omp-work-2": expect.objectContaining({
      env: expect.objectContaining({ OMP_PROFILE: "work_2" }),
    }),
  });
  for (const name of [...invalid, "", "..", ".hidden", "../other", "x".repeat(65)]) {
    expect(OmpProfileNameSchema.safeParse(name).success, name).toBe(false);
  }
});

test("a migrated omp-plugin reference names a provider that discovery writes", async () => {
  const home = await fixture();
  for (const name of ["team.prod", "plugin", "work_2"]) {
    await mkdir(join(home, ".omp", "profiles", name), { recursive: true });
  }
  const environment = { HOME: home };
  const profiles = await discoverOmpProfiles(environment);
  const legacy = ["omp-plugin-team.prod", "omp-plugin-plugin", "omp-plugin-work_2", "omp-plugin"];
  const { patch } = planOmpProviderConfig(
    {
      providers: {},
      metadataGeneration: { providers: [] },
      agentProfiles: legacy.map((provider) => ({ id: provider, name: provider, provider })),
    } as never,
    profiles,
    { enableOmp: false, managed: new Set(), environment },
  );
  const migrated = patch?.agentProfiles?.map((profile) => profile.provider);
  expect(migrated).toEqual(["omp-team-prod", "omp-profile-plugin", "omp-work-2", "omp"]);
  expect(Object.keys(patch?.providers ?? {}).sort()).toEqual([
    "omp-profile-plugin",
    "omp-team-prod",
    "omp-work-2",
  ]);
  expect(patch?.removeProviders).toBeUndefined();
});

test.skipIf(process.platform !== "linux" && process.platform !== "darwin")(
  "migrated profile readers use XDG data/state while config stays in the profile config root",
  async () => {
    const home = await fixture();
    const agent = join(home, ".omp", "profiles", "work", "agent");
    const dataHome = join(home, "data");
    const stateHome = join(home, "state");
    const data = join(dataHome, "omp", "profiles", "work");
    const state = join(stateHome, "omp", "profiles", "work");
    const bank = join(state, "memories", "mnemopi", "banks", "workspace-fixture");
    await Promise.all([agent, data, bank].map((dir) => mkdir(dir, { recursive: true })));
    await writeFile(join(agent, "config.yml"), "theme:\n  dark: migrated\n");
    const quota = new DatabaseSync(join(data, "agent.db"));
    quota.exec(
      "CREATE TABLE usage_history (id INTEGER, provider TEXT, account_key TEXT, limit_id TEXT, label TEXT, window_label TEXT, used_fraction REAL, status TEXT, resets_at INTEGER, recorded_at INTEGER); INSERT INTO usage_history VALUES (1, 'migrated', 'fixture', 'limit', 'Fixture', NULL, 0.25, NULL, NULL, " +
        Date.now() +
        ")",
    );
    quota.close();
    const memory = new DatabaseSync(join(bank, "mnemopi.db"));
    memory.exec(
      "CREATE TABLE facts (fact_id TEXT, subject TEXT, predicate TEXT, object TEXT, confidence REAL, timestamp TEXT, created_at TEXT); INSERT INTO facts VALUES ('1', 'fixture', 'profile', 'migrated', 1, '2026-01-01', '2026-01-01')",
    );
    memory.close();
    vi.stubEnv("HOME", home);
    vi.stubEnv("PI_CONFIG_DIR", ".omp");
    vi.stubEnv("XDG_DATA_HOME", dataHome);
    vi.stubEnv("XDG_STATE_HOME", stateHome);
    vi.stubEnv("XDG_CACHE_HOME", join(home, "cache"));
    await withOmpStore({ profile: "work" }, async () => {
      expect((await resolveListOmpConfig({})).config?.theme?.dark).toBe("migrated");
      expect(resolveListOmpQuotas({}).quotas[0]?.provider).toBe("migrated");
      expect((await resolveListOmpMemory({ cwd: "/workspace" })).facts[0]?.object).toBe("migrated");
      expect(ompSessionDir()).toBe(join(data, "sessions"));
    });
  },
);

test.each(["linux", "darwin", "win32"] as const)(
  "%s resolves each XDG category independently and preserves unmigrated/custom stores",
  async (platform) => {
    const home = await fixture();
    for (let mask = 0; mask < 8; mask += 1) {
      const root = join(home, String(mask));
      const environment = {
        HOME: root,
        OMP_PROFILE: "work",
        PI_CODING_AGENT_DIR: join(root, "wrong"),
        XDG_DATA_HOME: join(root, "data"),
        XDG_STATE_HOME: join(root, "state"),
        XDG_CACHE_HOME: join(root, "cache"),
      };
      const agent = join(root, ".omp", "profiles", "work", "agent");
      const expected = [agent, agent, agent];
      for (const [index, category] of ["data", "state", "cache"].entries()) {
        // An app root and a different named profile never migrate this profile.
        await mkdir(join(root, category, "omp", "profiles", "other"), { recursive: true });
        if (mask & (1 << index)) {
          const selected = join(root, category, "omp", "profiles", "work");
          await mkdir(selected, { recursive: true });
          if (platform !== "win32") expected[index] = selected;
        }
      }
      expect(ompAgentDir(environment)).toBe(agent);
      expect(ompDataDir(environment, platform)).toBe(expected[0]);
      expect(ompStateDir(environment, platform)).toBe(expected[1]);
      expect(ompCacheDir(environment, platform)).toBe(expected[2]);
      expect(ompSessionDir(environment, platform)).toBe(join(expected[0], "sessions"));
      const custom = join(root, "custom");
      const customEnv = { ...environment, OMP_PROFILE: "", PI_CODING_AGENT_DIR: custom };
      expect([
        ompDataDir(customEnv, platform),
        ompStateDir(customEnv, platform),
        ompCacheDir(customEnv, platform),
      ]).toEqual([custom, custom, custom]);
      const defaults = { ...environment, OMP_PROFILE: "default", PI_CODING_AGENT_DIR: undefined };
      const expectedDefaultData =
        platform === "win32" ? join(root, ".omp", "agent") : join(root, "data", "omp");
      expect(ompDataDir(defaults, platform)).toBe(expectedDefaultData);
      expect(
        ompDataDir({ ...defaults, PI_CODING_AGENT_DIR: join(root, ".omp", "agent") }, platform),
      ).toBe(expectedDefaultData);
    }
  },
);

test("explicit default, inherited profiles and settings keep OMP's precedence", async () => {
  const home = await fixture();
  const agent = join(home, ".omp", "profiles", "work", "agent");
  const environment = {
    HOME: home,
    OMP_PROFILE: "",
    PI_PROFILE: "work",
    PI_CODING_AGENT_DIR: agent,
  };
  expect(ompAgentDir(environment)).toBe(join(home, ".omp", "agent"));
  expect(ompAgentDir({ ...environment, PI_CONFIG_DIR: "" })).toBe(join(home, ".omp", "agent"));
  expect(ompAgentDir({ ...environment, OMP_PROFILE: undefined })).toBe(agent);
  const data = join(home, "data", "omp", "profiles", "work");
  await Promise.all([agent, data].map((dir) => mkdir(dir, { recursive: true })));
  await writeFile(join(agent, "settings.json"), JSON.stringify({ sessionDir: "configured" }));
  const selected = { ...environment, OMP_PROFILE: "work", XDG_DATA_HOME: join(home, "data") };
  expect(ompSessionDir(selected, "linux")).toBe(join(agent, "configured"));
  expect(ompSessionDir({ ...selected, OMP_SESSION_DIR: join(home, "explicit") }, "linux")).toBe(
    join(home, "explicit"),
  );
  expect(OmpStoreSchema.safeParse({ agentDir: "relative" }).success).toBe(false);
});

test("absolute directory selectors fail validation before entering the RPC store scope", () => {
  for (const agentDir of ["relative", "../other", "C:relative"]) {
    expect(OmpStoreSchema.safeParse({ agentDir }).success).toBe(false);
    const operation = vi.fn();
    expect(() => withOmpStore({ agentDir }, operation)).toThrow("absolute");
    expect(operation).not.toHaveBeenCalled();
  }
  expect(OmpStoreSchema.safeParse({ agentDir: "C:\\profiles\\agent" }).success).toBe(true);
  if (process.platform !== "win32") {
    expect(() => withOmpStore({ agentDir: "C:\\profiles\\agent" }, () => {})).toThrow(
      "server platform",
    );
  }
});
