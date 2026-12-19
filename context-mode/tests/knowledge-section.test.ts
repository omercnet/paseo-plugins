import { expect, test, vi } from "vitest";

vi.mock("@getpaseo/plugin/client", () => ({ useRpc: () => null }));
vi.mock("@getpaseo/plugin/client/ui", () => ({
  ScrollView: () => null,
  SettingsSection: () => null,
  TextInput: () => null,
}));
vi.mock("@tanstack/react-query", () => ({
  useIsMutating: () => 0,
  useMutation: () => null,
  useQueryClient: () => null,
}));
vi.mock("react-native", () => ({ Text: () => null, View: () => null }));
vi.mock("../client/controls", () => ({
  ActionButton: () => null,
  Card: () => null,
  Choices: () => null,
  ErrorText: () => null,
  Pending: () => null,
}));

import { PURGE_CONSEQUENCE } from "../client/knowledge-section";

test("forgetting a session says the sources it indexed are deleted too", () => {
  expect(PURGE_CONSEQUENCE.session).toBe(
    "The session's recorded activity, resume state and the sources it indexed are deleted.",
  );
});
