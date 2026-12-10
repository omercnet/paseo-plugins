import type { PluginComposerPillItemProps } from "@getpaseo/plugin/client";
import { expect, test, vi } from "vitest";

vi.mock("@getpaseo/plugin/client/ui", () => ({ ComposerPill: "ComposerPill" }));
vi.mock("react-native", () => ({
  ActivityIndicator: "ActivityIndicator",
  Pressable: "Pressable",
  StyleSheet: {
    absoluteFillObject: {},
    create<T>(styles: T): T {
      return styles;
    },
    hairlineWidth: 1,
  },
  Text: "Text",
  View: "View",
}));

import { QueensPill } from "../client/composer-pill";
import { QueensPopover } from "../client/queens-popover";

test("the Queens pill opens the game popover", () => {
  const openPopover = vi.fn();
  const pill = QueensPill({ openPopover } as unknown as PluginComposerPillItemProps);

  pill.props.onPress();
  expect(openPopover).toHaveBeenCalledWith(QueensPopover);
});
