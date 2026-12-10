/** Panel id, caller params, and per-tab state that survives tab restoration and app reloads. */
import { z } from "zod";
import { browserTabIdSchema } from "../shared/browser";

export const PANEL_ID = "shared-browser";

export const browserPanelStateSchema = z.object({
  scaleMode: z.enum(["fit", "actual"]),
  selectedTabId: browserTabIdSchema.nullable(),
});
export type BrowserPanelState = z.infer<typeof browserPanelStateSchema>;

export const DEFAULT_BROWSER_PANEL_STATE: BrowserPanelState = {
  scaleMode: "fit",
  selectedTabId: null,
};

/** Caller-sent panel params. `url` is a one-shot request to open that address. */
export const browserPanelParamsSchema = z.object({
  url: z.string().trim().min(1).max(8_192).optional(),
});
export type BrowserPanelParams = z.output<typeof browserPanelParamsSchema>;
