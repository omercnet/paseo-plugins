import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

// Run the workflow's exact inline script, not a second implementation of its policy.
const workflow = readFileSync(new URL("../workflows/ci.yml", import.meta.url), "utf8");
const sentinel = workflow.slice(workflow.indexOf("\n  sentinel:\n"));
const script = sentinel.match(/        run: \|\n((?:          .*\n)+)/)[1].replace(/^ {10}/gm, "");
const needs = (result) => JSON.stringify({ "omp-platform": { result } });
const checkUrl = "https://api.github.com/repos/example/plugins/check-runs/1";
const annotation = {
  annotation_level: "failure",
  message: "The job was not acquired by Runner of type hosted even after multiple attempts",
};
const mac = {
  name: "plugin (macos-latest)",
  labels: ["macos-latest"],
  conclusion: "cancelled",
  runner_name: "",
  steps: [],
  check_run_url: checkUrl,
};
const self = { name: "CI sentinel", conclusion: null, status: "in_progress" };
const pages = (...jobs) => [{ jobs: [self, ...jobs] }];
const annotations = (items) => ({ [`${checkUrl}/annotations?per_page=100`]: items });

// gh is the only substituted program. jq and bash execute the production script.
const gh = `#!/usr/bin/env node
const { appendFileSync, readFileSync } = require("node:fs");
const { spawnSync } = require("node:child_process");
const args = process.argv.slice(2);
appendFileSync(process.env.API_CALLS, JSON.stringify(args) + "\\n");
const fixture = JSON.parse(readFileSync(process.env.API_FIXTURE, "utf8"));
if (args[0] !== "api" || !args.includes("--paginate") || !args.includes("--slurp")) process.exit(90);
const jobs = args[1] === "repos/example/plugins/actions/runs/123/jobs?filter=latest&per_page=100";
const response = jobs ? fixture.jobs : fixture.annotations[args[1]];
if (response === undefined || response === "error") process.exit(1);
const input = typeof response === "string" ? response : JSON.stringify(response);
if (args.includes("--jq")) {
  const result = spawnSync("jq", [args[args.indexOf("--jq") + 1]], { input, encoding: "utf8" });
  process.stdout.write(result.stdout);
  process.stderr.write(result.stderr);
  process.exit(result.status ?? 1);
}
process.stdout.write(input);
`;

