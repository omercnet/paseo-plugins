import { type ChildProcess, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync, realpathSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { createInterface } from "node:readline";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { accountTags } from "../shared/account-tags";
import {
  OMP_ACCOUNTS_SETTING_PATHS,
  type OmpAccount,
  type OmpAccountCredits,
  type OmpAccountLimit,
  type OmpAccountProvider,
  type OmpAccountSteering,
  type OmpAccountsSettingPath,
  type OmpAccountsSettings,
  type OmpAccountsView,
  type OmpBalancePreview,
  type OmpLogin,
  type OmpLoginStep,
} from "../shared/omp-accounts";
import type { OmpStore } from "../shared/omp-store";
import { ompAtLeast } from "../shared/provider-diagnostics";
import { usageAmount, usageNotes } from "../shared/usage-details";
import { SerialMutationQueue } from "./mutation-queue";
import { buildOmpEnvironment } from "./omp-environment";
import { resolveOmpExecutable } from "./omp-settings";
import { currentOmpEnvironment, ompAgentDir } from "./paths";
import {
  buildStatefulCommandEnv,
  defaultSpawn,
  parseCanonicalVersionLine,
  runBounded,
} from "./provider-diagnostics";
import { credentialValues, OmpPublicError } from "./security";

/** Polls read OMP again at most this often; an explicit refresh reads it now. */
const SNAPSHOT_TTL_MS = 5 * 60_000;
const COMMAND_TIMEOUT_MS = 60_000;
const REDEEM_TIMEOUT_MS = 120_000;
const RPC_REQUEST_TIMEOUT_MS = 30_000;
/** Banked resets listed under one login; the count above the list still covers the rest. */
const MAX_LISTED_RESETS = 20;
const LOGIN_TIMEOUT_MS = 15 * 60_000;
const FINISHED_LOGIN_TTL_MS = 10 * 60_000;
const KILL_GRACE_MS = 1_000;
const MAX_OUTPUT_BYTES = 4 * 1024 * 1024;
const MAX_RPC_STDERR_BYTES = 64 * 1024;
const BALANCE_SAMPLES = "20";
const MODEL_STARTUP_ERROR =
  "OMP needs a default model for slash-command helpers. Configure one with OMP's /model command.";
const RPC_ARGS = [
  "--mode",
  "rpc",
  "--no-session",
  "--no-ui",
  "--no-tools",
  "--no-extensions",
  "--no-skills",
  "--no-rules",
  "--no-lsp",
  "--no-title",
];
const MODEL_TESTS: readonly { provider: string; selector: string }[] = [
  { provider: "anthropic", selector: "anthropic/claude-haiku-4-5" },
  { provider: "openai", selector: "openai/gpt-4.1" },
  { provider: "google", selector: "google/gemini-2.5-flash" },
];

function fallbackModels(env: NodeJS.ProcessEnv): readonly string[] {
  try {
    const { disabledProviders } = z
      .object({ disabledProviders: z.array(z.string()).default([]) })
      .parse(parseYaml(readFileSync(join(ompAgentDir(env), "config.yml"), "utf8")));
    return MODEL_TESTS.filter((entry) => !disabledProviders.includes(entry.provider)).map(
      (entry) => entry.selector,
    );
  } catch {
    return MODEL_TESTS.map((entry) => entry.selector);
  }
}

export class OmpAccountsError extends OmpPublicError {}

export interface OmpCommand {
  executable: string;
  env: NodeJS.ProcessEnv;
  /** Inherited secrets to replace in any OMP text shown to the client. */
  redactionValues: readonly string[];
  /**
   * The directory omp runs in. Omitted, it is a scratch directory; set, it is a workspace root, so
   * omp reads that project's `.omp` config and resolves each MCP server to the file that owns it.
   */
  cwd?: string;
}

// Everything `omp` prints is read through these schemas. An entry that does not fit is left out,
// so one odd entry never hides the rest of the accounts.

function entries<T extends z.ZodType>(entry: T) {
  return z.array(z.unknown()).transform((items) =>
    items.flatMap((item) => {
      const parsed = entry.safeParse(item);
      return parsed.success ? [parsed.data] : [];
    }),
  );
}

const EpochMs = z.number().int();
/** Used share of a limit, 0-1 and above 1 past it. */
const UsedFraction = z.number().min(0).max(100);
const OptionalText = z.string().optional().catch(undefined);

const FrameSchema = z.object({
  type: OptionalText,
  id: OptionalText,
  success: z.boolean().optional().catch(undefined),
  data: z.unknown().optional(),
  error: OptionalText,
  method: OptionalText,
  url: OptionalText,
  instructions: OptionalText,
  title: OptionalText,
  message: OptionalText,
  text: OptionalText,
});
export type Frame = z.infer<typeof FrameSchema>;

const LoginProvidersSchema = z.object({
  providers: entries(
    z.object({
      id: z.string(),
      name: z.string(),
      available: z.boolean().optional().catch(undefined),
      authenticated: z.boolean(),
    }),
  ),
});

const StoredAccountSchema = z.object({
  credentialId: z.number().int(),
  provider: z.string(),
  label: z.string(),
  type: z.string(),
});
type StoredAccount = z.infer<typeof StoredAccountSchema>;
const LogoutAccountsSchema = z.object({ accounts: entries(StoredAccountSchema) });

const UsageReportSchema = z.object({
  provider: z.string(),
  fetchedAt: EpochMs.nullish(),
  limits: entries(
    z.object({
      id: z.string(),
      label: z.string(),
      window: z.object({ resetsAt: EpochMs.nullish() }).nullish(),
      amount: z
        .object({
          usedFraction: UsedFraction.nullish(),
          unit: z.unknown().optional(),
          used: z.unknown().optional(),
          limit: z.unknown().optional(),
          remaining: z.unknown().optional(),
        })
        .nullish(),
      notes: z.unknown().optional(),
    }),
  ).nullish(),
  notes: z.unknown().optional(),
  /** Purchased credits (OMP 19.8.16+). A malformed value drops only this field. */
  credits: z
    .object({
      balance: z.string().nullable(),
      unit: z.literal("credits"),
      hasCredits: z.boolean().optional(),
      unlimited: z.boolean().optional(),
      overageLimitReached: z.boolean().optional(),
      spendCapReached: z.boolean().optional(),
      funding: z.enum(["included", "credits", "blocked", "unknown"]),
    })
    .optional()
    .catch(undefined),
  metadata: z
    .object({
      credentialId: z.number().int().nonnegative().optional().catch(undefined),
      accountId: z.string().nullish(),
      orgId: z.string().nullish(),
      email: z.string().nullish(),
      plan: z.string().nullish(),
      planType: z.string().nullish(),
      subscriptionPlan: z.string().nullish(),
      orgName: z.string().nullish(),
    })
    .nullish(),
});
type UsageReport = z.infer<typeof UsageReportSchema>;
const UsageSchema = z.object({ reports: entries(UsageReportSchema).nullish() });

/** One banked reset, as `usage reset --json` lists it. */
const ResetCreditSchema = z.object({
  id: z.string().min(1).max(200),
  title: OptionalText,
  clears: z.array(z.string()).optional().catch(undefined),
  status: OptionalText,
  remainingCount: z.number().optional().catch(undefined),
  expiresAt: OptionalText,
});

const ResetAccountSchema = z.object({
  provider: z.string(),
  credentialId: z.number().int(),
  accountId: z.string().nullish(),
  orgId: z.string().nullish(),
  availableCount: z.number().int(),
  redeemableCount: z.number().int(),
  soonestExpiry: z.string().nullish(),
  unavailableReason: z.string().nullish(),
  /** OMP could not read this login's resets at all. */
  error: z.string().nullish(),
  /** The reset OMP spends next. */
  nextCreditId: OptionalText,
  credits: entries(ResetCreditSchema).optional().catch(undefined),
});
type ResetAccount = z.infer<typeof ResetAccountSchema>;
const ResetsSchema = z.object({ accounts: entries(ResetAccountSchema).nullish() });

const HistoryEntrySchema = z.object({
  recordedAt: EpochMs,
  provider: z.string(),
  accountId: z.string().nullish(),
  limitId: z.string(),
  label: z.string(),
  usedFraction: UsedFraction.nullish(),
  resetsAt: EpochMs.nullish(),
});
type HistoryEntry = z.infer<typeof HistoryEntrySchema>;
const HistorySchema = z.object({ entries: entries(HistoryEntrySchema).nullish() });

const ModelsSchema = z.object({
  models: entries(z.object({ kind: z.string(), selector: z.string() })),
});

const BalanceSchema = z.object({
  model: z.string(),
  success: z.object({
    accounts: entries(z.object({ account: z.string(), percent: z.number() })),
  }),
});

/** `omp config list --json`: each setting's `{ value, … }` entry, read only where this module uses it. */
const ConfigSchema = z.record(z.string(), z.unknown());
type Config = z.infer<typeof ConfigSchema>;
const SettingValueSchema = z.object({ value: z.union([z.string(), z.number(), z.boolean()]) });

/** One `auth.accountPolicies` entry. Fields this module does not set are kept as written. */
const AccountPolicySchema = z
  .object({
    provider: z.string(),
    account: z.object({ accountId: z.string(), orgId: z.string().optional() }).passthrough(),
    priority: z.number().optional(),
    reservePct: z.number().optional(),
    reclaimAbovePct: z.number().optional(),
  })
  .passthrough();
type AccountPolicy = z.infer<typeof AccountPolicySchema>;
const PoliciesSchema = z.object({ value: entries(AccountPolicySchema).nullish().default([]) });

/** How OMP's account policies select a login. */
interface AccountKey {
  provider: string;
  accountId: string;
  orgId: string | null;
}

/** Above OMP's default account priority of 0. */
const PREFERRED_PRIORITY = 100;
/** The preferred login takes agents back once it has this much more than its reserve left. */
const RECLAIM_MARGIN_PCT = 15;
const DEFAULT_RESERVE_PCT = 10;

/** What the client may see: the plugin's own messages, never a raw Node error or omp's stderr. */
export function publicMessage(error: unknown): string {
  return error instanceof OmpPublicError ? error.message : "omp did not answer";
}

function readOutput<T>(schema: z.ZodType<T>, value: unknown, command: string): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new OmpAccountsError(`${command} gave output the plugin can't read`);
  return parsed.data;
}

