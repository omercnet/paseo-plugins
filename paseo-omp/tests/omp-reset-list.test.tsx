// @vitest-environment happy-dom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { ResetList } from "../client/omp-reset-list";
import type { OmpAccountResets } from "../shared/omp-accounts";

vi.mock("react-native", () => ({
  View: (props: { children?: ReactNode }) => <div>{props.children}</div>,
  Text: (props: { children?: ReactNode }) => <span>{props.children}</span>,
}));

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

/** The text of every label and line, in order. */
async function render(resets: OmpAccountResets["banked"]) {
  const styles = {} as Parameters<typeof ResetList>[0]["styles"];
  await act(() => root.render(<ResetList resets={resets} styles={styles} />));
  return [...container.querySelectorAll("span")].map((node) => node.textContent);
}

describe("banked reset list", () => {
  test("lists each one with what it clears and marks only the next", async () => {
    const lines = await render([
      {
        title: "Full limit reset",
        clears: ["anthropic:5h"],
        expiresAt: "2099-01-01T00:00:00Z",
        next: true,
      },
      { title: null, clears: [], expiresAt: null, next: false },
    ]);
    expect(lines).toEqual([
      "Full limit reset",
      "Offered next",
      "Clears Claude 5h. Expires 2099-01-01.",
      "Untitled reset",
    ]);
  });

  test("adds nothing when OMP gives no details", async () => {
    await render(undefined);
    expect(container.innerHTML).toBe("");
  });
});
