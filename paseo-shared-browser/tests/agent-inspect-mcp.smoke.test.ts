import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { build } from "esbuild";
import { expect, it, vi } from "vitest";
import {
  EVALUATE_ENV,
  HAR_RECORDING_ENV,
  NETWORK_BODIES_ENV,
  STORAGE_ACCESS_ENV,
} from "../shared/agent-inspect";
import { withInspectBrowser } from "./agent-inspect-fixture";

vi.setConfig({ testTimeout: 60_000 });

async function withAdapter(
  browser: { home: string; ticket: string },
  flags: { evaluate: "0" | "1"; networkBodies: "0" | "1"; har: "0" | "1"; storage: "0" | "1" },
  run: (client: Client) => Promise<void>,
) {
  const outdir = await mkdtemp(join(tmpdir(), "shared-browser-mcp-bundle-"));
  try {
    await build({
      entryPoints: { adapter: join(import.meta.dirname, "..", "server", "mcp-entry.ts") },
      outdir,
      outExtension: { ".js": ".cjs" },
      bundle: true,
      platform: "node",
      target: "node20",
      format: "cjs",
      logLevel: "silent",
    });
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [join(outdir, "adapter.cjs")],
      env: {
        PASEO_HOME: browser.home,
        PASEO_SHARED_BROWSER_TICKET: browser.ticket,
        [EVALUATE_ENV]: flags.evaluate,
        [NETWORK_BODIES_ENV]: flags.networkBodies,
        [HAR_RECORDING_ENV]: flags.har,
        [STORAGE_ACCESS_ENV]: flags.storage,
      },
    });
    const client = new Client({ name: "inspect-smoke", version: "0.0.0" });
    await client.connect(transport);
    try {
      await run(client);
    } finally {
      await client.close();
    }
  } finally {
    await rm(outdir, { recursive: true, force: true });
  }
}

it("exposes the inspection tools over MCP and hides evaluate, body capture and HAR when disabled", () =>
  withInspectBrowser(async (browser) => {
    await withAdapter(
      browser,
      { evaluate: "0", networkBodies: "0", har: "0", storage: "0" },
      async (client) => {
        const { tools } = await client.listTools();
        const names = tools.map((tool) => tool.name);
        const logsTool = tools.find((tool) => tool.name === "shared_browser_logs");
        expect(Object.keys(logsTool?.inputSchema.properties ?? {})).not.toContain("includeBodies");
        expect(names).toEqual(
          expect.arrayContaining([
            "shared_browser_snapshot",
            "shared_browser_logs",
            "shared_browser_click_ref",
            "shared_browser_fill_ref",
            "shared_browser_hover_ref",
            "shared_browser_select_ref",
            "shared_browser_press_key",
            "shared_browser_scroll",
            "shared_browser_wait_for",
            "shared_browser_dialog",
            "shared_browser_screenshot",
            "shared_browser_performance",
          ]),
        );
        expect(names).not.toContain("shared_browser_evaluate");
        expect(names).not.toContain("shared_browser_har_start");
        expect(names).not.toContain("shared_browser_har_stop");
        expect(names).not.toContain("shared_browser_trace_start");
        expect(names).not.toContain("shared_browser_trace_stop");
        expect(names).not.toContain("shared_browser_storage");
      },
    );
    await withAdapter(
      browser,
      { evaluate: "1", networkBodies: "1", har: "1", storage: "1" },
      async (client) => {
        const { tools } = await client.listTools();
        const names = tools.map((tool) => tool.name);
        expect(names).toContain("shared_browser_evaluate");
        const logsTool = tools.find((tool) => tool.name === "shared_browser_logs");
        const logsProperties = Object.keys(logsTool?.inputSchema.properties ?? {});
        expect(logsProperties).toContain("includeBodies");
        expect(logsProperties).not.toContain("bodyInlineBytes");

        await vi.waitFor(
          async () => {
            const status = await client.callTool({ name: "shared_browser_status", arguments: {} });
            expect(JSON.stringify(status.content)).toContain("Inspect Fixture");
          },
          { timeout: 20_000 },
        );
        await client.callTool({ name: "shared_browser_acquire_control", arguments: {} });
        const snapshot = await client.callTool({ name: "shared_browser_snapshot", arguments: {} });
        const blocks = snapshot.content as { type: string; text: string }[];
        expect(blocks[1]?.text).toMatch(/button "Save" \[ref=e\d+\]/);

        const evaluated = await client.callTool({
          name: "shared_browser_evaluate",
          arguments: { expression: "1 + 1" },
        });
        expect(evaluated.isError).toBe(false);
        expect((evaluated.content as { text: string }[])[1]?.text).toBe("2");
        const failed = await client.callTool({
          name: "shared_browser_evaluate",
          arguments: { expression: "throw new Error('x')" },
        });
        expect(failed.isError).toBe(true);

        const logs = await client.callTool({
          name: "shared_browser_logs",
          arguments: { kind: "errors", limit: 5 },
        });
        expect(JSON.stringify(logs.content)).toContain("latestId");

        const started = await client.callTool({ name: "shared_browser_har_start", arguments: {} });
        expect(started.isError).toBeFalsy();
        const stopped = await client.callTool({
          name: "shared_browser_har_stop",
          arguments: { name: "mcp-flow" },
        });
        expect(stopped.isError).toBeFalsy();
        const { path, requests } = JSON.parse(
          (stopped.content as { text: string }[])[0]?.text ?? "",
        );
        expect(path).toMatch(/session-files[\\/][^\\/]+[\\/]mcp-flow\.har$/);
        expect(typeof requests).toBe("number");
        expect(JSON.parse(await readFile(path, "utf8")).log.entries).toBeInstanceOf(Array);
      },
    );
  }));
