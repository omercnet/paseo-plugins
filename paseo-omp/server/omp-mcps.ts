import { randomUUID } from "node:crypto";
import { promises as fsPromises, realpathSync, statSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import type { OmpLoginStep } from "../shared/omp-accounts";
import {
  type OmpMcpAction,
  type OmpMcpAddResult,
  type OmpMcpAuth,
  type OmpMcpCheck,
  type OmpMcpHeaders,
  type OmpMcpServer,
  OmpMcpServerSchema,
  type OmpMcpsView,
} from "../shared/omp-mcps";
import type { OmpStore } from "../shared/omp-store";
import { SerialMutationQueue } from "./mutation-queue";
import {
  isOpen,
  OmpAccountsError,
  type OmpCommand,
  OmpRpcProcess,
  publicMessage,
  requireExecutable,
  resolveCommand,
} from "./omp-accounts";
import { currentOmpEnvironment, ompAgentDir, withOmpStore } from "./paths";
import { buildStatefulCommandEnv } from "./provider-diagnostics";

/**
 * The directory omp reads for a store, resolved from the environment omp is started with: that
 * environment does not carry every variable the plugin itself reads for its own file access. Two
 * selectors can name the same directory (the default store and an explicit agent directory equal
 * to it, or a symlink to it) and then share one config, so a guard keyed by the selector could be
 * bypassed through the other.
 */
function storeIdentity(store: OmpStore | undefined): string {
  let directory: string;
  try {
    directory = withOmpStore(store, () =>
      ompAgentDir(buildStatefulCommandEnv(currentOmpEnvironment())),
    );
  } catch {
    throw new OmpAccountsError("The selected OMP store is not valid");
  }
  let real = directory;
  try {
    real = realpathSync(directory);
  } catch {
    // A directory omp has not created yet has no real path; its own path is the identity.
  }
  return process.platform === "win32" ? real.toLowerCase() : real;
}

const SLASH_TIMEOUT_MS = 60_000;
/** omp answers a prompt before some commands print; it prints nothing for others. */
const OUTPUT_GRACE_MS = 2_000;
/** omp gives up on a browser authorization after five minutes. */
const AUTH_TIMEOUT_MS = 6 * 60_000;
const FINISHED_AUTH_TTL_MS = 10 * 60_000;
/** Listing starts an omp process, so a quick re-read (a poll, a reopened tab) reuses the last one. */
const LIST_TTL_MS = 30_000;
/** Workspace-scoped listings kept, so a panel visiting many workspaces stays bounded. */
const LISTING_CAP = 24;
const CALLBACK_TIMEOUT_MS = 10_000;
const LOOPBACK_HOSTS: readonly string[] = ["localhost", "127.0.0.1", "[::1]"];

/** `/mcp list` prints one `name | transport | state | target [source]` line per server. */
const LIST_LINE = /^([^|]+?) \| ([^|]+?) \| ([^|]+?) \| (.*) \[([^\]]*)\]$/u;
const EMPTY_LIST = /^No MCP servers/iu;

export function parseMcpList(text: string): OmpMcpServer[] {
  return text.split("\n").flatMap((line) => {
    const match = LIST_LINE.exec(line.trim());
    if (!match) return [];
    const [, name, transport, state, target, source] = match;
    const parsed = OmpMcpServerSchema.safeParse({ name, transport, state, target, source });
    return parsed.success ? [parsed.data] : [];
  });
}

/** omp reports a failed command only in its text; quoted server names are not read as words. */
export function reportsFailure(text: string): boolean {
  return /\b(?:fail(?:ed|ure)|not found|unknown option|invalid)\b|\busage:/iu.test(
    text.replace(/"[^"]*"/gu, ""),
  );
}

/**
 * Reads the status line of `/mcp test`. Only the first line says how the connection went: the lines
 * after it list tool names, which can be any word, including "failed". A 401 means something is
 * there and wants a sign-in; any other failure means nothing there is a working MCP server.
 */
