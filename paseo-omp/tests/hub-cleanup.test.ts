import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { setImmediate } from "node:timers/promises";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  type HubServiceOwners,
  ownedHubCleanupDependencies,
  readFailure,
  stopOwnedHubProcesses,
} from "../server/hub";
import { type OwnedHubServiceStopper, registerOmpHubCleanup } from "../server/hub-cleanup";
import type { OmpOperationalFailure } from "../server/operational-failure-diagnostics";
import { currentOmpEnvironment, ompDaemonDir, ompHubRunDir } from "../server/paths";
import { writeDaemonUnits } from "./helpers/omp-daemon-store";

const PROJECT = "/workspace/project";
const OWNER = "01a1d075-838f-70bd-a76e-3761451eae39";
const OWNED: HubServiceOwners = new Map([[OWNER, Number.POSITIVE_INFINITY]]);
const temporaryDirectories: string[] = [];

beforeEach(() => {
  // Every test passes its own run dir; the ambient override must never leak in or out, and no
  // test may read the machine's real omp 19 daemon store.
  vi.stubEnv("PASEO_OMP_RUN_DIR", undefined);
  vi.stubEnv("PASEO_OMP_DAEMON_DIR", join(tmpdir(), "paseo-omp-no-daemon-store"));
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

interface DaemonFixture {
  state?: string;
  owner?: string;
  persist?: boolean;
  detached?: boolean;
  createdAt?: number;
}

async function runDir(daemons: Record<string, DaemonFixture>, root?: string): Promise<string> {
  if (root === undefined) {
    root = await mkdtemp(join(tmpdir(), "paseo-omp-hub-cleanup-"));
    temporaryDirectories.push(root);
  }
  await mkdir(join(root, "0123456789abcdef"), { recursive: true });
  await writeFile(
    join(root, "0123456789abcdef", "scope.json"),
    JSON.stringify({ projectDir: PROJECT }),
  );
  for (const [name, daemon] of Object.entries(daemons)) await writeDaemon(root, name, daemon);
  return root;
}

async function writeDaemon(root: string, name: string, daemon: DaemonFixture): Promise<void> {
  const dir = join(root, "0123456789abcdef", "daemons", name);
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, "meta.json"),
    JSON.stringify({
      daemon: {
        state: daemon.state ?? "running",
        owner: daemon.owner ?? OWNER,
        persist: daemon.persist ?? true,
        detached: daemon.detached ?? false,
        ...(daemon.createdAt === undefined ? {} : { createdAt: daemon.createdAt }),
      },
    }),
  );
  await writeFile(join(dir, "spec.json"), JSON.stringify({ application: "sleep", args: ["3600"] }));
}

async function stateOf(root: string, name: string): Promise<string> {
  const meta = JSON.parse(
    await readFile(join(root, "0123456789abcdef", "daemons", name, "meta.json"), "utf8"),
  ) as { daemon: { state: string } };
  return meta.daemon.state;
}

function fakeClock() {
  let now = 0;
  return {
    now: () => now,
    sleep: async (ms: number) => {
      now += ms;
    },
  };
}

