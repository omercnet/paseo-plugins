import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readHostId } from "../server/host-id";

describe("readHostId", () => {
  it("prefers the id Paseo gives, then the daemon's own file, and never guesses", async () => {
    const home = await mkdtemp(join(tmpdir(), "top-host-"));
    expect(await readHostId({}, home)).toBeUndefined();
    await writeFile(join(home, "server-id"), "srv_file\n");
    expect(await readHostId({}, home)).toBe("srv_file");
    expect(await readHostId({ host: { id: "srv_given" } }, home)).toBe("srv_given");
  });
});