export async function requireExecutable(): Promise<string> {
  const executable = await resolveOmpExecutable();
  if (!executable) throw new OmpAccountsError("The omp command was not found on this host");
  return executable;
}

export async function resolveCommand(cwd?: string): Promise<OmpCommand> {
  // A workspace path that is not absolute would silently read the wrong project's config; say so
  // instead of falling back to the user store. It must also be an existing directory: a missing
  // path or a file would have omp read nothing where the panel shows a workspace.
  if (cwd !== undefined && (!isAbsolute(cwd) || cwd.includes("\0"))) {
    throw new OmpAccountsError("The workspace path must be an absolute directory");
  }
  if (cwd !== undefined) {
    try {
      if (!statSync(realpathSync(cwd)).isDirectory()) throw new Error("not a directory");
    } catch {
      throw new OmpAccountsError("The workspace path must be an existing directory");
    }
  }
  return {
    executable: await requireExecutable(),
    env: buildStatefulCommandEnv(currentOmpEnvironment()),
    redactionValues: [],
    ...(cwd ? { cwd } : {}),
  };
}

function inheritedEnvironment(hostInheritEnv: readonly string[]) {
  try {
    return buildOmpEnvironment(undefined, hostInheritEnv, currentOmpEnvironment());
  } catch (error) {
    // Its own messages are fixed text naming the rule a host `inheritEnv` entry broke, never a value.
    if (error instanceof OmpPublicError || !(error instanceof Error)) throw error;
    throw new OmpAccountsError(error.message);
  }
}

/**
 * Accounts must see the store sessions use, so OMP gets the session inheritance policy: the
 * built-in provider auth names (Auth Broker included) plus the host's `inheritEnv` names.
 */
export async function resolveAccountsCommand(
  hostInheritEnv: readonly string[],
): Promise<OmpCommand> {
  const executable = await requireExecutable();
  const { env, inheritedRedactionValues } = inheritedEnvironment(hostInheritEnv);
  const defined: Record<string, string> = {};
  for (const [name, value] of Object.entries(env)) {
    if (value !== undefined) defined[name] = value;
  }
  const credentials = credentialValues(defined);
  // Longest first, so a value that contains another is replaced whole.
  const redactionValues = [...new Set([...inheritedRedactionValues, ...credentials])].sort(
    (a, b) => b.length - a.length,
  );
  return { executable, env, redactionValues };
}

function redact(text: string, values: readonly string[]): string {
  let redacted = text;
  for (const value of values) redacted = redacted.replaceAll(value, "<redacted>");
  return redacted;
}

async function runOmp(
  command: OmpCommand,
  args: readonly string[],
  timeoutMs = COMMAND_TIMEOUT_MS,
) {
  return runBounded(
    defaultSpawn,
    command.executable,
    args,
    command.env,
    timeoutMs,
    KILL_GRACE_MS,
    MAX_OUTPUT_BYTES,
    command.cwd ?? tmpdir(),
  );
}

