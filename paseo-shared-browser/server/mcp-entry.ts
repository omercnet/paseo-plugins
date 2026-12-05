import { homedir } from "node:os";
import { join } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import {
  clickRefInputSchema,
  EVALUATE_ENV,
  evaluateInputSchema,
  fillRefInputSchema,
  HAR_RECORDING_ENV,
  harStartInputSchema,
  harStopInputSchema,
  logsInputSchema,
  NETWORK_BODIES_ENV,
  NETWORK_BODY_INLINE_BYTES_ENV,
  snapshotInputSchema,
} from "../shared/agent-inspect";
import { browserTabIdSchema } from "../shared/browser";
import { MAX_AGENT_VIEWPORT as MAX_VIEWPORT, MIN_VIEWPORT } from "../shared/viewport-limits";
import type { AgentBrowserOperation, JsonValue } from "./runtime-protocol";
import { resolveSupervisorPaths } from "./supervisor";
import { AgentSupervisorClient } from "./supervisor-client";

const TICKET_ENV = "PASEO_SHARED_BROWSER_TICKET";

const pointSchema = z.object({
  x: z.number().finite().nonnegative(),
  y: z.number().finite().nonnegative(),
  width: z.number().finite().positive().max(16_384),
  height: z.number().finite().positive().max(16_384),
});

const inputEventSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("click"),
    point: pointSchema,
    button: z.enum(["left", "right", "middle"]).default("left"),
    clickCount: z.union([z.literal(1), z.literal(2)]).default(1),
  }),
  z.object({ kind: z.literal("move"), point: pointSchema }),
  z.object({
    kind: z.literal("drag"),
    start: pointSchema,
    end: pointSchema,
    button: z.enum(["left", "right", "middle"]).default("left"),
  }),
  z.object({
    kind: z.literal("scroll"),
    point: pointSchema,
    deltaX: z.number().finite().min(-4_000).max(4_000),
    deltaY: z.number().finite().min(-4_000).max(4_000),
  }),
  z.object({ kind: z.literal("type"), text: z.string().min(1).max(4_000) }),
  z.object({
    kind: z.literal("key"),
    key: z.enum([
      "Enter",
      "Tab",
      "Backspace",
      "Delete",
      "Escape",
      "ArrowUp",
      "ArrowDown",
      "ArrowLeft",
      "ArrowRight",
      "Home",
      "End",
      "PageUp",
      "PageDown",
      "Space",
    ]),
  }),
]);

function paseoHome(): string {
  return process.env.PASEO_HOME ?? join(homedir(), ".paseo");
}

function asObject(value: JsonValue): Record<string, JsonValue> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Shared Browser supervisor returned an invalid response");
  return value;
}

function textResult(value: JsonValue) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }],
  };
}