export function readConnectionCheck(text: string): OmpMcpCheck {
  const status = text.trim().split("\n")[0] ?? "";
  if (/\bHTTP 401\b/u.test(status)) return "needs-authorization";
  return status === "" || reportsFailure(status) ? "failed" : "connected";
}

/** What one line of `/mcp reauth` output means for the authorization it belongs to. */
export type AuthOutput =
  | { kind: "url"; url: string; instructions: string | null }
  | { kind: "progress" }
  | { kind: "done"; message: string }
  | { kind: "failed"; message: string };

const AUTH_URL = /https?:\/\/\S+/u;

/** omp's own terminal message for a reauth that was canceled; a server may be named "cancel-tools". */
const OMP_AUTH_ENDED = /^Reauthorization cancelled for /u;
/** Terminal answers omp prints for a reauth it will not start; they end the command like a failure. */
const OMP_AUTH_REFUSAL = /is disabled\. Run \/mcp enable|reauthorization is not required/iu;

/**
 * omp's rpc mode sends no `open_url` request for a reauthorization: the page address, the result
 * and every progress line arrive as printed text.
 */
export function readAuthOutput(text: string): AuthOutput {
  const printed = text.trim();
  const url = printed.includes("OAuth Authorization Required") ? AUTH_URL.exec(printed)?.[0] : null;
  if (url) {
    const instructions = printed.slice(printed.indexOf(url) + url.length).trim();
    return { kind: "url", url, instructions: instructions || null };
  }
  if (printed.startsWith("\u2713")) return { kind: "done", message: printed };
  if (reportsFailure(printed) || OMP_AUTH_ENDED.test(printed) || OMP_AUTH_REFUSAL.test(printed)) {
    return { kind: "failed", message: printed };
  }
  return { kind: "progress" };
}

/**
 * The address omp's local callback server should be asked for, from what the person pasted: the
 * full redirect URL, or just the authorization code. Only omp's own loopback redirect is ever
 * called, whatever was pasted.
 */
export function callbackUrl(authorizationUrl: string, pasted: string): URL | null {
  const params = new URL(authorizationUrl).searchParams;
  const redirect = params.get("redirect_uri");
  if (!redirect) return null;
  const target = new URL(redirect);
  if (!LOOPBACK_HOSTS.includes(target.hostname)) return null;
  const input = pasted.trim();
  if (URL.canParse(input)) {
    const given = new URL(input);
    return given.origin === target.origin && given.pathname === target.pathname ? given : null;
  }
  target.searchParams.set("code", input);
  const state = params.get("state");
  if (state) target.searchParams.set("state", state);
  return target;
}

/** One slash command in a short-lived bare omp rpc session; returns what it printed. */
async function runSlash(command: OmpCommand, line: string): Promise<string> {
  const printed: string[] = [];
  const first = Promise.withResolvers<void>();
  const rpc = new OmpRpcProcess(command, {
    onOutput: (text) => {
      printed.push(text);
      first.resolve();
    },
  });
  try {
    await rpc.request({ type: "prompt", message: line }, SLASH_TIMEOUT_MS);
    const grace = setTimeout(first.resolve, OUTPUT_GRACE_MS);
    await first.promise;
    clearTimeout(grace);
    return printed.join("\n");
  } finally {
    rpc.close();
  }
}

function actionResult(printed: string, action: string): { ok: boolean; message: string } {
  const message = printed.trim();
  if (message === "") return { ok: false, message: `omp gave no answer to /mcp ${action}` };
  // Only the status line counts; `/mcp test` lists tool names on the lines after it.
  return { ok: !reportsFailure(message.split("\n")[0] ?? ""), message };
}

interface AuthState {
  id: string;
  /** The agent directory omp reads, not the selector that named it. */
  directory: string;
  /** The workspace root a project-scoped sign-in runs in; undefined for a user-store server. */
  cwd?: string;
  name: string;
  step: OmpLoginStep;
  url: string | null;
  instructions: string | null;
  codePrompt: string | null;
  message: string | null;
  process: OmpRpcProcess | null;
  timer: ReturnType<typeof setTimeout> | undefined;
  endedAt: number | null;
}

