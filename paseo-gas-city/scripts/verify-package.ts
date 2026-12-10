import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const packageRoot = join(import.meta.dirname, "..");
const requiredFiles = [
  "icon.svg",
  "icon.png",
  "LICENSE",
  "README.md",
  "index.client.tsx",
  "index.server.ts",
  "client/city-operations.tsx",
  "client/contribute.tsx",
  "client/dispatch-intent.ts",
  "client/factory-panel.tsx",
  "client/form-styles.ts",
  "client/gas-city-surface.tsx",
  "client/item-panel.tsx",
  "client/rig-footer.tsx",
  "client/rig-pill.tsx",
  "client/rig-queries.ts",
  "client/settings-screen.tsx",
  "client/sling-form.tsx",
  "client/view-model.ts",
  "server/gas-city-client.ts",
  "server/handlers.ts",
  "server/workspace-mapping.ts",
  "shared/index.ts",
  "shared/limits.ts",
  "shared/rpc.ts",
  "shared/schemas.ts",
  "shared/settings.ts",
  "package.json",
  "paseo-plugin.json",
] as const;

function normalized(path: string, root = "") {
  const portablePath = path.replaceAll("\\", "/");
  return root && portablePath.startsWith(root) ? portablePath.slice(root.length) : portablePath;
}

function assertRequired(
  label: string,
  files: ReadonlySet<string>,
  expected: readonly string[] = requiredFiles,
) {
  const missing = expected.filter((path) => !files.has(path));
  if (missing.length > 0) {
    throw new Error(`${label} is missing required files:\n- ${missing.join("\n- ")}`);
  }
}

function assertAbsent(
  label: string,
  files: ReadonlySet<string>,
  isForbidden: (path: string) => boolean,
) {
  const forbidden = [...files].filter(isForbidden).sort();
  if (forbidden.length > 0) {
    throw new Error(`${label} contains forbidden files:\n- ${forbidden.join("\n- ")}`);
  }
}

function isInDirectory(path: string, directory: string) {
  return path === directory || path.startsWith(`${directory}/`);
}

function isPlaceholder(path: string) {
  return path === ".gitkeep" || path.endsWith("/.gitkeep");
}

function isNonRuntimeFile(path: string) {
  return (
    isInDirectory(path, "docs") ||
    ["CHANGELOG.md", "INSTALL.md", "SUPPORT.md", "TESTING.md"].includes(path) ||
    (path !== "icon.png" && /\.(?:png|webp|jpe?g)$/iu.test(path))
  );
}

function isForbiddenNpmFile(path: string) {
  return (
    isNonRuntimeFile(path) ||
    isInDirectory(path, "tests") ||
    isInDirectory(path, "test") ||
    isInDirectory(path, "scripts") ||
    isInDirectory(path, "coverage") ||
    isInDirectory(path, "dist") ||
    isInDirectory(path, "node_modules") ||
    isPlaceholder(path) ||
    /^(?:tsconfig(?:\.[^/]+)?\.json|biome(?:\.[^/]+)?\.json)$/.test(path) ||
    /(?:^|\/)[^/]+\.(?:test|spec)\.[^/]+$/.test(path)
  );
}

async function run(command: string[], label: string) {
  const executable = command[0];
  if (!executable) {
    throw new Error(`${label} has no executable`);
  }

  return await new Promise<string>((resolve, reject) => {
    execFile(
      executable,
      command.slice(1),
      { cwd: packageRoot, encoding: "utf8" },
      (error, stdout, stderr) => {
        if (error) {
          const detail = stderr.trim() || stdout.trim() || error.message;
          reject(
            new Error(`${label} failed with exit code ${error.code ?? "unknown"}:\n${detail}`),
          );
          return;
        }
        resolve(stdout);
      },
    );
  });
}

function npmPackFiles(stdout: string) {
  let reports: unknown;
  try {
    reports = JSON.parse(stdout);
  } catch (error) {
    throw new Error(`npm pack returned invalid JSON: ${String(error)}`);
  }

  if (!Array.isArray(reports) || reports.length !== 1) {
    throw new Error(
      `npm pack returned ${Array.isArray(reports) ? reports.length : "a non-array result"}; expected one package report`,
    );
  }

  const report = reports[0] as { files?: Array<{ path?: unknown }> };
  if (!Array.isArray(report.files)) {
    throw new Error("npm pack report does not contain a files array");
  }

  return new Set(
    report.files.map(({ path }, index) => {
      if (typeof path !== "string") {
        throw new Error(`npm pack report file ${index + 1} has no string path`);
      }
      return normalized(path, "package/");
    }),
  );
}

const temporaryDirectory = await mkdtemp(join(tmpdir(), "paseo-gas-city-package-"));

try {
  const packOutput = await run(["npm", "pack", "--dry-run", "--json"], "npm package verification");
  const packedFiles = npmPackFiles(packOutput);
  assertRequired("npm tarball", packedFiles);
  assertAbsent("npm tarball", packedFiles, isForbiddenNpmFile);
  console.log("Verified npm tarball contents.");
} finally {
  await rm(temporaryDirectory, { recursive: true, force: true });
}
