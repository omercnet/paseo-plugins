/**
 * Page-facing helpers for the agent tools that read or act on one attached tab through CDP:
 * option selection, screenshots, cookie and storage reads, performance metrics and wait checks.
 * Like the inspector, nothing here grants authority; the policy layer owns leases and freshness.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  SCREENSHOT_MAX_PIXELS,
  type ScreenshotInput,
  type StorageInput,
  type WaitForInput,
} from "../shared/agent-inspect";
import type { CdpSession } from "./cdp";
import { type PageInspector, type PendingDialog, RefError } from "./page-inspector";

const NETWORK_QUIET_MS = 500;
const STORAGE_VALUE_MAX_CHARS = 4_000;
const STORAGE_MAX_ENTRIES = 200;
const EVALUATE_TIMEOUT_MS = 2_000;
const PERFORMANCE_METRICS: Record<string, true> = {
  JSHeapUsedSize: true,
  JSHeapTotalSize: true,
  Nodes: true,
  Documents: true,
  LayoutCount: true,
  RecalcStyleCount: true,
  LayoutDuration: true,
  RecalcStyleDuration: true,
  ScriptDuration: true,
  TaskDuration: true,
};

interface LayoutMetrics {
  cssVisualViewport: { pageX: number; pageY: number; clientWidth: number; clientHeight: number };
  cssContentSize: { width: number; height: number };
}

interface EvaluateReply {
  result: { value?: unknown };
  exceptionDetails?: { text?: string; exception?: { description?: string } };
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function clipText(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max)}…` : value;
}

function releaseObject(page: CdpSession, objectId: string | undefined): Promise<unknown> {
  return objectId
    ? page.send("Runtime.releaseObject", { objectId }).catch(() => undefined)
    : Promise.resolve();
}

async function evaluateValue(page: CdpSession, expression: string): Promise<unknown> {
  const reply = await page.send<EvaluateReply>("Runtime.evaluate", {
    expression,
    returnByValue: true,
    awaitPromise: true,
    timeout: EVALUATE_TIMEOUT_MS,
  });
  if (reply.exceptionDetails)
    throw new Error(
      reply.exceptionDetails.exception?.description ??
        reply.exceptionDetails.text ??
        "Page script failed",
    );
  return reply.result.value;
}

const SELECT_FUNCTION = `function (wanted) {
  if (!(this instanceof HTMLSelectElement)) return { error: "is not a <select> element" };
  const options = [...this.options];
  const chosen = wanted.map(
    (want) =>
      options.find((option) => option.value === want) ??
      options.find((option) => option.label === want || option.textContent.trim() === want),
  );
  const missing = wanted.filter((_, index) => !chosen[index]);
  if (missing.length > 0) return { error: "has no option matching " + missing.join(", ") };
  if (!this.multiple && chosen.length > 1) return { error: "accepts a single value" };
  for (const option of options) option.selected = chosen.includes(option);
  this.dispatchEvent(new Event("input", { bubbles: true }));
  this.dispatchEvent(new Event("change", { bubbles: true }));
  return { selected: chosen.map((option) => option.label || option.textContent.trim()) };
}`;

/** Choose the options of a <select> by value or visible label, firing the page's input and change events. */
export async function selectOptions(
  page: CdpSession,
  ref: string,
  backendNodeId: number,
  values: readonly string[],
): Promise<{ selected: string[] }> {
  const { object } = await page.send<{ object: { objectId?: string } }>("DOM.resolveNode", {
    backendNodeId,
  });
  try {
    const reply = await page.send<EvaluateReply>("Runtime.callFunctionOn", {
      objectId: object.objectId,
      functionDeclaration: SELECT_FUNCTION,
      arguments: [{ value: values }],
      returnByValue: true,
    });
    const outcome = reply.result.value;
    if (outcome && typeof outcome === "object" && "selected" in outcome) {
      return { selected: Array.isArray(outcome.selected) ? outcome.selected.map(String) : [] };
    }
    const reason =
      outcome && typeof outcome === "object" && "error" in outcome ? outcome.error : null;
    throw new RefError(`Ref ${ref} ${reason ?? "could not be read"}`);
  } finally {
    await releaseObject(page, object.objectId);
  }
}

export interface ScreenshotResult {
  path: string;
  bytes: number;
  width: number;
  height: number;
  scope: "viewport" | "fullPage" | "element";
  /** The page or element was larger than the screenshot size limit and was cut. */
  truncated?: true;
}

