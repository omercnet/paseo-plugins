import { readFile } from "node:fs/promises";
import { expect, it, vi } from "vitest";
import type { JsonValue } from "../server/runtime-protocol";
import { withInspectBrowser } from "./agent-inspect-fixture";

vi.setConfig({ testTimeout: 60_000 });

type Obj = Record<string, JsonValue>;
const obj = (value: JsonValue | undefined): Obj => value as Obj;

it("snapshots, logs, evaluates and acts on refs through the real supervisor", () =>
  withInspectBrowser(async ({ origin, saved, agent }) => {
    await vi.waitFor(
      async () => {
        const status = obj((await agent.request("status", {})) as Obj);
        expect(obj(status.state).title).toBe("Inspect Fixture");
      },
      { timeout: 20_000 },
    );
    await agent.request("acquire-control", {});
    // The launch page loaded before capture attached; navigate so its network activity is observed.
    await agent.request("navigate", { action: { kind: "goto", url: `${origin}/?observed` } });

    const snapshot = obj(obj(await agent.request("snapshot", {})).result);
    const text = String(snapshot.text);
    expect(text).toMatch(/heading "Fixture heading" \[level=1\] \[ref=e\d+\]/);
    const nameRef = /textbox "Name"[^\n]*\[ref=(e\d+)\]/.exec(text)?.[1];
    const saveRef = /button "Save" \[ref=(e\d+)\]/.exec(text)?.[1];
    const linkRef = /link "Other page"[^\n]*\[ref=(e\d+)\]/.exec(text)?.[1];
    if (!nameRef || !saveRef || !linkRef) throw new Error(`snapshot lacked refs:\n${text}`);

    // Refs are stable across re-snapshots of the same document.
    const again = String(
      obj(obj(await agent.request("snapshot", { interactiveOnly: true })).result).text,
    );
    expect(again).toContain(`[ref=${saveRef}]`);
    expect(again).not.toContain("Fixture heading");

    await vi.waitFor(async () => {
      const errors = obj(obj(await agent.request("logs", { kind: "errors" })).result);
      const entries = errors.entries as Obj[];
      expect(entries.some((e) => e.kind === "console" && e.text === "fixture failure")).toBe(true);
      expect(
        entries.some((e) => e.kind === "exception" && String(e.text).includes("late boom")),
      ).toBe(true);
      expect(
        entries.some(
          (e) => e.kind === "network" && e.status === 404 && String(e.url).endsWith("/missing"),
        ),
      ).toBe(true);
    });
    const consoleOnly = obj(obj(await agent.request("logs", { kind: "console" })).result);
    expect((consoleOnly.entries as Obj[]).some((e) => e.text === "fixture loaded {ok: true}")).toBe(
      true,
    );

    await vi.waitFor(async () => {
      const withBodies = obj(
        obj(
          await agent.request("logs", {
            kind: "network",
            urlContains: "/missing",
            includeBodies: true,
          }),
        ).result,
      );
      expect(withBodies.entries).toMatchObject([{ status: 404, responseBody: "nope" }]);
    });

    const spilled = obj(
      obj(
        await agent.request("logs", {
          kind: "network",
          urlContains: "/missing",
          includeBodies: true,
          bodyInlineBytes: 0,
        }),
      ).result,
    );
    const [entry] = spilled.entries as Obj[];
    expect(entry).toMatchObject({ status: 404, responseBodyBytes: 4 });
    expect(entry).not.toHaveProperty("responseBody");
    expect(await readFile(String(entry?.responseBodyFile), "utf8")).toBe("nope");

    await agent.request("fill-ref", { ref: nameRef, text: "Ada" });
    await agent.request("click-ref", { ref: saveRef });
    await vi.waitFor(() => expect(saved).toEqual(["Ada"]));
    const typed = obj(
      obj(await agent.request("evaluate", { expression: "document.getElementById('name').value" }))
        .result,
    );
    expect(typed).toMatchObject({ ok: true, text: "Ada" });
    const object = obj(
      obj(await agent.request("evaluate", { expression: "({a: [1, 2], b: 'x'})" })).result,
    );
    expect(JSON.parse(String(object.text))).toEqual({ a: [1, 2], b: "x" });
    const thrown = obj(obj(await agent.request("evaluate", { expression: "null.x" })).result);
    expect(thrown.ok).toBe(false);
    expect(String(thrown.text)).toContain("TypeError");

    await expect(agent.request("click-ref", { ref: "e99999" })).rejects.toThrow(/Unknown ref/);

    await agent.request("click-ref", { ref: linkRef });
    await vi.waitFor(async () => {
      const status = obj((await agent.request("status", {})) as Obj);
      expect(obj(status.state).url).toBe(`${origin}/other`);
    });
    await expect(agent.request("click-ref", { ref: saveRef })).rejects.toThrow(/Unknown ref|stale/);
    const other = String(obj(obj(await agent.request("snapshot", {})).result).text);
    expect(other).toContain('heading "Other page"');
  }));
