// @vitest-environment happy-dom
import type { PluginComposerPillPopoverProps } from "@getpaseo/plugin/client";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { McpPopover } from "../client/mcp-popover";

interface TestVersion {
  major: number;
  minor: number;
  patch: number;
  prerelease: null;
}

const state = vi.hoisted(() => ({
  version: undefined as TestVersion | undefined,
  send: vi.fn(async (_command: string) => {}),
}));

vi.mock("@getpaseo/plugin/client", () => ({
  useAgent: () => ({ provider: "omp", status: "idle", cwd: "/work/repo" }),
  usePaseo: () => ({ agents: { ref: () => ({ send: state.send }) } }),
}));
vi.mock("@getpaseo/plugin/client/ui", () => ({ TextInput: () => null }));
vi.mock("../client/omp-store-state", () => ({
  useOmpBinaryVersion: () => state.version,
  useOmpProvider: () => ({ id: "omp" }),
}));
vi.mock("../client/popover-frame", () => ({
  PopoverFrame: (props: { children?: ReactNode }) => <div>{props.children}</div>,
}));
vi.mock("react-native", () => ({
  View: (props: { children?: ReactNode }) => <div>{props.children}</div>,
  Text: (props: { children?: ReactNode }) => <span>{props.children}</span>,
  Pressable: (props: { children?: ReactNode; accessibilityLabel?: string; onPress?(): void }) => (
    <button type="button" aria-label={props.accessibilityLabel} onClick={props.onPress}>
      {props.children}
    </button>
  ),
}));

const props = {
  agentId: "agent-1",
  close() {},
  layout: { compact: false, platform: "web" },
  theme: { colors: {} },
} as unknown as PluginComposerPillPopoverProps;

const version = (major: number, minor: number, patch: number): TestVersion => ({
  major,
  minor,
  patch,
  prerelease: null,
});

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  state.send.mockClear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

async function show(v: TestVersion | undefined) {
  state.version = v;
  await act(async () => root.render(<McpPopover {...props} />));
}

const button = (label: string) => container.querySelector(`[aria-label="${label}"]`);

describe("MCP popover reload actions", () => {
  test("at 19.7.0 only Apply now is offered", async () => {
    await show(version(19, 7, 0));
    expect(button("Apply now")).not.toBeNull();
    expect(button("Reload, keep cache")).toBeNull();
    expect(button("Reload with subagents")).toBeNull();
  });

  test("below 19.7.0 no reload action is offered", async () => {
    await show(version(19, 6, 1));
    expect(button("Apply now")).toBeNull();
    expect(button("Reload, keep cache")).toBeNull();
    expect(button("Reload with subagents")).toBeNull();
  });

  test.each([
    ["Apply now", "/refresh"],
    ["Reload, keep cache", "/reload keep"],
    ["Reload with subagents", "/reload tree"],
  ])("from 19.7.1 on, %s sends %s", async (label, command) => {
    await show(version(19, 8, 3));
    await act(async () => (button(label) as HTMLButtonElement).click());
    expect(state.send).toHaveBeenCalledExactlyOnceWith(command);
  });
});

describe("MCP popover reload keep text", () => {
  test("at 19.8.15 says tool changes apply now where possible", async () => {
    await show(version(19, 8, 15));
    expect(container.textContent).toContain(
      "without breaking the prompt cache, and tool changes apply now where possible, the rest at the next refresh.",
    );
  });

  test.each([
    ["19.8.14", version(19, 8, 14)],
    ["an unknown version", undefined],
  ])("%s keeps the old text", async (_name, v) => {
    await show(v);
    expect(container.textContent).not.toContain("where possible");
    if (v) {
      expect(container.textContent).toContain(
        "without breaking the prompt cache, and changes apply at the next refresh.",
      );
    }
  });
});
