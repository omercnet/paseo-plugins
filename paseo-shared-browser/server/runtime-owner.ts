import { createHash, randomUUID } from "node:crypto";
import { mkdir, rm, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  dialogInputSchema,
  elementRefSchema,
  evaluateInputSchema,
  harStartInputSchema,
  harStopInputSchema,
  logsInputSchema,
  screenshotInputSchema,
  selectRefInputSchema,
  snapshotInputSchema,
  storageInputSchema,
  waitForInputSchema,
} from "../shared/agent-inspect";
import { browserGestureKeySchema, MAX_BROWSER_TABS } from "../shared/browser";
import { videoBitrateSchema, videoFrameRateSchema } from "../shared/video-settings";
import {
  AgentBrowserRuntime,
  type AgentBrowserRuntimeOptions,
  type BrowserViewport,
  type RuntimeTarget,
} from "./agent-browser-runtime";
import { CdpUnknownOutcomeError } from "./cdp";
import { agentKeyIdentity } from "./keyboard-input";
import { resolveBrowserRuntimeRoot } from "./runtime-path";
import type { JsonValue } from "./runtime-protocol";
import type { RuntimeOwner } from "./supervisor";
import { readVideoSettings, writeVideoEnabled } from "./video-preference";
import {
  createPrivateVirtualDisplay,
  PrivateDisplayError,
  type PrivateVirtualDisplay,
} from "./virtual-display";

const DEFAULT_BROWSER_URL = "https://example.com/";

interface OwnedRuntime {
  runtimeId: string;
  runtime: AgentBrowserRuntime;
  rootTargetId: string;
  runtimeOptions: AgentBrowserRuntimeOptions;
  tabs: Map<string, Promise<AgentBrowserRuntime>>;
  tabOrder: string[];
  display: PrivateVirtualDisplay | null;
  /** Bounded, secret-free reason an opted-in private display is not in use. */
  displayNotice: string | null;
  /** A HAR recording is running in this browser session. A relaunch makes a new session, so it starts false. */
  harRecording: boolean;
  /** A Chrome trace is running in this browser session. Starts false for the same reason as harRecording. */
  traceRecording: boolean;
}
interface RuntimeOwnerOptions {
  initialUrl?: string;
  headed?: boolean;
  /**
   * Trusted opt-in for a private Linux Xvfb display. When omitted, each runtime creation reads
   * PASEO_SHARED_BROWSER_XVFB from this process's environment and enables it only for "1".
   * Explicit false overrides the environment.
   */
  virtualDisplay?: boolean;
  /**
   * Encoded video is opt-in. When omitted, each runtime creation reads the effective
   * host setting: PASEO_SHARED_BROWSER_VIDEO=1 in this process's environment, or the
   * persisted toggle. Image-only runtimes never load the capture extension.
   */
  nativeVideo?: boolean;
}

function paseoHome(): string {
  return process.env.PASEO_HOME ?? join(homedir(), ".paseo");
}

/**
 * Files saved for agents (response bodies, HAR recordings) belong to a live browser session. A
 * supervisor starting up has no sessions yet, so whatever is here outlived the supervisor that
 * wrote it.
 */
export async function removeSessionFiles(): Promise<void> {
  await rm(join(paseoHome(), "plugin-data", "shared-browser", "session-files"), {
    recursive: true,
    force: true,
  });
}

/** Retain omission for legacy/native held-key inference; reject malformed explicit masks. */
function optionalMouseModifiers(data: Record<string, JsonValue>): [] | [number] {
  return data.modifiers === undefined
    ? []
    : [browserGestureKeySchema.shape.modifiers.parse(data.modifiers)];
}

/** Retain known tab positions across unordered CDP snapshots; append newly discovered pages. */
async function orderedTargets(owned: OwnedRuntime): Promise<RuntimeTarget[]> {
  const targets = await owned.runtime.targets();
  const byId = new Map(targets.map((target) => [target.targetId, target]));
  const surviving = owned.tabOrder.filter((targetId) => byId.has(targetId));
  const known = new Set(surviving);
  for (const target of targets) {
    if (!known.has(target.targetId)) {
      surviving.push(target.targetId);
      known.add(target.targetId);
    }
  }
  owned.tabOrder = surviving;
  return surviving.map((targetId) => byId.get(targetId)!);
}

/** Inspection results carry optional fields; the IPC boundary accepts only defined JSON. */
function toJson(value: object): JsonValue {
  return JSON.parse(JSON.stringify(value)) as JsonValue;
}

