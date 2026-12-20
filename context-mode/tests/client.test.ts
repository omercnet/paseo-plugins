import { describe, expect, type Mock, test, vi } from "vitest";
import en from "../client/locales/en";
import ko from "../client/locales/ko";
import { messages } from "../client/messages";

vi.mock("../client/chat-footer", () => ({ ContextModeChatFooter: () => null }));
vi.mock("../client/footer", () => ({ ContextModeFooter: () => null }));
vi.mock("../client/pill", () => ({ ContextModeComposerPill: () => null }));
vi.mock("../client/surface", () => ({ ContextModeSurface: () => null }));
vi.mock("../client/settings-screen", () => ({ ContextModeSettingsScreen: () => null }));

import contribute from "../index.client";

const METHODS = [
  "addComposerPillItem",
  "addSettingsScreen",
  "addScreen",
  "addSidebarFooterItem",
  "addAction",
  "addKeybinding",
  "addCommandCenterItem",
  "addChatFooterItem",
] as const;

function fakeClient(without: readonly string[] = []) {
  const calls: { method: string; value: Record<string, unknown>; remove: Mock }[] = [];
  const client: Record<string, unknown> = { openSettings: vi.fn() };
  for (const method of METHODS) {
    if (without.includes(method)) continue;
    client[method] = vi.fn((value: Record<string, unknown>) => {
      const remove = vi.fn();
      calls.push({ method, value, remove });
      return remove;
    });
  }
  return { client, calls };
}

describe("client contributions", () => {
  test("leaves action, settings and composer titles for Paseo to resolve on language changes", () => {
    const { client, calls } = fakeClient();
    const cleanup = contribute(client as never);
    const labels = calls.filter(({ method }) =>
      ["addAction", "addSettingsScreen", "addComposerPillItem"].includes(method),
    );
    expect(labels).toHaveLength(4);
    for (const { value } of labels) expect(value.title).toEqual(expect.any(Object));
    cleanup();
  });

  test("ships both catalogs with matching messages, including destructive confirmations", () => {
    // The SDK validates interpolation arguments when defining the catalogs.
    expect(messages.resources.en).toBe(en);
    expect(messages.resources.ko).toBe(ko);
    function keys(resource: object): string[] {
      return Object.entries(resource)
        .flatMap(([key, value]) =>
          typeof value === "string" ? [key] : keys(value).map((child) => `${key}.${child}`),
        )
        .sort();
    }
    expect(keys(ko)).toEqual(keys(en));
    expect(ko.knowledge.reviewPurge).toContain("{{target}}");
    expect(ko.knowledge.reviewPurge).toContain("{{path}}");
    expect(ko.knowledge.reviewPurge).toContain("{{effect}}");
  });

  test("binds the opener and knowledge search to actions and cleans up in reverse", () => {
    const { client, calls } = fakeClient();
    const cleanup = contribute(client as never);
    const actions = calls.filter(({ method }) => method === "addAction").map(({ value }) => value);

    expect(actions.map(({ id }) => id)).toEqual(["open", "search-knowledge"]);
    const openScreen = vi.fn();
    for (const action of actions) (action.run as (context: unknown) => void)({ openScreen });
    expect(openScreen.mock.calls).toEqual([
      [{ screenId: "context-mode" }],
      [{ screenId: "context-mode", params: { section: "knowledge" } }],
    ]);
    const items = calls.filter(({ method }) => method === "addCommandCenterItem");
    expect(items.map(({ value }) => value.action)).toEqual(["open", "search-knowledge"]);
    expect(calls.find(({ method }) => method === "addKeybinding")?.value).toEqual({
      action: "open",
      combo: "Mod+Shift+X",
    });

    cleanup();
    for (const { remove } of calls) expect(remove).toHaveBeenCalledOnce();
    expect(calls.at(-1)?.remove.mock.invocationCallOrder[0]).toBeLessThan(
      calls[0].remove.mock.invocationCallOrder[0],
    );
  });

  test("skips the chat footer on apps without it", () => {
    const { client, calls } = fakeClient(["addChatFooterItem"]);
    contribute(client as never);
    expect(calls.some(({ method }) => method === "addChatFooterItem")).toBe(false);
  });
});
