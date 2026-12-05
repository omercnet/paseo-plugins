import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import { logsInputSchema, snapshotInputSchema } from "../shared/agent-inspect";
import type { CdpSession } from "./cdp";
import { PageInspector, RefError } from "./page-inspector";
import { parseRuntimeRequest, RUNTIME_PROTOCOL_VERSION } from "./runtime-protocol";

type Handler = (params: Record<string, unknown>) => unknown;

/** A CDP session whose methods are scripted and whose events are emitted by the test. */
function fakePage(handlers: Record<string, Handler> = {}) {
  const emitter = new EventEmitter();
  const calls: string[] = [];
  const page = {
    on: emitter.on.bind(emitter),
    send: async (method: string, params: Record<string, unknown> = {}) => {
      calls.push(method);
      return handlers[method]?.(params) ?? {};
    },
  } as unknown as CdpSession;
  return { page, emit: emitter.emit.bind(emitter), calls };
}

const ax = (nodeId: string, role: string, name: string, extra: Record<string, unknown> = {}) => ({
  nodeId,
  role: { value: role },
  name: { value: name },
  ...extra,
});

const TREE = [
  ax("1", "RootWebArea", "Shop", { childIds: ["2", "3", "6", "8"] }),
  ax("2", "heading", "Cart", {
    childIds: ["20"],
    backendDOMNodeId: 12,
    properties: [{ name: "level", value: { value: 2 } }],
  }),
  ax("20", "StaticText", "Cart"),
  ax("3", "generic", "", { childIds: ["4", "5"] }),
  ax("4", "StaticText", "Total: $5"),
  ax("5", "button", "Pay", { backendDOMNodeId: 15, childIds: ["50"] }),
  ax("50", "StaticText", "Pay"),
  ax("6", "textbox", "Coupon", {
    backendDOMNodeId: 16,
    value: { value: "SAVE10" },
    properties: [{ name: "required", value: { value: true } }],
  }),
  ax("7", "button", "Hidden", { ignored: true, backendDOMNodeId: 17 }),
  ax("8", "checkbox", "Gift", {
    backendDOMNodeId: 18,
    properties: [{ name: "checked", value: { value: false } }],
  }),
];

describe("PageInspector.snapshot", () => {
  const options = snapshotInputSchema.parse({});

  it("renders roles, states and refs, collapsing text that a name already carries", async () => {
    const { page } = fakePage({ "Accessibility.getFullAXTree": () => ({ nodes: TREE }) });
    const inspector = new PageInspector();
    const result = await inspector.snapshot(page, options);
    expect(result.text).toBe(
      [
        '- document "Shop"',
        '  - heading "Cart" [level=2] [ref=e1]',
        '  - text "Total: $5"',
        '  - button "Pay" [ref=e2]',
        '  - textbox "Coupon" [required] value="SAVE10" [ref=e3]',
        '  - checkbox "Gift" [checked=false] [ref=e4]',
      ].join("\n"),
    );
    expect(result).toMatchObject({ refCount: 4, truncated: false });
  });

  it("lists only actionable elements and reuses refs across snapshots", async () => {
    const { page } = fakePage({ "Accessibility.getFullAXTree": () => ({ nodes: TREE }) });
    const inspector = new PageInspector();
    await inspector.snapshot(page, options);
    const compact = await inspector.snapshot(
      page,
      snapshotInputSchema.parse({ interactiveOnly: true }),
    );
    expect(compact.text).toBe(
      [
        '- button "Pay" [ref=e2]',
        '- textbox "Coupon" [required] value="SAVE10" [ref=e3]',
        '- checkbox "Gift" [checked=false] [ref=e4]',
      ].join("\n"),
    );
  });

  it("scopes to a ref and reports truncation instead of cutting a line", async () => {
    const { page } = fakePage({ "Accessibility.getFullAXTree": () => ({ nodes: TREE }) });
    const inspector = new PageInspector();
    await inspector.snapshot(page, options);
    const scoped = await inspector.snapshot(page, snapshotInputSchema.parse({ ref: "e2" }));
    expect(scoped.text).toBe('- button "Pay" [ref=e2]');
    const small = await inspector.snapshot(page, { ...options, maxChars: 40 });
    expect(small.truncated).toBe(true);
    expect(small.text).toMatch(/more node\(s\) omitted/);
    await expect(
      inspector.snapshot(page, snapshotInputSchema.parse({ ref: "e77" })),
    ).rejects.toThrow(RefError);
  });

  it("forgets refs when the main document navigates", async () => {
    const { page, emit } = fakePage({ "Accessibility.getFullAXTree": () => ({ nodes: TREE }) });
    const inspector = new PageInspector();
    await inspector.bind(page);
    await inspector.snapshot(page, options);
    emit("Page.frameNavigated", { frame: { url: "http://x/child", parentId: "p" } });
    await expect(inspector.resolveRef(page, "e2")).rejects.not.toThrow(/Unknown ref/);
    emit("Page.frameNavigated", { frame: { url: "http://x/next" } });
    await expect(inspector.resolveRef(page, "e2")).rejects.toThrow(/Unknown ref e2/);
  });
});

