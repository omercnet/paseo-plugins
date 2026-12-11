import { describe, expect, test } from "vitest";
import {
  OMP_OPERATIONAL_FAILURES,
  OmpOperationalFailureCollector,
} from "../server/operational-failure-diagnostics";
import {
  formatOmpSupportReport,
  type OmpSupportReportData,
  resolveGetOmpSupportReport,
} from "../server/support-diagnostics";
import type { OmpProviderHealth } from "../shared/provider-diagnostics";
import {
  getOmpSupportReport,
  OMP_SUPPORT_REPORT_MAX_BYTES,
  supportReportByteLength,
} from "../shared/support-diagnostics";

function providerHealth(): OmpProviderHealth {
  return {
    binary: {
      installed: true,
      resolvedPath: "/Users/alice/private/bin/omp-secret",
      version: { major: 18, minor: 4, patch: 2, prerelease: "beta.1" },
      versionStatus: "ok",
      processCleanupFailed: false,
    },
    rpcUi: { checked: true, supported: true },
    lsp: { status: "supported" },
    mcp: { status: "configured", serverCount: 3, reason: null },
    process: {
      status: "partial",
      trackedCount: 8,
      activeCount: 2,
      historicalCount: 5,
      unknownCount: 1,
    },
    roots: {
      agentRoot: "/Users/alice/private/.omp/agent",
      agentRootState: "available",
      configPath: "/Users/alice/private/.omp/config.yml",
      configState: "available",
      sessionRoot: "/Users/alice/private/.omp/sessions",
      sessionRootState: "unreadable",
    },
    databases: { agentDbState: "available", historyDbState: "missing" },
    memoryBackend: "mnemopi",
    checkedAt: "2026-09-19T12:00:00.000Z",
  };
}

function reportData(
  operational = new OmpOperationalFailureCollector(() => new Date("2026-09-19T12:00:00.000Z")),
): OmpSupportReportData {
  return {
    collectedAt: "2026-09-19T12:00:00.000Z",
    pluginVersion: "0.3.0",
    platform: "linux",
    architecture: "arm64",
    nodeVersion: "v24.8.0",
    scope: "workspace",
    store: "named-profile",
    health: providerHealth(),
    operationalFailures: operational.snapshot(),
  };
}

