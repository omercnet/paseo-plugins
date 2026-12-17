import { describe, expect, test } from "vitest";
import { ompAstEditSchema, parseOmpAstEdit, transformOmpAstEditItem } from "../shared/ast-edit";

const PROPOSAL =
  "Staged as a proposal \u2014 files NOT modified yet. To apply: write a one-sentence reason to xd://resolve. To discard: write to xd://reject.";

const SINGLE = `${PROPOSAL}

[a.ts#387A]
-2:foo(1, 2)
+2:bar(2, 1)
-3:foo(3, 4)
+3:bar(4, 3)`;

const MULTI = `${PROPOSAL}

# a.ts#387A (2 replacements)
-2:foo(1, 2)
+2:bar(2, 1)
-3:foo(3, 4)
+3:bar(4, 3)

# sub/
## b.ts#D8CE (1 replacement)
-1:foo(5, 6)
+1:bar(6, 5)`;

function astEditRow(text: unknown, overrides: Record<string, unknown> = {}) {
  return {
    type: "tool_call",
    callId: "call-ast",
    name: "ast_edit",
    status: "completed",
    error: null,
    detail: { type: "plain_text", label: "ast edit", text },
    ...overrides,
  };
}

describe("OMP ast_edit preview", () => {
  test("pairs removed and added lines for a single file", () => {
    expect(parseOmpAstEdit(SINGLE)).toEqual({
      files: [
        {
          path: "a.ts",
          changes: [
            { line: 2, before: "foo(1, 2)", after: "bar(2, 1)" },
            { line: 3, before: "foo(3, 4)", after: "bar(4, 3)" },
          ],
        },
      ],
    });
  });

  test("rebuilds directory paths for a multi-file preview", () => {
    const parsed = parseOmpAstEdit(MULTI);
    expect(parsed?.files.map((file) => file.path)).toEqual(["a.ts", "sub/b.ts"]);
    expect(parsed?.files[1]?.changes).toEqual([
      { line: 1, before: "foo(5, 6)", after: "bar(6, 5)" },
    ]);
  });

  test("shows a deleted node as an empty replacement", () => {
    const parsed = parseOmpAstEdit(`${PROPOSAL}\n\n[a.ts#387A]\n-2:debugger;\n+2:`);
    expect(parsed?.files[0]?.changes).toEqual([{ line: 2, before: "debugger;", after: "" }]);
  });

  test("keeps a before-text that starts with digits and a space, and a # in the path", () => {
    const parsed = parseOmpAstEdit(`${PROPOSAL}\n\n[a#b.ts#387A]\n-2:5 foo\n+2:5 bar`);
    expect(parsed?.files).toEqual([
      { path: "a#b.ts", changes: [{ line: 2, before: "5 foo", after: "5 bar" }] },
    ]);
  });

  test("rebuilds paths nested more than one directory deep", () => {
    const parsed = parseOmpAstEdit(
      `${PROPOSAL}\n\n# a/\n## b/\n### c.ts#AB12 (1 replacement)\n-1:x\n+1:y\n## d.ts#CD34 (1 replacement)\n-2:x\n+2:y`,
    );
    expect(parsed?.files.map((file) => file.path)).toEqual(["a/b/c.ts", "a/d.ts"]);
  });

  test("reads a single-file preview without hashline anchors, which has no header", () => {
    expect(parseOmpAstEdit(`${PROPOSAL}\n\n-2:5 foo(1, 2)\n+2:5 bar(2, 1)`)).toEqual({
      files: [{ path: "", changes: [{ line: 2, before: "foo(1, 2)", after: "bar(2, 1)" }] }],
    });
  });

  test("reads a directory preview without hashline anchors", () => {
    const parsed = parseOmpAstEdit(
      `${PROPOSAL}\n\n# a.ts (1 replacement)\n-2:5 foo(1, 2)\n+2:5 bar(2, 1)\n\n# sub/\n## b.ts (1 replacement)\n-1:1 foo(5, 6)\n+1:1 bar(6, 5)`,
    );
    expect(parsed?.files.map((file) => file.path)).toEqual(["a.ts", "sub/b.ts"]);
    expect(parsed?.files[1]?.changes).toEqual([
      { line: 1, before: "foo(5, 6)", after: "bar(6, 5)" },
    ]);
  });

  test("reads each file's changes in the form its own header announces", () => {
    const parsed = parseOmpAstEdit(
      `${PROPOSAL}\n\n# a.ts#387A (1 replacement)\n-2:5 foo\n+2:5 bar\n\n# b.ts (1 replacement)\n-3:5 foo(1, 2)\n+3:5 bar(2, 1)`,
    );
    expect(parsed?.files).toEqual([
      { path: "a.ts", changes: [{ line: 2, before: "5 foo", after: "5 bar" }] },
      { path: "b.ts", changes: [{ line: 3, before: "foo(1, 2)", after: "bar(2, 1)" }] },
    ]);
  });

  test("parses CRLF output", () => {
    expect(parseOmpAstEdit(SINGLE.replaceAll("\n", "\r\n"))?.files[0]?.changes).toHaveLength(2);
  });

  test.each([
    ["no matches", "No replacements made"],
    [
      "hashline changes under a plain header",
      `${PROPOSAL}\n\n# a.ts (1 replacement)\n-2:foo(1, 2)\n+2:bar(2, 1)`,
    ],
    ["a removed line without its replacement", `${PROPOSAL}\n\n[a.ts#387A]\n-2:foo(1, 2)`],
    ["mismatched line numbers", `${PROPOSAL}\n\n[a.ts#387A]\n-2:foo(1, 2)\n+3:bar(2, 1)`],
    ["a change before any file", `${PROPOSAL}\n\n-2:foo(1, 2)\n+2:bar(2, 1)`],
    [
      "a plain change under a directory header",
      `${PROPOSAL}\n\n# sub/\n-2:5 foo(1, 2)\n+2:5 bar(2, 1)`,
    ],
    ["a trailing limit notice", `${SINGLE}\nLimit reached; narrow paths.`],
    ["a trailing parse issue", `${SINGLE}\n\nParse issues:\n  a.py: could not parse`],
    ["an empty result", ""],
  ])("returns nothing for %s", (_name, text) => {
    expect(parseOmpAstEdit(text)).toBeUndefined();
  });

  test("replaces a completed ast_edit row with a card keyed by its call id", () => {
    const result = transformOmpAstEditItem(astEditRow(SINGLE));
    expect(result?.items[0]).toMatchObject({
      type: "plugin",
      kind: "omp-ast-edit",
      id: "call-ast",
      version: 1,
    });
    expect(ompAstEditSchema.safeParse(result?.items[0]?.data).success).toBe(true);
  });

  test("also reads the result of a row the provider left unmapped", () => {
    const row = astEditRow(undefined, {
      detail: {
        type: "unknown",
        input: {},
        output: { content: [{ type: "text", text: SINGLE }], details: { success: true } },
      },
    });
    expect(transformOmpAstEditItem(row)?.items[0]?.kind).toBe("omp-ast-edit");
  });

  test.each([
    ["another tool", astEditRow(SINGLE, { name: "ast_grep" })],
    ["a running call", astEditRow(SINGLE, { status: "running" })],
    ["a row without text", astEditRow(undefined)],
    ["unparsable text", astEditRow("No replacements made")],
    [
      "an unmapped row",
      astEditRow(SINGLE, { detail: { type: "unknown", input: {}, output: SINGLE } }),
    ],
  ])("keeps the original row for %s", (_name, row) => {
    expect(transformOmpAstEditItem(row)).toBeUndefined();
  });
});