function toAuth(auth: AuthState): OmpMcpAuth {
  return {
    id: auth.id,
    name: auth.name,
    cwd: auth.cwd,
    step: auth.step,
    url: auth.url,
    instructions: auth.instructions,
    codePrompt: auth.codePrompt,
    message: auth.message,
  };
}

/** An omp MCP config file, as far as the header write reads it. */
type McpConfigFile = { mcpServers?: Record<string, Record<string, unknown>> };

/** What writing headers into a server's entry did, in fixed text safe to show. */
export interface McpHeadersOutcome {
  saved: boolean;
  message: string;
}

function ownHeaders(entry: unknown): Record<string, string> | null {
  if (!entry || typeof entry !== "object" || !("headers" in entry)) return null;
  const { headers } = entry;
  if (!headers || typeof headers !== "object") return null;
  const pairs = Object.entries(headers).filter(
    (pair): pair is [string, string] => typeof pair[1] === "string",
  );
  return Object.fromEntries(pairs);
}

/**
 * Reads the MCP config file back and checks server `name`'s entry carries exactly `headers`,
 * the check that catches an omp write which won the race against this plugin's rename (omp
 * guards the file with `flock` on `mcp.json.lock`, pi-utils file-lock, which Node cannot take).
 * Returns the failure outcome, or null when the entry verifies.
 */
export async function readBackMcpServerHeaders(
  file: string,
  name: string,
  headers: OmpMcpHeaders,
): Promise<McpHeadersOutcome | null> {
  try {
    const reread = JSON.parse(await fsPromises.readFile(file, "utf-8")) as McpConfigFile;
    const saved = ownHeaders(reread.mcpServers?.[name]);
    for (const header of Object.keys(headers)) {
      if (!saved || saved[header] !== headers[header]) {
        return {
          saved: false,
          message: "Its headers were not saved: the MCP file changed while writing. Try again.",
        };
      }
    }
  } catch {
    return {
      saved: false,
      message: "Its headers were not saved: the MCP file changed while writing. Try again.",
    };
  }
  return null;
}

/**
 * Writes `headers` into server `name`'s entry of the MCP config file at `file`, keeping every
 * other field and server. omp guards that file with `flock` on `mcp.json.lock` (pi-utils
 * file-lock), which Node cannot take, so an omp write in flight can still win; the read after the
 * rename catches that. The messages are fixed text: never a path, a raw error, or a header value.
 */
export async function writeMcpServerHeaders(
  file: string,
  name: string,
  headers: OmpMcpHeaders,
): Promise<McpHeadersOutcome> {
  let config: McpConfigFile;
  try {
    config = JSON.parse(await fsPromises.readFile(file, "utf-8")) as McpConfigFile;
  } catch {
    return {
      saved: false,
      message: "Its headers could not be saved: the MCP file could not be read.",
    };
  }
  if (!config || typeof config !== "object") {
    return {
      saved: false,
      message: "Its headers could not be saved: the MCP file could not be read.",
    };
  }
  const servers = config.mcpServers;
  const entry =
    servers && typeof servers === "object" && Object.hasOwn(servers, name)
      ? servers[name]
      : undefined;
  if (!entry || typeof entry !== "object") {
    return {
      saved: false,
      message: "Its headers could not be saved: the server is not in the MCP file.",
    };
  }
  entry.headers = { ...(ownHeaders(entry) ?? {}), ...headers };
  const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await fsPromises.writeFile(tmp, `${JSON.stringify(config, null, 2)}\n`, {
      encoding: "utf-8",
      mode: 0o600,
    });
    await fsPromises.rename(tmp, file);
  } catch {
    await fsPromises.rm(tmp, { force: true }).catch(() => {});
    return {
      saved: false,
      message: "Its headers could not be saved: the MCP file could not be written.",
    };
  }
  const verified = await readBackMcpServerHeaders(file, name, headers);
  if (verified) return verified;
  return { saved: true, message: `Its ${Object.keys(headers).join(", ")} header is set.` };
}

