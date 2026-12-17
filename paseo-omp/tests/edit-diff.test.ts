import { describe, expect, test } from "vitest";
import { commonDirPrefix, ompEditDiffSchema, transformOmpEditDiffItem } from "../shared/edit-diff";

const A_DIFF = " 1|import { a } from './a';\n-2|foo(1, 2);\n+2|bar(2, 1);\n\n 9|export {};";
const B_DIFF = "+1|export const b = 1;";

/** A multi-file sloppy edit as Paseo 0.21.5 leaves it: an unknown row carrying OMP's raw result. */
function multiFileRow(perFileResults: unknown[], overrides: Record<string, unknown> = {}) {
  return {
    type: "tool_call",
    callId: "call-edit",
    name: "edit",
    status: "completed",
    error: null,
    detail: {
      type: "unknown",
      input: { input: "@@:open src/a.ts\n@@:find\nfoo(1, 2);\n@@:rep\nbar(2, 1);\n" },
      output: {
        content: [{ type: "text", text: "Updated src/a.ts\nCreated src/b.ts" }],
        details: {
          diff: `${A_DIFF}\n${B_DIFF}`,
          firstChangedLine: 2,
          perFileResults,
        },
      },
    },
    ...overrides,
  };
}

const FILES = [
  { path: "/repo/src/a.ts", diff: A_DIFF, firstChangedLine: 2, op: "update", meta: {} },
  { path: "/repo/src/b.ts", diff: B_DIFF, firstChangedLine: 1, op: "create", meta: {} },
  {
    path: "/repo/src/c.ts",
    diff: "",
    op: "update",
    move: "/repo/src/c.ts",
    sourcePath: "/repo/src/old-c.ts",
  },
];

describe("OMP multi-file edit diff", () => {
  test("replaces the unknown row with one card listing each file and its diff", () => {
    const result = transformOmpEditDiffItem(multiFileRow(FILES));
    const item = result?.items[0];
    expect(item).toMatchObject({ type: "plugin", kind: "omp-edit-diff", id: "call-edit" });
    expect(item?.data).toEqual({
      files: [
        { path: "a.ts", op: "update", diff: A_DIFF, truncated: false },
        { path: "b.ts", op: "create", diff: B_DIFF, truncated: false },
        { path: "c.ts", op: "update", from: "old-c.ts", diff: "", truncated: false },
      ],
      dir: "/repo/src",
      omittedFiles: 0,
    });
    expect(ompEditDiffSchema.safeParse(item?.data).success).toBe(true);
  });

  test.each([
    ["sibling directories", ["/repo/src/a.ts", "/repo/test/b.ts"], "/repo/"],
    ["a file beside a nested one", ["/repo/a.ts", "/repo/src/b.ts"], "/repo/"],
    ["a shared name prefix that is not a directory", ["/repo/ab/x.ts", "/repo/abc/y.ts"], "/repo/"],
    ["only the root", ["/a.ts", "/b/c.ts"], "/"],
    ["relative paths with nothing shared", ["a.ts", "b/c.ts"], ""],
  ])("finds the common directory of %s", (_name, paths, prefix) => {
    expect(commonDirPrefix(paths)).toBe(prefix);
  });

  test("keeps worst-case escaped diffs and long paths under the plugin data limit", () => {
    const diff = Array.from({ length: 4_000 }, () => `+1|${"\u0001".repeat(200)}`).join("\n");
    const long = `${"\u0001".repeat(5_000)}.ts`;
    const files = Array.from({ length: 30 }, (_, index) => ({
      path: `/${index}${long}`,
      sourcePath: `/old${index}${long}`,
      diff,
    }));
    const data = transformOmpEditDiffItem(multiFileRow(files))?.items[0]?.data;
    expect(new TextEncoder().encode(JSON.stringify(data)).length).toBeLessThan(64 * 1024);
    expect(data?.files[0]?.path.endsWith(".ts")).toBe(true);
  });

  test("keeps huge diffs and file lists under the plugin data limit", () => {
    const line = `+1|${"x".repeat(200)}`;
    const big = Array.from({ length: 2_000 }, () => line).join("\n");
    const files = Array.from({ length: 30 }, (_, index) => ({
      path: `/repo/f${index}.ts`,
      diff: big,
    }));
    const data = transformOmpEditDiffItem(multiFileRow(files))?.items[0]?.data;
    expect(new TextEncoder().encode(JSON.stringify(data)).length).toBeLessThan(64 * 1024);
    expect(data?.omittedFiles).toBe(10);
    expect(data?.files[0]?.truncated).toBe(true);
    expect(data?.files[0]?.diff.split("\n").every((row) => row === line)).toBe(true);
    expect(data?.files.at(-1)).toMatchObject({ diff: "", truncated: true });
    expect(data?.dir).toBe("/repo");
    expect(data?.files[0]?.path).toBe("f0.ts");
  });

  test.each([
    ["a single-file edit Paseo already maps", { detail: { type: "edit", filePath: "/repo/a.ts" } }],
    ["a failed edit", { status: "failed", error: "rejected" }],
    ["a still-running edit", { status: "running" }],
    ["another tool", { name: "write" }],
    [
      "an unknown edit row without per-file results",
      { detail: { type: "unknown", input: {}, output: { details: { diff: "" } } } },
    ],
  ])("leaves %s unchanged", (_name, overrides) => {
    expect(transformOmpEditDiffItem(multiFileRow(FILES, overrides))).toBeUndefined();
  });
});
