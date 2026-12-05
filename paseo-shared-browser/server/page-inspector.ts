/**
 * Read-mostly page introspection for one attached tab: console/network/exception ring
 * buffers, an accessibility-tree snapshot with stable element refs, ref resolution to
 * viewport coordinates, and bounded JS evaluation. Everything goes through the tab's CDP
 * session; nothing here grants authority (the policy layer owns leases and freshness).
 */
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  EVALUATE_RESULT_MAX_CHARS,
  type EvaluateInput,
  type LogsInput,
  type SnapshotInput,
} from "../shared/agent-inspect";
import type { CdpSession } from "./cdp";

const MAX_LOG_ENTRIES = 1_000;
const MAX_TEXT_CHARS = 2_000;
const MAX_URL_CHARS = 500;
const MAX_NAME_CHARS = 200;
const MAX_VALUE_CHARS = 200;
const MAX_TREE_DEPTH = 120;
const NETWORK_BUFFER_BYTES = 50_000_000;
const NETWORK_RESOURCE_BYTES = 10_000_000;
const BODIES_INLINE_TOTAL_BYTES = 1_000_000;
const SKIPPED_CONSOLE_TYPES = new Set([
  "clear",
  "startGroup",
  "startGroupCollapsed",
  "endGroup",
  "profile",
  "profileEnd",
  "timeEnd",
]);

/** Roles an agent can act on; they always get a ref. */
const INTERACTIVE_ROLES = new Set([
  "button",
  "link",
  "textbox",
  "searchbox",
  "checkbox",
  "radio",
  "combobox",
  "listbox",
  "option",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "tab",
  "switch",
  "slider",
  "spinbutton",
  "treeitem",
  "DisclosureTriangle",
  "PopUpButton",
  "TextField",
  "ColorWell",
]);
/** Context roles that get a ref (clickable/readable targets) but are not interactive-only. */
const ADDRESSABLE_ROLES = new Set([
  "heading",
  "img",
  "cell",
  "gridcell",
  "columnheader",
  "rowheader",
]);
/** Roles whose accessible name already contains their descendants' text. */
const NAME_FROM_CONTENT_ROLES = new Set([
  "button",
  "link",
  "heading",
  "tab",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "option",
  "checkbox",
  "radio",
  "switch",
  "cell",
  "gridcell",
  "columnheader",
  "rowheader",
  "treeitem",
  "DisclosureTriangle",
]);
const TRANSPARENT_ROLES = new Set(["generic", "none", "presentation", "GenericContainer"]);
const ALWAYS_STATE_PROPERTIES = new Set(["checked", "pressed", "expanded", "selected"]);
const TRUE_ONLY_PROPERTIES = new Set(["disabled", "required", "readonly", "invalid", "focused"]);

export interface PageLogEntry {
  id: number;
  at: string;
  kind: "console" | "exception" | "log" | "network" | "navigation";
  level?: string;
  text?: string;
  url?: string;
  line?: number;
  requestId?: string;
  method?: string;
  resourceType?: string;
  status?: number;
  mimeType?: string;
  failed?: string;
  durationMs?: number;
  fromCache?: boolean;
  pending?: boolean;
  requestBody?: string;
  responseBody?: string;
  /** Absolute path of a body saved to a file because it was over the inline limit or binary. */
  requestBodyFile?: string;
  responseBodyFile?: string;
  requestBodyBytes?: number;
  responseBodyBytes?: number;
  /** Why a body could not be read (for example, the browser no longer holds it). */
  bodyUnavailable?: string;
}

export interface LogsResult {
  entries: PageLogEntry[];
  /** Highest entry id recorded so far; pass it as `sinceId` to read only newer entries. */
  latestId: number;
  /** Entries evicted from the bounded buffer since the tab attached. */
  dropped: number;
  /** Set when a capture domain could not be enabled, so absent entries are not misread as silence. */
  captureError?: string;
}

export interface SnapshotResult {
  text: string;
  nodeCount: number;
  refCount: number;
  truncated: boolean;
}

export interface ResolvedRef {
  x: number;
  y: number;
  role: string;
  name: string;
}

