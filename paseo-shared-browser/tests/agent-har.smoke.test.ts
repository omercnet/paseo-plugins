import { readFile } from "node:fs/promises";
import { expect, it, vi } from "vitest";
import type { JsonValue } from "../server/runtime-protocol";
import { withInspectBrowser } from "./agent-inspect-fixture";

vi.setConfig({ testTimeout: 60_000 });

type Obj = Record<string, JsonValue>;
const obj = (value: JsonValue | undefined): Obj => value as Obj;

it("records a flow across tabs as a HAR and refuses out-of-order start and stop", () =>
  withInspectBrowser(async ({ origin, agent }) => {
    await vi.waitFor(
      async () => {
        const status = obj((await agent.request("status", {})) as Obj);
        expect(obj(status.state).title).toBe("Inspect Fixture");
      },
      { timeout: 20_000 },
    );
    await agent.request("acquire-control", {});

    await expect(agent.request("har-stop", {})).rejects.toThrow(/No HAR recording is running/);
    await agent.request("har-start", { content: "text" });
    await expect(agent.request("har-start", {})).rejects.toThrow(/already running/);

    await agent.request("navigate", { action: { kind: "goto", url: `${origin}/?first-tab` } });
    const created = obj((await agent.request("tabs.create", {})) as Obj);
    await agent.request("tabs.select", { tabId: created.tabId as string });
    await agent.request("acquire-control", {});
    await agent.request("navigate", {
      action: { kind: "goto", url: `${origin}/other?second-tab` },
    });

    const stopped = obj(obj(await agent.request("har-stop", { name: "flow" })).result);
    expect(stopped.path).toMatch(/session-files[\\/][^\\/]+[\\/]flow\.har$/);
    const { log } = JSON.parse(await readFile(String(stopped.path), "utf8")) as {
      log: { entries: { request: { url: string }; response: { content: { text?: string } } }[] };
    };
    expect(stopped.requests).toBe(log.entries.length);
    const urls = log.entries.map((entry) => entry.request.url);
    expect(urls).toContain(`${origin}/?first-tab`);
    expect(urls).toContain(`${origin}/other?second-tab`);
    const other = log.entries.find((entry) => entry.request.url.endsWith("/other?second-tab"));
    expect(other?.response.content.text).toContain("Other page");

    await expect(agent.request("har-stop", {})).rejects.toThrow(/No HAR recording is running/);
  }));
