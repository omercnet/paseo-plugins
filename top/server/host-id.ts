import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

/**
 * The daemon's server id, which the app reads as `host.id`. Paseo releases after 0.22 hand it to
 * plugins as `server.host.id`; earlier ones only keep it in the daemon's home. `undefined` when
 * neither is there: the host is then left out of the all-hosts screen instead of mislabelled.
 */
export async function readHostId(
  server: object,
  home = process.env.PASEO_HOME || join(homedir(), ".paseo"),
): Promise<string | undefined> {
  const given = (server as { host?: { id?: unknown } }).host?.id;
  if (typeof given === "string" && given) return given;
  try {
    return (await readFile(join(home, "server-id"), "utf8")).trim() || undefined;
  } catch {
    return undefined;
  }
}