/** Save a PNG of the viewport, the whole page, or one element, under `directory`. */
export async function saveScreenshot(
  page: CdpSession,
  inspector: PageInspector,
  input: ScreenshotInput,
  directory: string,
): Promise<ScreenshotResult> {
  const layout = () => page.send<LayoutMetrics>("Page.getLayoutMetrics");
  let clip: { x: number; y: number; width: number; height: number; scale: 1 } | undefined;
  let scope: ScreenshotResult["scope"] = "viewport";
  let width: number;
  let height: number;
  let truncated = false;
  if (input.ref) {
    const backendNodeId = await inspector.elementNode(page, input.ref);
    try {
      await page.send("DOM.scrollIntoViewIfNeeded", { backendNodeId });
    } catch (error) {
      throw new RefError(`Ref ${input.ref} cannot be scrolled into view: ${describe(error)}`);
    }
    const { model } = await page.send<{ model: { border: number[] } }>("DOM.getBoxModel", {
      backendNodeId,
    });
    const { cssVisualViewport } = await layout();
    const xs = [0, 2, 4, 6].map((index) => model.border[index] as number);
    const ys = [1, 3, 5, 7].map((index) => model.border[index] as number);
    const boxWidth = Math.max(...xs) - Math.min(...xs);
    const boxHeight = Math.max(...ys) - Math.min(...ys);
    if (boxWidth < 1 || boxHeight < 1) throw new RefError(`Ref ${input.ref} has no visible area`);
    width = Math.min(Math.ceil(boxWidth), SCREENSHOT_MAX_PIXELS);
    height = Math.min(Math.ceil(boxHeight), SCREENSHOT_MAX_PIXELS);
    truncated = width < Math.ceil(boxWidth) || height < Math.ceil(boxHeight);
    clip = {
      x: Math.min(...xs) + cssVisualViewport.pageX,
      y: Math.min(...ys) + cssVisualViewport.pageY,
      width,
      height,
      scale: 1,
    };
    scope = "element";
  } else {
    const { cssVisualViewport, cssContentSize } = await layout();
    if (input.fullPage) {
      width = Math.min(Math.ceil(cssContentSize.width), SCREENSHOT_MAX_PIXELS);
      height = Math.min(Math.ceil(cssContentSize.height), SCREENSHOT_MAX_PIXELS);
      truncated =
        width < Math.ceil(cssContentSize.width) || height < Math.ceil(cssContentSize.height);
      clip = { x: 0, y: 0, width, height, scale: 1 };
      scope = "fullPage";
    } else {
      width = cssVisualViewport.clientWidth;
      height = cssVisualViewport.clientHeight;
    }
  }
  const { data } = await page.send<{ data: string }>("Page.captureScreenshot", {
    format: "png",
    ...(clip ? { clip, captureBeyondViewport: true } : {}),
  });
  const image = Buffer.from(data, "base64");
  const name = input.name ?? `screenshot-${Date.now()}`;
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const path = join(directory, name.endsWith(".png") ? name : `${name}.png`);
  await writeFile(path, image, { mode: 0o600 });
  return {
    path,
    bytes: image.length,
    width,
    height,
    scope,
    ...(truncated ? { truncated: true } : {}),
  };
}

interface Cookie {
  name: string;
  value: string;
  domain: string;
  path: string;
  expires: number;
  httpOnly: boolean;
  secure: boolean;
  sameSite?: string;
}

async function readWebStorage(
  page: CdpSession,
  store: "localStorage" | "sessionStorage",
): Promise<unknown> {
  const raw = await evaluateValue(
    page,
    `(() => {
      try {
        const store = window.${store};
        const keys = Object.keys(store);
        return { total: keys.length, entries: keys.slice(0, ${STORAGE_MAX_ENTRIES}).map((key) => [key, store.getItem(key)]) };
      } catch (error) {
        return { error: String(error && error.message || error) };
      }
    })()`,
  );
  if (!raw || typeof raw !== "object") return { error: "Storage is unavailable" };
  if ("error" in raw) return { error: String(raw.error) };
  const entries = "entries" in raw && Array.isArray(raw.entries) ? raw.entries : [];
  return {
    total: "total" in raw ? raw.total : entries.length,
    entries: Object.fromEntries(
      entries.map(([key, value]) => [
        clipText(String(key), 200),
        clipText(String(value), STORAGE_VALUE_MAX_CHARS),
      ]),
    ),
  };
}

/** Cookies (HttpOnly included) for the page, and its localStorage and sessionStorage. */
export async function readStorage(page: CdpSession, input: StorageInput): Promise<object> {
  const wants = (area: StorageInput["area"]) => input.area === "all" || input.area === area;
  const result: Record<string, unknown> = { url: await evaluateValue(page, "location.href") };
  if (wants("cookies")) {
    const { cookies } = await page.send<{ cookies: Cookie[] }>("Network.getCookies");
    result.cookies = {
      total: cookies.length,
      entries: cookies.slice(0, STORAGE_MAX_ENTRIES).map((cookie) => ({
        name: cookie.name,
        value: clipText(cookie.value, STORAGE_VALUE_MAX_CHARS),
        domain: cookie.domain,
        path: cookie.path,
        expires: cookie.expires > 0 ? new Date(cookie.expires * 1000).toISOString() : "session",
        httpOnly: cookie.httpOnly,
        secure: cookie.secure,
        ...(cookie.sameSite ? { sameSite: cookie.sameSite } : {}),
      })),
    };
  }
  if (wants("localStorage")) result.localStorage = await readWebStorage(page, "localStorage");
  if (wants("sessionStorage")) result.sessionStorage = await readWebStorage(page, "sessionStorage");
  return result;
}