describe("owned Hub service cleanup", () => {
  test("stops only live, persistent, attached services owned by the closed sessions", async () => {
    const root = await runDir({
      "canary-sleeper-1": {},
      "earlier-branch": { owner: "branch-session", state: "ready" },
      "other-agent": { owner: "someone-else" },
      handed_off: { detached: true },
      "pre-18-18-9": { persist: false },
      finished: { state: "exited" },
      "-flag-like": {},
    });
    const commands: string[][] = [];
    const result = await stopOwnedHubProcesses(
      PROJECT,
      new Map([
        [OWNER, Number.POSITIVE_INFINITY],
        ["branch-session", Number.POSITIVE_INFINITY],
      ]),
      {
        ...ownedHubCleanupDependencies(async (args) => {
          commands.push([...args]);
          await writeDaemon(root, args.at(-1) ?? "", { state: "exited" });
          return true;
        }, root),
        ...fakeClock(),
      },
    );

    expect(commands.sort()).toEqual([
      ["ps", "stop", "--dir", PROJECT, "--", "canary-sleeper-1"],
      ["ps", "stop", "--dir", PROJECT, "--", "earlier-branch"],
    ]);
    expect(result).toEqual({
      stopped: expect.arrayContaining(["canary-sleeper-1", "earlier-branch"]),
      failed: [],
      complete: true,
    });
    expect(await stateOf(root, "other-agent")).toBe("running");
    expect(await stateOf(root, "handed_off")).toBe("running");
    expect(await stateOf(root, "pre-18-18-9")).toBe("running");
  });

  test("never stops an 18.x service by a name an omp 19 unit anywhere answers to", async () => {
    const root = await runDir({ web: {}, api: {} });
    const daemonDir = join(root, "daemon");
    // Another project's 19 unit is called `web`; a 19 `omp ps stop -- web` would stop it.
    await writeDaemonUnits(
      daemonDir,
      [{ id: "u-foreign-web", key: "web", owner: "someone-else", scopeKey: "project:/other" }],
      PROJECT,
    );
    const commands: string[][] = [];
    const result = await stopOwnedHubProcesses(PROJECT, OWNED, {
      ...ownedHubCleanupDependencies(
        async (args) => {
          commands.push([...args]);
          await writeDaemon(root, args.at(-1) ?? "", { state: "exited" });
          return true;
        },
        root,
        daemonDir,
      ),
      ...fakeClock(),
    });
    expect(commands).toEqual([["ps", "stop", "--dir", PROJECT, "--", "api"]]);
    expect(result).toEqual({ stopped: ["api"], failed: ["web"], complete: true });
    expect(await stateOf(root, "web")).toBe("running");
  });

  test("stops no 18.x service by name when the omp 19 store cannot be read", async () => {
    const root = await runDir({ web: {} });
    const daemonDir = join(root, "daemon");
    await mkdir(daemonDir, { recursive: true });
    await writeFile(join(daemonDir, "daemon.db"), "not a database");
    const commands: string[][] = [];
    const result = await stopOwnedHubProcesses(PROJECT, OWNED, {
      ...ownedHubCleanupDependencies(
        async (args) => {
          commands.push([...args]);
          return true;
        },
        root,
        daemonDir,
      ),
      ...fakeClock(),
    });
    expect(commands).toEqual([]);
    expect(result).toEqual({ stopped: [], failed: ["web"], complete: false });
  });

  test("stops owned omp 19 daemon services by unit id", async () => {
    const root = await runDir({ legacy: {} });
    const daemonDir = join(root, "daemon");
    await writeDaemonUnits(
      daemonDir,
      [
        { id: "u-web", key: "web", owner: OWNER },
        { id: "u-held", key: "held", owner: OWNER, hold: "leases" },
        { id: "u-detached", key: "detached", owner: OWNER, hold: "detached" },
        { id: "u-foreign", key: "foreign", owner: "someone-else" },
        { id: "u-other", key: "elsewhere", owner: OWNER, scopeKey: "project:/other" },
      ],
      PROJECT,
    );
    const commands: string[][] = [];
    const result = await stopOwnedHubProcesses(PROJECT, OWNED, {
      ...ownedHubCleanupDependencies(
        async (args) => {
          commands.push([...args]);
          const target = args.at(-1) ?? "";
          if (target === "legacy") await writeDaemon(root, target, { state: "exited" });
          else
            await writeDaemonUnits(
              daemonDir,
              [{ id: target, key: "web", state: "exited", owner: OWNER }],
              PROJECT,
            );
          return true;
        },
        root,
        daemonDir,
      ),
      ...fakeClock(),
    });

    // `omp ps stop` matches a bare name in any project, so a daemon unit goes by its id.
    expect(commands.sort()).toEqual([
      ["ps", "stop", "--dir", PROJECT, "--", "legacy"],
      ["ps", "stop", "--dir", PROJECT, "--", "u-web"],
    ]);
    expect(result).toEqual({
      stopped: expect.arrayContaining(["legacy", "web"]),
      failed: [],
      complete: true,
    });
  });

  test("reports an omp 19 service that stays live, and an unreadable store, as unsettled", async () => {
    const root = await runDir({});
    const daemonDir = join(root, "daemon");
    await writeDaemonUnits(
      daemonDir,
      [
        { id: "u-web", key: "web", owner: OWNER },
        { id: "u-bad", key: "bad", rawSnapshot: "{" },
      ],
      PROJECT,
    );
    const result = await stopOwnedHubProcesses(PROJECT, OWNED, {
      ...ownedHubCleanupDependencies(async () => true, root, daemonDir),
      ...fakeClock(),
    });
    expect(result).toEqual({ stopped: [], failed: ["web"], complete: false });
  });

  test("waits out an omp 19 stop whose main process is gone but whose tree is still ending", async () => {
    const root = await runDir({});
    const daemonDir = join(root, "daemon");
    // PIDs above the Linux and macOS maximum can never be alive.
    const deadPid = 2 ** 22 + 1;
    await writeDaemonUnits(
      daemonDir,
      [{ id: "u-web", key: "web", owner: OWNER, pids: [process.pid] }],
      PROJECT,
    );
    const result = await stopOwnedHubProcesses(PROJECT, OWNED, {
      ...ownedHubCleanupDependencies(
        async () => {
          await writeDaemonUnits(
            daemonDir,
            [{ id: "u-web", key: "web", owner: OWNER, state: "stopping", pids: [deadPid] }],
            PROJECT,
          );
          return true;
        },
        root,
        daemonDir,
      ),
      ...fakeClock(),
    });
    expect(result).toEqual({ stopped: [], failed: ["web"], complete: true });
  });

  test("leaves a same-named omp 19 service that replaced the owned one alone", async () => {
    const root = await runDir({});
    const daemonDir = join(root, "daemon");
    await writeDaemonUnits(daemonDir, [{ id: "u-web", key: "web", owner: OWNER }], PROJECT);
    const commands: string[][] = [];
    const result = await stopOwnedHubProcesses(PROJECT, OWNED, {
      ...ownedHubCleanupDependencies(
        async (args) => {
          commands.push([...args]);
          // Another agent relaunched `web` first: omp dropped our unit and started its own.
          for (const file of ["daemon.db", "daemon.db-wal", "daemon.db-shm"])
            await rm(join(daemonDir, file), { force: true });
          await writeDaemonUnits(
            daemonDir,
            [{ id: "u-web-2", key: "web", owner: "someone-else" }],
            PROJECT,
          );
          return false;
        },
        root,
        daemonDir,
      ),
      ...fakeClock(),
    });
    expect(commands).toEqual([["ps", "stop", "--dir", PROJECT, "--", "u-web"]]);
    expect(result).toEqual({ stopped: [], failed: ["web"], complete: true });
  });

  test("stops a released session id's services only if they started before the hand-off", async () => {
    const root = await runDir({
      before: { owner: "released", createdAt: 1_000 },
      after: { owner: "released", createdAt: 3_000 },
      unknown: { owner: "released" },
      live: { createdAt: 9_000 },
    });
    const commands: string[] = [];
    const result = await stopOwnedHubProcesses(
      PROJECT,
      new Map([
        [OWNER, Number.POSITIVE_INFINITY],
        ["released", 2_000],
      ]),
      {
        ...ownedHubCleanupDependencies(async (args) => {
          commands.push(args.at(-1) ?? "");
          await writeDaemon(root, args.at(-1) ?? "", { state: "exited" });
          return true;
        }, root),
        ...fakeClock(),
      },
    );
    expect(commands.sort()).toEqual(["before", "live"]);
    expect(result.failed).toEqual([]);
    expect(await stateOf(root, "after")).toBe("running");
    expect(await stateOf(root, "unknown")).toBe("running");
  });

  test("never reports a service as stopped until OMP's metadata settles", async () => {
    const root = await runDir({ stuck: {}, refused: {} });
    const clock = fakeClock();
    const result = await stopOwnedHubProcesses(
      PROJECT,
      new Map([[OWNER, Number.POSITIVE_INFINITY]]),
      {
        ...ownedHubCleanupDependencies(async (args) => {
          // `stuck` acknowledges the stop but its broker never records a terminal state.
          if (args.at(-1) === "stuck") await writeDaemon(root, "stuck", { state: "stopping" });
          return args.at(-1) === "stuck";
        }, root),
        ...clock,
      },
    );
    expect(result).toEqual({
      stopped: [],
      failed: expect.arrayContaining(["stuck", "refused"]),
      complete: true,
    });
    expect(clock.now()).toBeGreaterThanOrEqual(3_000);
  });

  test("bounds the discovery and verification scans by the same deadline", async () => {
    const root = await runDir({ web: {} });
    const real = ownedHubCleanupDependencies(async () => true, root);
    const hung = new Promise<never>(() => {});
    let stops = 0;
    const discovery = await stopOwnedHubProcesses(
      PROJECT,
      new Map([[OWNER, Number.POSITIVE_INFINITY]]),
      {
        ...real,
        ...fakeClock(),
        scan: () => hung,
        expire: () => ({ fired: Promise.resolve(), cancel: () => {} }),
        stop: async () => {
          stops += 1;
          return true;
        },
      },
    );
    expect(discovery).toEqual({ stopped: [], failed: [], complete: false });
    expect(stops).toBe(0);

    let scans = 0;
    const verification = await stopOwnedHubProcesses(
      PROJECT,
      new Map([[OWNER, Number.POSITIVE_INFINITY]]),
      {
        ...real,
        ...fakeClock(),
        scan: (cwd) => (scans++ === 0 ? real.scan(cwd) : hung),
        expire: (ms) => ({
          fired: scans === 0 ? new Promise<void>(() => {}) : Promise.resolve(),
          cancel: () => expect(ms).toBeLessThanOrEqual(12_000),
        }),
      },
    );
    expect(verification).toEqual({ stopped: [], failed: ["web"], complete: true });
  });

  test("treats a record it cannot read after the stop as not stopped", async () => {
    const root = await runDir({ web: {}, api: {} });
    const result = await stopOwnedHubProcesses(
      PROJECT,
      new Map([[OWNER, Number.POSITIVE_INFINITY]]),
      {
        ...ownedHubCleanupDependencies(async (args) => {
          const name = args.at(-1) ?? "";
          if (name === "api") await writeDaemon(root, name, { state: "exited" });
          // A partly written or corrupt record is unknown, never proof the service settled.
          else await writeFile(join(root, "0123456789abcdef", "daemons", name, "meta.json"), "{");
          return true;
        }, root),
        ...fakeClock(),
      },
    );
    expect(result).toEqual({ stopped: ["api"], failed: ["web"], complete: true });
  });

  test("reports an incomplete lookup when a record is corrupt before any stop", async () => {
    const root = await runDir({ web: {}, broken: {} });
    await writeFile(join(root, "0123456789abcdef", "daemons", "broken", "meta.json"), "{");
    const stopped: string[] = [];
    const result = await stopOwnedHubProcesses(PROJECT, OWNED, {
      ...ownedHubCleanupDependencies(async (args) => {
        stopped.push(args.at(-1) ?? "");
        await writeDaemon(root, args.at(-1) ?? "", { state: "exited" });
        return true;
      }, root),
      ...fakeClock(),
    });
    // `broken` may be ours: the live one still stops, but the lookup is reported incomplete.
    expect(stopped).toEqual(["web"]);
    expect(result).toEqual({ stopped: ["web"], failed: [], complete: false });
    const none = await stopOwnedHubProcesses(PROJECT, new Map([["someone-else", Infinity]]), {
      ...ownedHubCleanupDependencies(async () => true, root),
      ...fakeClock(),
    });
    expect(none).toEqual({ stopped: [], failed: [], complete: false });
  });

  test("treats an owned record that is no longer a directory as not stopped", async () => {
    const root = await runDir({ web: {}, api: {} });
    const daemons = join(root, "0123456789abcdef", "daemons");
    // omp skips non-directory entries, so a stray file is not a service.
    await writeFile(join(daemons, ".DS_Store"), "");
    const result = await stopOwnedHubProcesses(PROJECT, OWNED, {
      ...ownedHubCleanupDependencies(async (args) => {
        const name = args.at(-1) ?? "";
        if (name === "api") await writeDaemon(root, name, { state: "exited" });
        else {
          await rm(join(daemons, name), { recursive: true });
          await writeFile(join(daemons, name), "");
        }
        return true;
      }, root),
      ...fakeClock(),
    });
    expect(result).toEqual({ stopped: ["api"], failed: ["web"], complete: true });
  });

  test("reports an incomplete lookup when a project's records cannot be read", async () => {
    const root = await runDir({ web: {} });
    await mkdir(join(root, "fedcba9876543210"));
    await writeFile(join(root, "fedcba9876543210", "scope.json"), "{");
    const result = await stopOwnedHubProcesses(
      PROJECT,
      new Map([[OWNER, Number.POSITIVE_INFINITY]]),
      {
        ...ownedHubCleanupDependencies(async (args) => {
          await writeDaemon(root, args.at(-1) ?? "", { state: "exited" });
          return true;
        }, root),
        ...fakeClock(),
      },
    );
    expect(result).toEqual({ stopped: [], failed: ["web"], complete: false });
  });

  test("finds a project's services through a symlinked or trailing-slash cwd", async () => {
    const base = await realpath(await mkdtemp(join(tmpdir(), "paseo-omp-hub-cwd-")));
    temporaryDirectories.push(base);
    const project = join(base, "project");
    const link = join(base, "link");
    await mkdir(project);
    await symlink(project, link, "junction");
    const root = await runDir({ web: {} });
    await writeFile(
      join(root, "0123456789abcdef", "scope.json"),
      JSON.stringify({ projectDir: project }),
    );
    for (const cwd of [link, `${project}${sep}`]) {
      await writeDaemon(root, "web", {});
      const result = await stopOwnedHubProcesses(
        cwd,
        new Map([[OWNER, Number.POSITIVE_INFINITY]]),
        {
          ...ownedHubCleanupDependencies(async (args) => {
            await writeDaemon(root, args.at(-1) ?? "", { state: "exited" });
            return true;
          }, root),
          ...fakeClock(),
        },
      );
      expect(result).toEqual({ stopped: ["web"], failed: [], complete: true });
    }
  });

  test("bounds every stop command under one deadline and runs a few at once", async () => {
    const names = Array.from({ length: 10 }, (_, index) => `hung-${index}`);
    const root = await runDir(Object.fromEntries(names.map((name) => [name, {}])));
    let now = 0;
    let running = 0;
    let peak = 0;
    const timeouts: number[] = [];
    const result = await stopOwnedHubProcesses(
      PROJECT,
      new Map([[OWNER, Number.POSITIVE_INFINITY]]),
      {
        ...ownedHubCleanupDependencies(async (_args, timeoutMs) => {
          // A hung CLI only returns when the runner kills it at its timeout.
          const started = now;
          timeouts.push(timeoutMs);
          running += 1;
          peak = Math.max(peak, running);
          await setImmediate();
          now = Math.max(now, started + timeoutMs);
          running -= 1;
          return false;
        }, root),
        now: () => now,
        sleep: async (ms) => {
          now += ms;
        },
      },
    );

    expect(result).toEqual({ stopped: [], failed: expect.arrayContaining(names), complete: true });
    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThanOrEqual(4);
    expect(Math.max(...timeouts)).toBeLessThanOrEqual(10_000);
    // One 12s deadline for stops and verification, however many services hang.
    expect(now).toBeLessThanOrEqual(12_100);
  });

  test("runs nothing when the sessions own no live persistent service", async () => {
    const root = await runDir({ "pre-18-18-9": { persist: false } });
    let commands = 0;
    const result = await stopOwnedHubProcesses(
      PROJECT,
      new Map([[OWNER, Number.POSITIVE_INFINITY]]),
      {
        ...ownedHubCleanupDependencies(async () => {
          commands += 1;
          return true;
        }, root),
        ...fakeClock(),
      },
    );
    expect(result).toEqual({ stopped: [], failed: [], complete: true });
    expect(commands).toBe(0);
  });

  test("treats only ENOENT as a gone record and any other read error as unknown", () => {
    expect(readFailure(Object.assign(new Error("gone"), { code: "ENOENT" }))).toEqual({
      missing: true,
    });
    for (const code of ["ENOTDIR", "EACCES", "EIO", undefined]) {
      expect(readFailure(Object.assign(new Error("read failed"), { code }))).toEqual({
        unreadable: true,
      });
    }
  });

  test("ignores stray files beside broker scopes", async () => {
    const root = await runDir({ web: {} });
    await writeFile(join(root, ".DS_Store"), "");
    const result = await stopOwnedHubProcesses(PROJECT, OWNED, {
      ...ownedHubCleanupDependencies(async (args) => {
        await writeDaemon(root, args.at(-1) ?? "", { state: "exited" });
        return true;
      }, root),
      ...fakeClock(),
    });
    expect(result).toEqual({ stopped: ["web"], failed: [], complete: true });
  });

  test("resolves the broker root from the profile environment", () => {
    const home = join(tmpdir(), "paseo-omp-hub-no-such-home");
    expect(ompHubRunDir({ HOME: home }, "linux")).toBe(join(home, ".omp", "run", "daemons"));
    expect(ompHubRunDir({ HOME: home, OMP_PROFILE: "work" }, "linux")).toBe(
      join(home, ".omp", "profiles", "work", "run", "daemons"),
    );
  });

  test("resolves omp 19's per-user daemon directory independently of the profile", async () => {
    const home = join(tmpdir(), "paseo-omp-hub-no-such-home");
    const daemon = join(home, ".omp", "run", "daemon");
    expect(ompDaemonDir({ HOME: home }, "linux")).toBe(daemon);
    expect(ompDaemonDir({ HOME: home, OMP_PROFILE: "work" }, "linux")).toBe(daemon);
    expect(ompDaemonDir({ HOME: home, PI_CODING_AGENT_DIR: "/custom/agent" }, "linux")).toBe(
      daemon,
    );
    expect(ompDaemonDir({ HOME: home, PI_CONFIG_DIR: ".pi" }, "linux")).toBe(
      join(home, ".pi", "run", "daemon"),
    );
    expect(ompDaemonDir({ HOME: home, OMP_DAEMON_DIR: "/srv/omp-daemon" }, "linux")).toBe(
      "/srv/omp-daemon",
    );
    const state = await mkdtemp(join(tmpdir(), "paseo-omp-xdg-state-"));
    temporaryDirectories.push(state);
    // omp only moves to XDG state once its `omp` directory exists, and never on Windows.
    expect(ompDaemonDir({ HOME: home, XDG_STATE_HOME: state }, "linux")).toBe(daemon);
    await mkdir(join(state, "omp"));
    expect(ompDaemonDir({ HOME: home, XDG_STATE_HOME: state }, "linux")).toBe(
      join(state, "omp", "run", "daemon"),
    );
    // OMP's os.homedir() reads USERPROFILE on Windows, whatever HOME says.
    expect(
      ompDaemonDir({ HOME: "/git-bash/home", USERPROFILE: home, XDG_STATE_HOME: state }, "win32"),
    ).toBe(daemon);
  });
});