/**
 * Lists, adds, toggles, tests and removes OMP's MCP servers and runs their OAuth sign-in, all
 * through OMP's own `/mcp` commands so the files it writes stay the ones it reads.
 */
export class OmpMcps {
  private readonly auths = new Map<string, AuthState>();
  private readonly listings = new Map<string, { servers: OmpMcpServer[]; at: number }>();
  /** Bumped by every change, so a listing that began before one cannot be stored after it. */
  private generation = 0;
  /** One config write at a time, so each one edits the file the previous one wrote. */
  private readonly writes = new SerialMutationQueue();

  /** The workspace root as an existing directory, so cache keys and omp runs cannot drift apart. */
  private canonicalWorkspace(cwd: string | undefined): string | undefined {
    if (cwd === undefined) return undefined;
    // Absolute before realpath: a relative path would resolve against the daemon's own
    // directory, and omp would read and write some unrelated project's config.
    if (!isAbsolute(cwd) || cwd.includes("\0")) {
      throw new OmpAccountsError("The workspace path must be an absolute directory");
    }
    try {
      const real = realpathSync(cwd);
      if (!statSync(real).isDirectory()) throw new Error("not a directory");
      return real;
    } catch {
      throw new OmpAccountsError("The workspace path must be an existing directory");
    }
  }

  async list(store: OmpStore | undefined, refresh: boolean, cwd?: string): Promise<OmpMcpsView> {
    let identity: string;
    try {
      identity = storeIdentity(store);
    } catch (error) {
      return { installed: true, servers: [], auths: [], error: publicMessage(error) };
    }
    let workspace: string | undefined;
    try {
      workspace = this.canonicalWorkspace(cwd);
    } catch (error) {
      // A missing omp binary reports "not installed"; anything else (a workspace path omp cannot
      // use) reports as a listing error on an installed omp.
      const installed = await requireExecutable().then(
        () => true,
        () => false,
      );
      return { installed, servers: [], auths: [], error: publicMessage(error) };
    }
    // A sign-in for the store's own file is visible from every view, because that file is
    // shared; one for a workspace's own file is visible only from that workspace's view.
    const key = `${identity}|${workspace ?? ""}`;
    const auths = [...this.auths.values()]
      .filter(
        (auth) => auth.directory === identity && (auth.cwd === undefined || auth.cwd === workspace),
      )
      .map(toAuth);
    let command: OmpCommand;
    try {
      command = await resolveCommand(workspace);
    } catch (error) {
      const installed = await requireExecutable().then(
        () => true,
        () => false,
      );
      return { installed, servers: [], auths, error: publicMessage(error) };
    }
    const cached = this.listings.get(key);
    if (cached && !refresh && Date.now() - cached.at < LIST_TTL_MS) {
      // Touched, so a hot workspace is not evicted by one-off visits (the map evicts in order).
      this.listings.delete(key);
      this.listings.set(key, cached);
      return { installed: true, servers: cached.servers, auths, error: null };
    }
    try {
      const began = this.generation;
      const printed = await runSlash(command, "/mcp list");
      const servers = parseMcpList(printed);
      if (servers.length === 0 && printed.trim() !== "" && !EMPTY_LIST.test(printed.trim())) {
        throw new OmpAccountsError("omp's MCP list is not in a format this plugin can read");
      }
      if (began === this.generation) {
        // Moved to the end like a hit, so a refreshed scope stays hot under the cap.
        this.listings.delete(key);
        this.listings.set(key, { servers, at: Date.now() });
        while (this.listings.size > LISTING_CAP) {
          const oldest = this.listings.keys().next().value;
          if (oldest === undefined) break;
          this.listings.delete(oldest);
        }
      }
      return { installed: true, servers, auths, error: null };
    } catch (error) {
      return { installed: true, servers: [], auths, error: publicMessage(error) };
    }
  }