const PERFORMANCE_SCRIPT = `(async () => {
  const observe = (type) => new Promise((resolve) => {
    let done = false;
    const finish = (entries) => { if (!done) { done = true; resolve(entries); } };
    try {
      const observer = new PerformanceObserver((list) => { finish(list.getEntries()); observer.disconnect(); });
      observer.observe({ type, buffered: true });
      setTimeout(() => { finish([]); observer.disconnect(); }, 250);
    } catch { finish([]); }
  });
  const round = (value) => Math.round(value * 100) / 100;
  const clip = (value) => (value.length > 200 ? value.slice(0, 200) + "…" : value);
  const [lcpEntries, shifts] = await Promise.all([observe("largest-contentful-paint"), observe("layout-shift")]);
  const navigation = performance.getEntriesByType("navigation")[0];
  const resources = performance.getEntriesByType("resource");
  const lcp = lcpEntries.at(-1);
  return {
    url: clip(location.href),
    navigation: navigation ? {
      ttfbMs: round(navigation.responseStart),
      domContentLoadedMs: round(navigation.domContentLoadedEventEnd),
      loadMs: round(navigation.loadEventEnd),
      transferBytes: navigation.transferSize,
    } : null,
    paintMs: Object.fromEntries(performance.getEntriesByType("paint").map((entry) => [entry.name, round(entry.startTime)])),
    largestContentfulPaint: lcp ? {
      startMs: round(lcp.startTime),
      element: lcp.element ? lcp.element.tagName.toLowerCase() : null,
      size: lcp.size,
      url: clip(lcp.url || ""),
    } : null,
    cumulativeLayoutShift: round(shifts.filter((shift) => !shift.hadRecentInput).reduce((sum, shift) => sum + shift.value, 0)),
    resources: {
      count: resources.length,
      transferBytes: resources.reduce((sum, resource) => sum + (resource.transferSize || 0), 0),
      slowest: resources.slice().sort((a, b) => b.duration - a.duration).slice(0, 5).map((resource) => ({
        url: clip(resource.name),
        type: resource.initiatorType,
        durationMs: round(resource.duration),
        transferBytes: resource.transferSize,
      })),
    },
  };
})()`;

/** Web Vitals from the page's performance timeline plus the browser's runtime counters for the tab. */
export async function readPerformance(page: CdpSession): Promise<object> {
  const vitals = await evaluateValue(page, PERFORMANCE_SCRIPT);
  await page.send("Performance.enable");
  try {
    const { metrics } = await page.send<{ metrics: { name: string; value: number }[] }>(
      "Performance.getMetrics",
    );
    return {
      vitals,
      browserMetrics: Object.fromEntries(
        metrics
          .filter((metric) => Object.hasOwn(PERFORMANCE_METRICS, metric.name))
          .map((metric) => [metric.name, metric.value]),
      ),
    };
  } finally {
    await page.send("Performance.disable").catch(() => undefined);
  }
}

export interface WaitCheck {
  matched: boolean;
  /** Conditions not yet true, in the agent's terms. */
  unmet: string[];
  dialog?: PendingDialog;
}

/** One poll of a wait: which conditions hold now. An open dialog stops the page from answering at all. */
export async function checkWait(
  page: CdpSession,
  inspector: PageInspector,
  wait: WaitForInput,
): Promise<WaitCheck> {
  const dialog = inspector.pendingDialog();
  if (dialog) return { matched: false, unmet: ["a JavaScript dialog is open"], dialog };
  const unmet: string[] = [];
  if (wait.text !== undefined || wait.textGone !== undefined || wait.urlContains !== undefined) {
    let observed: { hasText: boolean; hasGone: boolean; url: string } | null = null;
    try {
      const value = await evaluateValue(
        page,
        `((wanted) => {
          const body = document.body ? document.body.innerText : "";
          return {
            hasText: wanted.text !== null && body.includes(wanted.text),
            hasGone: wanted.gone !== null && body.includes(wanted.gone),
            url: location.href,
          };
        })(${JSON.stringify({ text: wait.text ?? null, gone: wait.textGone ?? null })})`,
      );
      if (value && typeof value === "object" && "url" in value) {
        observed = {
          hasText: "hasText" in value && value.hasText === true,
          hasGone: "hasGone" in value && value.hasGone === true,
          url: String(value.url),
        };
      }
    } catch {
      // A navigation destroys the execution context mid-poll; the page is simply not ready yet.
    }
    if (!observed) unmet.push("the page is not ready");
    else {
      if (wait.text !== undefined && !observed.hasText)
        unmet.push(`text "${wait.text}" is not on the page`);
      if (wait.textGone !== undefined && observed.hasGone)
        unmet.push(`text "${wait.textGone}" is still on the page`);
      if (wait.urlContains !== undefined && !observed.url.includes(wait.urlContains))
        unmet.push(`the URL does not contain "${wait.urlContains}"`);
    }
  }
  if (wait.networkIdle && !inspector.isNetworkIdle(NETWORK_QUIET_MS))
    unmet.push("the network is not idle");
  return { matched: unmet.length === 0, unmet };
}
