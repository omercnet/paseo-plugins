import { describe, expect, test } from "vitest";
import {
  buildOmpMcpServerCommand,
  OMP_MCP_AUTH_TIMELINE_KIND,
  ompMcpAuthorizationTimelineSchema,
  transformOmpMcpAuthorizationMessage,
} from "../shared/mcp";

const AUTHORIZE =
  "https://auth.example.test/authorize?state=opaque&redirect_uri=http%3A%2F%2F127.0.0.1%3A4321%2Fcallback";

/** The assistant message Paseo's `omp` provider writes for an `open_url` request. */
function openUrlMessage(url: string, launchUrl?: string, instructions?: string): string {
  const lines = [`[Open URL](${url})`, `URL: ${url}`];
  if (launchUrl !== undefined) lines.push(`Launch URL: ${launchUrl}`);
  if (instructions !== undefined) lines.push("", instructions);
  return lines.join("\n");
}

describe("OMP MCP UI contracts", () => {
  test("builds only command-safe server actions", () => {
    expect(buildOmpMcpServerCommand("reauth", " github:remote ")).toBe("/mcp reauth github:remote");
    expect(buildOmpMcpServerCommand("test", "server name")).toBeUndefined();
    expect(buildOmpMcpServerCommand("disable", "")).toBeUndefined();
  });

  test("accepts bounded authorization data with an HTTP URL", () => {
    expect(
      ompMcpAuthorizationTimelineSchema.parse({ url: AUTHORIZE, instructions: "Sign in" }),
    ).toEqual({ url: AUTHORIZE, instructions: "Sign in" });
    expect(() => ompMcpAuthorizationTimelineSchema.parse({ url: "javascript:alert(1)" })).toThrow();
    expect(() =>
      ompMcpAuthorizationTimelineSchema.parse({ url: "https://user:secret@auth.example.test/" }),
    ).toThrow();
  });
});

describe("native omp MCP authorization message", () => {
  test("becomes the authorization card when OMP launches it through its loopback server", () => {
    for (const launch of [
      "http://localhost:4321/launch?id=1",
      "http://127.0.0.1:4321/launch",
      "http://[::1]:4321/launch",
    ]) {
      expect(
        transformOmpMcpAuthorizationMessage({
          text: openUrlMessage(AUTHORIZE, launch, "Authorize the MCP server\n\nThen return here."),
        }),
      ).toEqual({
        items: [
          {
            type: "plugin",
            kind: OMP_MCP_AUTH_TIMELINE_KIND,
            version: 1,
            data: { url: AUTHORIZE, instructions: "Authorize the MCP server\n\nThen return here." },
          },
        ],
      });
    }
    expect(
      transformOmpMcpAuthorizationMessage({
        text: openUrlMessage(AUTHORIZE, "http://localhost:4321/launch"),
      })?.items[0]?.data,
    ).toEqual({ url: AUTHORIZE });
  });

  test("stays a plain link for anything else", () => {
    for (const text of [
      // Not an MCP login: no launch URL, or one that is not OMP's loopback launch page.
      openUrlMessage(AUTHORIZE),
      openUrlMessage(AUTHORIZE, "https://example.test/launch"),
      openUrlMessage(AUTHORIZE, "http://localhost:4321/callback"),
      // A URL the card refuses to open.
      openUrlMessage("javascript:alert(1)", "http://localhost:4321/launch"),
      openUrlMessage("https://user:secret@auth.example.test/", "http://localhost:4321/launch"),
      // The link and the URL line disagree.
      openUrlMessage(AUTHORIZE, "http://localhost:4321/launch").replace(
        "URL: https://auth",
        "URL: https://other",
      ),
      // Merged with other assistant text, which the card would drop.
      `Connecting the server.${openUrlMessage(AUTHORIZE, "http://localhost:4321/launch")}`,
      `${openUrlMessage(AUTHORIZE, "http://localhost:4321/launch")}Done.`,
      "Just a reply.",
    ]) {
      expect(transformOmpMcpAuthorizationMessage({ text })).toBeUndefined();
    }
  });
});