  /**
   * omp's reauthorization copies the server's config when it starts and may write it back when the
   * browser step ends, which would undo a change made in between. So a server with a sign-in open
   * is left alone until that sign-in ends; another client's change is refused here, not hidden.
   */
  async run(
    store: OmpStore | undefined,
    name: string,
    action: OmpMcpAction,
    cwd?: string,
  ): Promise<{ ok: boolean; message: string }> {
    const command = await resolveCommand(this.canonicalWorkspace(cwd));
    // Remove follows the scope the listing showed: a cwd manages the project's file, no cwd the
    // user's own file.
    const scope = command.cwd ? "project" : "user";
    const line =
      action === "remove" ? `/mcp remove ${name} --scope ${scope}` : `/mcp ${action} ${name}`;
    const printed = await this.writes.run(async () => {
      // Checked here, in the queue, not before it: a sign-in registered while this change waited
      // for its turn must still stop it. The sign-in's own config file is what the cwd names, so
      // the check matches on it too.
      if (action !== "test" && this.hasOpenAuth(store, name, command.cwd)) {
        throw new OmpAccountsError(`Finish or cancel the sign-in for ${name} before changing it`);
      }
      return runSlash(command, line);
    });
    this.invalidate();
    return actionResult(printed, action);
  }

  /** `target` was validated by the contract: one URL token, or a command line after `--`. */
  async add(
    name: string,
    target: string,
    cwd?: string,
    headers?: OmpMcpHeaders,
    store?: OmpStore,
  ): Promise<OmpMcpAddResult> {
    const command = await resolveCommand(this.canonicalWorkspace(cwd));
    const remote = /^https?:\/\//iu.test(target);
    // A cwd selects the project's own file; without one the add lands in the store's user file.
    const scope = command.cwd ? "project" : "user";
    const line = remote
      ? `/mcp add ${name} --scope ${scope} --url ${target}`
      : `/mcp add ${name} --scope ${scope} -- ${target}`;
    // The header write belongs in the same queue as the add: a queued change that ran in between
    // must not be clobbered by this read-modify-write.
    const { result: added, keyed } = await this.writes.run(async () => {
      // The same guard as every change: omp's reauthorization copies the config this add is about
      // to change and may write it back when the browser step ends.
      if (this.hasOpenAuth(store, name, command.cwd)) {
        throw new OmpAccountsError(`Finish or cancel the sign-in for ${name} before changing it`);
      }
      const printed = await runSlash(command, line);
      const result = actionResult(printed, "add");
      if (!result.ok || !headers || Object.keys(headers).length === 0) {
        return { result, keyed: null };
      }
      const keyed = await this.addHeaders(store, command.cwd, name, headers);
      if (keyed.saved) return { result, keyed };
      // The server exists without its key: undo the add in the same queue turn, so adding it
      // again is never met with a duplicate-name error and the file keeps no half-made entry.
      // An undo that itself throws (omp dying mid-command) reads as any other refused undo.
      let removed = false;
      try {
        const undone = await runSlash(command, `/mcp remove ${name} --scope ${scope}`);
        removed = actionResult(undone, "remove").ok;
      } catch {
        removed = false;
      }
      return {
        result,
        keyed: {
          ...keyed,
          message: removed
            ? `${keyed.message} The half-made server was removed, so adding it again starts clean.`
            : `${keyed.message} It could not be removed automatically; remove it from the list, then add it again.`,
        },
      };
    });
    this.invalidate();
    if (!added.ok) return { ...added, check: null };
    // A header write that did not land fails the whole add in the form, so the person is never
    // told the server is saved when its key is missing; the add itself was undone above.
    if (keyed && !keyed.saved) {
      return { ok: false, message: `${added.message} ${keyed.message}`, check: null };
    }
    if (keyed) added.message = `${added.message} ${keyed.message}`;
    return this.check(command, name, added.message);
  }

  /**
   * Writes the headers into the entry `/mcp add` just wrote, in the file that owns the server:
   * the project's when it was added under a workspace, else the store's user file.
   */
  private async addHeaders(
    store: OmpStore | undefined,
    cwd: string | undefined,
    name: string,
    headers: OmpMcpHeaders,
  ): Promise<McpHeadersOutcome> {
    const file = cwd
      ? join(cwd, ".omp", "mcp.json")
      : withOmpStore(store, () =>
          join(ompAgentDir(buildStatefulCommandEnv(currentOmpEnvironment())), "mcp.json"),
        );
    return writeMcpServerHeaders(file, name, headers);
  }