describe("OMP support report", () => {
  test("is schema-valid, complete, deterministic, and bounded", () => {
    const operational = new OmpOperationalFailureCollector(
      () => new Date("2026-09-19T12:00:00.000Z"),
    );
    operational.report({ category: "session-close", stage: "hub-cleanup" });
    const data = reportData(operational);
    const first = formatOmpSupportReport(data);
    const second = formatOmpSupportReport(data);

    expect(second).toBe(first);
    expect(getOmpSupportReport.output.parse({ report: first })).toEqual({ report: first });
    expect(supportReportByteLength(first)).toBeLessThanOrEqual(OMP_SUPPORT_REPORT_MAX_BYTES);
    expect(first).toContain("schema_version: 1");
    expect(first).toContain("collected_at_utc: 2026-09-19T12:00:00.000Z");
    expect(first).toContain("paseo_omp.version: 0.3.0");
    expect(first).toContain("runtime.platform: linux");
    expect(first).toContain("selection.scope: workspace");
    expect(first).toContain("selection.store: named-profile");
    expect(first).toContain("selection.applies_to: provider-health");
    expect(first).toContain("diagnostic_counters.scope: plugin-process-all-stores-workspaces");
    expect(first).toContain("diagnostic_counters.lifetime: since-plugin-load");
    expect(first).toContain("collection.provider_health: complete");
    expect(first).toContain("omp.version: 18.4.2-beta.1");
    expect(first).toContain("compatibility.rpc_ui: supported");
    expect(first).toContain("compatibility.lsp: supported");
    expect(first).toContain("mcp.server_count: 3");
    expect(first).toContain("storage.session_root: unreadable");
    expect(first).toContain("storage.memory_backend: mnemopi");
    expect(first).toContain("hub.active_count: 2");
    expect(first).toContain("operational.session-close.hub-cleanup.occurrence_count: 1");
    expect(first).toContain(
      "operational.session-close.hub-cleanup.first_at_utc: 2026-09-19T12:00:00.000Z",
    );
    expect(first).not.toMatch(/: (?:0|unknown|unavailable)$/mu);
  });

  test("excludes paths and private payloads at the resolver boundary", async () => {
    const operational = new OmpOperationalFailureCollector(() => new Date());
    const result = await resolveGetOmpSupportReport(
      {
        cwd: "/Users/alice/repositories/private-project",
        store: { agentDir: "/Users/alice/custom-secret-store" },
      },
      operational,
      {
        loadHealth: async () => providerHealth(),
        loadPluginVersion: async () => "0.3.0",
        now: () => new Date("2026-09-19T12:00:00.000Z"),
        platform: () => "linux",
        architecture: () => "arm64",
        nodeVersion: "v24.8.0",
      },
    );

    expect(result.report).toContain("selection.store: custom-directory");
    expect(result.report).not.toContain("/Users/alice");
    expect(result.report).not.toContain("private-project");
    expect(result.report).not.toContain("omp-secret");
    expect(result.report).not.toContain("https://");

    const namedProfile = await resolveGetOmpSupportReport(
      { store: { profile: "private-team" } },
      operational,
      {
        loadHealth: async () => providerHealth(),
        loadPluginVersion: async () => "0.3.0",
        now: () => new Date("2026-09-19T12:00:00.000Z"),
        platform: () => "linux",
        architecture: () => "arm64",
        nodeVersion: "v24.8.0",
      },
    );
    expect(namedProfile.report).toContain("selection.store: named-profile");
    expect(namedProfile.report).not.toContain("private-team");
  });

  test("keeps actionable health reasons while omitting unavailable status rows", () => {
    const data = reportData();
    const report = formatOmpSupportReport({
      ...data,
      health: {
        ...providerHealth(),
        mcp: {
          status: "unavailable",
          serverCount: null,
          reason: "No mcp.json manifest found under the agent root",
        },
      },
    });

    expect(report).toContain("mcp.reason: No mcp.json manifest found under the agent root");
    expect(report).not.toContain("mcp.status: unavailable");
    expect(report).not.toMatch(/: (?:0|unknown|unavailable)$/mu);
  });

  test("omits unavailable placeholder rows when collection fails", async () => {
    const operational = new OmpOperationalFailureCollector(() => new Date());
    const result = await resolveGetOmpSupportReport({}, operational, {
      loadHealth: async () => {
        throw new Error("secret failure payload");
      },
      loadPluginVersion: async () => {
        throw new Error("missing");
      },
      now: () => new Date("2026-09-19T12:00:00.000Z"),
      platform: () => "unexpected-platform",
      architecture: () => "unexpected-architecture",
      nodeVersion: "private-build-string",
    });

    expect(result.report).toContain("schema_version: 1");
    expect(result.report).toContain("selection.store: default");
    expect(result.report).toContain("collection.provider_health: failed");
    expect(result.report).not.toMatch(/: (?:0|unknown|unavailable)$/mu);
    expect(result.report).not.toContain("secret failure payload");
  });

  test("falls back to a valid bounded report if formatting would exceed 64 KiB", () => {
    const oversized = formatOmpSupportReport({
      ...reportData(),
      health: {
        ...providerHealth(),
        mcp: { status: "unavailable", serverCount: null, reason: "x".repeat(70 * 1024) },
      },
    });

    expect(supportReportByteLength(oversized)).toBeLessThanOrEqual(OMP_SUPPORT_REPORT_MAX_BYTES);
    expect(oversized).toContain("collection_error: report-size-limit");
    expect(getOmpSupportReport.output.safeParse({ report: oversized }).success).toBe(true);
  });

  test("counts the provider conflicts of the last sync without naming them", async () => {
    const operational = new OmpOperationalFailureCollector(() => new Date());
    const result = await resolveGetOmpSupportReport({}, operational, {
      loadHealth: async () => providerHealth(),
      providerConflicts: () => 2,
    });
    expect(result.report).toContain("providers.conflict_count: 2\n");
    const none = await resolveGetOmpSupportReport({}, operational, {
      loadHealth: async () => providerHealth(),
      providerConflicts: () => 0,
    });
    expect(none.report).not.toContain("providers.conflict_count");
  });
});

describe("operational failure aggregation", () => {
  test("counts each fixed failure class with timestamp-only cells", () => {
    const times = [0, 1, 2, 3].map((minute) => new Date(Date.UTC(2026, 8, 19, 12, minute)));
    const collector = new OmpOperationalFailureCollector(() => times.shift() ?? new Date(0));
    for (const failure of OMP_OPERATIONAL_FAILURES) {
      collector.report(failure);
      collector.report(failure);
    }

    expect(collector.snapshot()).toEqual([
      {
        category: "session-close",
        stage: "hub-cleanup",
        occurrenceCount: 2,
        firstAt: "2026-09-19T12:00:00.000Z",
        lastAt: "2026-09-19T12:01:00.000Z",
      },
      {
        category: "session-close",
        stage: "hub-cleanup-no-session",
        occurrenceCount: 2,
        firstAt: "2026-09-19T12:02:00.000Z",
        lastAt: "2026-09-19T12:03:00.000Z",
      },
    ]);
  });

  test("ignores unknown cells and resets with a new plugin instance", () => {
    const collector = new OmpOperationalFailureCollector(() => new Date(0));
    collector.report({ category: "unsafe", stage: "payload" } as never);

    expect(collector.snapshot().map((entry) => entry.occurrenceCount)).toEqual([0, 0]);
    expect(
      new OmpOperationalFailureCollector().snapshot().every((entry) => entry.occurrenceCount === 0),
    ).toBe(true);
  });
});
