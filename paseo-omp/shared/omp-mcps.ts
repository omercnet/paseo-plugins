import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { OmpWorkspaceCwdSchema } from "./hub";
import { OmpLoginSchema } from "./omp-accounts";
import { OmpStoreSchema } from "./omp-store";

/** A server name as `omp` lists it. OMP allows spaces and other characters in names. */
export const OmpMcpListedNameSchema = z.string().min(1).max(200);

/**
 * A name the plugin may put in a slash command: it never starts with `-` and has no spaces, so it
 * is one argument. A listed server whose name does not fit can be shown but not acted on here.
 */
export const OmpMcpNameSchema = z.string().regex(/^[a-zA-Z0-9_.:][a-zA-Z0-9_.:-]{0,99}$/u);

/** One line of `/mcp list`: `name | transport | state | target [source]`. */
export const OmpMcpServerSchema = z.object({
  name: OmpMcpListedNameSchema,
  transport: z.string(),
  /** `enabled` or `disabled`, as OMP words it. */
  state: z.string(),
  /** The URL of a remote server, or the command line of a local one. */
  target: z.string(),
  /** Where the definition lives, such as `user` or a tool OMP imported it from. */
  source: z.string(),
});
export type OmpMcpServer = z.infer<typeof OmpMcpServerSchema>;

/** An OAuth authorization in flight; the same steps as an account sign-in. */
export const OmpMcpAuthSchema = OmpLoginSchema.omit({ provider: true }).extend({
  name: OmpMcpNameSchema,
  /** The workspace root a project-scoped sign-in runs in, so a retry lands in the same scope. */
  cwd: OmpWorkspaceCwdSchema.optional(),
});
export type OmpMcpAuth = z.infer<typeof OmpMcpAuthSchema>;

export const OmpMcpsViewSchema = z.object({
  installed: z.boolean(),
  servers: z.array(OmpMcpServerSchema),
  auths: z.array(OmpMcpAuthSchema),
  error: z.string().nullable(),
});
export type OmpMcpsView = z.infer<typeof OmpMcpsViewSchema>;

export const OMP_MCP_ACTIONS = ["test", "enable", "disable", "remove"] as const;
export const OmpMcpActionSchema = z.enum(OMP_MCP_ACTIONS);
export type OmpMcpAction = z.infer<typeof OmpMcpActionSchema>;

/**
 * A remote server's URL, or the command line OMP starts for a local one. A URL goes after `--url`,
 * so it is a single token; anything after `--` is the command.
 */
export const OmpMcpTargetSchema = z
  .string()
  .trim()
  .min(1)
  .max(4096)
  .regex(/^[^\r\n]+$/u, "Use a single line")
  .refine(
    (target) => !/^https?:\/\//iu.test(target) || /^\S+$/u.test(target),
    "A server URL can't contain spaces",
  )
  // omp reads the command line as shell-like words and drops quote characters, which would store a
  // different URL than the one typed.
  .refine(
    (target) => !/^https?:\/\//iu.test(target) || !/['"]/u.test(target),
    "A server URL can't contain quotes; write them as %27 and %22",
  );

/** HTTP headers for a remote server. A value may be `!command`, which omp runs at connect time. */
export const OmpMcpHeadersSchema = z
  .record(
    z.string().regex(/^[a-zA-Z0-9-]{1,64}$/u, "Use a header name like x-api-key"),
    z
      .string()
      .min(1)
      .max(4096)
      .regex(/^[^\r\n]+$/u, "Use a single line"),
  )
  .refine((headers) => Object.keys(headers).length <= 16, "Use 16 headers or fewer");
export type OmpMcpHeaders = z.infer<typeof OmpMcpHeadersSchema>;

export const listOmpMcps = defineRpc({
  name: "paseo-omp.list-mcps",
  /**
   * `refresh` asks omp again instead of answering from the last listing. `cwd` reads the MCP
   * servers of that workspace's project config too; omp resolves each server to the file that
   * owns it, so enable and disable write back to the project file when it lives there.
   */
  input: z.object({
    store: OmpStoreSchema.optional(),
    refresh: z.boolean().optional(),
    cwd: OmpWorkspaceCwdSchema.optional(),
  }),
  output: OmpMcpsViewSchema,
});

