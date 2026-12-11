import { constants, type Dir } from "node:fs";
import { type FileHandle, open, opendir } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, isAbsolute, join, resolve } from "node:path";
import { ompSessionDir } from "./paths";

const MAX_DESCRIPTOR_PREFIX_BYTES = 64 * 1024;
const MAX_DIRECTORY_DEPTH = 8;
// No wall-clock cutoff: it silently drops sessions on a slow disk. OMP keeps one directory per
// workspace, so the count caps must exceed real session trees or lookups silently miss.
const MAX_SCAN_DIRECTORIES = 65_536;
const MAX_SCAN_FILES = 262_144;
const MAX_SCAN_BYTES = 16 * 1024 * 1024;
const SCAN_YIELD_INTERVAL = 128;
const MAX_LIST_RESULTS = 500;
const NATIVE_SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{7,127}$/u;

export interface OmpSessionDescriptor {
  id: string;
  cwd: string;
  updatedAt: string;
  transcriptFile: string;
}

export interface OmpSessionListOptions {
  cwd?: string;
  limit?: number;
  sessionDir?: string;
  signal?: AbortSignal;
  /** Called when a scan bound ended the listing early, so the result may miss sessions. */
  onTruncated?: () => void;
}

interface ScanBudget {
  directories: number;
  files: number;
  bytes: number;
  entries: number;
  exhausted: boolean;
}

function validatedCwd(value: unknown): string | undefined {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.includes("\0") ||
    Buffer.byteLength(value, "utf8") > 4_096 ||
    !isAbsolute(value)
  ) {
    return;
  }
  for (const character of value) {
    const codePoint = character.codePointAt(0) ?? 0;
    if (codePoint < 32 || codePoint === 127) return;
  }
  return value;
}

function completeLines(buffer: Buffer): Buffer[] {
  const lines: Buffer[] = [];
  let start = 0;
  for (let index = 0; index < buffer.length; index += 1) {
    if (buffer[index] !== 10) continue;
    const end = index > start && buffer[index - 1] === 13 ? index - 1 : index;
    lines.push(buffer.subarray(start, end));
    start = index + 1;
  }
  return lines;
}

function budgetExceeded(budget: ScanBudget): boolean {
  return (
    budget.exhausted ||
    budget.directories >= MAX_SCAN_DIRECTORIES ||
    budget.files >= MAX_SCAN_FILES ||
    budget.bytes >= MAX_SCAN_BYTES
  );
}

async function yieldToEventLoop(): Promise<void> {
  const result = Promise.withResolvers<void>();
  setImmediate(result.resolve);
  await result.promise;
}

/** Reads the `session` header near the start of an OMP session file. */
async function parseDescriptor(
  file: string,
  budget: ScanBudget,
): Promise<OmpSessionDescriptor | undefined> {
  let handle: FileHandle;
  try {
    handle = await open(
      file,
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
    );
  } catch {
    return;
  }
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) return;
    const prefixBytes = Math.min(MAX_DESCRIPTOR_PREFIX_BYTES, stat.size);
    if (budget.bytes + prefixBytes > MAX_SCAN_BYTES) {
      budget.exhausted = true;
      return;
    }
    budget.bytes += prefixBytes;
    const prefix = Buffer.allocUnsafe(prefixBytes);
    const { bytesRead } = await handle.read(prefix, 0, prefix.length, 0);
    for (const bytes of completeLines(prefix.subarray(0, bytesRead))) {
      let value: unknown;
      try {
        value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
      } catch {
        continue;
      }
      if (!value || typeof value !== "object" || Array.isArray(value)) continue;
      const record = value as Record<string, unknown>;
      if (record.type !== "session") continue;
      if (typeof record.id !== "string" || !NATIVE_SESSION_ID.test(record.id)) return;
      const cwd = validatedCwd(record.cwd);
      if (!cwd) return;
      return { id: record.id, cwd, updatedAt: stat.mtime.toISOString(), transcriptFile: file };
    }
    return;
  } catch {
    return;
  } finally {
    await handle.close().catch(() => undefined);
  }
}

function retainNewest(
  descriptors: OmpSessionDescriptor[],
  descriptor: OmpSessionDescriptor,
  limit: number,
): void {
  descriptors.push(descriptor);
  descriptors.sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
  if (descriptors.length > limit) descriptors.pop();
}

async function scanSessionFiles(
  root: string,
  budget: ScanBudget,
  visit: (file: string) => Promise<boolean>,
  signal?: AbortSignal,
): Promise<void> {
  const pending: Array<{ path: string; depth: number }> = [{ path: root, depth: 0 }];
  while (pending.length > 0 && !budgetExceeded(budget)) {
    const current = pending.pop();
    if (!current) return;
    signal?.throwIfAborted();
    budget.directories += 1;
    let directory: Dir;
    try {
      directory = await opendir(current.path);
    } catch {
      continue;
    }
    try {
      for await (const entry of directory) {
        signal?.throwIfAborted();
        budget.entries += 1;
        if (budget.entries % SCAN_YIELD_INTERVAL === 0) await yieldToEventLoop();
        if (budgetExceeded(budget)) return;
        const path = join(current.path, entry.name);
        if (entry.isDirectory() && current.depth < MAX_DIRECTORY_DEPTH) {
          if (pending.length + budget.directories < MAX_SCAN_DIRECTORIES) {
            pending.push({ path, depth: current.depth + 1 });
          }
          continue;
        }
        if (!entry.isFile()) continue;
        budget.files += 1;
        if (!entry.name.endsWith(".jsonl")) continue;
        if (!(await visit(path))) return;
      }
    } finally {
      await directory.close().catch(() => undefined);
    }
  }
}

/** The newest OMP session files, optionally only those of one workspace. */
export async function listOmpSessionDescriptors(
  options: OmpSessionListOptions,
  environment: NodeJS.ProcessEnv = process.env,
): Promise<OmpSessionDescriptor[]> {
  if (
    options.cwd !== undefined &&
    (!options.cwd || !isAbsolute(options.cwd) || options.cwd.includes("\0"))
  ) {
    throw new Error("OMP session listing requires an absolute working directory when scoped");
  }
  const limit = Math.min(Math.max(options.limit ?? 100, 1), MAX_LIST_RESULTS);
  const matches: OmpSessionDescriptor[] = [];
  const budget: ScanBudget = {
    directories: 0,
    files: 0,
    bytes: 0,
    entries: 0,
    exhausted: false,
  };
  const root = options.sessionDir
    ? options.sessionDir.startsWith("~/")
      ? join(environment.HOME ?? environment.USERPROFILE ?? homedir(), options.sessionDir.slice(2))
      : resolve(options.cwd ?? homedir(), options.sessionDir)
    : ompSessionDir(environment);
  await scanSessionFiles(
    root,
    budget,
    async (file) => {
      const descriptor = await parseDescriptor(file, budget);
      if (
        descriptor &&
        basename(file, ".jsonl").endsWith(`_${descriptor.id}`) &&
        (options.cwd === undefined || descriptor.cwd === options.cwd)
      ) {
        retainNewest(matches, descriptor, limit);
      }
      return !budgetExceeded(budget);
    },
    options.signal,
  );
  options.signal?.throwIfAborted();
  if (budgetExceeded(budget)) options.onTruncated?.();
  return matches;
}
