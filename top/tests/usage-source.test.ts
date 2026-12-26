import { describe, expect, it } from "vitest";
import { hostUsageSource, usageWindows } from "../server/usage-source";

const sample = { cpu: 12.4, memory: 81, disk: 95, io: 0 };

describe("host usage source", () => {
  it("reports each reading as a rounded bar whose tone follows its level", () => {
    const windows = usageWindows(sample);
    expect(windows.map(({ id, usedPct }) => [id, usedPct])).toEqual([
      ["cpu", 12],
      ["memory", 81],
      ["disk", 95],
    ]);
    expect(windows[0]?.tone).toBe("ok");
    expect(windows[2]?.tone).toBe("danger");
  });

  it("leaves out a reading the host cannot give instead of showing zero", () => {
    expect(usageWindows({ ...sample, cpu: null }).map(({ id }) => id)).toEqual(["memory", "disk"]);
  });

  it("is listed for the host and never for a session", async () => {
    const source = hostUsageSource(() => sample);
    expect(await source.discover({ kind: "global" })).toEqual([{ key: "host", input: {} }]);
    expect(await source.discover({ kind: "session", provider: "codex", env: {} })).toEqual([]);
  });
});
