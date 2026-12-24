// @vitest-environment happy-dom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { EditableScalarValue, type SettingDraft } from "../client/omp-setting-value";
import type { OmpSetting } from "../shared/omp-settings";

vi.mock("react-native", () => ({
  View: (props: { children?: ReactNode }) => <div>{props.children}</div>,
  Text: (props: { children?: ReactNode }) => <span>{props.children}</span>,
  Switch: (props: { disabled?: boolean; value: boolean }) => (
    <input type="checkbox" disabled={props.disabled} checked={props.value} readOnly />
  ),
  Pressable: (props: { children?: ReactNode; disabled?: boolean; onPress(): void }) => (
    <button type="button" disabled={props.disabled} onClick={props.onPress}>
      {props.children}
    </button>
  ),
}));
vi.mock("@getpaseo/plugin/client/ui", () => ({
  TextInput: (props: { value: string; editable: boolean }) => (
    <input type="text" value={props.value} disabled={!props.editable} readOnly />
  ),
}));

const NOTE = "OMP reads this setting only from your own settings";
const IGNORED = "The value saved in this project is ignored";
const SETTING: OmpSetting = {
  path: "tools.textToolCalls",
  type: "boolean",
  description: "",
  value: false,
};

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  root = createRoot(container);
});

afterEach(async () => {
  await act(() => root.unmount());
  vi.unstubAllGlobals();
});

async function render(setting: OmpSetting, draft?: SettingDraft) {
  const onReset = vi.fn();
  const styles = {} as Parameters<typeof EditableScalarValue>[0]["styles"];
  await act(() =>
    root.render(
      <EditableScalarValue
        setting={setting}
        draft={draft}
        disabled={false}
        resetLabel="Reset to default"
        showReset={false}
        styles={styles}
        onSet={() => {}}
        onReset={onReset}
      />,
    ),
  );
  return {
    onReset,
    control: container.querySelector("input"),
    button: container.querySelector("button"),
    text: container.textContent,
  };
}

describe("setting control", () => {
  test("is enabled in the user scope", async () => {
    const view = await render(SETTING);
    expect(view.control?.disabled).toBe(false);
    expect(view.text).not.toContain(NOTE);
  });

  test("locks a user-only setting in a workspace and says why", async () => {
    const view = await render({ ...SETTING, userOnly: true, ignoredProjectValue: false });
    expect(view.control?.disabled).toBe(true);
    expect(view.control?.checked).toBe(false);
    expect(view.text).toContain(NOTE);
    expect(view.text).not.toContain(IGNORED);
    expect(view.button).toBeNull();
  });

  test("offers to remove an ignored project value", async () => {
    const view = await render({ ...SETTING, userOnly: true, ignoredProjectValue: true });
    expect(view.text).toContain(IGNORED);
    await act(() => view.button?.click());
    expect(view.onReset).toHaveBeenCalledOnce();
  });

  test("says a pending removal applies with the other changes", async () => {
    const setting = { ...SETTING, userOnly: true, ignoredProjectValue: true };
    const view = await render(setting, { operation: "reset" });
    expect(view.text).toContain("Project value is removed when changes are applied");
    expect(view.button).toBeNull();
  });

  test("shows no switch when the user's value is unknown", async () => {
    const view = await render({ ...SETTING, value: undefined, userOnly: true });
    expect(view.control).toBeNull();
    expect(view.text).toContain(NOTE);
  });

  test("still edits text values", async () => {
    const view = await render({ ...SETTING, path: "personality", type: "string", value: "terse" });
    expect(view.control?.value).toBe("terse");
  });
});
