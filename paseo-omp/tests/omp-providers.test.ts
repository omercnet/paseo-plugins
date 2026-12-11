import { describe, expect, test } from "vitest";
import { isOmpProviderId, ompProvidersFromConfig } from "../server/omp-providers";

describe("ompProvidersFromConfig", () => {
  test("always lists omp, then every provider extending it, and nothing else", () => {
    expect(ompProvidersFromConfig({})).toEqual([{ id: "omp" }]);
    expect(
      ompProvidersFromConfig({
        claude: { enabled: true },
        "omp-work": { extends: "omp", label: "OMP · work" },
        "claude-alt": { extends: "claude", label: "Alt" },
        "omp-plugin": { enabled: true },
        "omp-off": { extends: "omp", label: "Off", enabled: false },
      }).map((provider) => provider.id),
    ).toEqual(["omp", "omp-work", "omp-off"]);
  });

  test("resolves the store from the launch env and command", () => {
    const providers = ompProvidersFromConfig({
      "omp-profile": { extends: "omp", label: "P", env: { OMP_PROFILE: "team-beta" } },
      "omp-pi-profile": { extends: "omp", label: "P", env: { PI_PROFILE: "team-gamma" } },
      "omp-dir": { extends: "omp", label: "D", env: { PI_CODING_AGENT_DIR: "/srv/omp/agent" } },
      "omp-flag": { extends: "omp", label: "F", command: ["omp", "--profile", "flagged"] },
      "omp-flag-eq": { extends: "omp", label: "F", command: ["omp", "--profile=eq"] },
      "omp-relative": { extends: "omp", label: "R", env: { PI_CODING_AGENT_DIR: "agent" } },
      "omp-bad-name": { extends: "omp", label: "B", env: { OMP_PROFILE: "../escape" } },
    });
    expect(Object.fromEntries(providers.map(({ id, store }) => [id, store]))).toEqual({
      omp: undefined,
      "omp-profile": { profile: "team-beta" },
      "omp-pi-profile": { profile: "team-gamma" },
      "omp-dir": { agentDir: "/srv/omp/agent" },
      "omp-flag": { profile: "flagged" },
      "omp-flag-eq": { profile: "eq" },
      "omp-relative": undefined,
      "omp-bad-name": undefined,
    });
  });

  test("follows OMP's precedence: --profile over env, a profile over an agent directory", () => {
    const [, provider] = ompProvidersFromConfig({
      "omp-mixed": {
        extends: "omp",
        label: "M",
        env: { OMP_PROFILE: "from-env", PI_CODING_AGENT_DIR: "/srv/omp/agent" },
        command: ["omp", "--profile", "from-flag"],
      },
    });
    expect(provider?.store).toEqual({ profile: "from-flag" });
  });

  test("a derived provider inherits omp's env and command unless it sets its own", () => {
    const providers = ompProvidersFromConfig({
      omp: { env: { OMP_PROFILE: "shared" } },
      "omp-inherits": { extends: "omp", label: "I" },
      "omp-overrides": { extends: "omp", label: "O", env: { OMP_PROFILE: "own" } },
    });
    expect(providers).toEqual([
      { id: "omp", store: { profile: "shared" } },
      { id: "omp-inherits", store: { profile: "shared" } },
      { id: "omp-overrides", store: { profile: "own" } },
    ]);
  });

  test("ignores entries the daemon config could not have produced", () => {
    expect(
      ompProvidersFromConfig({
        "omp-broken": { extends: "omp", env: "not a record" },
        omp: "not an entry",
      }).map((provider) => provider.id),
    ).toEqual(["omp"]);
  });
});

describe("isOmpProviderId", () => {
  const paseo = (providers: Record<string, unknown>) =>
    ({ config: { get: async () => ({ config: { providers } }) } }) as never;

  test("answers omp without reading the config, and derived ids from it", async () => {
    const refusing = {
      config: {
        get: async () => {
          throw new Error("denied");
        },
      },
    } as never;
    await expect(isOmpProviderId(refusing, "omp")).resolves.toBe(true);
    const host = paseo({ "omp-work": { extends: "omp", label: "W" } });
    await expect(isOmpProviderId(host, "omp-work")).resolves.toBe(true);
    await expect(isOmpProviderId(host, "claude")).resolves.toBe(false);
    await expect(isOmpProviderId(host, "omp-plugin")).resolves.toBe(false);
  });
});
