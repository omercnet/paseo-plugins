import { createHash } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { OmpRpcRuntime } from "../server/provider/omp-rpc";
import {
  listOmpSessionDescriptors,
  readOmpPersistedSessionTranscript,
  readOmpPersistedSubagentTranscript,
} from "../server/provider/session-descriptors";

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

async function writeReplayTranscript(root: string, message: object): Promise<string> {
  const sessionFile = join(root, `2026-09-11T00-00-00-000Z_${SESSION_ID}.jsonl`);
  await writeFile(
    sessionFile,
    `${[
      { type: "session", version: 3, id: SESSION_ID, cwd: root },
      { type: "message", id: "message-1", parentId: null, message },
    ]
      .map((entry) => JSON.stringify(entry))
      .join("\n")}\n`,
  );
  return sessionFile;
}

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("OMP session descriptor discovery", () => {
  test("discovers nested transcripts only for the requested cwd and sanitizes preamble titles", async () => {
    const root = await temporaryRoot();
    const sessionRoot = join(root, "custom-sessions");
    const preamble = [
      { type: "title", title: "  Safe\nTitle\u0007  " },
      { type: "session_info", title: "ignored fallback" },
    ];
    const prefixBytes = Buffer.byteLength(
      `${preamble.map((entry) => JSON.stringify(entry)).join("\n")}\n${JSON.stringify({
        type: "session",
        version: 3,
        id: SESSION_ID,
        cwd: "/repo",
      })}\n`,
    );
    const splitUtf8Suffix = Buffer.concat([
      Buffer.alloc(64 * 1024 - prefixBytes - 1, 0x78),
      Buffer.from("é"),
    ]);
    await writeSession(
      sessionRoot,
      "nested/subagent",
      SESSION_ID,
      "/repo",
      preamble,
      splitUtf8Suffix,
    );
    await writeSession(sessionRoot, "other", OTHER_ID, "/other");
    await writeSession(sessionRoot, "exact", EXACT_CWD_ID, "/repo ");

    const sessions = await listOmpSessionDescriptors(
      { cwd: "/repo", limit: 10 },
      { OMP_SESSION_DIR: sessionRoot },
    );
    expect(sessions).toEqual([
      expect.objectContaining({ id: SESSION_ID, cwd: "/repo", title: "Safe Title" }),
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
  test("keeps the last model recorded in the transcript", async () => {
    const root = await temporaryRoot();
    const sessionRoot = join(root, "custom-sessions");
    const suffix = Buffer.from(
      `${[
        { type: "model_change", id: "first", parentId: null, model: "openai-codex/gpt-6.2-sol" },
        { type: "model_change", id: "last", parentId: "first", model: "plusvibe/gpt-6.2-sol" },
      ]
        .map((entry) => JSON.stringify(entry))
        .join("\n")}\n`,
    );
    await writeSession(sessionRoot, "workspace", SESSION_ID, "/repo", [], suffix);

    const sessions = await listOmpSessionDescriptors(
      { cwd: "/repo", limit: 1 },
      { OMP_SESSION_DIR: sessionRoot },
    );
    expect(sessions).toEqual([
      expect.objectContaining({ id: SESSION_ID, model: "plusvibe/gpt-6.2-sol" }),
    ]);
  });

  test("returns bounded distinct first and last user prompt previews", async () => {
    const root = await temporaryRoot();
    const sessionRoot = join(root, "preview-sessions");
    await mkdir(sessionRoot, { recursive: true });
    const file = join(sessionRoot, `2026-09-11T00-00-00-000Z_${SESSION_ID}.jsonl`);
    await writeFile(
      file,
      `${[
        JSON.stringify({ type: "session", version: 3, id: SESSION_ID, cwd: "/repo" }),
        JSON.stringify({
          type: "message",
          message: { role: "user", content: "  First prompt\nwith spacing  " },
        }),
        JSON.stringify({
          type: "message",
          message: { role: "assistant", content: "x".repeat(70 * 1024) },
        }),
        JSON.stringify({
          type: "message",
          message: { role: "user", content: "Later prompt" },
        }),
      ].join("\n")}\n`,
    );

    await expect(
      listOmpSessionDescriptors({ cwd: "/repo", limit: 1 }, { OMP_SESSION_DIR: sessionRoot }),
    ).resolves.toEqual([
      expect.objectContaining({
        id: SESSION_ID,
        firstPromptPreview: "First prompt with spacing",
        lastPromptPreview: "Later prompt",
      }),
    ]);
  });

  test("retains bounded multibyte first and last user prompt previews", async () => {
    const root = await temporaryRoot();
    const sessionRoot = join(root, "oversized-preview-sessions");
    await mkdir(sessionRoot, { recursive: true });
    const first = "🙂".repeat(3_000);
    const last = "🫠".repeat(3_000);
    await writeFile(
      join(sessionRoot, `2026-09-11T00-00-00-000Z_${SESSION_ID}.jsonl`),
      `${[
        JSON.stringify({ type: "session", version: 3, id: SESSION_ID, cwd: "/repo" }),
        JSON.stringify({ type: "message", message: { role: "user", content: first } }),
        JSON.stringify({ type: "message", message: { role: "assistant", content: "between" } }),
        JSON.stringify({ type: "message", message: { role: "user", content: last } }),
      ].join("\n")}\n`,
    );

    await expect(
      listOmpSessionDescriptors({ cwd: "/repo", limit: 1 }, { OMP_SESSION_DIR: sessionRoot }),
    ).resolves.toEqual([
      expect.objectContaining({
        firstPromptPreview: `${"🙂".repeat(159)}…`,
        lastPromptPreview: `${"🫠".repeat(159)}…`,
      }),
    ]);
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

  test("reads the active root transcript branch without dropping failed tool turns", async () => {
    const root = await temporaryRoot();
    const cwd = root;
    const blobDirectory = join(root, "blobs");
    await mkdir(blobDirectory);
    const imageBytes = Buffer.from("89504e470d0a1a0a", "hex");
    const imageHash = createHash("sha256").update(imageBytes).digest("hex");
    await writeFile(join(blobDirectory, imageHash), imageBytes);
    const sessionFile = join(root, `2026-09-11T00-00-00-000Z_${SESSION_ID}.jsonl`);
    const assistantContent = [
      ...Array.from({ length: 64 }, (_, index) => ({ type: "text", text: `part-${index}` })),
      { type: "image", data: `blob:sha256:${imageHash}`, mimeType: "image/png" },
      { type: "toolCall", id: "call-1", name: "read", arguments: { path: "README.md" } },
    ];
    const hydratedAssistantContent = assistantContent.map((part) =>
      part.type === "image" ? { ...part, data: imageBytes.toString("base64") } : part,
    );
    await writeFile(
      sessionFile,
      `${[
        { type: "session", version: 3, id: SESSION_ID, cwd },
        {
          type: "message",
          id: "user-1",
          parentId: null,
          message: { role: "user", content: "prompt" },
        },
        {
          type: "message",
          id: "assistant-failed",
          parentId: "user-1",
          message: { role: "assistant", content: assistantContent, stopReason: "error" },
        },
        {
          type: "message",
          id: "sibling-assistant",
          parentId: "user-1",
          message: { role: "assistant", content: "inactive sibling" },
        },
        {
          type: "message",
          id: "tool-1",
          parentId: "assistant-failed",
          message: {
            role: "toolResult",
            toolCallId: "call-1",
            toolName: "read",
            content: [{ type: "text", text: "completed result" }],
          },
        },
      ]
        .map((entry) => JSON.stringify(entry))
        .join("\n")}\n`,
    );

    const runtime = new OmpRpcRuntime({ environment: { PASEO_OMP_AGENT_DIR: root } });
    await expect(
      runtime.readPersistedSessionTranscript({
        sessionFile,
        sessionId: SESSION_ID,
        cwd,
      }),
    ).resolves.toEqual({
      sessionFile: await realpath(sessionFile),
      nativeSessionId: SESSION_ID,
      byteLength: expect.any(Number),
      messages: [
        expect.objectContaining({ role: "user", entryId: "user-1", content: "prompt" }),
        expect.objectContaining({
          role: "assistant",
          entryId: "assistant-failed",
          content: hydratedAssistantContent,
          stopReason: "error",
        }),
        expect.objectContaining({
          role: "toolResult",
          entryId: "tool-1",
          toolCallId: "call-1",
        }),
      ],
    });
    await expect(readOmpPersistedSessionTranscript(sessionFile, OTHER_ID, cwd)).rejects.toThrow(
      "identity does not match",
    );
    const linkedSession = join(root, "linked.jsonl");
    await symlink(sessionFile, linkedSession);
    await expect(readOmpPersistedSessionTranscript(linkedSession, SESSION_ID, cwd)).rejects.toThrow(
      /could not be opened|failed ownership validation/u,
    );
  });

  test("retains bounded raw display text and safely degrades larger history", async () => {
    const root = await temporaryRoot();
    const cwd = root;
    const sessionFile = join(root, `2026-09-11T00-00-00-000Z_${SESSION_ID}.jsonl`);
    const displayLimit = 4 * 1024 * 1024;
    const rawDisplayLimit = 8 * 1024 * 1024;
    const twoMiB = "a".repeat(2 * 1024 * 1024);
    const fourMiB = "b".repeat(displayLimit);
    const overLimit = `${fourMiB}c`;
    const tooLarge = "d".repeat(rawDisplayLimit + 1);
    await writeFile(
      sessionFile,
      `${[
        { type: "session", version: 3, id: SESSION_ID, cwd },
        {
          type: "message",
          id: "assistant-two-mib",
          parentId: null,
          message: {
            role: "assistant",
            content: [{ type: "text", text: twoMiB }],
            stopReason: "stop",
          },
        },
        {
          type: "message",
          id: "assistant-four-mib",
          parentId: "assistant-two-mib",
          message: {
            role: "assistant",
            content: [
              { type: "text", text: twoMiB },
              { type: "thinking", thinking: twoMiB },
            ],
            stopReason: "stop",
          },
        },
        {
          type: "message",
          id: "assistant-over-limit",
          parentId: "assistant-four-mib",
          message: {
            role: "assistant",
            responseId: "response-over-limit",
            content: [
              { type: "text", text: fourMiB },
              { type: "thinking", thinking: "c" },
            ],
            stopReason: "length",
          },
        },
        {
          type: "message",
          id: "bash-over-limit",
          parentId: "assistant-over-limit",
          message: {
            role: "bashExecution",
            command: "generate-output",
            output: overLimit,
            exitCode: 137,
            cancelled: true,
            truncated: true,
          },
        },
        {
          type: "message",
          id: "assistant-too-large",
          parentId: "bash-over-limit",
          message: {
            role: "assistant",
            responseId: "response-too-large",
            content: tooLarge,
            stopReason: "error",
          },
        },
        {
          type: "message",
          id: "bash-too-large",
          parentId: "assistant-too-large",
          message: {
            role: "bashExecution",
            command: "generate-more-output",
            output: tooLarge,
            exitCode: 1,
            cancelled: false,
            truncated: true,
          },
        },
      ]
        .map((entry) => JSON.stringify(entry))
        .join("\n")}\n`,
    );

    const runtime = new OmpRpcRuntime({ environment: { PASEO_OMP_AGENT_DIR: root } });
    const transcript = await runtime.readPersistedSessionTranscript({
      sessionFile,
      sessionId: SESSION_ID,
      cwd,
    });

    expect(transcript.messages).toHaveLength(6);
    expect(transcript.messages[0]).toEqual(
      expect.objectContaining({
        role: "assistant",
        entryId: "assistant-two-mib",
        content: [{ type: "text", text: twoMiB }],
        stopReason: "stop",
      }),
    );
    expect(transcript.messages[1]).toEqual(
      expect.objectContaining({
        role: "assistant",
        entryId: "assistant-four-mib",
        content: [
          { type: "text", text: twoMiB },
          { type: "thinking", thinking: twoMiB },
        ],
        stopReason: "stop",
      }),
    );
    const assistant = transcript.messages[2];
    expect(assistant).toEqual(
      expect.objectContaining({
        role: "assistant",
        entryId: "assistant-over-limit",
        responseId: "response-over-limit",
        stopReason: "length",
      }),
    );
    const assistantContent = assistant && "content" in assistant ? assistant.content : undefined;
    expect(assistantContent).toEqual([
      { type: "text", text: fourMiB },
      { type: "thinking", thinking: "c" },
    ]);
    const bash = transcript.messages[3];
    expect(bash).toEqual(
      expect.objectContaining({
        role: "bashExecution",
        entryId: "bash-over-limit",
        command: "generate-output",
        exitCode: 137,
        cancelled: true,
        truncated: true,
      }),
    );
    expect(bash && "output" in bash ? bash.output : undefined).toBe(overLimit);
    expect(transcript.messages[4]).toEqual(
      expect.objectContaining({
        role: "assistant",
        entryId: "assistant-too-large",
        responseId: "response-too-large",
        content: "<truncated>",
        stopReason: "error",
      }),
    );
    expect(transcript.messages[5]).toEqual(
      expect.objectContaining({
        role: "bashExecution",
        entryId: "bash-too-large",
        command: "generate-more-output",
        output: "<truncated>",
        exitCode: 1,
        cancelled: false,
        truncated: true,
      }),
    );
  });

  test("hydrates valid blobs without changing mixed text and image history", async () => {
    const root = await temporaryRoot();
    const blobDirectory = join(root, "blobs");
    await mkdir(blobDirectory);
    const imageBytes = Buffer.from("89504e470d0a1a0a", "hex");
    const imageHash = createHash("sha256").update(imageBytes).digest("hex");
    await writeFile(join(blobDirectory, imageHash), imageBytes);
    const image = { type: "image", data: `blob:sha256:${imageHash}`, mimeType: "image/png" };
    const sessionFile = await writeReplayTranscript(root, {
      role: "assistant",
      content: [{ type: "text", text: "before" }, image, { type: "text", text: "after" }],
      images: [image],
    });

    const runtime = new OmpRpcRuntime({ environment: { PASEO_OMP_AGENT_DIR: root } });
    const transcript = await runtime.readPersistedSessionTranscript({
      sessionFile,
      sessionId: SESSION_ID,
      cwd: root,
    });

    const hydrated = { ...image, data: imageBytes.toString("base64") };
    expect(transcript.imageReplayWarning).toBeUndefined();
    expect(transcript.messages).toEqual([
      expect.objectContaining({
        role: "assistant",
        content: [{ type: "text", text: "before" }, hydrated, { type: "text", text: "after" }],
        images: [hydrated],
      }),
    ]);
  });

  test("preserves mixed messages when a persisted image blob is missing", async () => {
    const root = await temporaryRoot();
    await mkdir(join(root, "blobs"));
    const missingHash = "0".repeat(64);
    const image = { type: "image", data: `blob:sha256:${missingHash}`, mimeType: "image/png" };
    const sessionFile = await writeReplayTranscript(root, {
      role: "assistant",
      content: [{ type: "text", text: "before" }, image, { type: "text", text: "after" }],
      images: [image],
    });

    const runtime = new OmpRpcRuntime({ environment: { PASEO_OMP_AGENT_DIR: root } });
    const transcript = await runtime.readPersistedSessionTranscript({
      sessionFile,
      sessionId: SESSION_ID,
      cwd: root,
    });

    expect(transcript.imageReplayWarning).toBe(true);
    expect(transcript.messages).toEqual([
      expect.objectContaining({
        role: "assistant",
        content: [
          { type: "text", text: "before" },
          { type: "text", text: "[Image unavailable during session replay]" },
          { type: "text", text: "after" },
        ],
        images: [],
      }),
    ]);
  });

  test("drops only corrupt blobs while preserving valid images in the same message", async () => {
    const root = await temporaryRoot();
    const blobDirectory = join(root, "blobs");
    await mkdir(blobDirectory);
    const validBytes = Buffer.from("89504e470d0a1a0a", "hex");
    const validHash = createHash("sha256").update(validBytes).digest("hex");
    await writeFile(join(blobDirectory, validHash), validBytes);
    const corruptHash = createHash("sha256").update("expected image").digest("hex");
    await writeFile(join(blobDirectory, corruptHash), Buffer.from("replaced image"));
    const corrupt = {
      type: "image",
      data: `blob:sha256:${corruptHash}`,
      mimeType: "image/png",
    };
    const valid = { type: "image", data: `blob:sha256:${validHash}`, mimeType: "image/png" };
    const sessionFile = await writeReplayTranscript(root, {
      role: "assistant",
      content: [{ type: "text", text: "before" }, corrupt, valid],
      images: [corrupt, valid],
    });

    const runtime = new OmpRpcRuntime({ environment: { PASEO_OMP_AGENT_DIR: root } });
    const transcript = await runtime.readPersistedSessionTranscript({
      sessionFile,
      sessionId: SESSION_ID,
      cwd: root,
    });

    const hydratedValid = { ...valid, data: validBytes.toString("base64") };
    expect(transcript.imageReplayWarning).toBe(true);
    expect(transcript.messages).toEqual([
      expect.objectContaining({
        role: "assistant",
        content: [
          { type: "text", text: "before" },
          { type: "text", text: "[Image unavailable during session replay]" },
          hydratedValid,
        ],
        images: [hydratedValid],
      }),
    ]);
  });

  test("charges corrupt blobs before aggregate replay budget checks", async () => {
    const root = await temporaryRoot();
    const blobDirectory = join(root, "blobs");
    await mkdir(blobDirectory);
    const corruptImages = await Promise.all(
      Array.from({ length: 3 }, async (_, index) => {
        const hash = createHash("sha256").update(`expected-${index}`).digest("hex");
        await writeFile(join(blobDirectory, hash), Buffer.alloc(5 * 1024 * 1024, index + 1));
        return { type: "image", data: `blob:sha256:${hash}`, mimeType: "image/png" };
      }),
    );
    const validBytes = Buffer.alloc(2 * 1024 * 1024);
    Buffer.from("89504e470d0a1a0a", "hex").copy(validBytes);
    const validHash = createHash("sha256").update(validBytes).digest("hex");
    await writeFile(join(blobDirectory, validHash), validBytes);
    const sessionFile = await writeReplayTranscript(root, {
      role: "assistant",
      content: [
        ...corruptImages,
        { type: "image", data: `blob:sha256:${validHash}`, mimeType: "image/png" },
      ],
    });

    const runtime = new OmpRpcRuntime({ environment: { PASEO_OMP_AGENT_DIR: root } });
    const transcript = await runtime.readPersistedSessionTranscript({
      sessionFile,
      sessionId: SESSION_ID,
      cwd: root,
    });

    expect(transcript.imageReplayWarning).toBe(true);
    expect(transcript.messages).toEqual([
      expect.objectContaining({
        content: Array.from({ length: 4 }, () => ({
          type: "text",
          text: "[Image unavailable during session replay]",
        })),
      }),
    ]);
  });

  test("degrades invalid-MIME and oversized blobs independently", async () => {
    const root = await temporaryRoot();
    const blobDirectory = join(root, "blobs");
    await mkdir(blobDirectory);
    const pngBytes = Buffer.from("89504e470d0a1a0a", "hex");
    const pngHash = createHash("sha256").update(pngBytes).digest("hex");
    await writeFile(join(blobDirectory, pngHash), pngBytes);
    const oversizedBytes = Buffer.alloc(6 * 1024 * 1024 + 1);
    pngBytes.copy(oversizedBytes);
    const oversizedHash = createHash("sha256").update(oversizedBytes).digest("hex");
    await writeFile(join(blobDirectory, oversizedHash), oversizedBytes);
    const sessionFile = await writeReplayTranscript(root, {
      role: "assistant",
      content: [
        { type: "text", text: "kept" },
        { type: "image", data: `blob:sha256:${pngHash}`, mimeType: "image/jpeg" },
        { type: "image", data: `blob:sha256:${oversizedHash}`, mimeType: "image/png" },
      ],
    });

    const runtime = new OmpRpcRuntime({ environment: { PASEO_OMP_AGENT_DIR: root } });
    const transcript = await runtime.readPersistedSessionTranscript({
      sessionFile,
      sessionId: SESSION_ID,
      cwd: root,
    });

    expect(transcript.imageReplayWarning).toBe(true);
    expect(transcript.messages).toEqual([
      expect.objectContaining({
        content: [
          { type: "text", text: "kept" },
          { type: "text", text: "[Image unavailable during session replay]" },
          { type: "text", text: "[Image unavailable during session replay]" },
        ],
      }),
    ]);
  });

  test("reads only canonically owned child transcripts", async () => {
    const root = await temporaryRoot();
    const sessionRoot = join(root, "sessions");
    await writeSession(sessionRoot, "", SESSION_ID, "/repo");
    const parentFile = join(sessionRoot, `2026-09-11T00-00-00-000Z_${SESSION_ID}.jsonl`);
    const childDirectory = parentFile.slice(0, -".jsonl".length);
    await mkdir(childDirectory);
    const childFile = join(childDirectory, "ChildOne.jsonl");
    await writeFile(
      childFile,
      `${JSON.stringify({ type: "session", version: 3, id: OTHER_ID, cwd: "/repo" })}\n${JSON.stringify(
        {
          type: "message",
          message: { role: "assistant", content: "safe child output" },
        },
      )}\n`,
    );

    await expect(
      readOmpPersistedSubagentTranscript(parentFile, "ChildOne", "/repo"),
    ).resolves.toEqual({
      sessionFile: await realpath(childFile),
      nativeSessionId: OTHER_ID,
      byteLength: expect.any(Number),
      messages: [{ role: "assistant", content: "safe child output" }],
    });
    await expect(
      readOmpPersistedSubagentTranscript(parentFile, "../outside", "/repo"),
    ).rejects.toThrow("Invalid OMP child transcript descriptor");

    const outside = join(root, "outside.jsonl");
    await writeFile(
      outside,
      `${JSON.stringify({ type: "session", version: 3, id: OTHER_ID, cwd: "/repo" })}\n`,
    );
    await symlink(outside, join(childDirectory, "Linked.jsonl"));
    await expect(readOmpPersistedSubagentTranscript(parentFile, "Linked", "/repo")).rejects.toThrow(
      /could not be opened|failed ownership validation/u,
    );
  });

  test("reads an explicitly advertised nested child transcript within the parent tree", async () => {
    const root = await temporaryRoot();
    const sessionRoot = join(root, "sessions");
    await writeSession(sessionRoot, "", SESSION_ID, "/repo");
    const parentFile = join(sessionRoot, `2026-09-11T00-00-00-000Z_${SESSION_ID}.jsonl`);
    const childDirectory = join(parentFile.slice(0, -".jsonl".length), "nested");
    await mkdir(childDirectory, { recursive: true });
    const childFile = join(childDirectory, "advertised.jsonl");
    await writeFile(
      childFile,
      `${JSON.stringify({ type: "session", version: 3, id: OTHER_ID, cwd: "/repo" })}\n${JSON.stringify(
        {
          type: "message",
          id: "assistant-entry",
          message: { role: "assistant", content: "nested output" },
        },
      )}\n`,
    );

    await expect(
      readOmpPersistedSubagentTranscript(parentFile, "advertised", "/repo", undefined, childFile),
    ).resolves.toEqual({
      sessionFile: await realpath(childFile),
      nativeSessionId: OTHER_ID,
      byteLength: expect.any(Number),
      messages: [{ role: "assistant", content: "nested output", entryId: "assistant-entry" }],
    });
    const outside = join(root, "outside-child.jsonl");
    await writeFile(
      outside,
      `${JSON.stringify({ type: "session", id: OTHER_ID, cwd: "/repo" })}\n`,
    );
    await expect(
      readOmpPersistedSubagentTranscript(parentFile, "outside-child", "/repo", undefined, outside),
    ).rejects.toThrow("failed ownership validation");
  });

  test("sanitizes root and child transcript metadata with the RPC history budget", async () => {
    const root = await temporaryRoot();
    const cwd = root;
    const sessionFile = join(root, `2026-09-11T00-00-00-000Z_${SESSION_ID}.jsonl`);
    const details = {
      displayContent: {
        lineNumbers: Array.from({ length: 1_223 }, (_, index) => index + 1),
      },
    };
    const messages = Array.from({ length: 4 }, (_, index) => ({
      role: "toolResult" as const,
      toolCallId: `read-${index}`,
      toolName: "read",
      content: [{ type: "text", text: `result-${index}` }],
      details,
    }));
    const rootEntries = [
      { type: "session", version: 3, id: SESSION_ID, cwd },
      ...messages.map((message, index) => ({
        type: "message",
        id: `message-${index}`,
        parentId: index === 0 ? null : `message-${index - 1}`,
        message,
      })),
    ];
    await writeFile(
      sessionFile,
      `${rootEntries.map((entry) => JSON.stringify(entry)).join("\n")}\n`,
    );

    const childDirectory = sessionFile.slice(0, -".jsonl".length);
    await mkdir(childDirectory);
    const childFile = join(childDirectory, "MetadataChild.jsonl");
    await writeFile(
      childFile,
      `${[
        { type: "session", version: 3, id: OTHER_ID, cwd },
        ...messages.map((message) => ({ type: "message", message })),
      ]
        .map((entry) => JSON.stringify(entry))
        .join("\n")}\n`,
    );

    const runtime = new OmpRpcRuntime({ environment: { PASEO_OMP_AGENT_DIR: root } });
    const rootTranscript = await runtime.readPersistedSessionTranscript({
      sessionFile,
      sessionId: SESSION_ID,
      cwd,
    });
    const childTranscript = await runtime.readPersistedSubagentTranscript({
      parentSessionFile: sessionFile,
      childTranscriptId: "MetadataChild",
      cwd,
    });
    expect(rootTranscript.messages.map((message) => message.details !== undefined)).toEqual([
      true,
      true,
      true,
      false,
    ]);
    expect(childTranscript.messages.map((message) => message.details !== undefined)).toEqual([
      true,
      true,
      true,
      false,
    ]);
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

  test("filters invalid descriptors and extracts array prompt content", async () => {
    const root = await temporaryRoot();
    const sessionRoot = join(root, "mixed-sessions");
    const validDir = join(sessionRoot, "valid");
    await mkdir(validDir, { recursive: true });
    await writeFile(
      join(validDir, `2026-09-12T00-00-00-000Z_${SESSION_ID}.jsonl`),
      `${[
        { type: "session", version: 3, id: SESSION_ID, cwd: "/repo" },
        {
          type: "message",
          message: {
            role: "user",
            content: [
              { type: "text", text: "array prompt" },
              { type: "image", data: "ignored" },
            ],
          },
        },
        "not-json",
      ]
        .map((entry) => (typeof entry === "string" ? entry : JSON.stringify(entry)))
        .join("\n")}\n`,
    );
    await writeSession(sessionRoot, "relative", OTHER_ID, "relative/path");

    await expect(
      listOmpSessionDescriptors(
        { cwd: "/repo", query: "array prompt", limit: 10 },
        { OMP_SESSION_DIR: sessionRoot },
      ),
    ).resolves.toEqual([
      expect.objectContaining({
        id: SESSION_ID,
        firstPromptPreview: "array prompt",
        lastPromptPreview: "array prompt",
      }),
    ]);
    await expect(
      listOmpSessionDescriptors(
        { cwd: "/repo", query: "does-not-match", limit: 10 },
        { OMP_SESSION_DIR: sessionRoot },
      ),
    ).resolves.toEqual([]);
    await expect(
      listOmpSessionDescriptors(
        { cwd: "/repo", limit: 10 },
        { OMP_SESSION_DIR: join(root, "missing") },
      ),
    ).resolves.toEqual([]);
  });

  test("rejects missing child transcript ownership directories", async () => {
    const root = await temporaryRoot();
    const parent = join(root, `2026-09-12T00-00-00-000Z_${SESSION_ID}.jsonl`);
    await writeFile(
      parent,
      `${JSON.stringify({ type: "session", version: 3, id: SESSION_ID, cwd: "/repo" })}\n`,
    );
    await expect(
      readOmpPersistedSubagentTranscript(parent, "MissingChild", "/repo"),
    ).rejects.toThrow("not canonically owned");
  });
});