/** Give each page its own CDP attachment and media state within one Chromium profile. */
async function tabRuntime(owned: OwnedRuntime, targetId: string): Promise<AgentBrowserRuntime> {
  const existing = owned.tabs.get(targetId);
  if (existing) return existing;

  const attaching = (async () => {
    const targets = await owned.runtime.targets();
    if (!targets.some((target) => target.targetId === targetId)) {
      throw new Error("Browser tab is no longer available");
    }
    const runtime = new AgentBrowserRuntime(owned.runtimeOptions);
    try {
      await runtime.attachTarget(targetId);
      return runtime;
    } catch (error) {
      await runtime.shutdown().catch(() => undefined);
      throw error;
    }
  })();
  owned.tabs.set(targetId, attaching);
  try {
    return await attaching;
  } catch (error) {
    if (owned.tabs.get(targetId) === attaching) owned.tabs.delete(targetId);
    throw error;
  }
}

export async function createRuntimeOwner(
  options: RuntimeOwnerOptions = {},
): Promise<RuntimeOwner<OwnedRuntime>> {
  const home = paseoHome();
  const root = join(home, "plugin-data", "shared-browser");
  const runtimeRoot = resolveBrowserRuntimeRoot(home);
  const sessionFilesRoot = join(root, "session-files");
  const ipcDirectory =
    process.platform === "win32"
      ? join(root, "ipc")
      : join(
          "/tmp",
          `paseo-shared-browser-${createHash("sha256").update(root).digest("hex").slice(0, 16)}`,
        );
  const binaryPath =
    process.env.PASEO_SHARED_BROWSER_AGENT_BROWSER_BINARY ??
    join(
      runtimeRoot,
      "node_modules",
      ".bin",
      process.platform === "win32" ? "agent-browser.exe" : "agent-browser",
    );
  const executablePath =
    process.env.PASEO_SHARED_BROWSER_CHROMIUM_EXECUTABLE ??
    join(runtimeRoot, "chromium", process.platform === "win32" ? "chrome.exe" : "chrome");
  return {
    videoSettings: () => readVideoSettings(root),
    setVideoEnabled: (enabled) => writeVideoEnabled(root, enabled),
    videoLaunched: (owned) => owned.runtimeOptions.nativeVideo === true,
    async create(workspaceId) {
      const hash = createHash("sha256").update(workspaceId).digest("hex");
      // Explicit headed mode uses the caller's real display. An opted-in hidden Linux mode
      // gets a private virtual mouse so native pointer media survive emulation.
      let display: PrivateVirtualDisplay | null = null;
      let displayNotice: string | null = null;
      const wantsDisplay = options.virtualDisplay ?? process.env.PASEO_SHARED_BROWSER_XVFB === "1";
      if (!options.headed && wantsDisplay) {
        try {
          display = await createPrivateVirtualDisplay();
          if (!display) displayNotice = "Private display unavailable: Xvfb was not found.";
        } catch (error) {
          // The helper has finished cleanup and no Chromium was constructed yet.
          displayNotice = `Private display unavailable: ${
            error instanceof PrivateDisplayError ? error.message : "unexpected startup failure"
          }.`;
        }
        if (displayNotice) {
          // The detached supervisor discards stdio; the notice also reaches the viewer state.
          console.warn(`[shared-browser] ${displayNotice} Using headless mode.`);
        }
      }
      let runtime: AgentBrowserRuntime | null = null;
      try {
        const runtimeOptions: AgentBrowserRuntimeOptions = {
          binaryPath,
          executablePath,
          profilePath: join(root, "profiles", hash),
          ipcDirectory,
          session: `ws-${hash.slice(0, 16)}`,
          initialUrl: options.initialUrl ?? DEFAULT_BROWSER_URL,
          headed: display ? true : (options.headed ?? false),
          nativeVideo: options.nativeVideo ?? (await readVideoSettings(root)).enabled,
          ...(display ? { launchEnvironment: display.launchEnvironment } : {}),
        };
        runtime = new AgentBrowserRuntime(runtimeOptions);
        await runtime.launch();
        display?.assertAvailable();
        const identity = await runtime.identity();
        return {
          runtimeId: randomUUID(),
          runtime,
          rootTargetId: identity.targetId,
          runtimeOptions,
          tabs: new Map(),
          tabOrder: [identity.targetId],
          display,
          displayNotice,
          harRecording: false,
          traceRecording: false,
        };
      } catch (error) {
        let cleanupFailure: unknown = null;
        try {
          await runtime?.shutdown();
        } catch (failure) {
          cleanupFailure = failure;
        } finally {
          await display?.stop();
        }
        // An unconfirmed cleanup must not hide why creation failed.
        if (cleanupFailure)
          throw new AggregateError(
            [error, cleanupFailure],
            `Runtime creation failed (${error instanceof Error ? error.message : String(error)}) and its cleanup was not confirmed`,
          );
        throw error;
      }
    },
    async request(owned, operation, input) {
      owned.display?.assertAvailable();
      const data =
        input && typeof input === "object" && !Array.isArray(input)
          ? (input as Record<string, JsonValue>)
          : {};
      if (operation === "tabs.list") {
        return (await orderedTargets(owned)).map(({ targetId, title, url }) => ({
          targetId,
          title,
          url,
        }));
      }
      if (operation === "tabs.create") {
        if ((await orderedTargets(owned)).length >= MAX_BROWSER_TABS)
          throw new Error("Browser tab limit reached");
        const targetId = await owned.runtime.createTarget();
        owned.tabOrder.push(targetId);
        return { targetId };
      }
      if (operation === "tabs.close") {
        const targetId = String(data.targetId);
        const targets = await orderedTargets(owned);
        if (!targets.some((target) => target.targetId === targetId)) {
          throw new Error("Browser tab is no longer available");
        }
        if (targets.length <= 1) {
          throw new Error("The last browser tab cannot be closed");
        }
        const controller = owned.tabs.get(targetId);
        if (controller) await (await controller).shutdown();
        if (owned.rootTargetId === targetId) {
          const successor = targets.find((target) => target.targetId !== targetId)!;
          await owned.runtime.selectTarget(successor.targetId, false);
          owned.rootTargetId = successor.targetId;
        }
        await owned.runtime.closeTarget(targetId);
        // Target.closeTarget can acknowledge before Chromium drops the page from
        // its target list. Success requires observing its absence; the close is
        // never replayed, and exhaustion is reported rather than assumed.
        let gone = false;
        for (let attempt = 0; attempt < 20 && !gone; attempt++) {
          gone = !(await owned.runtime.targets()).some((target) => target.targetId === targetId);
          if (gone) break;
          const { promise, resolve } = Promise.withResolvers<void>();
          setTimeout(resolve, 50);
          await promise;
        }
        owned.tabs.delete(targetId);
        if (!gone) throw new CdpUnknownOutcomeError("Browser tab close could not be confirmed");
        owned.tabOrder = owned.tabOrder.filter((id) => id !== targetId);
        await rm(join(sessionFilesRoot, owned.runtimeId, targetId), {
          recursive: true,
          force: true,
        });
        return null;
      }
      // The recording belongs to the browser session, not to a tab, so it never attaches a tab runtime.
      if (operation === "har.start") {
        if (owned.harRecording)
          throw new Error("A HAR recording is already running; stop it first");
        const { content } = harStartInputSchema.parse(data);
        await owned.runtime.harStart(content);
        owned.harRecording = true;
        return { recording: true, content };
      }
      if (operation === "har.stop") {
        if (!owned.harRecording) throw new Error("No HAR recording is running; start one first");
        const { name } = harStopInputSchema.parse(data);
        const directory = join(sessionFilesRoot, owned.runtimeId);
        await mkdir(directory, { recursive: true, mode: 0o700 });
        const fileName = name ?? `recording-${Date.now()}`;
        const path = join(directory, fileName.endsWith(".har") ? fileName : `${fileName}.har`);
        const requests = await owned.runtime.harStop(path);
        owned.harRecording = false;
        return { path, requests };
      }
      if (operation === "trace.start") {
        if (owned.traceRecording) throw new Error("A trace is already running; stop it first");
        await owned.runtime.traceStart();
        owned.traceRecording = true;
        return { recording: true };
      }
      if (operation === "trace.stop") {
        if (!owned.traceRecording) throw new Error("No trace is running; start one first");
        const { name } = harStopInputSchema.parse(data);
        const directory = join(sessionFilesRoot, owned.runtimeId);
        await mkdir(directory, { recursive: true, mode: 0o700 });
        const fileName = name ?? `trace-${Date.now()}`;
        const path = join(directory, fileName.endsWith(".json") ? fileName : `${fileName}.json`);
        await owned.runtime.traceStop(path);
        owned.traceRecording = false;
        return { path, bytes: (await stat(path)).size };
      }
      const targetId = typeof data.targetId === "string" ? data.targetId : null;
      // Keep the launch page on its original CDP session. A second session on
      // the same target can reset emulation and interrupt its video source.
      const runtime =
        targetId && (targetId !== owned.rootTargetId || owned.tabs.has(targetId))
          ? await tabRuntime(owned, targetId)
          : owned.runtime;
      const gestureId = typeof data.gestureId === "string" ? data.gestureId : undefined;
      switch (operation) {
        case "identity": {
          const identity = await runtime.identity();
          return {
            ...identity,
            ...(owned.displayNotice ? { displayNotice: owned.displayNotice } : {}),
          } as unknown as JsonValue;
        }
        case "state":
          if (data.timeoutMs === undefined) return runtime.state() as unknown as JsonValue;
          if (typeof data.timeoutMs !== "number")
            throw new Error("Invalid browser metadata timeout");
          return runtime.state({ timeoutMs: data.timeoutMs }) as unknown as JsonValue;
        case "navigate":
          await runtime.navigate(String(data.url));
          return null;
        case "back":
          await runtime.back();
          return null;
        case "forward":
          await runtime.forward();
          return null;
        case "reload":
          await runtime.reload();
          return null;
        case "emulate":
          await runtime.emulate(data as unknown as BrowserViewport);
          return null;
        case "capture.density":
          await runtime.setCaptureDensity(Number(data.density), Number(data.deviceScaleFactor));
          return null;
        case "screencast.start":
          await runtime.startScreencast(Number(data.quality));
          return null;
        case "screencast.stop":
          await runtime.stopScreencast();
          return null;
        case "video.read":
          return (await runtime.readVideo({
            quality: data.quality === "low" || data.quality === "medium" ? data.quality : "high",
            streamId: typeof data.streamId === "string" ? data.streamId : null,
            requestKeyFrame: data.requestKeyFrame === true,
            ...(data.bitrate === undefined
              ? {}
              : { bitrate: videoBitrateSchema.parse(data.bitrate) }),
            ...(data.fps === undefined ? {} : { fps: videoFrameRateSchema.parse(data.fps) }),
            afterSequence: Number(data.afterSequence ?? 0),
            waitMs: Number(data.waitMs ?? 250),
          })) as unknown as JsonValue;
        case "video.stop":
          await runtime.stopVideo();
          return null;
        case "video.invalidate":
          runtime.invalidateQueuedVideoFrames();
          return null;
        case "inspect.snapshot":
          return toJson(await runtime.snapshot(snapshotInputSchema.parse(data)));
        case "inspect.logs":
          return toJson(
            await runtime.logs(
              logsInputSchema.parse(data),
              join(sessionFilesRoot, owned.runtimeId, targetId ?? owned.rootTargetId),
            ),
          );
        case "inspect.select": {
          const { ref, values } = selectRefInputSchema.parse(data);
          return toJson(await runtime.selectOption(ref, values));
        }
        case "inspect.screenshot":
          return toJson(
            await runtime.screenshot(
              screenshotInputSchema.parse(data),
              join(sessionFilesRoot, owned.runtimeId),
            ),
          );
        case "inspect.storage":
          return toJson(await runtime.storage(storageInputSchema.parse(data)));
        case "inspect.performance":
          return toJson(await runtime.performance());
        case "wait.check":
          return toJson(await runtime.checkWait(waitForInputSchema.parse(data)));
        case "dialog.status": {
          const dialog = runtime.dialog();
          return dialog ? toJson(dialog) : null;
        }
        case "dialog.handle": {
          const { action, promptText } = dialogInputSchema.parse(data);
          await runtime.handleDialog(action === "accept", promptText);
          return null;
        }
        case "inspect.resolve":
          return toJson(await runtime.resolveRef(elementRefSchema.parse(data.ref)));
        case "inspect.focus":
          await runtime.focusRefForFill(elementRefSchema.parse(data.ref));
          return null;
        case "inspect.evaluate":
          return toJson(await runtime.evaluate(evaluateInputSchema.parse(data)));
        case "frame":
          return (await runtime.frame(
            Number(data.maxBytes),
            Number(data.quality),
            Number(data.waitMs),
          )) as unknown as JsonValue;
        case "mouse.move":
          await runtime.mouseMove(
            Number(data.x),
            Number(data.y),
            gestureId,
            ...optionalMouseModifiers(data),
          );
          return null;
        case "mouse.down":
          await runtime.mouseDown(
            Number(data.x),
            Number(data.y),
            String(data.button) as "left" | "middle" | "right",
            Number(data.clickCount),
            gestureId,
            ...optionalMouseModifiers(data),
          );
          return null;
        case "mouse.up":
          await runtime.mouseUp(
            Number(data.x),
            Number(data.y),
            String(data.button) as "left" | "middle" | "right",
            Number(data.clickCount),
            gestureId,
            ...optionalMouseModifiers(data),
          );
          return null;
        case "mouse.wheel":
          await runtime.wheel(
            Number(data.x),
            Number(data.y),
            Number(data.deltaX),
            Number(data.deltaY),
            gestureId,
            ...optionalMouseModifiers(data),
          );
          return null;
        case "mouse.leave":
          if (!gestureId) throw new Error("Gesture identity is required");
          await runtime.mouseLeave(gestureId);
          return null;
        case "input.begin":
          if (!gestureId) throw new Error("Gesture identity is required");
          if (typeof data.expectedInputGeneration !== "string") {
            throw new Error("Expected native input generation is required");
          }
          await runtime.beginLiveInput(gestureId, data.expectedInputGeneration);
          return null;
        case "input.check":
          if (!gestureId) throw new Error("Gesture identity is required");
          await runtime.assertLiveInput(gestureId);
          return null;
        case "input.end":
          if (!gestureId) throw new Error("Gesture identity is required");
          await runtime.endLiveInput(gestureId);
          return null;
        case "cursor":
          if (!gestureId) throw new Error("Gesture identity is required");
          return runtime.cursorAt(Number(data.x), Number(data.y), gestureId);
        case "touch": {
          if (!gestureId || !Array.isArray(data.points) || data.points.length > 5)
            throw new Error("Invalid touch input");
          const points = data.points.map((value) => {
            if (!value || typeof value !== "object" || Array.isArray(value))
              throw new Error("Invalid touch point");
            const id = value.id;
            if (
              typeof id !== "number" ||
              typeof value.x !== "number" ||
              typeof value.y !== "number"
            )
              throw new Error("Invalid touch point numbers");
            if (!Number.isSafeInteger(id) || id < 0 || id > 2_147_483_647)
              throw new Error("Invalid touch identifier");
            return { x: Number(value.x), y: Number(value.y), id };
          });
          if (new Set(points.map((point) => point.id)).size !== points.length)
            throw new Error("Duplicate touch identifiers");
          const type = data.type;
          if (type !== "start" && type !== "move" && type !== "end" && type !== "cancel")
            throw new Error("Invalid touch phase");
          if ((type === "end" || type === "cancel") !== (points.length === 0))
            throw new Error("Invalid touch phase points");
          const nativeType =
            type === "start"
              ? "touchStart"
              : type === "move"
                ? "touchMove"
                : type === "end"
                  ? "touchEnd"
                  : "touchCancel";
          await runtime.touch(nativeType, points, gestureId);
          return null;
        }
        case "input.key":
          if (!gestureId) throw new Error("Gesture identity is required");
          await runtime.dispatchKey(browserGestureKeySchema.parse(data.event), gestureId);
          return null;
        case "input.text":
          if (
            !gestureId ||
            typeof data.text !== "string" ||
            data.text.length < 1 ||
            data.text.length > 16_000
          ) {
            throw new Error("Invalid committed text input");
          }
          await runtime.insertText(data.text, gestureId);
          return null;
        case "text.insert":
          await runtime.insertText(String(data.text), gestureId);
          return null;
        case "key.down": {
          const { key, code } = agentKeyIdentity(String(data.key));
          await runtime.keyDown(key, code, gestureId);
          return null;
        }
        case "key.up": {
          const { key, code } = agentKeyIdentity(String(data.key));
          await runtime.keyUp(key, code, gestureId);
          return null;
        }
        default:
          throw new Error(`Unknown browser runtime operation: ${operation}`);
      }
    },
    async stop(owned) {
      try {
        await Promise.allSettled(
          [...owned.tabs.values()].map(async (controller) =>
            (await controller).shutdown().catch(() => undefined),
          ),
        );
        await owned.runtime.shutdown();
      } finally {
        await Promise.all([
          rm(join(sessionFilesRoot, owned.runtimeId), { recursive: true, force: true }),
          owned.display?.stop(),
        ]);
      }
    },
  };
}
