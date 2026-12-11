import { z } from "zod";

export const OMP_MCP_AUTH_TIMELINE_KIND = "omp-mcp-authorization";
const OmpMcpAuthorizationUrlSchema = z
  .string()
  .max(16_384)
  .refine((value) => {
    try {
      const url = new URL(value);
      return (
        (url.protocol === "http:" || url.protocol === "https:") && !url.username && !url.password
      );
    } catch {
      return false;
    }
  }, "Authorization URL must be an HTTP URL without embedded credentials");

export const ompMcpAuthorizationTimelineSchema = z.object({
  url: OmpMcpAuthorizationUrlSchema,
  instructions: z
    .string()
    .max(64 * 1024)
    .optional(),
});

export type OmpMcpAuthorizationTimeline = z.infer<typeof ompMcpAuthorizationTimelineSchema>;

/**
 * Paseo's `omp` provider turns OMP's `open_url` request into this assistant message
 * (`mapExtensionUiSideEffect` in its `agent.js`): a link, the URL, an optional launch URL, then a
 * blank line and the instructions. Only a whole message of that shape is recognized; one merged
 * with other assistant text stays a plain link.
 */
const OPEN_URL_MESSAGE =
  /^\[Open URL\]\((?<link>[^\n]*)\)\nURL: (?<url>[^\n]*)\nLaunch URL: (?<launch>[^\n]*)(?:\n\n(?<instructions>[\s\S]+))?$/u;

/** OMP starts an MCP OAuth login through its loopback callback server's `/launch` page. */
function isLoopbackLaunchUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      (url.protocol === "http:" || url.protocol === "https:") &&
      ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) &&
      url.pathname === "/launch"
    );
  } catch {
    return false;
  }
}

/** The MCP authorization card for a native `omp` `open_url` message, or undefined to keep the link. */
export function transformOmpMcpAuthorizationMessage(item: { text: string }) {
  const groups = OPEN_URL_MESSAGE.exec(item.text)?.groups;
  if (!groups || groups.link !== groups.url || !isLoopbackLaunchUrl(groups.launch ?? "")) return;
  const { url, instructions } = groups;
  const data = ompMcpAuthorizationTimelineSchema.safeParse({
    url,
    ...(instructions === undefined ? {} : { instructions }),
  });
  if (!data.success) return;
  return {
    items: [
      { type: "plugin" as const, kind: OMP_MCP_AUTH_TIMELINE_KIND, version: 1, data: data.data },
    ],
  };
}

const OMP_MCP_SERVER_NAME = /^[a-zA-Z0-9_.:-]{1,100}$/u;

export type OmpMcpServerAction = "test" | "reauth" | "enable" | "disable";

export function buildOmpMcpServerCommand(
  action: OmpMcpServerAction,
  serverName: string,
): string | undefined {
  const name = serverName.trim();
  if (!OMP_MCP_SERVER_NAME.test(name)) return;
  return `/mcp ${action} ${name}`;
}