/** What a connection check found: a server that answers, one that wants a sign-in (HTTP 401), or neither. */
export const OmpMcpCheckSchema = z.enum(["connected", "needs-authorization", "failed"]);
export type OmpMcpCheck = z.infer<typeof OmpMcpCheckSchema>;

export const OmpMcpAddResultSchema = z.object({
  ok: z.boolean(),
  message: z.string(),
  /** omp's `/mcp add` only writes the file, so the server is tested right after. Null when the add failed or the test could not run. */
  check: OmpMcpCheckSchema.nullable(),
});
export type OmpMcpAddResult = z.infer<typeof OmpMcpAddResultSchema>;

/** Hosts a plain-HTTP target may carry headers to: development servers on this machine. */
const LOOPBACK_HOSTS: readonly string[] = ["localhost", "127.0.0.1", "[::1]", "::1"];

/**
 * Whether a target URL may carry headers: https anywhere, plain http only on this machine. The
 * client form and the RPC contract ask the same question through this one function, so the form
 * can never offer what the contract refuses.
 */
export function targetAcceptsHeaders(target: string): boolean {
  if (/^https:\/\//iu.test(target)) return true;
  if (!/^http:\/\//iu.test(target)) return false;
  try {
    return LOOPBACK_HOSTS.includes(new URL(target).hostname);
  } catch {
    return false;
  }
}

/** Adds the server with `/mcp add` to the project's `.omp/mcp.json` when `cwd` is set, else to the store's user file, then tests it. `headers` are written into the added entry; they only go to an https or localhost address, and for a project file they must be `!command` values, so no secret sits in plain text in a file a repo may commit. */
export const addOmpMcp = defineRpc({
  name: "paseo-omp.add-mcp",
  input: z
    .object({
      store: OmpStoreSchema.optional(),
      cwd: OmpWorkspaceCwdSchema.optional(),
      name: OmpMcpNameSchema,
      target: OmpMcpTargetSchema,
      headers: OmpMcpHeadersSchema.optional(),
    })
    .superRefine((input, ctx) => {
      if (input.headers === undefined) return;
      if (/^https?:\/\//iu.test(input.target) === false) {
        ctx.addIssue({
          code: "custom",
          message: "Headers apply to a remote server's URL, not a local command",
        });
        return;
      }
      if (!targetAcceptsHeaders(input.target)) {
        ctx.addIssue({
          code: "custom",
          message:
            "A header would be sent in clear text to a plain HTTP address. Use https, or a localhost address",
        });
      }
      if (input.cwd === undefined) return;
      for (const [header, value] of Object.entries(input.headers)) {
        if (!value.startsWith("!")) {
          ctx.addIssue({
            code: "custom",
            path: ["headers", header],
            message:
              "A literal key would be saved in plain text in the project's mcp.json. Use a !command value, like !cat $HOME/.omp/secrets/my-key",
          });
        }
      }
    }),
  output: OmpMcpAddResultSchema,
});

/** Runs the matching `/mcp` command through omp. `ok` is false when omp reports the command failed. */
export const runOmpMcpAction = defineRpc({
  name: "paseo-omp.run-mcp-action",
  input: z.object({
    store: OmpStoreSchema.optional(),
    /** Runs omp in this workspace, so a server owned by its project config is the one changed. */
    cwd: OmpWorkspaceCwdSchema.optional(),
    name: OmpMcpNameSchema,
    action: OmpMcpActionSchema,
  }),
  output: z.object({ ok: z.boolean(), message: z.string() }),
});

export const startOmpMcpAuth = defineRpc({
  name: "paseo-omp.start-mcp-auth",
  input: z.object({
    store: OmpStoreSchema.optional(),
    name: OmpMcpNameSchema,
    /** Set for a server that lives in the project's `.omp/mcp.json`; omp runs in that root. */
    cwd: OmpWorkspaceCwdSchema.optional(),
  }),
  output: OmpMcpAuthSchema,
});

export const submitOmpMcpAuthCode = defineRpc({
  name: "paseo-omp.submit-mcp-auth-code",
  input: z.object({
    store: OmpStoreSchema.optional(),
    authId: z.string(),
    code: z.string().trim().min(1).max(4096),
  }),
  output: OmpMcpAuthSchema,
});

export const cancelOmpMcpAuth = defineRpc({
  name: "paseo-omp.cancel-mcp-auth",
  input: z.object({ store: OmpStoreSchema.optional(), authId: z.string() }),
  output: OmpMcpAuthSchema.nullable(),
});
