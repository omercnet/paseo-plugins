// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { OmpExtensionsSection } from "../client/omp-extensions-section";

const state = vi.hoisted(() => ({
  patch: undefined as number | undefined,
  enabled: true,
  show: vi.fn(),
}));

vi.mock("@getpaseo/plugin/client", () => ({
  useRpc: () => async (input: { enabled?: boolean }) =>
    input.enabled === undefined
      ? {
          status: "ready",
          items: [
            {
              id: "extension-module:guard",
              name: "guard",
              path: "~/guard.ts",
              kind: "tool",
              level: "user",
              enabled: state.enabled,
            },
          ],
        }
      : { status: "ok" },
}));
vi.mock("@getpaseo/plugin/client/ui", () => ({
  SettingsCard: (props: { children?: ReactNode }) => <div>{props.children}</div>,
  SettingsSection: (props: { children?: ReactNode }) => <div>{props.children}</div>,
  SettingsSwitch: (props: { label: string; onValueChange(): void }) => (
    <button type="button" onClick={props.onValueChange}>
      {props.label}
    </button>
  ),
  useToast: () => ({ show: state.show, error() {} }),
}));
vi.mock("../client/omp-store-state", () => ({
  ompStoreKey: () => "default",
  useOmpBinaryVersion: () =>
    state.patch === undefined
      ? undefined
      : { major: 19, minor: 8, patch: state.patch, prerelease: null },
}));
vi.mock("../client/omp-accounts-section", () => ({ ConfirmModal: () => null, describe: String }));
vi.mock("react-native", () => ({
  View: (props: { children?: ReactNode }) => <div>{props.children}</div>,
  Text: (props: { children?: ReactNode }) => <span>{props.children}</span>,
}));

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  state.show.mockClear();
  container = document.createElement("div");
  root = createRoot(container);
});

afterEach(async () => {
  await act(() => root.unmount());
  vi.unstubAllGlobals();
});

/** Flips the one tool, which needs no confirmation, and returns the toast texts. */
async function flip(patch: number | undefined, enabled: boolean) {
  state.patch = patch;
  state.enabled = enabled;
  const styles = {} as Parameters<typeof OmpExtensionsSection>[0]["styles"];
  const theme = {} as Parameters<typeof OmpExtensionsSection>[0]["theme"];
  await act(async () =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <OmpExtensionsSection theme={theme} styles={styles} />
      </QueryClientProvider>,
    ),
  );
  await vi.waitFor(() => expect(container.querySelector("button")).not.toBeNull());
  await act(async () => container.querySelector("button")?.click());
  await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
  return state.show.mock.calls.map((call) => call[0]);
}

const RESTART = "Turned on. An agent that is already running needs a restart to load it.";

describe("extension toggle message", () => {
  test("19.8.15 asks for /reload after turning on", async () => {
    expect(await flip(15, false)).toEqual([
      "Turned on. Send /reload in agents that are already running to load it.",
    ]);
  });

  test("19.8.15 asks to wait, then /reload, after turning off", async () => {
    expect(await flip(15, true)).toEqual([
      "Turned off. In agents that are already running, wait a few seconds, then send /reload.",
    ]);
  });

  test.each([14, undefined])("patch %s keeps the restart text when turned on", async (patch) => {
    expect(await flip(patch, false)).toEqual([RESTART]);
  });

  test.each([14, undefined])("patch %s says nothing when turned off", async (patch) => {
    expect(await flip(patch, true)).toEqual([]);
  });
});