describe("PageInspector.resolveRef", () => {
  it("rejects a ref whose element changed and clicks the visible part of a partly offscreen one", async () => {
    let name = "Pay";
    const { page } = fakePage({
      "Accessibility.getFullAXTree": () => ({ nodes: TREE }),
      "Accessibility.getPartialAXTree": () => ({ nodes: [ax("5", "button", name)] }),
      "DOM.getContentQuads": () => ({ quads: [[90, 10, 150, 10, 150, 30, 90, 30]] }),
      "Page.getLayoutMetrics": () => ({
        cssVisualViewport: { clientWidth: 100, clientHeight: 200 },
      }),
    });
    const inspector = new PageInspector();
    await inspector.snapshot(page, snapshotInputSchema.parse({}));
    await expect(inspector.resolveRef(page, "e2")).resolves.toEqual({
      x: 95,
      y: 20,
      role: "button",
      name: "Pay",
    });
    name = "Pay later";
    await expect(inspector.resolveRef(page, "e2")).rejects.toThrow(/stale/);
  });
});

describe("PageInspector.logs", () => {
  async function bound() {
    const fake = fakePage();
    const inspector = new PageInspector();
    await inspector.bind(fake.page);
    return { ...fake, inspector };
  }
  const arg = (value: unknown) => ({ type: typeof value, value });

  it("records console, exception and network activity and filters failures", async () => {
    const { inspector, emit } = await bound();
    emit("Runtime.consoleAPICalled", { type: "log", args: [arg("hello"), arg(2)] });
    emit("Runtime.consoleAPICalled", { type: "error", args: [arg("bad")] });
    emit("Runtime.exceptionThrown", {
      exceptionDetails: {
        text: "Uncaught",
        exception: { type: "object", description: "Error: boom" },
        lineNumber: 3,
      },
    });
    emit("Network.requestWillBeSent", {
      requestId: "r1",
      timestamp: 1,
      type: "Fetch",
      request: { url: "http://x/ok", method: "GET" },
    });
    emit("Network.responseReceived", { requestId: "r1", response: { status: 200 } });
    emit("Network.loadingFinished", { requestId: "r1", timestamp: 1.25 });
    emit("Network.requestWillBeSent", {
      requestId: "r2",
      timestamp: 2,
      request: { url: "http://x/gone", method: "POST" },
    });
    emit("Network.responseReceived", { requestId: "r2", response: { status: 500 } });
    emit("Network.loadingFinished", { requestId: "r2", timestamp: 2.1 });

    const all = inspector.logs(logsInputSchema.parse({}));
    expect(all.entries.map((entry) => entry.kind)).toEqual([
      "console",
      "console",
      "exception",
      "network",
      "network",
    ]);
    expect(all.entries[0]?.text).toBe("hello 2");
    expect(all.entries[3]).toMatchObject({ status: 200, durationMs: 250, pending: false });

    const errors = inspector.logs(logsInputSchema.parse({ kind: "errors" }));
    expect(errors.entries.map((entry) => entry.text ?? entry.url)).toEqual([
      "bad",
      "Error: boom",
      "http://x/gone",
    ]);
    const next = inspector.logs(logsInputSchema.parse({ sinceId: all.latestId }));
    expect(next.entries).toEqual([]);
    expect(
      inspector.logs(logsInputSchema.parse({ kind: "network", urlContains: "ok" })).entries,
    ).toHaveLength(1);
  });

  it("evicts the oldest entries beyond the cap and counts them", async () => {
    const { inspector, emit } = await bound();
    for (let index = 0; index < 1_005; index++)
      emit("Runtime.consoleAPICalled", { type: "log", args: [arg(index)] });
    const result = inspector.logs(logsInputSchema.parse({ limit: 500 }));
    expect(result.dropped).toBe(5);
    expect(result.latestId).toBe(1_005);
    expect(result.entries).toHaveLength(500);
    expect(result.entries.at(-1)?.text).toBe("1004");
  });

  it("reports a capture failure rather than silent emptiness", async () => {
    const fake = fakePage({
      "Network.enable": () => {
        throw new Error("denied");
      },
    });
    const inspector = new PageInspector();
    await inspector.bind(fake.page);
    expect(inspector.logs(logsInputSchema.parse({})).captureError).toMatch(/denied/);
  });
});

