import type { HostDirectory, HostSummary } from "@getpaseo/protocol/hosts";
import { describe, expect, it, vi } from "vitest";
import { followHostCommands } from "../client/commands";

interface Item {
  id: string;
  title: string;
  onSelect(input: { openScreen(input: unknown): void }): void;
}

const directory = (...hosts: Array<[string, string | null]>) =>
  ({
    self: { serverId: "srv_self", label: "Laptop" },
    hosts: hosts.map(([registrationId, label]) => ({
      registrationId,
      label,
      targetDescription: `tcp://${registrationId}:6767`,
    })),
  }) as unknown as HostDirectory & { hosts: HostSummary[] };

describe("followHostCommands", () => {
  it("keeps one row per host, replacing it only when its name changes", () => {
    let snapshot = (_directory: HostDirectory) => {};
    const release = vi.fn(async () => {});
    const removes = new Map<string, () => void>();
    const addCommandCenterItem = vi.fn((item: Item) => {
      const remove = vi.fn();
      removes.set(item.title, remove);
      return remove;
    });
    const paseo = {
      hosts: {
        observe: () => ({
          subscribe(observer: { snapshot(directory: HostDirectory): void }) {
            snapshot = observer.snapshot;
            return () => {};
          },
          release,
        }),
      },
    };
    const stop = followHostCommands({ addCommandCenterItem, paseo } as never);
    const titles = () => addCommandCenterItem.mock.calls.map(([item]) => item.title);

    snapshot(directory(["a", "Build box"], ["b", null]));
    snapshot(directory(["a", "Build box"], ["b", null]));
    expect(titles()).toEqual(["Connected host: Build box", "Connected host: tcp://b:6767"]);

    const openScreen = vi.fn();
    addCommandCenterItem.mock.calls[0][0].onSelect({ openScreen });
    expect(openScreen).toHaveBeenCalledWith({ screenId: "connected-host", params: { id: "a" } });

    snapshot(directory(["a", "CI box"]));
    expect(titles().at(-1)).toBe("Connected host: CI box");
    expect(removes.get("Connected host: Build box")).toHaveBeenCalledOnce();
    expect(removes.get("Connected host: tcp://b:6767")).toHaveBeenCalledOnce();
    expect(removes.get("Connected host: CI box")).not.toHaveBeenCalled();

    stop();
    expect(removes.get("Connected host: CI box")).toHaveBeenCalledOnce();
    expect(release).toHaveBeenCalledOnce();
  });
});
