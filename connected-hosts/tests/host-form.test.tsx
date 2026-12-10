import type { HostSummary } from "@getpaseo/protocol/hosts";
import { describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ slots: [] as unknown[], index: 0, update: vi.fn() }));

vi.mock("react", async (importActual) => ({
  ...(await importActual<typeof import("react")>()),
  useState: (initial: unknown) => {
    const i = state.index++;
    if (!(i in state.slots)) state.slots[i] = initial;
    return [
      state.slots[i],
      (next: unknown) => {
        state.slots[i] =
          typeof next === "function" ? (next as (v: unknown) => unknown)(state.slots[i]) : next;
      },
    ];
  },
}));
vi.mock("@getpaseo/plugin/client", () => ({
  usePaseo: () => ({ hosts: { update: state.update } }),
}));
vi.mock("@getpaseo/plugin/client/ui", () => ({ Icon: () => null, TextInput: () => null }));
vi.mock("react-native", () => ({ Pressable: () => null, Text: () => null, View: () => null }));

import { HostForm } from "../client/parts";

type Props = Record<string, unknown> & { children?: unknown };
type El = { type?: unknown; props?: Props } | unknown[] | null | undefined | string | boolean;

function collect(node: El, match: (props: Props) => boolean, out: Props[] = []) {
  if (Array.isArray(node)) for (const child of node) collect(child as El, match, out);
  else if (node && typeof node === "object" && node.props) {
    if (match(node.props)) out.push(node.props);
    collect(node.props.children as El, match, out);
  }
  return out;
}

const base: HostSummary = {
  registrationId: "reg_1",
  serverId: "srv_build",
  label: "Build box",
  source: { id: "cli", key: "build-box" },
  metadata: { team: "infra" },
  enabled: true,
  status: "online",
  targetDescription: "ssh://deploy@build-box",
  lastOnlineAt: null,
  nextRetryAt: null,
  error: null,
};

// Renders until the render-phase reseed settles, then returns the fields by label.
function render(host: HostSummary) {
  let tree: El = null;
  for (let pass = 0; pass < 3; pass++) {
    state.index = 0;
    tree = HostForm({
      host,
      styles: {} as never,
      theme: { colors: {} } as never,
      onCancel: () => {},
      onDone: () => {},
    }) as El;
  }
  const fields = Object.fromEntries(
    collect(tree, (props) => "onChangeText" in props).map((field) => [field.label, field]),
  );
  const [save] = collect(tree, (props) => props.label === "Save changes");
  return { fields, save: save.onPress as () => Promise<void> };
}

describe("HostForm edit reseed", () => {
  it("follows an external change in untouched fields and keeps the user's edit", async () => {
    state.slots = [];
    state.update.mockResolvedValue(undefined);
    let form = render(base);
    expect(form.fields.Label.value).toBe("Build box");
    (form.fields.Label.onChangeText as (text: string) => void)("Mine");

    form = render({ ...base, label: "Theirs", metadata: { team: "ops" } });
    expect(form.fields.Label.value).toBe("Mine");
    expect(form.fields.Metadata.value).toBe("team=ops");

    await form.save();
    expect(state.update).toHaveBeenCalledWith("reg_1", { label: "Mine" });
  });

  it("never writes back stale values when nothing was edited", async () => {
    state.slots = [];
    state.update.mockClear();
    render(base);
    const form = render({ ...base, label: "Theirs", metadata: { team: "ops" } });
    expect(form.fields.Label.value).toBe("Theirs");
    await form.save();
    expect(state.update).not.toHaveBeenCalled();
  });

  it("keeps a field the user typed back to its saved value", async () => {
    state.slots = [];
    state.update.mockClear();
    let form = render(base);
    const type = form.fields.Label.onChangeText as (text: string) => void;
    type("Mine");
    form = render(base);
    (form.fields.Label.onChangeText as (text: string) => void)("Build box");
    form = render({ ...base, label: "Theirs" });
    expect(form.fields.Label.value).toBe("Build box");
    await form.save();
    expect(state.update).toHaveBeenCalledWith("reg_1", { label: "Build box" });
  });

  it("clears the paste note once the user types in the connection", () => {
    state.slots = [];
    let form = render(base);
    const field = () => form.fields["New connection"];
    (field().onChangeText as (text: string) => void)("http://build-box:6767");
    form = render(base);
    expect(field().hint).toMatch(/unencrypted/);
    (field().onChangeText as (text: string) => void)("ws://build-box:676");
    form = render(base);
    expect(field().hint).not.toMatch(/unencrypted/);
  });
});
