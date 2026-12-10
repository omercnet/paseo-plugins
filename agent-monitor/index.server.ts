import type { PluginServerContext } from "@getpaseo/plugin/server";
import { watchStalls } from "./server/stall-watcher";
import { monitorSettings } from "./shared/monitor-settings";

export default function contribute(server: PluginServerContext) {
  return watchStalls(server, server.registerSettings(monitorSettings));
}