  /** `/mcp add` never connects, so a mistyped address is only found by testing it. */
  private async check(command: OmpCommand, name: string, added: string): Promise<OmpMcpAddResult> {
    let tested: string;
    try {
      tested = (await runSlash(command, `/mcp test ${name}`)).trim();
    } catch (error) {
      const message = `${added} The connection check could not run: ${publicMessage(error)}`;
      return { ok: true, message, check: null };
    }
    const check = readConnectionCheck(tested);
    if (check === "connected") return { ok: true, message: `${added} ${tested}`, check };
    if (check === "needs-authorization") {
      return { ok: true, message: `${added} It needs a sign-in: use Authorize.`, check };
    }
    const reason = tested === "" ? "omp gave no answer" : tested;
    const advice =
      "Its connection check failed, so this may not be a working MCP server. Check the address.";
    return { ok: true, message: `${added} ${advice} omp said: ${reason}`, check };
  }

  async startAuth(store: OmpStore | undefined, name: string, cwd?: string): Promise<OmpMcpAuth> {
    const workspace = this.canonicalWorkspace(cwd);
    const command = await resolveCommand(workspace);
    // Registered in the write queue: a change already running finishes before omp copies the
    // server's config, and every later change finds this sign-in open and is refused.
    const auth = await this.writes.run(async () => this.register(store, name, workspace));
    void this.runAuth(auth, command);
    return toAuth(auth);
  }

  private register(store: OmpStore | undefined, name: string, cwd?: string): AuthState {
    // Resolved first: a store that cannot be resolved must not cancel anyone's open sign-in.
    const directory = storeIdentity(store);
    // OAuth callbacks listen on fixed local ports, so only one authorization runs at a time.
    for (const other of this.auths.values()) {
      if (isOpen(other.step)) {
        this.settle(other, "canceled", "A newer authorization replaced this one");
      }
    }
    for (const [id, auth] of this.auths) {
      if (auth.endedAt !== null && Date.now() - auth.endedAt > FINISHED_AUTH_TTL_MS) {
        this.auths.delete(id);
      }
    }
    const auth: AuthState = {
      id: randomUUID(),
      directory,
      cwd,
      name,
      step: "starting",
      url: null,
      instructions: null,
      codePrompt: null,
      message: null,
      process: null,
      timer: undefined,
      endedAt: null,
    };
    this.auths.set(auth.id, auth);
    return auth;
  }

  /**
   * Finishes an authorization whose browser could not reach this host: omp's callback server is
   * local, so the pasted redirect URL or code is handed to it from here.
   */
  async submitCode(authId: string, code: string): Promise<OmpMcpAuth> {
    const auth = this.auths.get(authId);
    if (!auth?.process || !isOpen(auth.step)) {
      throw new OmpAccountsError("This authorization is no longer running. Start it again");
    }
    const target = auth.url ? callbackUrl(auth.url, code) : null;
    if (!target) {
      throw new OmpAccountsError(
        "That is not the address omp is waiting for. Paste the full address from the browser's address bar, or the code",
      );
    }
    auth.step = "verifying";
    auth.message = null;
    let accepted: boolean;
    try {
      // A redirect would leave omp's loopback address, which the pasted text may not name.
      const response = await fetch(target, {
        redirect: "error",
        signal: AbortSignal.timeout(CALLBACK_TIMEOUT_MS),
      });
      accepted = response.ok;
    } catch {
      if (auth.step === "verifying") auth.step = "waiting";
      throw new OmpAccountsError("omp is no longer listening for the sign-in. Start it again");
    }
    // omp prints the result once its callback server has the code; that moves the step on.
    if (!accepted && auth.step === "verifying") {
      auth.step = "waiting";
      auth.message = "omp did not accept that. Paste the full address or the code again";
    }
    return toAuth(auth);
  }

