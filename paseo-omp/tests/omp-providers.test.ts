import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  isOmpProviderId,
  ompProvidersFromConfig,
  resolveListOmpProviders,
} from "../server/omp-providers";

const HOME = "/home/fixture";
const daemon = { HOME };

/** Each provider's store, resolved under the given daemon env. */
function stores(providers: Record<string, unknown>, environment: NodeJS.ProcessEnv = daemon) {
  return Object.fromEntries(
    ompProvidersFromConfig(providers, environment).map(({ id, store }) => [id, store]),
  );
}

beforeEach(() => {
  for (const name of ["OMP_PROFILE", "PI_PROFILE", "PI_CODING_AGENT_DIR", "PI_CONFIG_DIR"]) {
    vi.stubEnv(name, undefined);
  }
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe("ompProvidersFromConfig", () => {
  test("always lists omp, then every provider extending it, and nothing else", () => {
    expect(ompProvidersFromConfig({}, daemon)).toEqual([{ id: "omp" }]);
    expect(
      ompProvidersFromConfig(
        {
          claude: { enabled: true },
          "omp-work": { extends: "omp", label: "OMP · work" },
          "claude-alt": { extends: "claude", label: "Alt" },
          "omp-plugin": { enabled: true },
          "omp-off": { extends: "omp", label: "Off", enabled: false },
        },
        daemon,
      ).map((provider) => provider.id),
    ).toEqual(["omp", "omp-work", "omp-off"]);
  });

  test("resolves the store from the launch env and command", () => {
    expect(
      stores({
        "omp-profile": { extends: "omp", label: "P", env: { OMP_PROFILE: "team-beta" } },
        "omp-pi-profile": { extends: "omp", label: "P", env: { PI_PROFILE: "team-gamma" } },
        "omp-dir": { extends: "omp", label: "D", env: { PI_CODING_AGENT_DIR: "/srv/omp/agent" } },
        "omp-flag": { extends: "omp", label: "F", command: ["omp", "--profile", "flagged"] },
        "omp-flag-eq": { extends: "omp", label: "F", command: ["omp", "--profile=eq"] },
        "omp-relative": { extends: "omp", label: "R", env: { PI_CODING_AGENT_DIR: "agent" } },
        "omp-bad-name": { extends: "omp", label: "B", env: { OMP_PROFILE: "../escape" } },
      }),
    ).toEqual({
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
    expect(
      stores({
        "omp-mixed": {
          extends: "omp",
          label: "M",
          env: { OMP_PROFILE: "from-env", PI_CODING_AGENT_DIR: "/srv/omp/agent" },
          command: ["omp", "--profile", "from-flag"],
        },
      })["omp-mixed"],
    ).toEqual({ profile: "from-flag" });
    expect(
      stores({
        "omp-both-env": {
          extends: "omp",
          label: "B",
          env: { OMP_PROFILE: "omp-wins", PI_PROFILE: "pi-loses" },
        },
        // OMP reads `OMP_PROFILE ?? PI_PROFILE`, so an empty OMP_PROFILE selects no profile.
        "omp-empty": {
          extends: "omp",
          label: "E",
          env: { OMP_PROFILE: "", PI_PROFILE: "pi", PI_CODING_AGENT_DIR: "/srv/e" },
        },
      }),
    ).toEqual({
      omp: undefined,
      "omp-both-env": { profile: "omp-wins" },
      "omp-empty": { agentDir: "/srv/e" },
    });
  });

  test("the last --profile wins, and nothing after a bare -- is an option", () => {
    expect(
      stores({
        "omp-repeated": {
          extends: "omp",
          label: "R",
          command: ["omp", "--profile", "first", "--profile=last"],
        },
        "omp-after-dashes": {
          extends: "omp",
          label: "D",
          env: { OMP_PROFILE: "from-env" },
          command: ["omp", "--", "--profile", "message"],
        },
        "omp-before-dashes": {
          extends: "omp",
          label: "B",
          command: ["omp", "--profile", "kept", "--", "--profile=message"],
        },
        "omp-missing-value": { extends: "omp", label: "M", command: ["omp", "--profile"] },
        "omp-flag-value": {
          extends: "omp",
          label: "F",
          command: ["omp", "--profile", "--verbose", "--profile", "ok"],
        },
        "omp-no-binary": { extends: "omp", label: "N", command: ["", "--profile", "ignored"] },
      }),
    ).toEqual({
      omp: undefined,
      "omp-repeated": { profile: "last" },
      "omp-after-dashes": { profile: "from-env" },
      "omp-before-dashes": { profile: "kept" },
      "omp-missing-value": undefined,
      "omp-flag-value": undefined,
      "omp-no-binary": undefined,
    });
  });

  test("a derived provider inherits omp's env and command unless it sets its own", () => {
    expect(
      ompProvidersFromConfig(
        {
          omp: { env: { OMP_PROFILE: "shared" } },
          "omp-inherits": { extends: "omp", label: "I" },
          "omp-overrides": { extends: "omp", label: "O", env: { OMP_PROFILE: "own" } },
          "omp-dir": { extends: "omp", label: "D", env: { PI_CODING_AGENT_DIR: "/srv/d" } },
        },
        daemon,
      ),
    ).toEqual([
      { id: "omp", store: { profile: "shared" } },
      { id: "omp-inherits", store: { profile: "shared" } },
      { id: "omp-overrides", store: { profile: "own" } },
      // omp's OMP_PROFILE still applies, and a profile beats the directory.
      { id: "omp-dir", store: { profile: "shared" } },
    ]);
  });

  test("a profile in the daemon env applies to every provider that does not replace it", () => {
    const environment = { HOME, OMP_PROFILE: "daemon" };
    expect(
      stores(
        {
          "omp-dir": { extends: "omp", label: "D", env: { PI_CODING_AGENT_DIR: "/srv/d" } },
          "omp-pi": { extends: "omp", label: "P", env: { PI_PROFILE: "loses" } },
          "omp-own": { extends: "omp", label: "O", env: { OMP_PROFILE: "own" } },
          "omp-flag-default": {
            extends: "omp",
            label: "F",
            command: ["omp", "--profile", "default"],
          },
        },
        environment,
      ),
    ).toEqual({
      // Same store as the daemon env alone, which the plugin's own reads already resolve.
      omp: undefined,
      "omp-dir": undefined,
      "omp-pi": undefined,
      "omp-own": { profile: "own" },
      // `--profile default` drops the daemon profile for the default directory.
      "omp-flag-default": { agentDir: join(HOME, ".omp", "agent") },
    });
    expect(
      stores(
        {
          "omp-flag-default": { extends: "omp", label: "F", command: ["omp", "--profile=default"] },
        },
        { HOME, PI_CODING_AGENT_DIR: "/srv/daemon", OMP_PROFILE: "daemon" },
      )["omp-flag-default"],
    ).toEqual({ agentDir: "/srv/daemon" });
  });

  test("reads the daemon env from the plugin process, which Paseo forks with it", async () => {
    vi.stubEnv("OMP_PROFILE", "daemon");
    const paseo = {
      config: {
        get: async () => ({
          config: {
            providers: {
              "omp-dir": { extends: "omp", label: "D", env: { PI_CODING_AGENT_DIR: "/srv/d" } },
              "omp-own": { extends: "omp", label: "O", env: { OMP_PROFILE: "own" } },
            },
          },
        }),
      },
    } as never;
    expect((await resolveListOmpProviders(paseo)).providers).toEqual([
      { id: "omp" },
      { id: "omp-dir" },
      { id: "omp-own", store: { profile: "own" } },
    ]);
  });

  test("ignores entries the daemon config could not have produced", () => {
    expect(
      ompProvidersFromConfig(
        { "omp-broken": { extends: "omp", env: "not a record" }, omp: "not an entry" },
        daemon,
      ).map((provider) => provider.id),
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
