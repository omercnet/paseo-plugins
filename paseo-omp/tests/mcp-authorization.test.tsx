// @vitest-environment happy-dom
import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  OmpMcpAuthorizationCard,
  type OmpMcpBrowserRequest,
  OmpMcpBrowserScreen,
} from "../client/mcp-authorization";

const workspace = vi.hoisted(() => ({ id: "workspace-1" as string | null }));

vi.mock("@getpaseo/plugin/client", () => ({
  useAgent: (_agentId: string, select: (agent: { workspaceId: string | null }) => unknown) =>
    select({ workspaceId: workspace.id }),
  openExternalUrl: async () => {},
}));
vi.mock("@getpaseo/plugin/client/ui", () => ({ Icon: () => null }));
vi.mock("react-native", () => ({
  View: (props: { children?: ReactNode }) => <div>{props.children}</div>,
  Text: (props: { children?: ReactNode }) => <span>{props.children}</span>,
  Pressable: (props: { children?: ReactNode; accessibilityLabel?: string; onPress?(): void }) => (
    <button type="button" aria-label={props.accessibilityLabel} onClick={props.onPress}>
      {props.children}
    </button>
  ),
}));

const AUTH_URL = "https://auth.example.test/authorize?state=opaque";
const theme = {
  colors: {
    surface1: "#222222",
    surface2: "#333333",
    border: "#444444",
    foreground: "#eeeeee",
    foregroundMuted: "#aaaaaa",
    accent: "#008800",
    accentForeground: "#ffffff",
    statusSuccess: "#008800",
    statusDanger: "#aa0000",
  },
} as PluginScreenProps["theme"];
const host = { id: "host-1", label: "Test host" };

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  workspace.id = "workspace-1";
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const paseoBrowserButton = () =>
  container.querySelector('[aria-label="Open MCP authorization in Paseo Browser"]');

async function showCard(platform: "web" | "ios", requests: OmpMcpBrowserRequest[] = []) {
  await act(async () => {
    root.render(
      <OmpMcpAuthorizationCard
        agentId="agent-1"
        host={host}
        theme={theme}
        layout={{ compact: false, platform }}
        timestamp={new Date(0)}
        item={{
          type: "plugin",
          kind: "omp-mcp-authorization",
          version: 1,
          data: { url: AUTH_URL, instructions: "Authorize the MCP server" },
        }}
        openPaseoBrowser={(request) => requests.push(request)}
      />,
    );
  });
}

test("hands the URL, the agent's workspace and the host to the browser screen", async () => {
  const requests: OmpMcpBrowserRequest[] = [];
  await showCard("web", requests);
  expect(container.textContent).toContain("Authorize the MCP server");
  expect(container.textContent).toContain(AUTH_URL);

  await act(async () => {
    (paseoBrowserButton() as HTMLButtonElement).click();
  });

  expect(requests).toEqual([
    { url: AUTH_URL, workspaceId: "workspace-1", serverId: "host-1", request: expect.any(String) },
  ]);
});

test("offers only this device on mobile and for an agent outside a workspace", async () => {
  await showCard("ios");
  expect(paseoBrowserButton()).toBeNull();
  workspace.id = null;
  await showCard("web");
  expect(paseoBrowserButton()).toBeNull();
  expect(container.textContent).toContain("Open on this device");
  expect(container.textContent).toContain("paste it into the OMP prompt");
});

async function showScreen(params: Record<string, string>, openBrowser?: (input: unknown) => void) {
  await act(async () => {
    root.render(
      <OmpMcpBrowserScreen
        host={host}
        theme={theme}
        layout={{ compact: false, platform: "web" }}
        params={params}
        openScreen={() => {}}
        navigation={{
          openAgent() {},
          openWorkspace() {},
          ...(openBrowser ? { openBrowser } : {}),
        }}
      />,
    );
  });
}

test("opens a request in a Paseo Browser tab once, even when the screen comes back", async () => {
  const opened: unknown[] = [];
  const params = { url: AUTH_URL, workspaceId: "workspace-1", serverId: "host-1", request: "r-1" };
  await showScreen(params, (input) => opened.push(input));
  expect(opened).toEqual([{ url: AUTH_URL, workspaceId: "workspace-1", serverId: "host-1" }]);
  expect(container.textContent).toContain("Opened in a Paseo Browser tab");

  await act(() => root.unmount());
  root = createRoot(container);
  await showScreen(params, (input) => opened.push(input));
  expect(opened).toHaveLength(1);
  expect(container.textContent).toContain("Opened in a Paseo Browser tab");
});

test("reports a failed handoff and retries it when the screen comes back", async () => {
  const params = { url: AUTH_URL, workspaceId: "workspace-1", serverId: "host-1", request: "r-4" };
  await showScreen(params, () => {
    throw new Error("the desktop shell refused");
  });
  expect(container.textContent).toContain("Could not open a Paseo Browser tab");
  expect(container.textContent).not.toContain("Opened in a Paseo Browser tab");

  await act(() => root.unmount());
  root = createRoot(container);
  const opened: unknown[] = [];
  await showScreen(params, (input) => opened.push(input));
  expect(opened).toEqual([{ url: AUTH_URL, workspaceId: "workspace-1", serverId: "host-1" }]);
  expect(container.textContent).toContain("Opened in a Paseo Browser tab");
});

test("explains that only the desktop app opens Paseo Browser tabs", async () => {
  await showScreen({
    url: AUTH_URL,
    workspaceId: "workspace-1",
    serverId: "host-1",
    request: "r-2",
  });
  expect(container.textContent).toContain("only in the Paseo desktop app");
  expect(container.textContent).toContain("Open on this device");
});

test("refuses a request it cannot open", async () => {
  const opened: unknown[] = [];
  await showScreen(
    { url: "javascript:alert(1)", workspaceId: "workspace-1", serverId: "host-1", request: "r-3" },
    (input) => opened.push(input),
  );
  expect(opened).toEqual([]);
  expect(container.textContent).toContain("not valid");
});