  cancelAuth(authId: string): OmpMcpAuth | null {
    const auth = this.auths.get(authId);
    if (!auth) return null;
    if (isOpen(auth.step)) this.settle(auth, "canceled", "Authorization was canceled");
    return toAuth(auth);
  }

  private hasOpenAuth(store: OmpStore | undefined, name: string, cwd?: string): boolean {
    // A workspace sign-in locks that workspace's config file whatever store started it, so the
    // guard keys on the file (the canonical cwd) alone; the user file's guard keeps the store's
    // own identity.
    if (cwd !== undefined) {
      return [...this.auths.values()].some(
        (auth) => auth.cwd === cwd && auth.name === name && isOpen(auth.step),
      );
    }
    const key = storeIdentity(store);
    return [...this.auths.values()].some(
      (auth) =>
        auth.directory === key && auth.cwd === undefined && auth.name === name && isOpen(auth.step),
    );
  }

  private invalidate(): void {
    this.generation += 1;
    this.listings.clear();
  }

  stop(): void {
    for (const auth of this.auths.values()) {
      if (isOpen(auth.step)) this.settle(auth, "canceled", null);
    }
  }

  private async runAuth(auth: AuthState, command: OmpCommand): Promise<void> {
    try {
      const rpc = new OmpRpcProcess(command, {
        onOutput: (text) => this.onOutput(auth, text),
        onExit: () => this.settle(auth, "failed", "omp stopped before the authorization finished"),
      });
      if (!isOpen(auth.step)) {
        rpc.close();
        return;
      }
      auth.process = rpc;
      auth.timer = setTimeout(
        () => this.settle(auth, "failed", "Authorization timed out"),
        AUTH_TIMEOUT_MS,
      );
      // omp acknowledges at once; how the authorization ended arrives later as printed text.
      await rpc.request({ type: "prompt", message: `/mcp reauth ${auth.name}` });
    } catch (error) {
      if (isOpen(auth.step)) this.settle(auth, "failed", publicMessage(error));
    }
  }

  /**
   * A saved login does not make the address right: a server at the wrong path still fails its
   * test. Say so here, where "You're signed in" would otherwise be followed by a failing Test.
   */
  private async confirmSignIn(auth: AuthState, signedIn: string): Promise<void> {
    auth.step = "verifying";
    auth.codePrompt = null;
    let tested: string;
    try {
      tested = (await runSlash(await resolveCommand(auth.cwd), `/mcp test ${auth.name}`)).trim();
    } catch (error) {
      const reason = publicMessage(error);
      const message = `${signedIn} The login is saved, but the connection check could not run: ${reason}`;
      this.settle(auth, "failed", message);
      return;
    }
    if (readConnectionCheck(tested) === "connected") {
      this.settle(auth, "done", `${signedIn} ${tested}`);
      return;
    }
    const reason = tested === "" ? "omp gave no answer" : tested;
    this.settle(
      auth,
      "failed",
      `Signed in and the login is saved, but ${auth.name} still fails its connection check, so the server address may be wrong. omp said: ${reason}`,
    );
  }

  private onOutput(auth: AuthState, text: string): void {
    if (!isOpen(auth.step)) return;
    const output = readAuthOutput(text);
    if (output.kind === "url") {
      auth.url = output.url;
      auth.instructions = output.instructions;
      auth.codePrompt = "Paste the address from the browser, or the code";
      auth.step = "waiting";
    } else if (output.kind === "done") {
      this.invalidate();
      void this.confirmSignIn(auth, output.message);
      return;
    } else if (output.kind === "failed") {
      this.settle(auth, "failed", output.message);
    }
  }

  private settle(auth: AuthState, step: OmpLoginStep, message: string | null): void {
    if (!isOpen(auth.step)) return;
    clearTimeout(auth.timer);
    auth.step = step;
    auth.message = message;
    auth.codePrompt = null;
    auth.endedAt = Date.now();
    auth.process?.close();
    auth.process = null;
  }
}