async function main(): Promise<void> {
  const ticket = process.env[TICKET_ENV];
  if (!ticket) throw new Error(`${TICKET_ENV} is required`);
  const client = new AgentSupervisorClient({
    ticket,
    paths: resolveSupervisorPaths(paseoHome()),
  });
  await client.open();

  const server = new McpServer({
    name: "paseo-shared-browser",
    version: "0.2.2",
  });

  server.registerTool(
    "shared_browser_status",
    {
      description: "Read the current shared browser state for this agent's workspace.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async () => textResult(await client.request("status", {})),
  );

  server.registerTool(
    "shared_browser_capture",
    {
      description:
        "Capture the current shared browser frame and state. Capture before sending input.",
      inputSchema: z.object({
        quality: z.enum(["low", "medium", "high"]).default("medium"),
      }),
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async ({ quality }) => {
      const result = await client.request("capture", { quality });
      const data = asObject(result);
      const frame = data.frame;
      const content: Array<
        { type: "text"; text: string } | { type: "image"; data: string; mimeType: string }
      > = [{ type: "text", text: JSON.stringify(data.state ?? null, null, 2) }];
      if (frame && typeof frame === "object" && !Array.isArray(frame)) {
        const image = frame as Record<string, JsonValue>;
        if (typeof image.dataBase64 === "string" && typeof image.mimeType === "string")
          content.push({
            type: "image",
            data: image.dataBase64,
            mimeType: image.mimeType,
          });
      }
      return { content };
    },
  );

  server.registerTool(
    "shared_browser_tabs",
    {
      description: "List tabs in this agent's workspace and identify this agent's selected tab.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async () => textResult(await client.request("tabs.list", {})),
  );

  server.registerTool(
    "shared_browser_tab_open",
    {
      description: "Open and select a new tab in the shared browser profile for this agent only.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    async () => textResult(await client.request("tabs.create", {})),
  );

  server.registerTool(
    "shared_browser_tab_select",
    {
      description:
        "Select an existing tab for this agent only. Capture its current frame before sending input.",
      inputSchema: z.object({ tabId: browserTabIdSchema }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    async ({ tabId }) => textResult(await client.request("tabs.select", { tabId })),
  );

  server.registerTool(
    "shared_browser_tab_close",
    {
      description:
        "Close this agent's selected and controlled tab for every viewer. Other tabs remain open.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false },
    },
    async () => textResult(await client.request("tabs.close", {})),
  );

  server.registerTool(
    "shared_browser_acquire_control",
    {
      description:
        "Acquire browser control if no human or other viewer currently holds it. Forced takeover is unavailable.",
      inputSchema: z.object({}),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
      },
    },
    async () => textResult(await client.request("acquire-control", {})),
  );

  server.registerTool(
    "shared_browser_release_control",
    {
      description: "Release this agent's browser control lease.",
      inputSchema: z.object({}),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
      },
    },
    async () => textResult(await client.request("release-control", {})),
  );
  server.registerTool(
    "shared_browser_navigate",
    {
      description: "Navigate the shared browser using the agent's current observed state.",
      inputSchema: z.object({
        action: z.discriminatedUnion("kind", [
          z.object({
            kind: z.literal("goto"),
            url: z.string().trim().min(1).max(8_192),
          }),
          z.object({ kind: z.literal("back") }),
          z.object({ kind: z.literal("forward") }),
          z.object({ kind: z.literal("reload") }),
        ]),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
      },
    },
    async ({ action }) =>
      textResult(
        await client.request("navigate", {
          action: action as unknown as JsonValue,
        }),
      ),
  );

  server.registerTool(
    "shared_browser_input",
    {
      description:
        "Send one input event using the exact frame returned by the latest capture. Stale frames are rejected.",
      inputSchema: z.object({ event: inputEventSchema }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
      },
    },
    async ({ event }) =>
      textResult(await client.request("input", { event: event as unknown as JsonValue })),
  );

  server.registerTool(
    "shared_browser_viewport",
    {
      description: "Resize the shared browser viewport using the agent's current observed state.",
      inputSchema: z.object({
        width: z.number().int().min(MIN_VIEWPORT.width).max(MAX_VIEWPORT.width),
        height: z.number().int().min(MIN_VIEWPORT.height).max(MAX_VIEWPORT.height),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
      },
    },
    async (viewport) =>
      textResult(
        await client.request("viewport", {
          viewport: viewport as unknown as JsonValue,
        }),
      ),
  );

  const requestWith = async (operation: AgentBrowserOperation, input: object) =>
    asObject(await client.request(operation, input as unknown as JsonValue));

  server.registerTool(
    "shared_browser_snapshot",
    {
      description:
        "Read the page as an accessibility tree (roles, names, values, states) without a screenshot. Interactive elements carry [ref=eN] handles for click_ref and fill_ref. Refs stay valid until the document navigates. Pass ref to scope to a subtree, interactiveOnly for a compact action list. Cross-origin iframes are not included.",
      inputSchema: snapshotInputSchema,
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async (input) => {
      const data = await requestWith("snapshot", input);
      const snapshot = asObject(data.result ?? null);
      return {
        content: [
          { type: "text" as const, text: JSON.stringify(data.state ?? null, null, 2) },
          { type: "text" as const, text: String(snapshot.text ?? "") },
        ],
      };
    },
  );

  const bodiesAllowed = process.env[NETWORK_BODIES_ENV] === "1";
  const bodyInlineBytes = logsInputSchema.shape.bodyInlineBytes.parse(
    process.env[NETWORK_BODY_INLINE_BYTES_ENV] === undefined
      ? undefined
      : Number(process.env[NETWORK_BODY_INLINE_BYTES_ENV]),
  );
  const logsDescription =
    "Read buffered page activity: console messages, uncaught exceptions, browser log entries and network requests (method, url, status, timing). kind=errors returns only failures. Use sinceId with the returned latestId to read only new entries, and requestId (from a network entry) to read one request. Network entries show their state at read time.";
  server.registerTool(
    "shared_browser_logs",
    {
      description: bodiesAllowed
        ? `${logsDescription} includeBodies=true adds the request and response bodies of finished network entries. A body of at most ${bodyInlineBytes} bytes is returned as requestBody/responseBody text. A larger body, and any binary body, is saved to a file instead: the entry then has requestBodyFile/responseBodyFile (an absolute path) and the body size in requestBodyBytes/responseBodyBytes, and you read the file with your file tools. The files are deleted when the browser session ends. Bodies can hold credentials and personal data, so narrow with requestId or urlContains first.`
        : `${logsDescription} No headers or bodies.`,
      inputSchema: bodiesAllowed
        ? logsInputSchema.omit({ bodyInlineBytes: true })
        : logsInputSchema.omit({ includeBodies: true, bodyInlineBytes: true }),
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async (input) =>
      textResult(
        (await requestWith("logs", bodiesAllowed ? { ...input, bodyInlineBytes } : input)).result ??
          null,
      ),
  );

  if (process.env[HAR_RECORDING_ENV] === "1") {
    server.registerTool(
      "shared_browser_har_start",
      {
        description: `Start recording the shared browser's network traffic, across all tabs, as a HAR file. Use it when the user is about to walk through a flow themselves, then call shared_browser_har_stop when they are done. ${
          bodiesAllowed ? "Text response bodies are embedded." : "Response bodies are not embedded."
        } The HAR holds request and response headers, including cookies and tokens, so treat the file as sensitive. Only one recording runs at a time.`,
        inputSchema: harStartInputSchema.omit({ content: true }),
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
      },
      async () =>
        textResult(
          (await requestWith("har-start", { content: bodiesAllowed ? "text" : "none" })).result ??
            null,
        ),
    );

    server.registerTool(
      "shared_browser_har_stop",
      {
        description:
          "Stop the HAR recording and save it to a file. Returns the file's absolute path and how many requests it holds; read or copy the file with your file tools. The file is deleted when the browser session ends, so copy it if it should outlive the session. name sets the file name (letters, digits, '.', '_' and '-', without the .har extension).",
        inputSchema: harStopInputSchema,
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
      },
      async (input) => textResult((await requestWith("har-stop", input)).result ?? null),
    );
  }

  server.registerTool(
    "shared_browser_click_ref",
    {
      description:
        "Click the element with a ref from the latest snapshot. Requires browser control. Fails if the ref is stale or the page navigated; take a new snapshot then.",
      inputSchema: clickRefInputSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    async (input) => textResult(await requestWith("click-ref", input)),
  );

  server.registerTool(
    "shared_browser_fill_ref",
    {
      description:
        "Replace the contents of the text field with a ref from the latest snapshot. Set submit to press Enter afterwards. Requires browser control.",
      inputSchema: fillRefInputSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    async (input) => textResult(await requestWith("fill-ref", input)),
  );

  if (process.env[EVALUATE_ENV] !== "0") {
    server.registerTool(
      "shared_browser_evaluate",
      {
        description:
          "Evaluate a JavaScript expression in the page's main frame and return the result as text. Awaits promises by default. Can change the page, so it requires browser control and takes a new observation afterwards.",
        inputSchema: evaluateInputSchema,
        annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false },
      },
      async (input) => {
        const data = await requestWith("evaluate", input);
        const evaluated = asObject(data.result ?? null);
        return {
          isError: evaluated.ok !== true,
          content: [
            { type: "text" as const, text: JSON.stringify(data.state ?? null, null, 2) },
            {
              type: "text" as const,
              text: `${evaluated.ok === true ? "" : "Exception: "}${String(evaluated.text ?? "")}${
                evaluated.truncated === true ? "\n[result truncated]" : ""
              }`,
            },
          ],
        };
      },
    );
  }

  const transport = new StdioServerTransport();
  process.once("exit", () => client.disconnect());
  await server.connect(transport);
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
