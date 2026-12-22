import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, test } from "vitest";
import { ompSupportsUsageDetails } from "../client/provider-diagnostics-state";
import { usageAmountLabel } from "../client/usage-details";
import { joinAccounts } from "../server/omp-accounts";
import { listOmpQuotasFrom } from "../server/quota";

const STRIP = "Last 14 days (last seen): ○▁▂▃▄▅▆▇█····· (○ zero, · no data)";
const METER = "Metered this month: $1.25 · 0.5 kWh";
const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const credits = {
  id: "neuralwatt:credits",
  label: "API credits",
  amount: { unit: "usd", used: 12, limit: 10, remaining: -2, token: "private" },
  notes: ["sk-secret"],
};
const daily = {
  id: "neuralwatt:daily-free",
  label: "Daily free",
  window: { resetsAt: 9_000 },
  amount: { unit: "kwh", used: 0.25, limit: 1, remaining: 0.75, usedFraction: 0.25 },
  notes: [STRIP, "provider text"],
};

describe("usage amounts", () => {
  test("shows kWh, credit and debt, and leaves every other unit alone", () => {
    expect(usageAmountLabel({ unit: "kwh", remaining: 0.75 })).toBe("0.75 kWh left");
    expect(usageAmountLabel({ unit: "usd", remaining: 3.5 })).toBe("$3.50 credit");
    expect(usageAmountLabel({ unit: "usd", remaining: -2 })).toBe("$2.00 debt");
    expect(usageAmountLabel({ unit: "tokens", remaining: 5 })).toBeNull();
    expect(usageAmountLabel(undefined)).toBeNull();
  });

  test("is on from OMP 19.8.9 on, never for older, prerelease or unknown versions", () => {
    const v = (patch: number, prerelease: string | null = null) => ({
      major: 19,
      minor: 8,
      patch,
      prerelease,
    });
    expect(ompSupportsUsageDetails(v(9))).toBe(true);
    expect(ompSupportsUsageDetails({ major: 19, minor: 9, patch: 0, prerelease: null })).toBe(true);
    expect(ompSupportsUsageDetails(v(8))).toBe(false);
    expect(ompSupportsUsageDetails(v(9, "rc.1"))).toBe(false);
    expect(ompSupportsUsageDetails(null)).toBe(false);
  });
});

describe("Neuralwatt usage in accounts", () => {
  const stored = (provider: string, type: string) => ({
    credentialId: 4,
    provider,
    label: "Key",
    type,
  });
  const report = (provider: string, credentialId: number) => ({
    provider,
    fetchedAt: 9_000,
    limits: [credits, daily],
    notes: [METER, "token=abc"],
    metadata: { credentialId },
  });

  test("keeps energy, debt and safe notes for the API key OMP names", () => {
    const [account] = joinAccounts(
      [stored("neuralwatt", "api_key")],
      [report("neuralwatt", 4)],
      [],
      [],
      [],
    );
    expect(account?.notes).toEqual([METER]);
    expect(account?.limits).toEqual([
      {
        id: "neuralwatt:credits",
        label: "API credits",
        usedFraction: null,
        resetsAt: null,
        amount: { unit: "usd", used: 12, limit: 10, remaining: -2 },
        notes: [],
      },
      {
        id: "neuralwatt:daily-free",
        label: "Daily free",
        usedFraction: 0.25,
        resetsAt: 9_000,
        amount: { unit: "kwh", used: 0.25, limit: 1, remaining: 0.75 },
        notes: [STRIP],
      },
    ]);
  });

  test("never attributes usage to another credential or to another provider's API key", () => {
    expect(
      joinAccounts([stored("neuralwatt", "api_key")], [report("neuralwatt", 5)], [], [], [])[0]
        ?.limits,
    ).toEqual([]);
    expect(
      joinAccounts([stored("anthropic", "api_key")], [report("anthropic", 4)], [], [], [])[0]
        ?.limits,
    ).toEqual([]);
  });
});

describe("Neuralwatt usage in the quota reader", () => {
  async function database(provider: string, fetchedAt: number) {
    const root = await mkdtemp(join(tmpdir(), "paseo-omp-usage-"));
    roots.push(root);
    const path = join(root, "agent.db");
    const db = new DatabaseSync(path);
    db.exec(`CREATE TABLE usage_history (
      id INTEGER PRIMARY KEY, provider TEXT, account_key TEXT, limit_id TEXT, label TEXT,
      window_label TEXT, used_fraction REAL, status TEXT, resets_at INTEGER, recorded_at INTEGER
    );
    CREATE TABLE cache (key TEXT PRIMARY KEY, value TEXT, expires_at INTEGER)`);
    db.prepare(
      "INSERT INTO usage_history VALUES (1, ?, 'api_key|fp', ?, 'Daily free', NULL, 0.25, 'ok', NULL, 1000)",
    ).run(provider, daily.id);
    db.prepare("INSERT INTO cache VALUES (?, ?, NULL)").run(
      `usage_cache:report:${provider}:default:api_key|fp`,
      JSON.stringify({
        value: { provider, fetchedAt, limits: [daily], notes: [METER, "token=abc"] },
      }),
    );
    db.close();
    return path;
  }

  test("adds the energy amount, history strip and meter note to the recorded row", async () => {
    const [row] = listOmpQuotasFrom(await database("neuralwatt", 1000), 2000);
    expect(row).toMatchObject({
      amount: { unit: "kwh", used: 0.25, limit: 1, remaining: 0.75 },
      notes: [STRIP],
      reportNotes: [METER],
    });
  });

  test("ignores a report cached under another key segment", async () => {
    for (const key of [
      "usage_cache:report:1:neuralwatt:default:api_key|fp",
      "usage_cache:guarded-report:neuralwatt:default:api_key|fp",
      "usage_cache:report:neuralwatt::api_key|fp",
    ]) {
      const path = await database("neuralwatt", 1000);
      const db = new DatabaseSync(path);
      db.prepare("UPDATE cache SET key = ?").run(key);
      db.close();
      expect(listOmpQuotasFrom(path, 2000)[0]).not.toHaveProperty("amount");
    }
  });

  test("leaves other providers and a newer unrelated snapshot exactly as recorded", async () => {
    const [other] = listOmpQuotasFrom(await database("anthropic", 1000), 2000);
    expect(other).not.toHaveProperty("amount");
    const [stale] = listOmpQuotasFrom(await database("neuralwatt", 1500), 2000);
    expect(stale).not.toHaveProperty("amount");
  });
});
