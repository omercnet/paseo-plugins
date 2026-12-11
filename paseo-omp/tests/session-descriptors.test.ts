import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { listOmpSessionDescriptors } from "../server/session-descriptors";

const roots: string[] = [];
const SESSION_ID = "01a08f6b-8da9-72cb-9080-fc50139bdfca";
const OTHER_ID = "native_session_01";
const EXACT_CWD_ID = "native_exact_cwd_01";

async function temporaryRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "paseo-omp-sessions-"));
  roots.push(root);
  return root;
}

async function writeSession(
  root: string,
  relativeDirectory: string,
  id: string,
  cwd: string,
  preambles: object[] = [],
  suffix: Uint8Array = new Uint8Array(),
): Promise<void> {
  const directory = join(root, relativeDirectory);
  await mkdir(directory, { recursive: true });
  const prefix = `${preambles.map((entry) => JSON.stringify(entry)).join("\n")}${
    preambles.length ? "\n" : ""
  }${JSON.stringify({ type: "session", version: 3, id, cwd })}\n`;
  await writeFile(
    join(directory, `2026-09-11T00-00-00-000Z_${id}.jsonl`),
    Buffer.concat([Buffer.from(prefix), suffix]),
  );
}

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("OMP session descriptor discovery", () => {
  test("discovers nested transcripts only for the requested cwd", async () => {
    const root = await temporaryRoot();
    const sessionRoot = join(root, "custom-sessions");
    const preamble = [{ type: "title", title: "Title" }];
    await writeSession(
      sessionRoot,
      "nested/subagent",
      SESSION_ID,
      "/repo",
      preamble,
      Buffer.alloc(128 * 1024, 0x78),
    );
    await writeSession(sessionRoot, "other", OTHER_ID, "/other");
    await writeSession(sessionRoot, "exact", EXACT_CWD_ID, "/repo ");

    const sessions = await listOmpSessionDescriptors(
      { cwd: "/repo", limit: 10 },
      { OMP_SESSION_DIR: sessionRoot },
    );
    expect(sessions).toEqual([
      {
        id: SESSION_ID,
        cwd: "/repo",
        updatedAt: expect.any(String),
        transcriptFile: join(
          sessionRoot,
          "nested/subagent",
          `2026-09-11T00-00-00-000Z_${SESSION_ID}.jsonl`,
        ),
      },
    ]);
    expect(
      (await listOmpSessionDescriptors({ limit: 10 }, { OMP_SESSION_DIR: sessionRoot }))
        .map(({ id }) => id)
        .sort(),
    ).toEqual([EXACT_CWD_ID, OTHER_ID, SESSION_ID].sort());
    expect(
      await listOmpSessionDescriptors(
        { cwd: "/repo ", limit: 10 },
        { OMP_SESSION_DIR: sessionRoot },
      ),
    ).toEqual([expect.objectContaining({ id: EXACT_CWD_ID, cwd: "/repo " })]);
  });

  test("resolves configured and environment-specific session roots", async () => {
    const root = await temporaryRoot();
    const agentDir = join(root, "agent");
    const configured = join(root, "configured");
    await mkdir(agentDir, { recursive: true });
    await writeFile(join(root, "settings.json"), JSON.stringify({ sessionDir: "configured" }));
    await writeSession(configured, "nested", SESSION_ID, "/repo");
    expect(
      await listOmpSessionDescriptors({ cwd: "/repo", limit: 1 }, { OMP_AGENT_DIR: agentDir }),
    ).toHaveLength(1);

    const explicit = join(root, "explicit");
    await writeSession(explicit, "nested", EXACT_CWD_ID, "/repo");
    await expect(
      listOmpSessionDescriptors({ cwd: "/repo", limit: 1, sessionDir: explicit }),
    ).resolves.toEqual([expect.objectContaining({ id: EXACT_CWD_ID, cwd: "/repo" })]);

    const piRoot = await temporaryRoot();
    const piAgentDir = join(piRoot, "pi-agent");
    await writeSession(join(piAgentDir, "sessions"), "nested", OTHER_ID, "/repo");
    expect(
      (
        await listOmpSessionDescriptors(
          { cwd: "/repo", limit: 1 },
          { PI_CODING_AGENT_DIR: piAgentDir },
        )
      )[0]?.id,
    ).toBe(OTHER_ID);
  });

  test("yields while bounding large junk-root retention", async () => {
    const root = await temporaryRoot();
    const sessionRoot = join(root, "large-root");
    await mkdir(sessionRoot, { recursive: true });
    await Promise.all(
      Array.from({ length: 1_500 }, (_, index) =>
        writeFile(join(sessionRoot, `junk-${index}.txt`), "junk"),
      ),
    );
    await Promise.all(
      Array.from({ length: 25 }, (_, index) =>
        writeSession(sessionRoot, `nested-${index}`, `bulk_session_${index}`, "/repo"),
      ),
    );
    const yielded = Promise.withResolvers<void>();
    setImmediate(yielded.resolve);
    const scan = listOmpSessionDescriptors(
      { cwd: "/repo", limit: 7 },
      { OMP_SESSION_DIR: sessionRoot },
    );
    await yielded.promise;
    const sessions = await scan;
    expect(sessions.length).toBeLessThanOrEqual(7);
    expect(new Set(sessions.map((session) => session.id)).size).toBe(sessions.length);
  });

  test("finds sessions beyond the first thousand workspace directories", async () => {
    const sessionRoot = await temporaryRoot();
    // Session directories are spread evenly among empty ones, so any directory order leaves
    // some of them past the old 1,024-directory cap.
    const directories = Array.from({ length: 1_200 }, (_, index) => `-workspace-${index}`);
    const ids = directories.filter((_, index) => index % 6 === 0).map((dir) => `native${dir}`);
    await Promise.all(directories.map((dir) => mkdir(join(sessionRoot, dir))));
    await Promise.all(
      ids.map((id) => writeSession(sessionRoot, id.slice("native".length), id, "/repo")),
    );

    const found = await listOmpSessionDescriptors(
      { cwd: "/repo", limit: 500 },
      { OMP_SESSION_DIR: sessionRoot },
    );
    expect(found.map(({ id }) => id).sort()).toEqual(ids.sort());
  });

  test("lists every session however long the scan takes", async () => {
    const sessionRoot = await temporaryRoot();
    const ids = Array.from({ length: 20 }, (_, index) => `native-slow-${index}`);
    await Promise.all(ids.map((id) => writeSession(sessionRoot, `-slow-${id}`, id, "/repo")));
    // Elapsed time must never truncate results: the clock jumps one second per call.
    let now = 0;
    vi.spyOn(Date, "now").mockImplementation(() => {
      now += 1_000;
      return now;
    });

    const found = await listOmpSessionDescriptors(
      { cwd: "/repo", limit: 500 },
      { OMP_SESSION_DIR: sessionRoot },
    );
    expect(found.map(({ id }) => id).sort()).toEqual(ids.sort());
  });

  test("stops scanning when the caller aborts", async () => {
    const sessionRoot = await temporaryRoot();
    await Promise.all(
      Array.from({ length: 5 }, (_, index) =>
        writeSession(sessionRoot, `-abort-${index}`, `native-abort-${index}`, "/repo"),
      ),
    );
    const closed = new Error("connection closed");
    const controller = new AbortController();
    controller.abort(closed);

    await expect(
      listOmpSessionDescriptors(
        { cwd: "/repo", signal: controller.signal },
        { OMP_SESSION_DIR: sessionRoot },
      ),
    ).rejects.toBe(closed);
  });

  // With five files the third check is the second entry; with one it is the check after the scan.
  test.each([
    ["while entries are being read", 5],
    ["after the last entry", 1],
  ])("stops scanning when the caller aborts %s", async (_label, fileCount) => {
    const sessionRoot = await temporaryRoot();
    await Promise.all(
      Array.from({ length: fileCount }, (_, index) =>
        writeSession(sessionRoot, "", `native-midscan-${index}`, "/repo"),
      ),
    );
    const closed = new Error("connection closed");
    const controller = new AbortController();
    const throwIfAborted = controller.signal.throwIfAborted.bind(controller.signal);
    let checks = 0;
    vi.spyOn(controller.signal, "throwIfAborted").mockImplementation(() => {
      checks += 1;
      if (checks === 3) controller.abort(closed);
      throwIfAborted();
    });

    await expect(
      listOmpSessionDescriptors(
        { cwd: "/repo", signal: controller.signal },
        { OMP_SESSION_DIR: sessionRoot },
      ),
    ).rejects.toBe(closed);
    expect(checks).toBe(3);
  });

  test("rejects invalid scoped listing", async () => {
    await expect(
      listOmpSessionDescriptors({ cwd: "" }, { OMP_SESSION_DIR: "/tmp/unused" }),
    ).rejects.toThrow("requires an absolute working directory when scoped");
    await expect(
      listOmpSessionDescriptors({ cwd: "relative" }, { OMP_SESSION_DIR: "/tmp/unused" }),
    ).rejects.toThrow("requires an absolute working directory when scoped");
  });

  test("filters invalid descriptors", async () => {
    const root = await temporaryRoot();
    const sessionRoot = join(root, "mixed-sessions");
    const validDir = join(sessionRoot, "valid");
    await mkdir(validDir, { recursive: true });
    await writeFile(
      join(validDir, `2026-09-12T00-00-00-000Z_${SESSION_ID}.jsonl`),
      `not-json\n${JSON.stringify({ type: "session", version: 3, id: SESSION_ID, cwd: "/repo" })}\n`,
    );
    await writeSession(sessionRoot, "relative", OTHER_ID, "relative/path");
    await writeSession(sessionRoot, "bad-id", "bad id!", "/repo");

    await expect(
      listOmpSessionDescriptors({ limit: 10 }, { OMP_SESSION_DIR: sessionRoot }),
    ).resolves.toEqual([expect.objectContaining({ id: SESSION_ID, cwd: "/repo" })]);
    await expect(
      listOmpSessionDescriptors(
        { cwd: "/repo", limit: 10 },
        { OMP_SESSION_DIR: join(root, "missing") },
      ),
    ).resolves.toEqual([]);
  });
});
