import type { ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const hooks = vi.hoisted(() => ({
  slots: [] as unknown[],
  index: 0,
  layoutEffects: [] as Array<() => unknown>,
  platformOS: "android" as "android" | "ios" | "web",
}));

vi.mock("react", () => ({
  useRef: (initial: unknown) => {
    const index = hooks.index++;
    hooks.slots[index] ??= { current: initial };
    return hooks.slots[index];
  },
  useState: (initial: unknown) => {
    const index = hooks.index++;
    if (!(index in hooks.slots)) {
      hooks.slots[index] = typeof initial === "function" ? (initial as () => unknown)() : initial;
    }
    return [
      hooks.slots[index],
      (next: unknown) => {
        hooks.slots[index] =
          typeof next === "function"
            ? (next as (previous: unknown) => unknown)(hooks.slots[index])
            : next;
      },
    ];
  },
  useEffect: () => {
    hooks.index++;
  },
  useLayoutEffect: (effect: () => unknown) => {
    hooks.index++;
    hooks.layoutEffects.push(effect);
  },
}));
vi.mock("react-native", () => ({
  Platform: {
    get OS() {
      return hooks.platformOS;
    },
  },
  // Omit absoluteFillObject to mirror native runtimes where spreading it yields no insets.
  StyleSheet: { create: <T,>(styles: T) => styles },
  BackHandler: { addEventListener: () => ({ remove: vi.fn() }) },
  Pressable: "Pressable",
  ScrollView: "ScrollView",
  Text: "Text",
  View: "View",
}));
vi.mock("@getpaseo/plugin/client/ui", () => ({ Icon: "Icon" }));
vi.mock("./browser-toolbar-menu-web", () => ({
  bindBrowserToolbarMenuWeb: () => () => {},
  focusBrowserMenuTrigger: () => {},
}));
vi.mock("./browser-toolbar-submenu", () => ({
  BrowserToolbarSubmenu: "BrowserToolbarSubmenu",
}));

import { BrowserToolbarMenu, type BrowserToolbarMenuProps } from "./browser-toolbar-menu";

type TestElement = ReactElement<Record<string, unknown>>;

function flattenStyle(style: unknown): Record<string, unknown> {
  if (!style) return {};
  if (Array.isArray(style)) {
    return Object.assign({}, ...style.map((entry) => flattenStyle(entry)));
  }
  return typeof style === "object" ? (style as Record<string, unknown>) : {};
}

function findByType(node: unknown, type: string): TestElement | null {
  const stack: unknown[] = [node];
  while (stack.length) {
    const current = stack.shift();
    if (!current || typeof current !== "object") continue;
    if (Array.isArray(current)) {
      stack.unshift(...current);
      continue;
    }
    const element = current as TestElement;
    if (element.type === type) return element;
    stack.unshift(element.props.children);
  }
  return null;
}

function findByRole(node: unknown, role: string): TestElement | null {
  const stack: unknown[] = [node];
  while (stack.length) {
    const current = stack.shift();
    if (!current || typeof current !== "object") continue;
    if (Array.isArray(current)) {
      stack.unshift(...current);
      continue;
    }
    const element = current as TestElement;
    if (element.props.accessibilityRole === role) return element;
    stack.unshift(element.props.children);
  }
  return null;
}

function createProps(overrides: Partial<BrowserToolbarMenuProps> = {}): BrowserToolbarMenuProps {
  return {
    theme: { colors: new Proxy({}, { get: () => "#777" }) },
    title: "Browser menu",
    compact: hooks.platformOS !== "web",
    paneRef: {
      current: {
        measureInWindow: (cb: (x: number, y: number, w: number, h: number) => void) =>
          cb(0, 105, 373, 721),
      },
    },
    anchorRef: {
      current: {
        measureInWindow: (cb: (x: number, y: number, w: number, h: number) => void) =>
          cb(337, 162, 28, 28),
      },
    },
    paneSize: { width: 373, height: 721 },
    preferredHeight: 252,
    onClose: vi.fn(),
    shouldRestoreFocus: () => true,
    children: null,
    ...overrides,
  } as unknown as BrowserToolbarMenuProps;
}

function renderMenu(props: BrowserToolbarMenuProps) {
  hooks.index = 0;
  hooks.layoutEffects = [];
  return BrowserToolbarMenu(props) as TestElement;
}

beforeEach(() => {
  hooks.slots = [];
  hooks.index = 0;
  hooks.layoutEffects = [];
  hooks.platformOS = "android";
});

describe("BrowserToolbarMenu", () => {
  it("uses explicit absolute inset styles for overlay and backdrop without StyleSheet.absoluteFillObject", () => {
    const props = createProps();
    const overlay = renderMenu(props);
    expect(flattenStyle(overlay.props.style)).toMatchObject({
      position: "absolute",
      top: 0,
      right: 0,
      bottom: 0,
      left: 0,
      zIndex: 100,
      elevation: 16,
    });
    const backdrop = findByType(overlay, "Pressable");
    expect(backdrop).not.toBeNull();
    expect(flattenStyle(backdrop?.props.style)).toMatchObject({
      position: "absolute",
      top: 0,
      right: 0,
      bottom: 0,
      left: 0,
    });
  });

  it("gives the menu an explicit height on native and shrinks to measured ScrollView content", () => {
    hooks.platformOS = "android";
    const props = createProps({ preferredHeight: 252 });
    renderMenu(props);
    for (const effect of hooks.layoutEffects) effect();
    const opened = renderMenu(props);
    const menu = findByRole(opened, "menu");
    const scroll = findByType(menu, "ScrollView");
    expect(flattenStyle(menu?.props.style)).toMatchObject({
      left: 65,
      top: 89,
      width: 300,
      height: 252,
      maxHeight: 252,
      overflow: "hidden",
    });
    expect(flattenStyle(scroll?.props.style)).toMatchObject({ flex: 1 });
    const onContentSizeChange = scroll?.props.onContentSizeChange as
      | ((width: number, height: number) => void)
      | undefined;
    expect(onContentSizeChange).toBeTypeOf("function");
    onContentSizeChange?.(300, 180);
    const resized = renderMenu(props);
    expect(flattenStyle(findByRole(resized, "menu")?.props.style)).toMatchObject({
      height: 182,
      maxHeight: 252,
    });
  });

  it("keeps web menu overflow visible and maxHeight-driven", () => {
    hooks.platformOS = "web";
    const props = createProps({ compact: false, preferredHeight: 176 });
    renderMenu(props);
    for (const effect of hooks.layoutEffects) effect();
    const opened = renderMenu(props);
    const menuStyle = flattenStyle(findByRole(opened, "menu")?.props.style);
    const scrollStyle = flattenStyle(findByType(opened, "ScrollView")?.props.style);
    expect(menuStyle).toMatchObject({
      overflow: "visible",
      maxHeight: 176,
    });
    expect(menuStyle.height).toBeUndefined();
    expect(scrollStyle).toMatchObject({ maxHeight: 174 });
  });
});