describe("PageInspector.evaluate", () => {
  const input = { expression: "x", awaitPromise: true, timeoutMs: 1_000 };

  it("serializes objects by value without evaluating twice", async () => {
    let evaluations = 0;
    const { page } = fakePage({
      "Runtime.evaluate": () => {
        evaluations += 1;
        return { result: { type: "object", objectId: "o1" } };
      },
      "Runtime.callFunctionOn": () => ({ result: { type: "object", value: { a: [1] } } }),
    });
    const result = await new PageInspector().evaluate(page, input);
    expect(result).toMatchObject({ ok: true, type: "object" });
    expect(JSON.parse(result.text)).toEqual({ a: [1] });
    expect(evaluations).toBe(1);
  });

  it("falls back to the description when a value cannot be serialized, and reports exceptions", async () => {
    const { page } = fakePage({
      "Runtime.evaluate": () => ({
        result: { type: "object", objectId: "o1", description: "Window" },
      }),
      "Runtime.callFunctionOn": () => {
        throw new Error("Object reference chain is too long");
      },
    });
    expect((await new PageInspector().evaluate(page, input)).text).toBe("Window");
    const thrown = fakePage({
      "Runtime.evaluate": () => ({
        result: { type: "object" },
        exceptionDetails: {
          text: "Uncaught",
          exception: { type: "object", description: "TypeError: x" },
        },
      }),
    });
    expect(await new PageInspector().evaluate(thrown.page, input)).toMatchObject({
      ok: false,
      text: "TypeError: x",
    });
  });

  it("truncates oversized results", async () => {
    const { page } = fakePage({
      "Runtime.evaluate": () => ({ result: { type: "string", value: "y".repeat(90_000) } }),
    });
    const result = await new PageInspector().evaluate(page, input);
    expect(result.truncated).toBe(true);
    expect(result.text).toHaveLength(80_000);
  });
});

describe("agent request parsing", () => {
  it.each([
    "snapshot",
    "logs",
    "evaluate",
    "click-ref",
    "fill-ref",
    "tabs.list",
    "tabs.create",
    "tabs.select",
    "tabs.close",
  ])("accepts agent operation %s", (operation) => {
    expect(
      parseRuntimeRequest({
        id: "1",
        version: RUNTIME_PROTOCOL_VERSION,
        method: "agent.request",
        ticket: "t",
        operation,
        input: {},
      }),
    ).toMatchObject({ operation });
  });
});