type AgentHook = (payload: unknown, context: unknown) => Promise<void>;

/** The turn and close hooks as Paseo calls them, over a daemon config and the agent's persistence. */
function closeHarness(options: {
  providers: Record<string, unknown>;
  persistence?: { sessionId?: string } | Error | null;
  stop?: OwnedHubServiceStopper;
}) {
  const failures: OmpOperationalFailure[] = [];
  const refreshed: string[] = [];
  const hooks = new Map<string, AgentHook>();
  const server = {
    addHook: (name: string, handler: AgentHook) => {
      expect(["agent.turn.after", "agent.close.after"]).toContain(name);
      hooks.set(name, handler);
      return () => hooks.delete(name);
    },
  } as unknown as Pick<PluginServerContext, "addHook">;
  let persistence = options.persistence;
  /** Refreshes that answer, with the persistence they read when called, only once released. */
  const held: Promise<void>[] = [];
  const paseo = {
    config: { get: async () => ({ config: { providers: options.providers } }) },
    agents: {
      ref: (id: string) => ({
        refresh: async () => {
          refreshed.push(id);
          const current = persistence;
          await held.shift();
          if (current instanceof Error) throw current;
          // A deleted agent reads as null.
          if (current === null) return null;
          return { agent: { persistence: current ?? null } };
        },
      }),
    },
  };
  const remove = registerOmpHubCleanup(server, (failure) => failures.push(failure), options.stop);
  const fire = async (name: string, provider: string, cwd = "/repo") => {
    const hook = hooks.get(name);
    if (!hook) throw new Error(`The ${name} hook is not registered`);
    await hook(
      {
        agent: {
          id: "agent-1",
          workspaceId: null,
          parentAgentId: null,
          provider,
          cwd,
          title: null,
          background: false,
          metadata: {},
        },
      },
      { paseo, signal: new AbortController().signal },
    );
  };
  return {
    close: (provider: string, cwd?: string) => fire("agent.close.after", provider, cwd),
    turn: (provider: string) => fire("agent.turn.after", provider),
    delete: () => {
      persistence = null;
    },
    /** Every refresh from now on rejects, as when the daemon cannot read the agent. */
    failReads: () => {
      persistence = new Error("unreadable");
    },
    setSession: (sessionId: string) => {
      persistence = { sessionId };
    },
    /** Holds the next refresh's answer until the returned release runs. */
    holdNextRefresh: () => {
      const { promise, resolve } = Promise.withResolvers<void>();
      held.push(promise);
      return resolve;
    },
    remove,
    failures,
    refreshed,
    registered: () => hooks.size > 0,
  };
}

