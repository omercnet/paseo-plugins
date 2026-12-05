import { readFile, stat } from "node:fs/promises";
import { expect, it, vi } from "vitest";
import type { JsonValue } from "../server/runtime-protocol";
import { withInspectBrowser } from "./agent-inspect-fixture";

vi.setConfig({ testTimeout: 90_000 });

type Obj = Record<string, JsonValue>;
const obj = (value: JsonValue | undefined): Obj => value as Obj;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47]);

it("selects, hovers, presses keys, scrolls, waits, answers dialogs, captures and reads storage", () =>
  withInspectBrowser(async ({ origin, agent }) => {
    const call = async (operation: Parameters<typeof agent.request>[0], input: Obj = {}) =>
      obj(obj(await agent.request(operation, input)).result);
    const evaluate = async (expression: string) =>
      String((await call("evaluate", { expression })).text);
    const refOf = async (pattern: RegExp) => {
      const text = String((await call("snapshot")).text);
      const ref = pattern.exec(text)?.[1];
      if (!ref) throw new Error(`snapshot lacked ${pattern}:\n${text}`);
      return ref;
    };

    await vi.waitFor(
      async () => {
        const status = obj((await agent.request("status", {})) as Obj);
        expect(obj(status.state).title).toBe("Inspect Fixture");
      },
      { timeout: 20_000 },
    );
    await agent.request("acquire-control", {});
    await agent.request("navigate", { action: { kind: "goto", url: `${origin}/tools` } });

    // select by value, by label, and refusal on something that is not a <select>
    const colorRef = await refOf(/combobox "Color"[^\n]*\[ref=(e\d+)\]/);
    expect(await call("select-ref", { ref: colorRef, values: ["g"] })).toMatchObject({
      selected: ["Green"],
    });
    expect(await evaluate("document.getElementById('picked').textContent")).toBe("picked g");
    await call("select-ref", { ref: colorRef, values: ["Blue"] });
    expect(await evaluate("document.getElementById('color').value")).toBe("b");
    await expect(call("select-ref", { ref: colorRef, values: ["Purple"] })).rejects.toThrow(
      /no option matching Purple/,
    );
    const hoverRef = await refOf(/button "Hover me" \[ref=(e\d+)\]/);
    await expect(call("select-ref", { ref: hoverRef, values: ["x"] })).rejects.toThrow(
      /not a <select>/,
    );

    // hover, then a key on the focused field
    await call("hover-ref", { ref: hoverRef });
    expect(await evaluate("document.getElementById('tip').textContent")).toBe("tip shown");
    const nameRef = await refOf(/textbox "Name"[^\n]*\[ref=(e\d+)\]/);
    await call("fill-ref", { ref: nameRef, text: "Ada" });
    await call("press-key", { key: "Enter" });
    expect(await evaluate("document.getElementById('submitted').textContent")).toBe(
      "submitted Ada",
    );

    // scroll the page
    expect(await evaluate("window.scrollY")).toBe("0");
    await call("scroll", { deltaY: 600 });
    await vi.waitFor(async () =>
      expect(Number(await evaluate("window.scrollY"))).toBeGreaterThan(0),
    );
    await expect(call("scroll", {})).rejects.toThrow(/nonzero/);

    // wait: met after a delayed update, timed out when never met
    await call("click-ref", { ref: await refOf(/button "Load" \[ref=(e\d+)\]/) });
    expect(await call("wait-for", { text: "loaded later", timeoutMs: 10_000 })).toMatchObject({
      matched: true,
    });
    expect(await call("wait-for", { urlContains: "/tools", networkIdle: true })).toMatchObject({
      matched: true,
    });
    expect(await call("wait-for", { text: "never appears", timeoutMs: 400 })).toMatchObject({
      matched: false,
      timedOut: true,
      unmet: ['text "never appears" is not on the page'],
    });
    await expect(call("wait-for", {})).rejects.toThrow(/at least one condition/);

    // screenshots of the viewport, the whole page and one element
    const viewport = await call("screenshot", { name: "view" });
    expect(viewport.path).toMatch(/session-files\/[^/]+\/view\.png$/);
    expect((await readFile(String(viewport.path))).subarray(0, 4)).toEqual(PNG_SIGNATURE);
    const full = await call("screenshot", { fullPage: true });
    expect(Number(full.height)).toBeGreaterThan(Number(viewport.height));
    const element = await call("screenshot", { ref: nameRef });
    expect(element).toMatchObject({ scope: "element" });
    expect(Number(element.height)).toBeLessThan(Number(viewport.height));
    expect((await stat(String(element.path))).size).toBe(element.bytes);

    // cookies (HttpOnly included) and web storage
    const storage = await call("storage");
    const cookies = (obj(storage.cookies).entries as Obj[]).map((cookie) => cookie.name);
    expect(cookies).toEqual(expect.arrayContaining(["session", "visible"]));
    expect(obj(obj(storage.localStorage).entries)).toMatchObject({ theme: "dark" });
    expect(await call("storage", { area: "cookies" })).not.toHaveProperty("localStorage");

    // vitals
    const performance = obj((await call("performance")).vitals);
    expect(performance.navigation).toMatchObject({ loadMs: expect.any(Number) });

    // a dialog blocks the page; waiting reports it and the agent answers it
    expect(await call("dialog", { action: "status" })).toBeNull();
    await call("click-ref", { ref: await refOf(/button "Ask" \[ref=(e\d+)\]/) });
    await vi.waitFor(async () =>
      expect(await call("dialog", { action: "status" })).toMatchObject({
        type: "confirm",
        message: "Proceed?",
      }),
    );
    expect(await call("wait-for", { text: "anything", timeoutMs: 5_000 })).toMatchObject({
      matched: false,
      timedOut: false,
      dialog: { message: "Proceed?" },
    });
    await call("dialog", { action: "accept" });
    await vi.waitFor(async () => expect(await evaluate("document.title")).toBe("answered true"));

    // a trace of some activity is saved as JSON
    await call("trace-start");
    await agent.request("navigate", { action: { kind: "goto", url: `${origin}/other` } });
    const trace = await call("trace-stop", { name: "flow" });
    expect(trace.path).toMatch(/session-files\/[^/]+\/flow\.json$/);
    expect(Number(trace.bytes)).toBeGreaterThan(0);
    await expect(call("trace-stop")).rejects.toThrow(/No trace is running/);
  }));
