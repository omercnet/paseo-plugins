import { access, mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { vi } from "vitest";
import { createRuntimeOwner } from "../server/runtime-owner";
import { resolveBrowserRuntimeRoot } from "../server/runtime-path";
import { resolveSupervisorPaths, startSupervisorServer } from "../server/supervisor";
import { AgentSupervisorClient, SupervisorClient } from "../server/supervisor-client";

export const PAGE = `<!doctype html><html><head><title>Inspect Fixture</title></head><body>
  <h1>Fixture heading</h1>
  <label>Name <input id="name" aria-label="Name"></label>
  <button id="save" onclick="fetch('/save?name=' + encodeURIComponent(document.getElementById('name').value))">Save</button>
  <a href="/other">Other page</a>
  <script>
    console.log("fixture loaded", { ok: true });
    console.error("fixture failure");
    fetch("/missing");
    setTimeout(() => { throw new Error("late boom"); }, 50);
  </script>
</body></html>`;

/** Controls for the agent tools beyond click and fill: select, hover, keys, scroll, waits, dialogs, storage. */
export const TOOLS_PAGE = `<!doctype html><html><head><title>Tools Fixture</title></head><body>
  <h1>Tools heading</h1>
  <select id="color" aria-label="Color">
    <option value="r">Red</option><option value="g">Green</option><option value="b">Blue</option>
  </select>
  <output id="picked"></output>
  <button id="hover" onmouseover="document.getElementById('tip').textContent = 'tip shown'">Hover me</button>
  <span id="tip"></span>
  <input id="name" aria-label="Name" onkeydown="if (event.key === 'Enter') document.getElementById('submitted').textContent = 'submitted ' + this.value">
  <span id="submitted"></span>
  <button id="ask" onclick="setTimeout(() => { document.title = 'answered ' + confirm('Proceed?'); }, 400)">Ask</button>
  <button id="later" onclick="setTimeout(() => { document.getElementById('late').textContent = 'loaded later'; }, 800)">Load</button>
  <div id="late"></div>
  <div style="height: 3000px">tall</div>
  <script>
    document.getElementById("color").addEventListener("change", (event) => {
      document.getElementById("picked").textContent = "picked " + event.target.value;
    });
    localStorage.setItem("theme", "dark");
    document.cookie = "visible=1; path=/";
  </script>
</body></html>`;

export interface InspectBrowser {
  origin: string;
  saved: string[];
  home: string;
  ticket: string;
  agent: AgentSupervisorClient;
}

/** Real supervisor + Chromium + a local fixture server, with an agent ticket already bound. */
export async function withInspectBrowser(run: (browser: InspectBrowser) => Promise<void>) {
  const preparedHome = process.env.PASEO_HOME ?? join(homedir(), ".paseo");
  const runtimeRoot = resolveBrowserRuntimeRoot(preparedHome);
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
  await Promise.all([access(binaryPath), access(executablePath)]);

  const saved: string[] = [];
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    if (url.pathname === "/save") {
      saved.push(url.searchParams.get("name") ?? "");
      response.writeHead(204).end();
    } else if (url.pathname === "/tools") {
      response.setHeader("Set-Cookie", "session=secret-token; HttpOnly; Path=/");
      response.setHeader("Content-Type", "text/html; charset=utf-8");
      response.end(TOOLS_PAGE);
    } else if (url.pathname === "/missing") {
      response.writeHead(404).end("nope");
    } else {
      response.setHeader("Content-Type", "text/html; charset=utf-8");
      response.end(url.pathname === "/other" ? "<title>Other</title><h1>Other page</h1>" : PAGE);
    }
  });
  const listening = Promise.withResolvers<void>();
  server.listen(0, "127.0.0.1", () => listening.resolve());
  await listening.promise;
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no port");
  const origin = `http://127.0.0.1:${address.port}`;

  const home = await mkdtemp(join(tmpdir(), "shared-browser-inspect-"));
  vi.stubEnv("PASEO_HOME", home);
  vi.stubEnv("PASEO_SHARED_BROWSER_AGENT_BROWSER_BINARY", binaryPath);
  vi.stubEnv("PASEO_SHARED_BROWSER_CHROMIUM_EXECUTABLE", executablePath);
  const paths = resolveSupervisorPaths(home);
  const running = await startSupervisorServer(
    await createRuntimeOwner({
      initialUrl: `${origin}/`,
      // agent-browser's private desktop does not start on Windows Server CI.
      headed: process.platform === "win32",
    }),
    paths,
  );
  const admin = new SupervisorClient({ bridgeId: "inspect-smoke", paths });
  const ticket = "inspect-smoke-ticket-0123456789abcdef0123456789abcdef";
  const agent = new AgentSupervisorClient({ ticket, paths });
  try {
    await admin.connect();
    await admin.issueAgentTicket(ticket);
    await admin.bindAgentTicket(ticket, "agent-inspect", "workspace-inspect");
    await agent.open();
    await run({ origin, saved, home, ticket, agent });
  } finally {
    agent.disconnect();
    admin.disconnect();
    await running.close().catch(() => undefined);
    server.close();
    vi.unstubAllEnvs();
    await rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}