const cases = [
  { name: "all success: pass without API", needs: needs("success"), result: 0, calls: 0 },
  { name: "success and skipped: pass without API", needs: JSON.stringify({ a: { result: "success" }, b: { result: "skipped" } }), result: 0, calls: 0 },
  { name: "all skipped: pass without API", needs: needs("skipped"), result: 0, calls: 0 },
  { name: "attempt 1 cancelled: fail without API", attempt: 1, result: 1, calls: 0 },
  { name: "attempt 1 failure: fail without API", attempt: 1, needs: needs("failure"), result: 1, calls: 0 },
  { name: "attempt 2 exhausted macOS: pass with warning", result: 0, warning: true },
  { name: "attempt 8 exhausted macOS: pass with warning", attempt: 8, result: 0, warning: true },
  { name: "multiple exhausted macOS jobs: pass", jobs: pages(mac, { ...mac, name: "intel (macos-15-intel)", labels: ["macos-15-intel"] }), result: 0, warning: true, output: /intel \(macos-15-intel\)/ },
  { name: "null runner name: pass with exhaustion annotation", jobs: pages({ ...mac, runner_name: null }), result: 0, warning: true },
  { name: "successful and skipped peers: pass", jobs: pages(mac, { name: "linux", conclusion: "success" }, { name: "windows", conclusion: "skipped" }), result: 0, warning: true },
  { name: "real macOS failure: fail", jobs: pages({ ...mac, conclusion: "failure" }), result: 1, output: /Blocking job: plugin/ },
  { name: "macOS cancelled after starting: fail", jobs: pages({ ...mac, runner_name: "hosted", steps: [{ name: "Set up job" }] }), result: 1 },
  { name: "macOS timed out: fail", jobs: pages({ ...mac, conclusion: "timed_out", runner_name: "hosted", steps: [{ name: "Set up job" }] }), result: 1 },
  { name: "runner assigned but no steps: fail", jobs: pages({ ...mac, runner_name: "hosted" }), result: 1 },
  { name: "steps present but no runner: fail", jobs: pages({ ...mac, steps: [{ name: "Set up job" }] }), result: 1 },
  { name: "missing steps: fail", jobs: pages({ ...mac, steps: null }), result: 1 },
  { name: "macOS name with Linux label: fail", jobs: pages({ ...mac, labels: ["ubuntu-latest"] }), result: 1 },
  { name: "missing runner labels: fail", jobs: pages({ ...mac, labels: [] }), result: 1 },
  { name: "manually cancelled queued macOS: fail", annotations: annotations([[{ ...annotation, message: "The operation was canceled." }]]), result: 1, output: /no runner-exhaustion annotation/ },
  { name: "no annotations: fail", annotations: annotations([[]]), result: 1 },
  { name: "notice alone is not exhaustion proof: fail", annotations: annotations([[{ ...annotation, annotation_level: "notice" }]]), result: 1 },
  { name: "annotation on second page: pass", annotations: annotations([[], [annotation]]), result: 0, warning: true },
  { name: "annotation API error: fail", annotations: annotations("error"), result: 1 },
  { name: "empty annotation response: fail", annotations: annotations(""), result: 1 },
  { name: "invalid annotation JSON: fail", annotations: annotations("invalid"), result: 1 },
  { name: "jobs API error: fail", jobs: "error", result: 1 },
  { name: "empty jobs response: fail", jobs: "", result: 1 },
  { name: "invalid jobs JSON: fail", jobs: "invalid", result: 1 },
  { name: "no API pages: fail", jobs: [], result: 1 },
  { name: "no jobs: fail", jobs: [{ jobs: [] }], result: 1 },
  { name: "only sentinel: fail unexplained needs", jobs: pages(), result: 1, output: /No jobs explain/ },
  { name: "only successful or skipped peers: fail unexplained needs", jobs: pages({ name: "linux", conclusion: "success" }, { name: "mac", conclusion: "skipped" }), result: 1, output: /No jobs explain/ },
  { name: "exhausted macOS on second jobs page: pass", jobs: [pages()[0], { jobs: [mac] }], result: 0, warning: true },
];
for (const label of ["ubuntu-latest", "windows-latest"]) {
  for (const conclusion of ["failure", "cancelled", "timed_out", "neutral", "action_required", null]) {
    const job = { ...mac, name: `peer (${label})`, labels: [label], conclusion, status: "queued" };
    cases.push({ name: `macOS exhaustion plus ${label} ${conclusion ?? "queued"}: fail`, jobs: pages(mac, job), result: 1, output: /Blocking job: peer/ });
  }
}
for (const [id, name] of [["changes", "Detect affected plugins"], ["workflow-security", "GitHub Actions security"]]) {
  cases.push({ name: `macOS exhaustion plus failed ${id}: fail`, needs: JSON.stringify({ [id]: { result: "failure" }, "omp-platform": { result: "cancelled" } }), jobs: pages(mac, { name, labels: ["ubuntu-latest"], conclusion: "failure" }), result: 1, output: new RegExp(`Blocking job: ${name}`) });
}
cases.push({ name: "Linux failure on second jobs page: fail", jobs: [pages(mac)[0], { jobs: [{ name: "linux", labels: ["ubuntu-latest"], conclusion: "failure" }] }], result: 1, output: /Blocking job: linux/ });

// Optional read-only API captures exercise the same script locally, never in CI.
if (process.env.CI_SENTINEL_REAL_FIXTURES) {
  for (const file of readdirSync(process.env.CI_SENTINEL_REAL_FIXTURES).filter((name) => /^real-\d+\.json$/.test(name))) {
    cases.push({ name: `recorded run 51095921503 ${file}: pass`, ...JSON.parse(readFileSync(join(process.env.CI_SENTINEL_REAL_FIXTURES, file), "utf8")), attempt: Number(file.match(/\d+/)[0]), result: 0, warning: true });
  }
}

for (const scenario of cases) {
  test(scenario.name, (t) => {
    const dir = mkdtempSync(join(tmpdir(), "ci-sentinel-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const calls = join(dir, "calls.jsonl");
    const fixture = join(dir, "fixture.json");
    writeFileSync(join(dir, "gh"), gh, { mode: 0o755 });
    writeFileSync(calls, "");
    writeFileSync(fixture, JSON.stringify({ jobs: scenario.jobs ?? pages(mac), annotations: scenario.annotations ?? annotations([[annotation]]) }));
    const result = spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", script], {
      encoding: "utf8",
      timeout: 5000,
      env: {
        ...process.env,
        PATH: `${dir}:${process.env.PATH}`,
        GH_TOKEN: "fixture-token",
        GH_REPO: "example/plugins",
        RUN_ID: "123",
        RUN_ATTEMPT: String(scenario.attempt ?? 2),
        NEEDS_CONTEXT: scenario.needs ?? needs("cancelled"),
        API_FIXTURE: fixture,
        API_CALLS: calls,
      },
    });
    const output = result.stdout + result.stderr;
    assert.ifError(result.error);
    assert.notEqual(result.status, null, output);
    assert.equal(result.status === 0, scenario.result === 0, output);
    assert.equal(output.includes("::warning::"), scenario.warning ?? false, output);
    if (scenario.warning) assert.match(output, /Jobs that never got a macOS runner:\n[^\n]+/);
    if (scenario.output) assert.match(output, scenario.output);
    if (scenario.calls === 0) assert.equal(readFileSync(calls, "utf8"), "", "unexpected API request");
  });
}