function recordingStopper() {
  const stops: Array<{ cwd: string; owners: [string, number][]; profile?: string }> = [];
  const stop: OwnedHubServiceStopper = async (cwd, owners) => {
    stops.push({ cwd, owners: [...owners], profile: currentOmpEnvironment().OMP_PROFILE });
    return { stopped: [], failed: [], complete: true };
  };
  return { stops, stop };
}

const OMP_PROVIDERS = {
  omp: {},
  "omp-work": { extends: "omp", env: { OMP_PROFILE: "work" } },
  claude: {},
};

describe("closing an OMP agent", () => {
  test("stops its OMP session's services in its cwd through its provider's store", async () => {
    const { stops, stop } = recordingStopper();
    const harness = closeHarness({
      providers: OMP_PROVIDERS,
      persistence: { sessionId: OWNER },
      stop,
    });

    await harness.close("omp-work");

    expect(harness.refreshed).toEqual(["agent-1"]);
    expect(stops).toEqual([
      { cwd: "/repo", owners: [[OWNER, Number.POSITIVE_INFINITY]], profile: "work" },
    ]);
    expect(harness.failures).toEqual([]);
    harness.remove();
    expect(harness.registered()).toBe(false);
  });

  test("leaves agents on providers that do not run OMP alone", async () => {
    const { stops, stop } = recordingStopper();
    const harness = closeHarness({
      providers: { ...OMP_PROVIDERS, "omp-plugin": {} },
      persistence: { sessionId: OWNER },
      stop,
    });

    await harness.close("claude");
    await harness.close("omp-plugin");

    expect(harness.refreshed).toEqual([]);
    expect(stops).toEqual([]);
    expect(harness.failures).toEqual([]);
  });

  test("reports a closed OMP agent that names no OMP session, and stops nothing", async () => {
    const { stops, stop } = recordingStopper();
    const harness = closeHarness({ providers: OMP_PROVIDERS, persistence: {}, stop });

    await harness.close("omp");
    await harness.close("claude");

    expect(stops).toEqual([]);
    expect(harness.failures).toEqual([
      { category: "session-close", stage: "hub-cleanup-no-session" },
    ]);
  });

  test("stops a deleted agent's services under the session id of its last turn", async () => {
    const { stops, stop } = recordingStopper();
    const harness = closeHarness({
      providers: OMP_PROVIDERS,
      persistence: { sessionId: OWNER },
      stop,
    });

    await harness.turn("omp");
    harness.delete();
    await harness.close("omp");

    expect(stops).toEqual([{ cwd: "/repo", owners: [[OWNER, Number.POSITIVE_INFINITY]] }]);
    expect(harness.failures).toEqual([]);
  });

  test("a turn that ends after its agent closed remembers no session", async () => {
    const { stops, stop } = recordingStopper();
    const harness = closeHarness({
      providers: OMP_PROVIDERS,
      persistence: { sessionId: OWNER },
      stop,
    });

    const release = harness.holdNextRefresh();
    const late = harness.turn("omp");
    await vi.waitFor(() => expect(harness.refreshed).toHaveLength(1));
    harness.delete();
    await harness.close("omp");
    release();
    await late;
    // Had the late turn recorded OWNER, this close would stop its services.
    await harness.close("omp");

    expect(stops).toEqual([]);
  });

  test("overlapping turns keep the newest turn's session id", async () => {
    const { stops, stop } = recordingStopper();
    const newer = "01a1d075-838f-70bd-a76e-3761451eae40";
    const harness = closeHarness({
      providers: OMP_PROVIDERS,
      persistence: { sessionId: OWNER },
      stop,
    });

    const release = harness.holdNextRefresh();
    const older = harness.turn("omp");
    await vi.waitFor(() => expect(harness.refreshed).toHaveLength(1));
    harness.setSession(newer);
    await harness.turn("omp");
    release();
    await older;
    harness.delete();
    await harness.close("omp");

    expect(stops).toEqual([{ cwd: "/repo", owners: [[newer, Number.POSITIVE_INFINITY]] }]);
  });

  test("remembers no session for agents on providers that do not run OMP", async () => {
    const harness = closeHarness({ providers: OMP_PROVIDERS, persistence: { sessionId: OWNER } });

    await harness.turn("claude");

    expect(harness.refreshed).toEqual([]);
  });

  for (const [label, outcome, recorded] of [
    ["the lookup is incomplete", { stopped: [], failed: [], complete: false }, true],
    ["a service did not stop", { stopped: ["api"], failed: ["web"], complete: true }, true],
    ["the stop throws", new Error("omp failed"), true],
    ["every service stopped", { stopped: ["web"], failed: [], complete: true }, false],
  ] as const) {
    test(`${recorded ? "records" : "records no"} failure when ${label}`, async () => {
      const harness = closeHarness({
        providers: OMP_PROVIDERS,
        persistence: { sessionId: OWNER },
        stop: async () => {
          if (outcome instanceof Error) throw outcome;
          return {
            stopped: [...outcome.stopped],
            failed: [...outcome.failed],
            complete: outcome.complete,
          };
        },
      });

      await harness.close("omp");

      expect(harness.failures).toEqual(
        recorded ? [{ category: "session-close", stage: "hub-cleanup" }] : [],
      );
    });
  }

  test("records a failure when the closed agent cannot be read", async () => {
    const { stops, stop } = recordingStopper();
    const harness = closeHarness({
      providers: OMP_PROVIDERS,
      persistence: new Error("gone"),
      stop,
    });

    await harness.close("omp");

    expect(stops).toEqual([]);
    expect(harness.failures).toEqual([{ category: "session-close", stage: "hub-cleanup" }]);
  });

  test("stops a closed agent's services under its last turn's session when it cannot be read", async () => {
    const { stops, stop } = recordingStopper();
    const harness = closeHarness({
      providers: OMP_PROVIDERS,
      persistence: { sessionId: OWNER },
      stop,
    });

    await harness.turn("omp");
    harness.failReads();
    await harness.close("omp");

    expect(stops).toEqual([{ cwd: "/repo", owners: [[OWNER, Number.POSITIVE_INFINITY]] }]);
    expect(harness.failures).toEqual([]);
  });

  test.skipIf(process.platform === "win32")(
    "runs omp ps stop in the agent's cwd and waits for OMP to record the stop",
    async () => {
      const project = await realpath(await mkdtemp(join(tmpdir(), "paseo-omp-hub-project-")));
      temporaryDirectories.push(project);
      const root = await runDir({ web: {}, other: { owner: "someone-else" } });
      await writeFile(
        join(root, "0123456789abcdef", "scope.json"),
        JSON.stringify({ projectDir: project }),
      );
      const log = join(root, "omp.log");
      const omp = join(root, "omp");
      const meta = join(root, "0123456789abcdef", "daemons", "web", "meta.json");
      await writeFile(
        omp,
        [
          "#!/bin/sh",
          `printf '%s|%s\\n' "$*" "$PWD" >> '${log}'`,
          `printf '%s' '{"daemon":{"state":"exited","owner":"${OWNER}","persist":true}}' > '${meta}'`,
        ].join("\n"),
      );
      await chmod(omp, 0o755);
      vi.stubEnv("OMP_COMMAND", omp);
      vi.stubEnv("PASEO_OMP_RUN_DIR", root);
      const harness = closeHarness({
        providers: { omp: {} },
        persistence: { sessionId: OWNER },
      });

      await harness.close("omp", project);

      expect(await readFile(log, "utf8")).toBe(`ps stop --dir ${project} -- web|${project}\n`);
      expect(await stateOf(root, "web")).toBe("exited");
      expect(await stateOf(root, "other")).toBe("running");
      expect(harness.failures).toEqual([]);
    },
  );
});