async function runJson<T>(command: OmpCommand, args: readonly string[], schema: z.ZodType<T>) {
  const label = `omp ${args.join(" ")}`;
  const run = await runOmp(command, args);
  if (run.outcome !== "exited" || run.exitCode !== 0 || run.truncated) {
    throw new OmpAccountsError(`${label} failed`);
  }
  let output: unknown;
  try {
    output = JSON.parse(run.stdout);
  } catch {
    output = undefined;
  }
  return readOutput(schema, output, label);
}

/** What a caller hears from the process besides answers to its own requests. */
export interface OmpRpcHandlers {
  onUiRequest?(frame: Frame): void;
  /** Text omp prints for a slash command (`command_output`). */
  onOutput?(text: string): void;
  /** omp ended without the caller closing it. */
  onExit?(): void;
}

/** One short-lived `omp --mode rpc` process, spoken to in JSON lines. */
export class OmpRpcProcess {
  private child: ChildProcess;
  private readonly pending = new Map<
    string,
    {
      readonly frame: Record<string, unknown>;
      readonly timer: ReturnType<typeof setTimeout>;
      resolve(data: unknown): void;
      reject(error: Error): void;
    }
  >();
  private nextId = 0;
  private readonly models: readonly string[];
  private attempt = 0;
  private starting = true;
  private closed = false;
  private stderr = new Map<ChildProcess, string>();
  private killer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly command: OmpCommand,
    private readonly handlers: OmpRpcHandlers = {},
  ) {
    this.models = fallbackModels(command.env);
    this.child = this.start();
  }

  private start(): ChildProcess {
    const selector = this.attempt === 0 ? undefined : this.models[this.attempt - 1];
    const args = selector === undefined ? RPC_ARGS : [...RPC_ARGS, "--model", selector];
    const child = spawn(this.command.executable, args, {
      cwd: this.command.cwd ?? tmpdir(),
      env: this.command.env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.stderr.set(child, "");
    child.stdin?.on("error", () => undefined);
    child.stderr?.on("data", (chunk: Buffer | string) => {
      const previous = this.stderr.get(child) ?? "";
      this.stderr.set(child, `${previous}${chunk.toString()}`.slice(-MAX_RPC_STDERR_BYTES));
    });
    if (child.stdout) {
      createInterface({ input: child.stdout }).on("line", (line) => this.receive(line));
    }
    child.on("error", (error) => this.failAll(error));
    child.on("close", (code) => this.onClose(child, code));
    return child;
  }
  private onClose(child: ChildProcess, code: number | null): void {
    if (child !== this.child) return;
    clearTimeout(this.killer);
    const text = this.stderr.get(child) ?? "";
    this.stderr.delete(child);
    if (this.closed) return;
    const startupModelError =
      this.starting && code === 1 && text.trimStart().startsWith("No default model selected.");
    const retry = startupModelError && this.attempt < this.models.length;
    if (retry) {
      this.attempt += 1;
      this.child = this.start();
      return;
    }
    this.closed = true;
    const status = code === null ? "" : ` with code ${code}`;
    const detail = startupModelError ? `: ${MODEL_STARTUP_ERROR}` : "";
    this.failAll(new OmpAccountsError(`omp exited${status}${detail}`));
    this.handlers.onExit?.();
  }

  /** OMP's answer, still unchecked: callers read it through a schema. */
  request(command: Record<string, unknown>, timeoutMs = RPC_REQUEST_TIMEOUT_MS): Promise<unknown> {
    if (this.closed) return Promise.reject(new OmpAccountsError("omp is no longer running"));
    const id = `paseo-omp-${++this.nextId}`;
    const { promise, resolve, reject } = Promise.withResolvers<unknown>();
    const frame = { ...command, id };
    const timer = setTimeout(() => {
      this.pending.delete(id);
      reject(new OmpAccountsError(`omp did not answer ${String(command.type)} in time`));
    }, timeoutMs);
    this.pending.set(id, {
      timer,
      frame,
      resolve: (data) => {
        clearTimeout(timer);
        resolve(data);
      },
      reject: (error) => {
        clearTimeout(timer);
        reject(error);
      },
    });
    this.send(frame);
    return promise;
  }

  send(frame: Record<string, unknown>): void {
    if (this.closed || this.starting) return;
    this.child.stdin?.write(`${JSON.stringify(frame)}\n`);
  }

  close(): void {
    if (this.closed) return;
    this.failAll(new OmpAccountsError("omp is closing"));
    this.closed = true;
    this.child.kill();
    // A login process that ignores TERM keeps OMP's fixed OAuth callback port.
    this.killer = setTimeout(() => this.child.kill("SIGKILL"), KILL_GRACE_MS);
  }

  private receive(line: string): void {
    let raw: unknown;
    try {
      raw = JSON.parse(line);
    } catch {
      return;
    }
    const parsed = FrameSchema.safeParse(raw);
    if (!parsed.success) return;
    const frame = parsed.data;
    if (frame.type === "ready") {
      this.starting = false;
      for (const waiter of this.pending.values()) this.send(waiter.frame);
    }
    const waiter = frame.id ? this.pending.get(frame.id) : undefined;
    if (frame.type === "response" && frame.id && waiter) {
      this.pending.delete(frame.id);
      clearTimeout(waiter.timer);
      if (frame.success) waiter.resolve(frame.data);
      else {
        const message = frame.error ?? "omp refused the request";
        waiter.reject(new OmpAccountsError(redact(message, this.command.redactionValues)));
      }
    } else if (frame.type === "extension_ui_request") {
      this.handlers.onUiRequest?.(frame);
    } else if (frame.type === "command_output" && frame.text !== undefined) {
      this.handlers.onOutput?.(frame.text);
    }
  }

  private failAll(error: Error): void {
    for (const waiter of this.pending.values()) {
      clearTimeout(waiter.timer);
      waiter.reject(error);
    }
    this.pending.clear();
  }
}

interface Listing {
  providers: OmpAccountProvider[];
  accounts: StoredAccount[];
}

/** Every login in OMP's store, read through its rpc account commands. */
async function listStoredLogins(command: OmpCommand): Promise<Listing> {
  const rpc = new OmpRpcProcess(command);
  try {
    const answer = await rpc.request({ type: "get_login_providers" });
    const { providers } = readOutput(LoginProvidersSchema, answer, "omp get_login_providers");
    const lists = await Promise.all(
      providers
        .filter((provider) => provider.authenticated)
        .map(async (provider) => {
          // One provider's failed or odd answer leaves out only that provider's logins.
          const answer = await rpc
            .request({ type: "get_logout_accounts", providerId: provider.id })
            .catch(() => undefined);
          const listed = LogoutAccountsSchema.safeParse(answer);
          return listed.success ? listed.data.accounts : [];
        }),
    );
    // Login aliases (`openai-codex-device`) list the same credentials as their target.
    const accounts = new Map<string, StoredAccount>();
    for (const account of lists.flat()) {
      accounts.set(`${account.provider}/${account.credentialId}`, account);
    }
    return {
      providers: providers
        .filter((provider) => provider.available !== false)
        .map(({ id, name, authenticated }) => ({ id, name, authenticated })),
      accounts: [...accounts.values()],
    };
  } finally {
    rpc.close();
  }
}

function toLimits(report: UsageReport | undefined): OmpAccountLimit[] {
  return (report?.limits ?? []).flatMap((limit) => {
    const usedFraction = limit.amount?.usedFraction ?? null;
    const amount = report?.provider === "neuralwatt" ? usageAmount(limit.amount) : undefined;
    if (usedFraction === null && !amount) return [];
    const details =
      report?.provider === "neuralwatt" ? { amount, notes: usageNotes(limit.notes) } : {};
    return [
      {
        id: limit.id,
        label: limit.label,
        usedFraction,
        resetsAt: limit.window?.resetsAt ?? null,
        ...details,
      },
    ];
  });
}

interface RecordedUsage {
  limits: OmpAccountLimit[];
  at: number;
}

/** The newest recorded reading, for when OMP has no live one (for example the provider refused it). */
function lastRecorded(
  history: readonly HistoryEntry[],
  provider: string,
  accountId: string,
): RecordedUsage | null {
  const rows = history.filter((row) => row.provider === provider && row.accountId === accountId);
  if (rows.length === 0) return null;
  const at = Math.max(...rows.map((row) => row.recordedAt));
  const limits = rows.flatMap((row) => {
    if (row.recordedAt !== at || typeof row.usedFraction !== "number") return [];
    return [
      {
        id: row.limitId,
        label: row.label,
        usedFraction: row.usedFraction,
        resetsAt: row.resetsAt ?? null,
      },
    ];
  });
  return limits.length > 0 ? { limits, at } : null;
}

type ResetCredit = z.infer<typeof ResetCreditSchema>;

/** A reset's provider text, bounded for the client. */
function resetDetail(credit: ResetCredit) {
  return {
    title: credit.title?.slice(0, 100) || null,
    clears: (credit.clears ?? []).slice(0, 8).map((limit) => limit.slice(0, 100)),
    expiresAt: credit.expiresAt?.slice(0, 40) || null,
  };
}

/** Still banked, as OMP's `isSpendableResetCredit` decides it. */
function isUnspent(credit: ResetCredit): boolean {
  return (
    credit.status !== "expired" &&
    credit.status !== "redeemed" &&
    credit.remainingCount !== 0 &&
    !(Date.parse(credit.expiresAt ?? "") <= Date.now())
  );
}

function toResets(reset: ResetAccount | undefined): OmpAccount["resets"] {
  if (!reset) return null;
  if (reset.error) {
    return {
      available: 0,
      usableNow: false,
      blockedReason: "OMP could not read this login's resets",
      soonestExpiry: null,
    };
  }
  if (reset.availableCount <= 0) return null;
  const usableNow = reset.redeemableCount > 0;
  const offered = reset.credits?.find((credit) => credit.id === reset.nextCreditId);
  const banked = (reset.credits ?? [])
    .filter(isUnspent)
    .map((credit) => {
      const left = credit.remainingCount ?? 1;
      return {
        ...resetDetail(credit),
        next: credit === offered,
        ...(Number.isSafeInteger(left) && left > 1 ? { remaining: left } : {}),
      };
    })
    // The next one first, so the cap never drops it.
    .sort((a, b) => Number(b.next) - Number(a.next))
    .slice(0, MAX_LISTED_RESETS);
  return {
    available: reset.availableCount,
    usableNow,
    blockedReason: usableNow
      ? null
      : `OMP can't use a reset on this login right now (${reset.unavailableReason ?? "not redeemable"})`,
    soonestExpiry: reset.soonestExpiry ?? null,
    // The id is sent back to be matched, so it is bounded by the schema, never cut.
    ...(offered ? { offered: { id: offered.id, ...resetDetail(offered) } } : {}),
    ...(banked.length > 0 ? { banked } : {}),
  };
}

/**
 * Whether the unspent, unexpired resets clear different limits (OMP's
 * `groupResetCreditsByClears`). From 19.8.10 OMP then refuses a target that names no reset.
 */
function holdsDifferentKinds(reset: ResetAccount): boolean {
  const kinds = new Set(
    (reset.credits ?? [])
      .filter(isUnspent)
      .map((credit) => [...new Set(credit.clears)].sort().join(",")),
  );
  return kinds.size > 1;
}

/** The ids OMP's account policies select this login by; only known for logins with a reset listing. */
function accountKey(reset: ResetAccount | undefined): AccountKey | null {
  return reset?.accountId
    ? { provider: reset.provider, accountId: reset.accountId, orgId: reset.orgId ?? null }
    : null;
}

function selects(policy: AccountPolicy, key: AccountKey): boolean {
  return (
    policy.provider === key.provider &&
    policy.account.accountId === key.accountId &&
    (policy.account.orgId ?? null) === key.orgId
  );
}

function steeringOf(policies: readonly AccountPolicy[], key: AccountKey): OmpAccountSteering {
  const policy = policies.find((entry) => selects(entry, key));
  return {
    preferred: policy?.priority === PREFERRED_PRIORITY,
    reservePct: policy?.reservePct ?? null,
  };
}

interface SteeringChange {
  preferred?: boolean;
  reservePct?: number | null;
}

/**
 * The policy list with `change` applied to the login `key` names. Other logins' policies are kept
 * as written, except that at most one login per provider carries the plugin's preference. A policy
 * left with nothing but its account is dropped, so OMP's config does not collect empty entries.
 */
export function applySteering(
  policies: readonly AccountPolicy[],
  key: AccountKey,
  change: SteeringChange,
  defaultReservePct: number,
): AccountPolicy[] {
  const next = policies.map((policy) => ({ ...policy, account: { ...policy.account } }));
  let target = next.find((policy) => selects(policy, key));
  if (!target) {
    target = {
      provider: key.provider,
      account: { accountId: key.accountId, ...(key.orgId ? { orgId: key.orgId } : {}) },
    };
    next.push(target);
  }
  if (change.preferred === true) {
    for (const policy of next) {
      if (policy.provider === key.provider && policy.priority === PREFERRED_PRIORITY) {
        delete policy.priority;
        delete policy.reclaimAbovePct;
      }
    }
    target.priority = PREFERRED_PRIORITY;
  } else if (change.preferred === false && target.priority === PREFERRED_PRIORITY) {
    delete target.priority;
    delete target.reclaimAbovePct;
  }
  if (change.reservePct === null) delete target.reservePct;
  else if (typeof change.reservePct === "number") target.reservePct = change.reservePct;
  return next
    .map((policy) =>
      policy.provider === key.provider
        ? withReclaimThresholds([policy], defaultReservePct)[0]
        : policy,
    )
    .filter(
      (policy): policy is AccountPolicy => policy !== undefined && Object.keys(policy).length > 2,
    );
}

/**
 * The plugin's preferred policies with their reclaim threshold recomputed above the reserve that
 * applies; OMP refuses a threshold at or below it. Policies the plugin did not prefer are untouched.
 */
export function withReclaimThresholds(
  policies: readonly AccountPolicy[],
  defaultReservePct: number,
): AccountPolicy[] {
  return policies.map((policy) => {
    if (policy.priority !== PREFERRED_PRIORITY) return policy;
    const next = { ...policy };
    const reserve = policy.reservePct ?? defaultReservePct;
    if (reserve < 100) next.reclaimAbovePct = Math.min(100, reserve + RECLAIM_MARGIN_PCT);
    else delete next.reclaimAbovePct;
    return next;
  });
}

function sameKey(a: AccountKey, b: AccountKey): boolean {
  return a.provider === b.provider && a.accountId === b.accountId && a.orgId === b.orgId;
}

function readPolicies(config: Config | null): AccountPolicy[] {
  const parsed = PoliciesSchema.safeParse(config?.["auth.accountPolicies"]);
  return parsed.success ? (parsed.data.value ?? []) : [];
}

function readSettings(config: Config): OmpAccountsSettings {
  const settings: OmpAccountsSettings = {};
  for (const path of OMP_ACCOUNTS_SETTING_PATHS) {
    const entry = SettingValueSchema.safeParse(config[path]);
    if (entry.success) settings[path] = entry.data.value;
  }
  return settings;
}

/** OMP's `summarizeUsageCredits` rules: credits the login holds, or why none can pay. */
function toCredits(report: UsageReport | undefined): OmpAccountCredits | undefined {
  const credits = report?.credits;
  if (!credits) return undefined;
  const parsed = credits.balance?.trim() ? Number(credits.balance) : Number.NaN;
  const balance = Number.isFinite(parsed) ? parsed : null;
  const unlimited = credits.unlimited === true;
  const holds = unlimited || credits.hasCredits === true || (balance !== null && balance > 0);
  const paying = credits.funding === "credits";
  const blocked = credits.funding === "blocked";
  if (!holds && !paying && !blocked) return undefined;
  let state: OmpAccountCredits["state"] = null;
  if (paying) state = "paying";
  else if (holds && credits.overageLimitReached) state = "overage cap reached";
  else if (holds && credits.spendCapReached) state = "spend cap reached";
  return { balance, unlimited, hasCredits: credits.hasCredits ?? null, state, blocked };
}

/**
 * Pairs each OAuth login with its usage report. Reports carry no credential id, so the match goes
 * through the account id OMP's reset listing gives per credential; a provider with one login and
 * one report needs no id. Without a live report, the newest recorded reading stands in.
 */
export function joinAccounts(
  stored: readonly StoredAccount[],
  reports: readonly UsageReport[],
  resets: readonly ResetAccount[],
  history: readonly HistoryEntry[],
  policies: readonly AccountPolicy[],
): OmpAccount[] {
  const accounts = stored.map((login): OmpAccount => {
    if (login.type !== "oauth") {
      // API keys have no OAuth identity. Only OMP's explicit credential id can attribute usage.
      const report =
        login.provider === "neuralwatt"
          ? reports.find(
              (report) =>
                report.provider === login.provider &&
                report.metadata?.credentialId === login.credentialId,
            )
          : undefined;
      return {
        provider: login.provider,
        credentialId: login.credentialId,
        oauth: false,
        label: login.label,
        tags: [],
        limits: toLimits(report),
        usageAt: report?.fetchedAt ?? null,
        ...(report ? { notes: usageNotes(report.notes) } : {}),
        usageIsRecorded: false,
        resets: null,
        steering: null,
      };
    }
    const reset = resets.find(
      (entry) => entry.provider === login.provider && entry.credentialId === login.credentialId,
    );
    const candidates = reports.filter((report) => report.provider === login.provider);
    const siblings = stored.filter(
      (other) => other.type === "oauth" && other.provider === login.provider,
    );
    const sameIdentity = (report: UsageReport) =>
      report.metadata?.accountId === reset?.accountId &&
      (!reset?.orgId || !report.metadata?.orgId || report.metadata.orgId === reset.orgId);
    const onlyCandidate =
      siblings.length === 1 && candidates.length === 1 ? candidates[0] : undefined;
    const report = reset?.accountId ? candidates.find(sameIdentity) : onlyCandidate;
    const key = accountKey(reset);
    const credits = toCredits(report);
    const live = toLimits(report);
    const recorded =
      live.length === 0 && reset?.accountId
        ? lastRecorded(history, login.provider, reset.accountId)
        : null;
    return {
      provider: login.provider,
      credentialId: login.credentialId,
      oauth: true,
      ...labelWithTags(login.label, report),
      limits: recorded?.limits ?? live,
      usageAt: recorded?.at ?? report?.fetchedAt ?? null,
      usageIsRecorded: recorded !== null,
      resets: toResets(reset),
      ...(credits ? { credits } : {}),
      steering: key ? steeringOf(policies, key) : null,
    };
  });
  return accounts.sort(
    (a, b) => a.provider.localeCompare(b.provider) || a.credentialId - b.credentialId,
  );
}

/**
 * Plan and organization badges from the login's usage report. OMP appends the organization to the
 * label in parentheses (`email (org)`); once a badge shows it, the suffix only repeats it.
 */
function labelWithTags(
  label: string,
  report: UsageReport | undefined,
): Pick<OmpAccount, "label" | "tags"> {
  const metadata = report?.metadata;
  const orgName = metadata?.orgName?.trim() || null;
  const tags = accountTags({
    // A blank planType must not hide a plan the report names, as in the quota popover.
    plan:
      metadata?.planType?.trim() ||
      metadata?.plan?.trim() ||
      metadata?.subscriptionPlan?.trim() ||
      null,
    organization: orgName,
    email: metadata?.email?.trim() || null,
  });
  const suffix = orgName ? ` (${orgName})` : null;
  return {
    label:
      tags.length > 0 && suffix && label.endsWith(suffix) ? label.slice(0, -suffix.length) : label,
    tags,
  };
}

/** Where new sessions would go right now, by OMP's own balancer. */
async function previewBalance(
  command: OmpCommand,
  provider: string,
): Promise<OmpBalancePreview | null> {
  // Any chat model of the provider spreads over the same logins; OMP names the real selector.
  const listed = await runJson(command, ["models", provider, "--json"], ModelsSchema).catch(
    () => null,
  );
  const model = listed?.models.find((entry) => entry.kind === "chat")?.selector;
  if (!model) return null;
  // An answer without `success` (OMP could not balance) just leaves the line out.
  const result = await runJson(
    command,
    ["dry-balance", model, "--count", BALANCE_SAMPLES, "--json"],
    BalanceSchema,
  ).catch(() => null);
  if (!result) return null;
  return {
    provider,
    model: result.model,
    shares: result.success.accounts.map((share) => ({
      label: share.account,
      percent: share.percent,
    })),
  };
}

interface Snapshot {
  providers: OmpAccountProvider[];
  accounts: OmpAccount[];
  balance: OmpBalancePreview[];
  /** When the read producing this snapshot began; a read that began earlier never replaces it. */
  startedAt: number;
  settings: OmpAccountsSettings;
  /** `provider/credentialId` to the ids OMP's account policies select that login by. */
  identities: Map<string, AccountKey>;
  fetchedAt: number;
  error: string | null;
}

async function readSnapshot(
  command: OmpCommand,
  invalidate: boolean,
  startedAt: number,
): Promise<Snapshot> {
  // Asks the providers again instead of answering from OMP's usage cache.
  if (invalidate) await runOmp(command, ["usage", "invalidate"]);
  const errors: string[] = [];
  const [listing, usage, resets, history, config] = await Promise.all([
    listStoredLogins(command),
    runJson(command, ["usage", "--json"], UsageSchema).catch((error: unknown) => {
      errors.push(`Usage: ${publicMessage(error)}`);
      return { reports: [] };
    }),
    runJson(command, ["usage", "reset", "--json"], ResetsSchema).catch((error: unknown) => {
      errors.push(`Resets: ${publicMessage(error)}`);
      return { accounts: [] };
    }),
    // Local records only, so it is cheap; it stands in for a missing live reading.
    runJson(command, ["usage", "--history", "--json", "--days", "1"], HistorySchema).catch(() => ({
      entries: [],
    })),
    runJson(command, ["config", "list", "--json"], ConfigSchema).catch((error: unknown) => {
      errors.push(`Settings: ${publicMessage(error)}`);
      return null;
    }),
  ]);
  const policies = readPolicies(config);
  const accounts = joinAccounts(
    listing.accounts,
    usage.reports ?? [],
    resets.accounts ?? [],
    history.entries ?? [],
    policies,
  );
  const crowded = [...new Set(accounts.map((account) => account.provider))].filter(
    (provider) => accounts.filter((account) => account.provider === provider).length > 1,
  );
  const previews = await Promise.all(crowded.map((provider) => previewBalance(command, provider)));
  return {
    providers: listing.providers,
    accounts,
    balance: previews.filter((preview): preview is OmpBalancePreview => preview !== null),
    settings: config ? readSettings(config) : {},
    identities: new Map(
      (resets.accounts ?? []).flatMap((reset) => {
        const key = accountKey(reset);
        return key ? [[`${reset.provider}/${reset.credentialId}`, key] as const] : [];
      }),
    ),
    startedAt,
    fetchedAt: Date.now(),
    error: errors.length > 0 ? errors.join(" · ") : null,
  };
}

interface LoginState {
  id: string;
  storeKey: string;
  provider: string;
  step: OmpLoginStep;
  url: string | null;
  instructions: string | null;
  codePrompt: string | null;
  message: string | null;
  /** The pending `input` request OMP wants the pasted code for. */
  promptId: string | null;
  process: OmpRpcProcess | null;
  endedAt: number | null;
}

export function isOpen(step: OmpLoginStep): boolean {
  return step === "starting" || step === "waiting" || step === "verifying";
}

function toLogin(login: LoginState): OmpLogin {
  return {
    id: login.id,
    provider: login.provider,
    step: login.step,
    url: login.url,
    instructions: login.instructions,
    codePrompt: login.codePrompt,
    message: login.message,
  };
}

export function storeKey(store: OmpStore | undefined): string {
  return JSON.stringify(store ?? {});
}

/** OMP 19.8.10 added `<id>:<creditId>` reset targets (upstream #19894). */
async function namesResets(command: OmpCommand): Promise<boolean> {
  const run = await runOmp(command, ["--version"]);
  return ompAtLeast(parseCanonicalVersionLine(run.stdout), 19, 8, 10);
}

function lastLine(text: string): string | undefined {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .at(-1);
}

/**
 * Exposes OMP's own multi-account store. OMP balances its agents across these logins and moves off
 * one that hits a limit by itself, so this only lists, adds, removes and resets them.
 */
export class OmpAccounts {
  private readonly snapshots = new Map<string, Snapshot>();
  private readonly loading = new Map<string, Promise<Snapshot>>();
  private readonly logins = new Map<string, LoginState>();
  /** One config write at a time, so each one edits the list the previous one wrote. */
  private readonly writes = new SerialMutationQueue();
  /** Bumped when the host's inherited names change; a read started before that is not kept. */
  private environmentGeneration = 0;

  constructor(private readonly resolveHostInheritEnv: () => Promise<readonly string[]>) {}

  async list(store: OmpStore | undefined, refresh: boolean): Promise<OmpAccountsView> {
    const executable = await resolveOmpExecutable();
    if (!executable) return this.view(store, null, null);
    const key = storeKey(store);
    const cached = this.snapshots.get(key);
    const fresh = cached && Date.now() - cached.fetchedAt < SNAPSHOT_TTL_MS;
    if (fresh && !refresh) return this.view(store, cached, null);
    try {
      return this.view(store, await this.load(store, refresh), null);
    } catch (error) {
      return this.view(
        store,
        cached ?? null,
        `Could not read OMP's accounts: ${publicMessage(error)}`,
      );
    }
  }

  async startLogin(store: OmpStore | undefined, provider: string): Promise<OmpLogin> {
    const command = await this.accountsCommand();
    // OAuth callbacks listen on fixed local ports, so only one sign-in runs at a time.
    for (const other of this.logins.values()) {
      if (isOpen(other.step)) this.settle(other, "canceled", "A newer sign-in replaced this one");
    }
    for (const [id, login] of this.logins) {
      if (login.endedAt !== null && Date.now() - login.endedAt > FINISHED_LOGIN_TTL_MS) {
        this.logins.delete(id);
      }
    }
    const login: LoginState = {
      id: randomUUID(),
      storeKey: storeKey(store),
      provider,
      step: "starting",
      url: null,
      instructions: null,
      codePrompt: null,
      message: null,
      promptId: null,
      process: null,
      endedAt: null,
    };
    this.logins.set(login.id, login);
    void this.runLogin(login, command, store);
    return toLogin(login);
  }

  submitCode(loginId: string, code: string): OmpLogin {
    const login = this.logins.get(loginId);
    if (!login?.process || !isOpen(login.step)) {
      throw new OmpAccountsError("This sign-in is no longer running. Start it again");
    }
    if (!login.promptId)
      throw new OmpAccountsError("OMP isn't waiting for a code for this sign-in");
    login.process.send({ type: "extension_ui_response", id: login.promptId, value: code });
    login.promptId = null;
    login.codePrompt = null;
    login.step = "verifying";
    return toLogin(login);
  }

  cancelLogin(loginId: string): OmpLogin | null {
    const login = this.logins.get(loginId);
    if (!login) return null;
    if (isOpen(login.step)) this.settle(login, "canceled", "Sign-in was canceled");
    return toLogin(login);
  }

  async remove(store: OmpStore | undefined, provider: string, credentialId: number): Promise<void> {
    const command = await this.accountsCommand();
    const key = this.snapshots.get(storeKey(store))?.identities.get(`${provider}/${credentialId}`);
    const rpc = new OmpRpcProcess(command);
    try {
      await rpc.request({ type: "logout", providerId: provider, credentialId });
    } finally {
      rpc.close();
    }
    // A policy left behind would silently apply to a later login with the same account id. The
    // logout has already happened, so a failed cleanup is not a failed removal.
    if (key) {
      await this.writes
        .run(async () => {
          const config = await runJson(command, ["config", "list", "--json"], ConfigSchema);
          const kept = readPolicies(config).filter((policy) => !selects(policy, key));
          await this.writeSetting(
            command,
            "auth.accountPolicies",
            kept.length > 0 ? JSON.stringify(kept) : null,
          );
        })
        .catch(() => undefined);
    }
    await this.refreshAfterChange(store);
  }

  async redeem(
    store: OmpStore | undefined,
    provider: string,
    credentialId: number,
    creditId?: string,
  ): Promise<{ ok: boolean; message: string }> {
    const command = await this.accountsCommand();
    const account = this.snapshots
      .get(storeKey(store))
      ?.accounts.find(
        (entry) => entry.provider === provider && entry.credentialId === credentialId,
      );
    if (account?.resets && !account.resets.usableNow) {
      return { ok: false, message: account.resets.blockedReason ?? "OMP can't use a reset now" };
    }
    // A spent reset is gone, so read what OMP offers now instead of trusting the snapshot.
    const listed = await runJson(command, ["usage", "reset", "--json"], ResetsSchema).catch(
      () => null,
    );
    const reset = listed?.accounts?.find(
      (entry) => entry.provider === provider && entry.credentialId === credentialId,
    );
    const offered = reset?.credits?.find((credit) => credit.id === reset.nextCreditId);
    if (creditId !== undefined && creditId !== offered?.id) {
      await this.refreshAfterChange(store);
      return {
        ok: false,
        message: reset
          ? "The reset on offer changed, so nothing was spent. Check the new one and try again"
          : "OMP could not confirm which reset is on offer, so nothing was spent. Try again",
      };
    }
    let target = `${provider}/${credentialId}`;
    // Older OMP reads `<id>:<creditId>` as an unknown account.
    if (reset && offered && holdsDifferentKinds(reset) && (await namesResets(command))) {
      if (creditId === undefined) {
        await this.refreshAfterChange(store);
        return {
          ok: false,
          message:
            "This login holds different kinds of reset, so nothing was spent. Refresh Paseo to see which one you would spend, then try again",
        };
      }
      target += `:${offered.id}`;
    }
    const run = await runOmp(command, ["usage", "reset", target], REDEEM_TIMEOUT_MS);
    const used = run.outcome === "exited" && run.exitCode === 0;
    await this.refreshAfterChange(store);
    if (run.outcome === "timeout") {
      return {
        ok: false,
        message: "OMP did not finish in time; check its banked resets before trying again",
      };
    }
    if (!used) return { ok: false, message: "OMP could not use the reset" };
    const message = lastLine(run.stdout) ?? "Reset used";
    return { ok: true, message: redact(message, command.redactionValues) };
  }

  /** Edits the login's entry in OMP's own `auth.accountPolicies`, so terminal `omp` follows it too. */
  async setSteering(
    store: OmpStore | undefined,
    provider: string,
    credentialId: number,
    change: SteeringChange,
  ): Promise<void> {
    const command = await this.accountsCommand();
    await this.writes.run(async () => {
      const snapshot = this.snapshots.get(storeKey(store)) ?? (await this.load(store, false));
      const key = snapshot.identities.get(`${provider}/${credentialId}`);
      if (!key) {
        throw new OmpAccountsError(
          "OMP doesn't say which account this login belongs to, so its policies can't select it",
        );
      }
      // OMP refuses a policy that matches two stored logins, which would take the provider down.
      const twins = [...snapshot.identities.entries()].filter(
        ([ref, other]) => ref !== `${provider}/${credentialId}` && sameKey(other, key),
      );
      if (twins.length > 0) {
        throw new OmpAccountsError(
          "Two logins share this account id, so a policy for it would be ambiguous",
        );
      }
      const config = await runJson(command, ["config", "list", "--json"], ConfigSchema);
      const reserve = SettingValueSchema.safeParse(config["retry.usageReservePct"]);
      const defaultReserve =
        reserve.success && typeof reserve.data.value === "number"
          ? reserve.data.value
          : DEFAULT_RESERVE_PCT;
      const next = applySteering(readPolicies(config), key, change, defaultReserve);
      await this.writeSetting(
        command,
        "auth.accountPolicies",
        next.length > 0 ? JSON.stringify(next) : null,
      );
    });
    await this.refreshAfterChange(store);
  }

  async setSetting(
    store: OmpStore | undefined,
    path: OmpAccountsSettingPath,
    value: string | number | boolean | null,
  ): Promise<void> {
    const command = await this.accountsCommand();
    await this.writes.run(async () => {
      // A new default reserve can sit at or above a preferred login's reclaim threshold, which OMP
      // refuses to load, so the thresholds move with it in the same write.
      if (path === "retry.usageReservePct") {
        const config = await runJson(command, ["config", "list", "--json"], ConfigSchema);
        const current = SettingValueSchema.safeParse(config["retry.usageReservePct"]);
        const currentDefault =
          current.success && typeof current.data.value === "number"
            ? current.data.value
            : DEFAULT_RESERVE_PCT;
        const nextDefault = typeof value === "number" ? value : DEFAULT_RESERVE_PCT;
        const policies = withReclaimThresholds(readPolicies(config), nextDefault);
        const policiesJson = policies.length > 0 ? JSON.stringify(policies) : null;
        // OMP must never see a reclaim threshold at or below the default in force between the two
        // writes: raise thresholds before a higher default, lower them after a lower default.
        if (nextDefault >= currentDefault) {
          await this.writeSetting(command, "auth.accountPolicies", policiesJson);
          await this.writeSetting(command, path, value === null ? null : JSON.stringify(value));
        } else {
          await this.writeSetting(command, path, value === null ? null : JSON.stringify(value));
          await this.writeSetting(command, "auth.accountPolicies", policiesJson);
        }
        return;
      }
      await this.writeSetting(command, path, value === null ? null : JSON.stringify(value));
    });
    await this.refreshAfterChange(store);
  }

  /** `omp config set <path> --json -- <json>`, or `config reset` for null; OMP validates the value. */
  private async writeSetting(
    command: OmpCommand,
    path: string,
    json: string | null,
  ): Promise<void> {
    const args =
      json === null ? ["config", "reset", path] : ["config", "set", path, "--json", "--", json];
    const run = await runOmp(command, args);
    if (run.outcome !== "exited" || run.exitCode !== 0) {
      throw new OmpAccountsError(`OMP rejected the change to ${path}`);
    }
  }

  stop(): void {
    for (const login of this.logins.values()) {
      if (isOpen(login.step)) this.settle(login, "canceled", null);
    }
  }

  /** The host's `inheritEnv` names changed, so listings read under the old ones no longer apply. */
  forgetSnapshots(): void {
    this.environmentGeneration += 1;
    this.snapshots.clear();
    this.loading.clear();
  }

  private view(
    store: OmpStore | undefined,
    snapshot: Snapshot | null,
    error: string | null,
  ): OmpAccountsView {
    const key = storeKey(store);
    return {
      installed: snapshot !== null || error !== null,
      providers: snapshot?.providers ?? [],
      accounts: snapshot?.accounts ?? [],
      logins: [...this.logins.values()].filter((login) => login.storeKey === key).map(toLogin),
      balance: snapshot?.balance ?? [],
      settings: snapshot?.settings ?? {},
      fetchedAt: snapshot?.fetchedAt ?? null,
      error: error ?? snapshot?.error ?? null,
    };
  }

  private async accountsCommand(): Promise<OmpCommand> {
    return resolveAccountsCommand(await this.resolveHostInheritEnv());
  }

  /** One read at a time per store; an explicit refresh starts a new one even while a poll runs. */
  private load(store: OmpStore | undefined, invalidate: boolean): Promise<Snapshot> {
    const key = storeKey(store);
    const running = this.loading.get(key);
    if (running && !invalidate) return running;
    const startedAt = Date.now();
    const generation = this.environmentGeneration;
    const next = this.accountsCommand()
      .then((command) => readSnapshot(command, invalidate, startedAt))
      .then((snapshot) => {
        if (generation !== this.environmentGeneration) return snapshot;
        // A read that began before a later write must not overwrite what that write produced.
        const current = this.snapshots.get(key);
        if (!current || current.startedAt <= startedAt) this.snapshots.set(key, snapshot);
        return this.snapshots.get(key) ?? snapshot;
      })
      .finally(() => {
        if (this.loading.get(key) === next) this.loading.delete(key);
      });
    this.loading.set(key, next);
    return next;
  }

  /**
   * After a change OMP has already applied: start a fresh read (never one that began before the
   * change), and if it fails drop the cached snapshot so the next read goes to OMP.
   */
  private async refreshAfterChange(store: OmpStore | undefined): Promise<void> {
    const key = storeKey(store);
    try {
      await this.load(store, true);
    } catch {
      this.snapshots.delete(key);
    }
  }

  private async runLogin(
    login: LoginState,
    command: OmpCommand,
    store: OmpStore | undefined,
  ): Promise<void> {
    try {
      const rpc = new OmpRpcProcess(command, {
        onUiRequest: (frame) => this.onLoginUiRequest(login, frame, command.redactionValues),
      });
      if (!isOpen(login.step)) {
        rpc.close();
        return;
      }
      login.process = rpc;
      await rpc.request({ type: "login", providerId: login.provider }, LOGIN_TIMEOUT_MS);
      if (!isOpen(login.step)) return;
      login.step = "verifying";
      login.codePrompt = null;
      // refreshAfterChange never throws, so a failed refresh cannot mark a stored login failed;
      // settling after it means the listing already shows the new login when "done" appears.
      await this.refreshAfterChange(store);
      this.settle(login, "done", null);
    } catch (error) {
      if (isOpen(login.step)) this.settle(login, "failed", publicMessage(error));
    }
  }

  private onLoginUiRequest(login: LoginState, frame: Frame, secrets: readonly string[]): void {
    if (!isOpen(login.step)) return;
    if (frame.method === "open_url") {
      // The link is what the user must open, so it stays whole.
      login.url = frame.url ?? null;
      login.instructions = frame.instructions ? redact(frame.instructions, secrets) : null;
      login.step = "waiting";
    } else if (frame.method === "input" && frame.id) {
      // Asked again after a paste: OMP did not accept what was pasted.
      if (login.step === "verifying") {
        login.message = "OMP didn't accept that. Paste the code or the full redirect URL again";
      }
      login.promptId = frame.id;
      login.codePrompt = redact(frame.title ?? "Paste the authorization code", secrets);
      login.step = "waiting";
    } else if (frame.method === "notify" && frame.message) {
      login.message = redact(frame.message, secrets);
    }
  }

  private settle(login: LoginState, step: OmpLoginStep, message: string | null): void {
    if (!isOpen(login.step)) return;
    login.step = step;
    login.message = message;
    login.codePrompt = null;
    login.promptId = null;
    login.endedAt = Date.now();
    login.process?.close();
    login.process = null;
  }
}