export interface EvaluateResult {
  ok: boolean;
  type: string;
  text: string;
  truncated: boolean;
}

interface RefEntry {
  backendNodeId: number;
  role: string;
  name: string;
}

interface AxProperty {
  name: string;
  value?: { value?: unknown };
}

interface AxNode {
  nodeId: string;
  ignored?: boolean;
  role?: { value?: unknown };
  name?: { value?: unknown };
  value?: { value?: unknown };
  properties?: AxProperty[];
  childIds?: string[];
  backendDOMNodeId?: number;
}

interface RemoteObject {
  type: string;
  subtype?: string;
  value?: unknown;
  unserializableValue?: string;
  description?: string;
  className?: string;
  objectId?: string;
  preview?: ObjectPreview;
}

interface ObjectPreview {
  subtype?: string;
  description?: string;
  overflow?: boolean;
  properties: { name: string; type: string; value?: string }[];
}

interface ExceptionDetails {
  text?: string;
  lineNumber?: number;
  url?: string;
  exception?: RemoteObject;
}

/** A JavaScript dialog (alert, confirm, prompt, beforeunload) holding the page until it is answered. */
export interface PendingDialog {
  type: string;
  message: string;
  defaultPrompt?: string;
  url: string;
}

/** A ref the agent cannot act on; the message tells it how to recover. */
export class RefError extends Error {}

