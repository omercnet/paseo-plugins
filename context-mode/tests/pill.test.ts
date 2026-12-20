import { expect, test, vi } from "vitest";
import { ContextModeComposerPill } from "../client/pill";

vi.mock("@getpaseo/plugin/client/ui", () => ({ ComposerPill: () => null }));

vi.mock("../client/messages", () => ({ useMessages: () => ({ t: (key: string) => key }) }));

test("pill opens the Knowledge section scoped by agent and workspace", () => {
  const openScreen = vi.fn();
  const pill = ContextModeComposerPill({
    agentId: "agent-1",
    workspaceId: "workspace-1",
    openScreen,
  } as never) as { props: { title: string; onPress(): void } };

  expect(pill.props.title).toBe("menu.knowledge");
  pill.props.onPress();

  expect(openScreen).toHaveBeenCalledWith({
    screenId: "context-mode",
    params: { section: "knowledge", agentId: "agent-1", workspaceId: "workspace-1" },
  });
});
