import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { build } from "esbuild";
import { expect, it, vi } from "vitest";
import { EVALUATE_ENV } from "../shared/agent-inspect";
import { withInspectBrowser } from "./agent-inspect-fixture";

vi.setConfig({ testTimeout: 60_000 });

async function withAdapter(
  browser: { home: string; ticket: string },
  evaluate: "0" | "1",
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
        [EVALUATE_ENV]: evaluate,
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

it("exposes the inspection tools over MCP and hides evaluate when disabled", () =>
  withInspectBrowser(async (browser) => {
    await withAdapter(browser, "0", async (client) => {
      const names = (await client.listTools()).tools.map((tool) => tool.name);
      expect(names).toEqual(
        expect.arrayContaining([
          "shared_browser_snapshot",
          "shared_browser_logs",
          "shared_browser_click_ref",
          "shared_browser_fill_ref",
        ]),
      );
      expect(names).not.toContain("shared_browser_evaluate");
    });
    await withAdapter(browser, "1", async (client) => {
      const names = (await client.listTools()).tools.map((tool) => tool.name);
      expect(names).toContain("shared_browser_evaluate");

      await vi.waitFor(async () => {
        const status = await client.callTool({ name: "shared_browser_status", arguments: {} });
        expect(JSON.stringify(status.content)).toContain("Inspect Fixture");
      });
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
    });
  }));