function clip(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max)}…` : value;
}

function clipUrl(value: string): string {
  return value.startsWith("data:") ? "data:…" : clip(value, MAX_URL_CHARS);
}

function asString(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return "";
}

function formatRemoteObject(object: RemoteObject): string {
  if (object.unserializableValue) return object.unserializableValue;
  if (object.subtype === "null") return "null";
  if (object.type === "undefined") return "undefined";
  if ("value" in object) {
    const value = object.value;
    return typeof value === "string" ? value : (JSON.stringify(value) ?? String(value));
  }
  if (object.preview && object.subtype !== "error") return formatPreview(object.preview);
  return object.description ?? object.className ?? object.type;
}

/** Shallow, bounded rendering of an object's own properties as shown in the console. */
function formatPreview(preview: ObjectPreview): string {
  const isArray = preview.subtype === "array";
  const items = preview.properties.map((property) => {
    const value = property.type === "string" ? JSON.stringify(property.value) : property.value;
    return isArray ? value : `${property.name}: ${value}`;
  });
  if (preview.overflow) items.push("…");
  const body = items.join(", ");
  return isArray
    ? `[${body}]`
    : `${preview.description && preview.description !== "Object" ? `${preview.description} ` : ""}{${body}}`;
}

export class PageInspector {
  private readonly entries: PageLogEntry[] = [];
  private readonly inflight = new Map<string, { entry: PageLogEntry; startedAt: number }>();
  private nextEntryId = 1;
  private dropped = 0;
  private captureError: string | undefined;
  private readonly refs = new Map<string, RefEntry>();
  private readonly refByBackendNode = new Map<number, string>();
  private dialog: PendingDialog | null = null;
  private lastNetworkActivity = Date.now();
  private nextRef = 1;

  /** Subscribe to one CDP session's events and start capture. Safe to call per attachment. */
  async bind(page: CdpSession): Promise<void> {
    page.on("Runtime.consoleAPICalled", (event: { type: string; args: RemoteObject[] }) => {
      if (SKIPPED_CONSOLE_TYPES.has(event.type)) return;
      this.record({
        kind: "console",
        level: event.type,
        text: clip(event.args.map(formatRemoteObject).join(" "), MAX_TEXT_CHARS),
      });
    });
    page.on("Runtime.exceptionThrown", (event: { exceptionDetails: ExceptionDetails }) => {
      const details = event.exceptionDetails;
      this.record({
        kind: "exception",
        level: "error",
        text: clip(
          details.exception?.description ?? details.text ?? "Uncaught exception",
          MAX_TEXT_CHARS,
        ),
        ...(details.url ? { url: clipUrl(details.url) } : {}),
        ...(typeof details.lineNumber === "number" ? { line: details.lineNumber + 1 } : {}),
      });
    });
    page.on(
      "Log.entryAdded",
      (event: { entry: { level: string; source: string; text: string; url?: string } }) => {
        const { entry } = event;
        this.record({
          kind: "log",
          level: entry.level === "warning" ? "warning" : entry.level,
          text: clip(`[${entry.source}] ${entry.text}`, MAX_TEXT_CHARS),
          ...(entry.url ? { url: clipUrl(entry.url) } : {}),
        });
      },
    );
    page.on(
      "Network.requestWillBeSent",
      (event: {
        requestId: string;
        timestamp: number;
        type?: string;
        request: { url: string; method: string };
        redirectResponse?: { status: number; mimeType?: string };
      }) => {
        this.lastNetworkActivity = Date.now();
        const previous = this.inflight.get(event.requestId);
        if (previous && event.redirectResponse) {
          previous.entry.status = event.redirectResponse.status;
          previous.entry.pending = false;
          previous.entry.durationMs = Math.round((event.timestamp - previous.startedAt) * 1000);
        }
        const entry = this.record({
          kind: "network",
          requestId: event.requestId,
          method: event.request.method,
          url: clipUrl(event.request.url),
          ...(event.type ? { resourceType: event.type } : {}),
          pending: true,
        });
        this.inflight.set(event.requestId, { entry, startedAt: event.timestamp });
      },
    );
    page.on(
      "Network.responseReceived",
      (event: {
        requestId: string;
        response: { status: number; mimeType?: string; fromDiskCache?: boolean };
      }) => {
        const tracked = this.inflight.get(event.requestId);
        if (!tracked) return;
        tracked.entry.status = event.response.status;
        if (event.response.mimeType) tracked.entry.mimeType = event.response.mimeType;
        if (event.response.fromDiskCache) tracked.entry.fromCache = true;
      },
    );
    page.on("Network.loadingFinished", (event: { requestId: string; timestamp: number }) => {
      this.lastNetworkActivity = Date.now();
      const tracked = this.inflight.get(event.requestId);
      if (!tracked) return;
      tracked.entry.pending = false;
      tracked.entry.durationMs = Math.round((event.timestamp - tracked.startedAt) * 1000);
      this.inflight.delete(event.requestId);
    });
    page.on(
      "Page.javascriptDialogOpening",
      (event: { url: string; message: string; type: string; defaultPrompt?: string }) => {
        this.dialog = {
          type: event.type,
          message: clip(event.message, MAX_TEXT_CHARS),
          ...(event.defaultPrompt
            ? { defaultPrompt: clip(event.defaultPrompt, MAX_TEXT_CHARS) }
            : {}),
          url: clipUrl(event.url),
        };
      },
    );
    page.on("Page.javascriptDialogClosed", () => {
      this.dialog = null;
    });
    page.on(
      "Network.loadingFailed",
      (event: { requestId: string; timestamp: number; errorText: string; canceled?: boolean }) => {
        this.lastNetworkActivity = Date.now();
        const tracked = this.inflight.get(event.requestId);
        if (!tracked) return;
        tracked.entry.pending = false;
        tracked.entry.failed = event.canceled ? `${event.errorText} (canceled)` : event.errorText;
        tracked.entry.durationMs = Math.round((event.timestamp - tracked.startedAt) * 1000);
        this.inflight.delete(event.requestId);
      },
    );
    page.on("Page.frameNavigated", (event: { frame: { url: string; parentId?: string } }) => {
      if (event.frame.parentId) return;
      // Element identity does not survive a new document; same-document changes keep refs.
      this.refs.clear();
      this.refByBackendNode.clear();
      this.record({ kind: "navigation", url: clipUrl(event.frame.url) });
    });
    try {
      await Promise.all([
        page.send("Log.enable"),
        page.send("Network.enable", {
          maxTotalBufferSize: NETWORK_BUFFER_BYTES,
          maxResourceBufferSize: NETWORK_RESOURCE_BYTES,
        }),
      ]);
      this.captureError = undefined;
    } catch (error) {
      this.captureError = `Log/network capture unavailable: ${error instanceof Error ? error.message : String(error)}`;
    }
  }

  private record(entry: Omit<PageLogEntry, "id" | "at">): PageLogEntry {
    const recorded: PageLogEntry = {
      id: this.nextEntryId++,
      at: new Date().toISOString(),
      ...entry,
    };
    this.entries.push(recorded);
    if (this.entries.length > MAX_LOG_ENTRIES) {
      const evicted = this.entries.shift();
      this.dropped += 1;
      if (evicted?.requestId && this.inflight.get(evicted.requestId)?.entry === evicted)
        this.inflight.delete(evicted.requestId);
    }
    return recorded;
  }

  logs(query: LogsInput): LogsResult {
    const wanted = this.entries.filter((entry) => {
      if (entry.id <= query.sinceId) return false;
      if (query.urlContains && !(entry.url ?? "").includes(query.urlContains)) return false;
      if (query.requestId && entry.requestId !== query.requestId) return false;
      if (query.kind === "all") return true;
      if (query.kind === "console")
        return entry.kind === "console" || entry.kind === "exception" || entry.kind === "log";
      if (query.kind === "network") return entry.kind === "network";
      return isErrorEntry(entry);
    });
    return {
      entries: wanted.slice(-query.limit),
      latestId: this.nextEntryId - 1,
      dropped: this.dropped,
      ...(this.captureError ? { captureError: this.captureError } : {}),
    };
  }

  /**
   * Attach request and response bodies to finished network entries. A text body within
   * `inlineBytes` (and the per-call inline budget) is returned in place; anything larger, and
   * every binary body, is written under `directory` and the entry carries its path instead.
   */
  async withBodies(
    page: CdpSession,
    result: LogsResult,
    options: BodyOptions,
  ): Promise<LogsResult> {
    const budget = { bytes: BODIES_INLINE_TOTAL_BYTES };
    const entries: PageLogEntry[] = [];
    for (const entry of result.entries) {
      entries.push(
        hasReadableBody(entry)
          ? { ...entry, ...(await readBodies(page, entry, options, budget)) }
          : entry,
      );
    }
    return { ...result, entries };
  }

  async snapshot(page: CdpSession, options: SnapshotInput): Promise<SnapshotResult> {
    const { nodes } = await page.send<{ nodes: AxNode[] }>("Accessibility.getFullAXTree");
    const byId = new Map(nodes.map((node) => [node.nodeId, node]));
    let roots = nodes.slice(0, 1);
    if (options.ref) {
      const entry = this.requireRef(options.ref);
      const scoped = nodes.find((node) => node.backendDOMNodeId === entry.backendNodeId);
      if (!scoped)
        throw new RefError(`Ref ${options.ref} is no longer on the page; take a new snapshot`);
      roots = [scoped];
    }
    const lines: string[] = [];
    let size = 0;
    let omitted = 0;
    let nodeCount = 0;
    let refCount = 0;
    const emit = (line: string) => {
      if (size + line.length + 1 > options.maxChars) {
        omitted += 1;
        return;
      }
      lines.push(line);
      size += line.length + 1;
    };
    const walk = (node: AxNode, depth: number, suppressText: boolean) => {
      if (depth > MAX_TREE_DEPTH) {
        omitted += 1;
        return;
      }
      const role = asString(node.role?.value);
      const name = asString(node.name?.value).trim();
      const children = () => {
        for (const childId of node.childIds ?? []) {
          const child = byId.get(childId);
          if (child) walk(child, depth, suppressText);
        }
      };
      if (role === "InlineTextBox" || role === "LineBreak") return;
      if (node.ignored || (TRANSPARENT_ROLES.has(role) && !name)) return children();
      nodeCount += 1;
      if (role === "StaticText") {
        if (!suppressText && name && !options.interactiveOnly)
          emit(`${"  ".repeat(depth)}- text ${JSON.stringify(clip(name, MAX_NAME_CHARS))}`);
        return;
      }
      const interactive = INTERACTIVE_ROLES.has(role);
      const addressable = interactive || ADDRESSABLE_ROLES.has(role);
      const hasRef = addressable && node.backendDOMNodeId !== undefined;
      const printed = options.interactiveOnly ? interactive && hasRef : true;
      let childDepth = depth;
      let childSuppress = suppressText;
      if (printed) {
        const ref = hasRef ? this.refFor(node.backendDOMNodeId as number, role, name) : null;
        if (ref) refCount += 1;
        emit(renderLine(role === "RootWebArea" ? "document" : role, name, node, ref, depth));
        childDepth = options.interactiveOnly ? depth : depth + 1;
        childSuppress = suppressText || NAME_FROM_CONTENT_ROLES.has(role);
      }
      for (const childId of node.childIds ?? []) {
        const child = byId.get(childId);
        if (child) walk(child, childDepth, childSuppress);
      }
    };
    for (const root of roots) walk(root, 0, false);
    if (omitted > 0)
      lines.push(
        `… ${omitted} more node(s) omitted; pass ref to scope a subtree, interactiveOnly, or a larger maxChars`,
      );
    return { text: lines.join("\n"), nodeCount, refCount, truncated: omitted > 0 };
  }

  private refFor(backendNodeId: number, role: string, name: string): string {
    const existing = this.refByBackendNode.get(backendNodeId);
    if (existing) {
      this.refs.set(existing, { backendNodeId, role, name });
      return existing;
    }
    const ref = `e${this.nextRef++}`;
    this.refByBackendNode.set(backendNodeId, ref);
    this.refs.set(ref, { backendNodeId, role, name });
    return ref;
  }

  private requireRef(ref: string): RefEntry {
    const entry = this.refs.get(ref);
    if (!entry) throw new RefError(`Unknown ref ${ref}; take a new snapshot`);
    return entry;
  }

  /** Confirm the ref still names the same element, then locate a clickable point inside it. */
  async resolveRef(page: CdpSession, ref: string): Promise<ResolvedRef> {
    const entry = this.requireRef(ref);
    await this.assertUnchanged(page, ref, entry);
    try {
      await page.send("DOM.scrollIntoViewIfNeeded", { backendNodeId: entry.backendNodeId });
    } catch (error) {
      throw new RefError(`Ref ${ref} cannot be scrolled into view: ${describe(error)}`);
    }
    const [{ quads }, metrics] = await Promise.all([
      page.send<{ quads: number[][] }>("DOM.getContentQuads", {
        backendNodeId: entry.backendNodeId,
      }),
      page.send<{ cssVisualViewport: { clientWidth: number; clientHeight: number } }>(
        "Page.getLayoutMetrics",
      ),
    ]);
    const { clientWidth, clientHeight } = metrics.cssVisualViewport;
    for (const quad of quads) {
      const xs = [quad[0], quad[2], quad[4], quad[6]] as number[];
      const ys = [quad[1], quad[3], quad[5], quad[7]] as number[];
      const left = Math.max(0, Math.min(...xs));
      const right = Math.min(clientWidth, Math.max(...xs));
      const top = Math.max(0, Math.min(...ys));
      const bottom = Math.min(clientHeight, Math.max(...ys));
      if (right - left >= 1 && bottom - top >= 1)
        return { x: (left + right) / 2, y: (top + bottom) / 2, role: entry.role, name: entry.name };
    }
    throw new RefError(`Ref ${ref} (${entry.role} "${entry.name}") has no visible area`);
  }

  /** Focus a text field and select its contents so the next insert replaces them. */
  async focusForFill(page: CdpSession, ref: string): Promise<void> {
    const entry = this.requireRef(ref);
    await this.assertUnchanged(page, ref, entry);
    let objectId: string | undefined;
    try {
      await page.send("DOM.scrollIntoViewIfNeeded", { backendNodeId: entry.backendNodeId });
      await page.send("DOM.focus", { backendNodeId: entry.backendNodeId });
      const resolved = await page.send<{ object: RemoteObject }>("DOM.resolveNode", {
        backendNodeId: entry.backendNodeId,
      });
      objectId = resolved.object.objectId;
      const selected = await page.send<{ result: RemoteObject }>("Runtime.callFunctionOn", {
        objectId,
        functionDeclaration: `function () {
          if (typeof this.select === "function" && "value" in this) { this.select(); return "field"; }
          if (this.isContentEditable) {
            const range = document.createRange();
            range.selectNodeContents(this);
            const selection = window.getSelection();
            selection.removeAllRanges();
            selection.addRange(range);
            return "editable";
          }
          return "none";
        }`,
        returnByValue: true,
      });
      if (selected.result.value === "none")
        throw new RefError(`Ref ${ref} (${entry.role}) is not a text field; use click_ref instead`);
    } catch (error) {
      if (error instanceof RefError) throw error;
      throw new RefError(`Ref ${ref} cannot be focused: ${describe(error)}`);
    } finally {
      if (objectId) await page.send("Runtime.releaseObject", { objectId }).catch(() => undefined);
    }
  }

  private async assertUnchanged(page: CdpSession, ref: string, entry: RefEntry): Promise<void> {
    let nodes: AxNode[];
    try {
      ({ nodes } = await page.send<{ nodes: AxNode[] }>("Accessibility.getPartialAXTree", {
        backendNodeId: entry.backendNodeId,
        fetchRelatives: false,
      }));
    } catch {
      throw new RefError(`Ref ${ref} is no longer on the page; take a new snapshot`);
    }
    const current = nodes[0];
    const role = asString(current?.role?.value);
    const name = asString(current?.name?.value).trim();
    if (!current || current.ignored || role !== entry.role || name !== entry.name)
      throw new RefError(`Ref ${ref} is stale (the element changed); take a new snapshot`);
  }

  pendingDialog(): PendingDialog | null {
    return this.dialog;
  }

  /** Accept or dismiss the open dialog. CDP rejects when none is showing. */
  async handleDialog(page: CdpSession, accept: boolean, promptText?: string): Promise<void> {
    await page.send("Page.handleJavaScriptDialog", {
      accept,
      ...(promptText === undefined ? {} : { promptText }),
    });
    this.dialog = null;
  }

  /** No request in flight and none started or finished for `quietMs`. */
  isNetworkIdle(quietMs: number): boolean {
    return this.inflight.size === 0 && Date.now() - this.lastNetworkActivity >= quietMs;
  }

  /** The DOM node a snapshot ref still names; throws a RefError the agent can act on when it does not. */
  async elementNode(page: CdpSession, ref: string): Promise<number> {
    const entry = this.requireRef(ref);
    await this.assertUnchanged(page, ref, entry);
    return entry.backendNodeId;
  }

  /** Run page script once. Never re-executes to recover a serialization failure. */
  async evaluate(page: CdpSession, input: EvaluateInput): Promise<EvaluateResult> {
    const evaluated = await page.send<{
      result: RemoteObject;
      exceptionDetails?: ExceptionDetails;
    }>(
      "Runtime.evaluate",
      {
        expression: input.expression,
        awaitPromise: input.awaitPromise,
        returnByValue: false,
        generatePreview: true,
        userGesture: false,
        timeout: input.timeoutMs,
      },
      { mutation: true, timeoutMs: input.timeoutMs + 2_000 },
    );
    if (evaluated.exceptionDetails) {
      const details = evaluated.exceptionDetails;
      return {
        ok: false,
        type: "exception",
        text: clip(
          details.exception?.description ?? details.text ?? "Evaluation failed",
          EVALUATE_RESULT_MAX_CHARS,
        ),
        truncated: false,
      };
    }
    const object = evaluated.result;
    let text: string;
    try {
      if (object.objectId && object.subtype !== "node" && object.type !== "function") {
        const serialized = await page.send<{ result: RemoteObject }>("Runtime.callFunctionOn", {
          objectId: object.objectId,
          functionDeclaration: "function () { return this; }",
          returnByValue: true,
        });
        text = JSON.stringify(serialized.result.value, null, 2) ?? formatRemoteObject(object);
      } else {
        text = formatRemoteObject(object);
      }
    } catch {
      text = formatRemoteObject(object);
    } finally {
      if (object.objectId)
        await page
          .send("Runtime.releaseObject", { objectId: object.objectId })
          .catch(() => undefined);
    }
    const truncated = text.length > EVALUATE_RESULT_MAX_CHARS;
    return {
      ok: true,
      type: object.subtype ?? object.type,
      text: truncated ? text.slice(0, EVALUATE_RESULT_MAX_CHARS) : text,
      truncated,
    };
  }
}

function isErrorEntry(entry: PageLogEntry): boolean {
  if (entry.kind === "exception") return true;
  if (entry.kind === "console") return entry.level === "error" || entry.level === "assert";
  if (entry.kind === "log") return entry.level === "error";
  if (entry.kind === "network") return Boolean(entry.failed) || (entry.status ?? 0) >= 400;
  return false;
}

/** Redirect hops share their request id with the final response and have no body of their own. */
function hasReadableBody(entry: PageLogEntry): boolean {
  if (entry.kind !== "network" || !entry.requestId || entry.pending || entry.failed) return false;
  const status = entry.status ?? 0;
  return status < 300 || status >= 400;
}

export interface BodyOptions {
  inlineBytes: number;
  directory: string;
}

type BodyFields = Pick<
  PageLogEntry,
  | "requestBody"
  | "responseBody"
  | "requestBodyFile"
  | "responseBodyFile"
  | "requestBodyBytes"
  | "responseBodyBytes"
  | "bodyUnavailable"
>;

async function readBodies(
  page: CdpSession,
  entry: PageLogEntry,
  options: BodyOptions,
  budget: { bytes: number },
): Promise<BodyFields> {
  const requestId = String(entry.requestId);
  const fields: BodyFields = {};
  const place = async (side: "request" | "response", content: string | Buffer) => {
    const bytes = typeof content === "string" ? Buffer.byteLength(content) : content.length;
    if (typeof content === "string" && bytes <= Math.min(options.inlineBytes, budget.bytes)) {
      budget.bytes -= bytes;
      fields[`${side}Body`] = content;
      return;
    }
    const path = join(options.directory, `${requestId.replace(/[^\w.-]/g, "_")}.${side}`);
    await mkdir(options.directory, { recursive: true, mode: 0o700 });
    await writeFile(path, content, { mode: 0o600 });
    fields[`${side}BodyFile`] = path;
    fields[`${side}BodyBytes`] = bytes;
  };
  try {
    if (entry.method !== "GET" && entry.method !== "HEAD") {
      // CDP rejects when a request carried no payload, which is the normal case here.
      const postData = await page
        .send<{ postData: string }>("Network.getRequestPostData", { requestId })
        .then(
          (reply) => reply.postData,
          () => null,
        );
      if (postData !== null) await place("request", postData);
    }
    const { body, base64Encoded } = await page.send<{ body: string; base64Encoded: boolean }>(
      "Network.getResponseBody",
      { requestId },
    );
    if (!base64Encoded) await place("response", body);
    else {
      const bytes = Buffer.from(body, "base64");
      await place("response", decodeUtf8Text(bytes) ?? bytes);
    }
  } catch (error) {
    fields.bodyUnavailable = describe(error);
  }
  return fields;
}

/** Chromium reports a response without a text Content-Type as base64 even when it is text. */
function decodeUtf8Text(bytes: Uint8Array): string | null {
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return text.includes("\0") ? null : text;
  } catch {
    return null;
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function renderLine(
  role: string,
  name: string,
  node: AxNode,
  ref: string | null,
  depth: number,
): string {
  let line = `${"  ".repeat(depth)}- ${role}`;
  if (name) line += ` ${JSON.stringify(clip(name, MAX_NAME_CHARS))}`;
  for (const property of node.properties ?? []) {
    const raw = property.value?.value;
    if (property.name === "level" && typeof raw === "number") line += ` [level=${raw}]`;
    else if (property.name === "url" && typeof raw === "string") line += ` [url=${clipUrl(raw)}]`;
    else if (ALWAYS_STATE_PROPERTIES.has(property.name) && raw !== undefined)
      line += ` [${property.name}=${String(raw)}]`;
    else if (TRUE_ONLY_PROPERTIES.has(property.name) && raw === true) line += ` [${property.name}]`;
  }
  const value = asString(node.value?.value);
  if (value) line += ` value=${JSON.stringify(clip(value, MAX_VALUE_CHARS))}`;
  if (ref) line += ` [ref=${ref}]`;
  return line;
}
