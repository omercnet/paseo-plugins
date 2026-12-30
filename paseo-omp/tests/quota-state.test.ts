import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, test } from "vitest";
import {
  quotaDetailLabel,
  quotaProviderFromModel,
  quotaProviderGroups,
  quotaProviderIconName,
  quotaRecordedLabel,
  quotaResetLabel,
  quotaSeverityForProvider,
  quotaSummaryForProvider,
  quotasForProvider,
} from "../client/quota-state";
import { listOmpQuotasFrom, resolveListOmpQuotas } from "../server/quota";
import { accountTags } from "../shared/account-tags";
import type { OmpQuota } from "../shared/quota";

const quotaRoots: string[] = [];

afterEach(async () => {
  await Promise.all(quotaRoots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const quotas: OmpQuota[] = [
  {
    provider: "anthropic",
    accountKey: "anthropic-account",
    limitId: "five-hour",
    email: null,
    accountId: null,
    accountService: null,
    accountHost: null,
    plan: null,
    organization: null,
    label: "Claude 5 Hour",
    windowLabel: "5 Hour",
    usedFraction: 0.25,
    status: "ok",
    resetsAt: null,
    recordedAt: 1,
  },
  {
    provider: "cursor",
    accountKey: "cursor-account",
    limitId: "pro",
    email: null,
    accountId: null,
    accountService: null,
    accountHost: null,
    plan: null,
    organization: null,
    label: "Cursor Pro",
    windowLabel: null,
    usedFraction: 0.9,
    status: "ok",
    resetsAt: null,
    recordedAt: 1,
  },
];

describe("session-specific quota selection", () => {
  test("derives the quota provider from an OMP model id", () => {
    expect(quotaProviderFromModel("anthropic/claude-opus-5")).toBe("anthropic");
    expect(quotaProviderFromModel("openai-codex/gpt-5.6-sol")).toBe("openai-codex");
    expect(quotaProviderFromModel("opaque")).toBeNull();
    expect(quotaProviderFromModel(null)).toBeNull();
  });
  test("shows only the current session provider quota", () => {
    expect(quotasForProvider(quotas, "anthropic")).toEqual([quotas[0]]);
    expect(quotaSummaryForProvider(quotas, "anthropic")).toEqual({
      visible: true,
      label: "Anthropic · 25%",
    });
    expect(quotaSummaryForProvider(quotas, "azure")).toEqual({
      visible: true,
      label: "Azure · —",
    });
  });

  test("maps each provider to a distinct icon and severity bucket", () => {
    expect(quotaProviderIconName("anthropic")).toBe("Asterisk");
    expect(quotaProviderIconName("cursor")).toBe("MousePointer2");
    expect(quotaProviderIconName("azure")).toBe("Cloud");
    expect(quotaProviderIconName("unknown-vendor")).toBe("Gauge");
    expect(quotaSeverityForProvider(quotas, "anthropic")).toBe("ok");
    expect(quotaSeverityForProvider(quotas, "cursor")).toBe("danger");
    expect(quotaSeverityForProvider(quotas, "azure")).toBe("unknown");
  });

  test("sorts the active session's provider first, then worst quota first", () => {
    const groups = quotaProviderGroups(quotas, "azure");
    expect(groups.map((group) => group.provider)).toEqual(["cursor", "anthropic"]);
    expect(groups[0]).toMatchObject({ provider: "cursor", peakFraction: 0.9, severity: "danger" });

    const currentFirst = quotaProviderGroups(quotas, "anthropic");
    expect(currentFirst.map((group) => group.provider)).toEqual(["anthropic", "cursor"]);
  });
  test("groups quota rows by account identity and keeps limits together", () => {
    const accountRows: OmpQuota[] = [
      {
        ...quotas[0],
        accountKey: "team-a",
        limitId: "five-hour",
        email: "team@example.com",
        label: "Usage",
        usedFraction: 0.25,
      },
      {
        ...quotas[0],
        accountKey: "team-a",
        limitId: "weekly",
        email: "team@example.com",
        label: "Usage",
        usedFraction: 0.5,
      },
      {
        ...quotas[0],
        accountKey: "team-b",
        limitId: "five-hour",
        email: "team@example.com",
        label: "Usage",
        usedFraction: 0.9,
      },
      { ...quotas[0], accountKey: "unknown-a", limitId: "daily", email: null, usedFraction: 0.7 },
      { ...quotas[0], accountKey: "unknown-b", limitId: "session", email: null, usedFraction: 0.1 },
    ];
    const groups = quotaProviderGroups(accountRows, null);
    const accounts = groups[0].accounts;

    expect(accounts).toHaveLength(4);
    expect(accounts.filter((account) => account.email === "team@example.com")).toHaveLength(2);
    expect(accounts.filter((account) => account.email === null)).toHaveLength(2);
    expect(
      accounts
        .find((account) => account.accountKey === "team-a")
        ?.quotas.map((quota) => quota.limitId),
    ).toEqual(["weekly", "five-hour"]);
    expect(
      accounts.map(({ accountKey, label, suffix, peakFraction }) => ({
        accountKey,
        label,
        suffix,
        peakFraction,
      })),
    ).toEqual([
      { accountKey: "team-b", label: "team@example.com", suffix: "Account 2", peakFraction: 0.9 },
      { accountKey: "unknown-a", label: "Account 1", suffix: null, peakFraction: 0.7 },
      { accountKey: "team-a", label: "team@example.com", suffix: "Account 1", peakFraction: 0.5 },
      { accountKey: "unknown-b", label: "Account 2", suffix: null, peakFraction: 0.1 },
    ]);
  });

  test("uses a non-empty email from any account window", () => {
    const rows: OmpQuota[] = [
      { ...quotas[0], accountKey: "email-account", usedFraction: 0.9 },
      {
        ...quotas[0],
        accountKey: "email-account",
        limitId: "weekly",
        email: " ",
        usedFraction: 0.3,
      },
      {
        ...quotas[0],
        accountKey: "email-account",
        limitId: "monthly",
        email: "team@example.com",
        usedFraction: 0.2,
      },
    ];
    expect(
      quotaProviderGroups(rows, null)[0].accounts.map(({ email, label }) => ({ email, label })),
    ).toEqual([{ email: "team@example.com", label: "team@example.com" }]);
  });

  test("keeps unnamed account numbers stable when peak usage changes", () => {
    const rows = [
      { ...quotas[0], accountKey: "a", usedFraction: 0.9 },
      { ...quotas[0], accountKey: "b", usedFraction: 0.1 },
    ];
    const before = quotaProviderGroups(rows, null)[0].accounts;
    const after = quotaProviderGroups(
      rows.map((row) => ({ ...row, usedFraction: row.accountKey === "a" ? 0.1 : 0.9 })),
      null,
    )[0].accounts;
    expect(before.map(({ accountKey, label }) => [accountKey, label])).toEqual([
      ["a", "Account 1"],
      ["b", "Account 2"],
    ]);
    expect(after.map(({ accountKey, label }) => [accountKey, label])).toEqual([
      ["b", "Account 2"],
      ["a", "Account 1"],
    ]);
  });

  test("omits a redundant heading for a single unnamed account", () => {
    expect(quotaProviderGroups([quotas[0]], null)[0].accounts[0].label).toBeNull();
  });
});

describe("quota timestamps", () => {
  test("labels recorded quota snapshots", () => {
    const now = Date.UTC(2026, 0, 1, 0, 0, 0);
    expect(quotaRecordedLabel(now, now)).toBe("Recorded just now");
    expect(quotaRecordedLabel(now - 2 * 3_600_000, now)).toBe("Recorded 2h ago");
    expect(
      quotaDetailLabel(
        {
          provider: "anthropic",
          accountKey: "anthropic-account",
          limitId: "five-hour",
          label: "Claude 5 Hour",
          email: null,
          accountId: null,
          accountService: null,
          accountHost: null,
          plan: null,
          organization: null,
          usedFraction: 0.25,
          windowLabel: "5 Hour",
          status: "ok",
          recordedAt: now - 2 * 3_600_000,
          resetsAt: now + 30 * 60_000,
        },
        now,
      ),
    ).toBe("5 Hour · resets 30m · Recorded 2h ago");
  });
});

describe("quota reset countdown", () => {
  test("treats resets_at as epoch milliseconds, not seconds", () => {
    const now = Date.UTC(2026, 0, 1, 0, 0, 0);
    const resetsInTwoHours = now + 2 * 3_600_000 + 30 * 60_000;
    expect(quotaResetLabel(resetsInTwoHours, now)).toBe("resets 2h 30m");
    expect(quotaResetLabel(now - 1_000, now)).toBe("resets 0m");
    expect(quotaResetLabel(null, now)).toBe("");
  });

  test("shows days and hours once a reset is a day or more away", () => {
    const now = Date.UTC(2026, 0, 1, 0, 0, 0);
    const at = (hours: number, minutes = 0) => now + hours * 3_600_000 + minutes * 60_000;
    expect(quotaResetLabel(at(23, 59), now)).toBe("resets 23h 59m");
    expect(quotaResetLabel(at(24), now)).toBe("resets 1d 0h");
    expect(quotaResetLabel(at(357, 52), now)).toBe("resets 14d 21h");
  });
});

describe("OMP quota reader", () => {
  test("tags accounts with the plan and organization from OMP's cached usage reports", async () => {
    const root = await mkdtemp(join(tmpdir(), "paseo-omp-tags-"));
    quotaRoots.push(root);
    const path = join(root, "agent.db");
    const database = new DatabaseSync(path);
    database.exec(`CREATE TABLE usage_history (
      id INTEGER PRIMARY KEY, provider TEXT, account_key TEXT, email TEXT,
      limit_id TEXT, label TEXT, window_label TEXT, used_fraction REAL, status TEXT,
      resets_at INTEGER, recorded_at INTEGER
    );
    CREATE TABLE cache (key TEXT PRIMARY KEY, value TEXT, expires_at INTEGER)`);
    const now = Date.now();
    const usage = database.prepare(
      "INSERT INTO usage_history VALUES (?, ?, ?, ?, 'weekly', 'Weekly', NULL, 0.1, 'ok', NULL, ?)",
    );
    usage.run(
      1,
      "openai-codex",
      "oauth|account:a|email:team@example.invalid",
      "team@example.invalid",
      now,
    );
    usage.run(
      2,
      "openai-codex",
      "oauth|account:b|email:me@example.invalid",
      "me@example.invalid",
      now,
    );
    usage.run(
      3,
      "anthropic",
      "oauth|account:c|email:me@example.invalid",
      "me@example.invalid",
      now,
    );
    usage.run(
      4,
      "anthropic",
      "oauth|account:d|email:work@example.invalid",
      "work@example.invalid",
      now,
    );
    usage.run(5, "xai-oauth", "oauth|account:e", null, now);
    usage.run(8, "stencil", "oauth|account:f", null, now);
    usage.run(7, "github-copilot", "oauth|account:h", null, now);
    usage.run(
      6,
      "openai-codex",
      "oauth|account:g|email:mixed@example.invalid",
      "mixed@example.invalid",
      now,
    );
    const cache = database.prepare("INSERT INTO cache VALUES (?, ?, NULL)");
    const report = (provider: string, fetchedAt: number, metadata: object) =>
      JSON.stringify({ expiresAt: 0, value: { provider, fetchedAt, limits: [], metadata } });
    cache.run(
      "usage_cache:report:1:openai-codex:https://example.invalid/api:oauth|account:a|email:team@example.invalid",
      report("openai-codex", 2, {
        planType: "self_serve_business_prolite",
        orgName: "self_serve_business_prolite",
      }),
    );
    cache.run(
      "usage_cache:report:0:openai-codex:default:oauth|account:a|email:team@example.invalid",
      report("openai-codex", 1, { planType: "plus" }),
    );
    cache.run(
      "usage_cache:report:1:openai-codex:default:oauth|account:b|email:me@example.invalid",
      report("openai-codex", 1, { planType: "prolite", orgName: "prolite" }),
    );
    cache.run(
      "usage_cache:report:3:anthropic:default:oauth|account:c|email:me@example.invalid",
      report("anthropic", 1, { orgName: "me@example.invalid's Organization" }),
    );
    cache.run(
      "usage_cache:report:3:anthropic:default:oauth|account:d|email:work@example.invalid",
      report("anthropic", 1, { orgName: "Example Team" }),
    );
    // Another provider's report under the same key suffix, and an unreadable one, are ignored.
    cache.run(
      "usage_cache:report:xai-oauth:default:oauth|account:c|email:me@example.invalid",
      report("xai-oauth", 5, { plan: "business" }),
    );
    // A blank planType falls back to the report's plan.
    cache.run(
      "usage_cache:report:github-copilot:default:oauth|account:h",
      report("github-copilot", 1, { planType: "  ", plan: "business" }),
    );
    // An omp pass report names its plan as subscriptionPlan.
    cache.run(
      "usage_cache:report:stencil:default:oauth|account:f",
      report("stencil", 1, { subscriptionPlan: "omp pass Pro", planStatus: "active" }),
    );
    cache.run("usage_cache:report:xai-oauth:default:oauth|account:e", "not json");
    cache.run("usage_cache:report:xai-oauth:other:oauth|account:e", null);
    // A newer report names only a plan, an older one only an organization: never mixed.
    cache.run(
      "usage_cache:report:1:openai-codex:default:oauth|account:g|email:mixed@example.invalid",
      report("openai-codex", 9, { planType: "plus" }),
    );
    cache.run(
      "usage_cache:report:0:openai-codex:default:oauth|account:g|email:mixed@example.invalid",
      report("openai-codex", 3, { orgName: "Example Team" }),
    );
    database.close();

    const recorded = listOmpQuotasFrom(path, now);
    const tagsOf = (provider: string, email: string | null) =>
      quotaProviderGroups(recorded, null)
        .find((group) => group.provider === provider)
        ?.accounts.find((account) => account.email === email)?.tags;
    expect(tagsOf("openai-codex", "team@example.invalid")).toEqual(["Business"]);
    expect(tagsOf("openai-codex", "me@example.invalid")).toEqual(["Pro Lite"]);
    expect(tagsOf("anthropic", "me@example.invalid")).toEqual(["Personal"]);
    expect(tagsOf("anthropic", "work@example.invalid")).toEqual(["Example Team"]);
    expect(tagsOf("xai-oauth", null)).toEqual([]);
    expect(tagsOf("stencil", null)).toEqual(["omp pass Pro"]);
    expect(tagsOf("openai-codex", "mixed@example.invalid")).toEqual(["Plus"]);
    expect(tagsOf("github-copilot", null)).toEqual(["Business"]);
  });

  test("names a plan that matches an Object member as a plan", () => {
    for (const plan of ["constructor", "__proto__", "toString"]) {
      const tags = accountTags({ plan, organization: null, email: null });
      expect(tags).toEqual([plan.charAt(0).toUpperCase() + plan.slice(1)]);
      expect(typeof tags[0]).toBe("string");
    }
  });

  test("reads quotas without tags when OMP has no usage cache table", async () => {
    const root = await mkdtemp(join(tmpdir(), "paseo-omp-no-cache-"));
    quotaRoots.push(root);
    const path = join(root, "agent.db");
    const database = new DatabaseSync(path);
    database.exec(`CREATE TABLE usage_history (
      id INTEGER PRIMARY KEY, provider TEXT, account_key TEXT, limit_id TEXT, label TEXT,
      window_label TEXT, used_fraction REAL, status TEXT, resets_at INTEGER, recorded_at INTEGER
    )`);
    const now = Date.now();
    database
      .prepare(
        "INSERT INTO usage_history VALUES (1, 'anthropic', 'k', 'w', 'Weekly', NULL, 0.1, 'ok', NULL, ?)",
      )
      .run(now);
    database.close();
    expect(listOmpQuotasFrom(path, now)).toEqual([
      expect.objectContaining({ label: "Weekly", plan: null, organization: null }),
    ]);
  });

  test("shows Copilot usernames and distinguishes GitHub from the recorded GHE host", async () => {
    const root = await mkdtemp(join(tmpdir(), "paseo-omp-copilot-"));
    quotaRoots.push(root);
    const path = join(root, "agent.db");
    const database = new DatabaseSync(path);
    database.exec(`CREATE TABLE usage_history (
      id INTEGER PRIMARY KEY, provider TEXT, account_key TEXT, email TEXT, account_id TEXT,
      limit_id TEXT, label TEXT, window_label TEXT, used_fraction REAL, status TEXT,
      resets_at INTEGER, recorded_at INTEGER
    )`);
    const now = Date.now();
    const insert = database.prepare(
      "INSERT INTO usage_history VALUES (?, ?, ?, ?, ?, 'premium', 'Premium Requests', 'Monthly', 0.1, 'ok', NULL, ?)",
    );
    const copilot = "github-copilot";
    insert.run(1, copilot, "oauth|account:sample", null, "sample", now);
    insert.run(
      2,
      copilot,
      "oauth|account:sample|enterprise:enterprise.example.invalid",
      null,
      "sample",
      now,
    );
    insert.run(3, copilot, "oauth|enterprise:https://other.example.invalid", " ", "other", now);
    insert.run(4, copilot, "legacy-key", "owner@example.com", "ignored", now);
    insert.run(
      5,
      copilot,
      "oauth|enterprise:https://placeholder@invalid.example.invalid",
      null,
      "unsafe",
      now,
    );
    insert.run(6, copilot, "oauth|enterprise:https://[malformed", null, "malformed", now);
    insert.run(7, "anthropic", "oauth|account:private", null, "private-account-id", now);
    database.close();

    const recorded = listOmpQuotasFrom(path, now);
    const groups = quotaProviderGroups(recorded, copilot);
    const accounts = groups[0].accounts;
    expect(accounts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ label: "sample", accountService: "github", accountHost: null }),
        expect.objectContaining({
          label: "sample",
          accountService: "ghe",
          accountHost: "enterprise.example.invalid",
        }),
        expect.objectContaining({
          label: "other",
          accountService: "ghe",
          accountHost: "other.example.invalid",
        }),
        expect.objectContaining({ label: "owner@example.com", accountService: null }),
        expect.objectContaining({ label: "unsafe", accountService: null }),
        expect.objectContaining({ label: "malformed", accountService: null }),
      ]),
    );
    expect(
      accounts.filter((account) => account.label === "sample").map(({ suffix }) => suffix),
    ).toEqual(expect.arrayContaining(["Account 1", "Account 2"]));
    const other = recorded.find((quota) => quota.provider === "anthropic");
    expect(other).toEqual(
      expect.objectContaining({ accountId: null, accountService: null, accountHost: null }),
    );
    expect(groups.find((group) => group.provider === "anthropic")?.accounts[0].label).toBeNull();
  });

  test("keeps opaque account identities stable without exposing OMP key components", async () => {
    const root = await mkdtemp(join(tmpdir(), "paseo-omp-key-"));
    quotaRoots.push(root);
    const path = join(root, "agent.db");
    const database = new DatabaseSync(path);
    database.exec(`CREATE TABLE usage_history (
      id INTEGER PRIMARY KEY, provider TEXT, account_key TEXT, limit_id TEXT, label TEXT,
      window_label TEXT, used_fraction REAL, status TEXT, resets_at INTEGER, recorded_at INTEGER
    )`);
    const now = Date.now();
    const key =
      "oauth|org:example-org|project:example-project|enterprise:enterprise.example.invalid|secret:synthetic-fingerprint";
    const insert = database.prepare(
      "INSERT INTO usage_history VALUES (?, 'github-copilot', ?, ?, 'Usage', NULL, 0.1, 'ok', NULL, ?)",
    );
    insert.run(1, key, "first", now);
    insert.run(2, key, "second", now);
    insert.run(3, `${key}-other`, "third", now);
    database.close();

    const recorded = listOmpQuotasFrom(path, now);
    expect(recorded.map(({ limitId }) => limitId)).toEqual(["first", "second", "third"]);
    const [first, second, third] = recorded;
    expect(first.accountKey).toMatch(/^[a-f0-9]{64}$/u);
    expect(first.accountKey).toBe(second.accountKey);
    expect(first.accountKey).not.toBe(third.accountKey);
    expect(first.accountKey).not.toContain("example-org");
    expect(first.accountKey).not.toContain("example-project");
    expect(first.accountKey).not.toContain("synthetic-fingerprint");
    expect(first.accountKey).not.toContain("enterprise.example.invalid");
    expect(first).toEqual(
      expect.objectContaining({ accountService: "ghe", accountHost: "enterprise.example.invalid" }),
    );
    expect(first.accountId).toBeNull();
    expect(listOmpQuotasFrom(path, now).map(({ accountKey }) => accountKey)).toEqual(
      recorded.map(({ accountKey }) => accountKey),
    );
  });

  test.each([
    {
      name: "an email column",
      columns: "email TEXT,",
      email: "saved@example.com",
      accountId: null,
    },
    {
      name: "an account_id column",
      columns: "account_id TEXT,",
      email: null,
      accountId: "sample-user",
    },
    { name: "neither column", columns: "", email: null, accountId: null },
  ])("reads quota tables with $name", async ({ columns, email, accountId }) => {
    const root = await mkdtemp(join(tmpdir(), "paseo-omp-legacy-"));
    quotaRoots.push(root);
    const path = join(root, "agent.db");
    const database = new DatabaseSync(path);
    database.exec(`CREATE TABLE usage_history (
      id INTEGER PRIMARY KEY, provider TEXT, account_key TEXT, ${columns}
      limit_id TEXT, label TEXT, window_label TEXT, used_fraction REAL, status TEXT,
      resets_at INTEGER, recorded_at INTEGER
    )`);
    const now = Date.now();
    database
      .prepare(
        "INSERT INTO usage_history (id, provider, account_key, limit_id, label, used_fraction, recorded_at) VALUES (1, 'github-copilot', 'legacy-account', 'premium', 'Premium Requests', 0.1, ?)",
      )
      .run(now);
    if (email) database.prepare("UPDATE usage_history SET email = ?").run(email);
    if (columns.includes("account_id")) {
      database.prepare("UPDATE usage_history SET account_id = ?").run("sample-user");
    }
    database.close();

    const recorded = listOmpQuotasFrom(path, now);
    expect(recorded).toEqual([
      expect.objectContaining({ email, accountId, label: "Premium Requests" }),
    ]);
    expect(recorded[0]).toEqual(
      expect.objectContaining({ accountService: null, accountHost: null }),
    );
    expect(quotaProviderGroups(recorded, null)[0].accounts[0].label).toBe(email ?? accountId);
  });

  test("keeps the newest valid quota row per provider account and limit", async () => {
    const root = await mkdtemp(join(tmpdir(), "paseo-omp-quotas-"));
    quotaRoots.push(root);
    const path = join(root, "agent.db");
    const database = new DatabaseSync(path);
    database.exec(`CREATE TABLE usage_history (
      id INTEGER PRIMARY KEY, provider TEXT, account_key TEXT, email TEXT DEFAULT NULL,
      limit_id TEXT, label TEXT, window_label TEXT, used_fraction REAL, status TEXT,
      resets_at INTEGER, recorded_at INTEGER
    )`);
    const now = Date.now();
    const insert = database.prepare(
      "INSERT INTO usage_history (id, provider, account_key, email, limit_id, label, window_label, used_fraction, status, resets_at, recorded_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    );
    insert.run(
      1,
      "anthropic",
      "account",
      "team@example.com",
      "five-hour",
      "Five hour",
      "5h",
      0.1,
      "ok",
      null,
      now - 3,
    );
    insert.run(
      2,
      "anthropic",
      "account",
      "team@example.com",
      "five-hour",
      "Five hour",
      "5h",
      0.9,
      "warning",
      now + 60_000,
      now - 2,
    );
    insert.run(3, "openai", "account", null, "daily", "Daily", null, 0.2, "ok", null, now - 1);
    insert.run(
      4,
      "anthropic",
      "other-account",
      "personal@example.com",
      "five-hour",
      "Five hour",
      "5h",
      0.4,
      "ok",
      now + 60_000,
      now - 1,
    );
    insert.run(
      5,
      "anthropic",
      "other-team-account",
      "team@example.com",
      "weekly",
      "Weekly",
      "7d",
      0.15,
      "ok",
      now + 60_000,
      now,
    );
    insert.run(
      6,
      "openai",
      "other-unknown-account",
      null,
      "session",
      "Session",
      null,
      0.1,
      "ok",
      null,
      now,
    );
    database.close();

    expect(listOmpQuotasFrom(path, now)).toEqual([
      expect.objectContaining({
        provider: "anthropic",
        accountKey: expect.stringMatching(/^[a-f0-9]{64}$/u),
        email: "team@example.com",
        usedFraction: 0.9,
        recordedAt: now - 2,
      }),
      expect.objectContaining({
        provider: "anthropic",
        accountKey: expect.stringMatching(/^[a-f0-9]{64}$/u),
        email: "personal@example.com",
        usedFraction: 0.4,
        recordedAt: now - 1,
      }),
      expect.objectContaining({
        provider: "openai",
        accountKey: expect.stringMatching(/^[a-f0-9]{64}$/u),
        email: null,
        usedFraction: 0.2,
        recordedAt: now - 1,
      }),
      expect.objectContaining({
        provider: "anthropic",
        accountKey: expect.stringMatching(/^[a-f0-9]{64}$/u),
        email: "team@example.com",
        usedFraction: 0.15,
        recordedAt: now,
      }),
      expect.objectContaining({
        provider: "openai",
        accountKey: expect.stringMatching(/^[a-f0-9]{64}$/u),
        email: null,
        usedFraction: 0.1,
        recordedAt: now,
      }),
    ]);
    expect(listOmpQuotasFrom(join(root, "missing.db"))).toEqual([]);
  });

  test("drops windows that already reset and reset-less rows abandoned for over 30 days", async () => {
    const root = await mkdtemp(join(tmpdir(), "paseo-omp-quotas-"));
    quotaRoots.push(root);
    const path = join(root, "agent.db");
    const database = new DatabaseSync(path);
    database.exec(`CREATE TABLE usage_history (
      id INTEGER PRIMARY KEY, provider TEXT, account_key TEXT, email TEXT DEFAULT NULL,
      limit_id TEXT, label TEXT, window_label TEXT, used_fraction REAL, status TEXT,
      resets_at INTEGER, recorded_at INTEGER
    )`);
    const now = Date.now();
    const day = 86_400_000;
    const insert = database.prepare(
      "INSERT INTO usage_history (id, provider, account_key, limit_id, label, window_label, used_fraction, status, resets_at, recorded_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    );
    insert.run(
      1,
      "cursor",
      "old",
      "other",
      "Exhausted",
      null,
      1,
      "exhausted",
      now - 40 * day,
      now - 41 * day,
    );
    insert.run(
      2,
      "anthropic",
      "acct",
      "5h",
      "Live",
      "5h",
      0.2,
      "ok",
      now + 3_600_000,
      now - 60_000,
    );
    insert.run(3, "openai", "acct", "idle", "Idle", null, 0.9, null, null, now - 31 * day);
    insert.run(4, "openai", "acct", "active", "Active", null, 0.1, null, null, now - 29 * day);
    database.close();

    expect(listOmpQuotasFrom(path, now).map((quota) => quota.label)).toEqual(["Live", "Active"]);
  });

  test("judges only the newest row of a series and drops exact boundaries", async () => {
    const root = await mkdtemp(join(tmpdir(), "paseo-omp-quotas-"));
    quotaRoots.push(root);
    const path = join(root, "agent.db");
    const database = new DatabaseSync(path);
    database.exec(`CREATE TABLE usage_history (
      id INTEGER PRIMARY KEY, provider TEXT, account_key TEXT, email TEXT DEFAULT NULL,
      limit_id TEXT, label TEXT, window_label TEXT, used_fraction REAL, status TEXT,
      resets_at INTEGER, recorded_at INTEGER
    )`);
    const now = 1_800_000_000_000;
    const window = 30 * 86_400_000;
    const insert = database.prepare(
      "INSERT INTO usage_history (id, provider, account_key, limit_id, label, window_label, used_fraction, status, resets_at, recorded_at) VALUES (?, 'p', 'a', ?, ?, NULL, ?, NULL, ?, ?)",
    );
    // Older live row must not resurrect a series whose newest row already reset.
    insert.run(1, "dead", "Dead", 0.1, now + 1_000, now - 2_000);
    insert.run(2, "dead", "Dead", 0.2, now - 1, now - 1_000);
    // Newest live row wins over an older expired one.
    insert.run(3, "revived", "Revived", 0.3, now - 5_000, now - 4_000);
    insert.run(4, "revived", "Revived", 0.4, now + 1_000, now - 3_000);
    insert.run(5, "reset-at-now", "ResetAtNow", 0.5, now, now - 1);
    insert.run(6, "reset-after-now", "ResetAfterNow", 0.6, now + 1, now - 1);
    insert.run(7, "recorded-at-cutoff", "RecordedAtCutoff", 0.7, null, now - window);
    insert.run(8, "recorded-after-cutoff", "RecordedAfterCutoff", 0.8, null, now - window + 1);
    database.close();

    expect(listOmpQuotasFrom(path, now).map((quota) => quota.label)).toEqual([
      "RecordedAfterCutoff",
      "ResetAfterNow",
      "Revived",
    ]);
  });

  test("resolves quotas from the configured OMP agent directory", async () => {
    const root = await mkdtemp(join(tmpdir(), "paseo-omp-quota-resolver-"));
    quotaRoots.push(root);
    const database = new DatabaseSync(join(root, "agent.db"));
    database.exec(`CREATE TABLE usage_history (
      id INTEGER PRIMARY KEY, provider TEXT, account_key TEXT, email TEXT DEFAULT NULL,
      limit_id TEXT, label TEXT, window_label TEXT, used_fraction REAL, status TEXT,
      resets_at INTEGER, recorded_at INTEGER
    )`);
    database
      .prepare(
        "INSERT INTO usage_history (id, provider, account_key, limit_id, label, window_label, used_fraction, status, resets_at, recorded_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(1, "anthropic", "account", "daily", "Daily", null, 0.5, "ok", null, Date.now() - 10);
    database.close();
    const previous = process.env.PASEO_OMP_AGENT_DIR;
    process.env.PASEO_OMP_AGENT_DIR = root;
    try {
      expect(resolveListOmpQuotas({})).toEqual({
        quotas: [expect.objectContaining({ provider: "anthropic", usedFraction: 0.5 })],
      });
    } finally {
      if (previous === undefined) delete process.env.PASEO_OMP_AGENT_DIR;
      else process.env.PASEO_OMP_AGENT_DIR = previous;
    }
  });
});

describe("profile alias and opaque-model quotas", () => {
  test("opaque OMP models retain an explicitly aggregate quota pill", () => {
    expect(quotaSummaryForProvider(quotas, null, true)).toEqual({
      visible: true,
      label: "Quotas · 90%",
    });
    expect(quotaSeverityForProvider(quotas, null, true)).toBe("danger");
    expect(quotaSummaryForProvider([], null, true)).toEqual({ visible: true, label: "Quotas · —" });
    expect(quotaSummaryForProvider(quotas, null).visible).toBe(false);
  });
});

describe("media budget", () => {
  const limit = (provider: string, limitId: string, usedFraction: number): OmpQuota => ({
    ...quotas[0],
    provider,
    accountKey: `${provider}-account`,
    limitId,
    usedFraction,
  });
  const media = limit("stencil", "stencil:30d", 1);
  const chat = limit("stencil", "stencil:5h", 0.2);

  test("stays out of the headline and color but keeps its row", () => {
    const rows = [media, chat];
    expect(quotaSummaryForProvider(rows, "stencil").label).toBe("Stencil · 20%");
    expect(quotaSeverityForProvider(rows, "stencil")).toBe("ok");
    const [group] = quotaProviderGroups(rows, "stencil");
    expect(group).toMatchObject({ peakFraction: 0.2, severity: "ok" });
    expect(group.accounts[0]).toMatchObject({ peakFraction: 0.2, severity: "ok" });
    expect(group.accounts[0].quotas).toEqual([media, chat]);
  });

  test("leaves a full chat limit dominant", () => {
    const rows = [limit("stencil", "stencil:30d", 0.1), limit("stencil", "stencil:7d", 1)];
    expect(quotaSummaryForProvider(rows, "stencil").label).toBe("Stencil · 100%");
    expect(quotaSeverityForProvider(rows, "stencil")).toBe("danger");
  });

  test("shows unknown chat usage for a provider with only a media limit", () => {
    expect(quotaSummaryForProvider([media], "stencil").label).toBe("Stencil · —");
    expect(quotaSeverityForProvider([media], "stencil")).toBe("unknown");
    expect(quotaProviderGroups([media], null)[0]).toMatchObject({
      peakFraction: null,
      severity: "unknown",
    });
  });

  test("still counts every limit of another provider", () => {
    const rows = [limit("anthropic", "stencil:30d", 1), media];
    expect(quotaSummaryForProvider(rows, "anthropic").label).toBe("Anthropic · 100%");
    expect(quotaSummaryForProvider(rows, null, true).label).toBe("Quotas · 100%");
  });
});
