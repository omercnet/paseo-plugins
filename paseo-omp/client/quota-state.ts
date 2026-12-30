import { accountTags } from "../shared/account-tags";
import type { OmpQuota } from "../shared/quota";

const PROVIDER_LABELS: Record<string, string> = {
  anthropic: "Anthropic",
  cursor: "Cursor",
  "google-antigravity": "Google",
  "openai-codex": "OpenAI",
};

// Paseo's own provider brand icons (@getpaseo/protocol names such as "claude" or "omp") are
// host-internal: passing one as a button `icon` string fails host validation, and rendering it
// through `Icon` draws nothing. Plugin icons resolve Lucide names only, so each provider maps
// to the Lucide vector closest to its mark.
const PROVIDER_ICON_NAMES: Record<string, string> = {
  anthropic: "Asterisk",
  azure: "Cloud",
  cursor: "MousePointer2",
  "google-antigravity": "Gem",
  openai: "Atom",
  "openai-codex": "Atom",
};

export function quotaProviderIconName(provider: string | null): string {
  return (provider ? PROVIDER_ICON_NAMES[provider] : undefined) ?? "Gauge";
}

export type QuotaSeverity = "ok" | "warning" | "danger" | "unknown";

export function quotaSeverityFromFraction(fraction: number | null): QuotaSeverity {
  if (fraction === null) return "unknown";
  if (fraction >= 0.9) return "danger";
  if (fraction >= 0.7) return "warning";
  return "ok";
}
/** An OMP model id is `<provider>/<model>`; the quota rows to show are that provider's. */
export function quotaProviderFromModel(model: string | null): string | null {
  return model?.includes("/") ? model.split("/")[0] : null;
}

export function quotaProviderLabel(provider: string | null): string {
  return provider
    ? (PROVIDER_LABELS[provider] ?? `${provider.slice(0, 1).toUpperCase()}${provider.slice(1)}`)
    : "Provider";
}

export function quotasForProvider(
  quotas: readonly OmpQuota[],
  provider: string | null,
  includeAll = false,
): OmpQuota[] {
  return provider
    ? quotas.filter((quota) => quota.provider === provider)
    : includeAll
      ? [...quotas]
      : [];
}

/** Fractions that summarize a provider or account. OMP's media budget never limits chat, so its
 * row is listed but not counted. usage_history records no scope tier, only OMP's limit id. */
function chatUsedFractions(quotas: readonly OmpQuota[]): number[] {
  return quotas.flatMap((quota) =>
    quota.usedFraction === null || (quota.provider === "stencil" && quota.limitId === "stencil:30d")
      ? []
      : [quota.usedFraction],
  );
}

export function quotaSummaryForProvider(
  quotas: readonly OmpQuota[],
  provider: string | null,
  includeAll = false,
): { visible: boolean; label: string } {
  const matching = quotasForProvider(quotas, provider, includeAll);
  const label = provider ? quotaProviderLabel(provider) : "Quotas";
  const used = chatUsedFractions(matching);
  if (used.length === 0) {
    return provider
      ? { visible: true, label: `${quotaProviderLabel(provider)} · —` }
      : { visible: includeAll, label: "Quotas · —" };
  }
  const peak = Math.round(Math.max(...used) * 100);
  return { visible: true, label: `${label} · ${peak}%` };
}

export function quotaSeverityForProvider(
  quotas: readonly OmpQuota[],
  provider: string | null,
  includeAll = false,
): QuotaSeverity {
  const used = chatUsedFractions(quotasForProvider(quotas, provider, includeAll));
  return used.length === 0 ? "unknown" : quotaSeverityFromFraction(Math.max(...used));
}

export type QuotaAccountGroup = {
  accountKey: string;
  email: string | null;
  accountService: OmpQuota["accountService"];
  accountHost: string | null;
  label: string | null;
  /** Plan and organization badges, e.g. "Business", "Personal" or an organization name. */
  tags: string[];
  suffix: string | null;
  quotas: OmpQuota[];
  peakFraction: number | null;
  severity: QuotaSeverity;
};

export type QuotaProviderGroup = {
  provider: string;
  accounts: QuotaAccountGroup[];
  peakFraction: number | null;
  severity: QuotaSeverity;
};

/** Groups every recorded provider (not just the active session's) so a popover can show the
 * full comparison a user needs to decide which provider to switch to. The active session's
 * provider always sorts first; the rest fall back to worst-quota-first. */
export function quotaProviderGroups(
  quotas: readonly OmpQuota[],
  currentProvider: string | null,
): QuotaProviderGroup[] {
  const byProvider = new Map<string, OmpQuota[]>();
  for (const quota of quotas) {
    const group = byProvider.get(quota.provider);
    if (group) group.push(quota);
    else byProvider.set(quota.provider, [quota]);
  }
  const groups = [...byProvider.entries()].map(([provider, providerQuotas]) => {
    const used = chatUsedFractions(providerQuotas);
    const peakFraction = used.length === 0 ? null : Math.max(...used);
    return {
      provider,
      accounts: quotaAccountGroups(providerQuotas),
      peakFraction,
      severity: quotaSeverityFromFraction(peakFraction),
    };
  });
  groups.sort((a, b) => {
    if (a.provider === currentProvider) return -1;
    if (b.provider === currentProvider) return 1;
    return (b.peakFraction ?? -1) - (a.peakFraction ?? -1);
  });
  return groups;
}

function quotaAccountTags(quotas: readonly OmpQuota[], email: string | null): string[] {
  return accountTags({
    plan: quotas.find((quota) => quota.plan)?.plan ?? null,
    organization: quotas.find((quota) => quota.organization)?.organization ?? null,
    email,
  });
}

function quotaAccountGroups(quotas: readonly OmpQuota[]): QuotaAccountGroup[] {
  const byAccount = new Map<string, OmpQuota[]>();
  for (const quota of quotas) {
    const group = byAccount.get(quota.accountKey);
    if (group) group.push(quota);
    else byAccount.set(quota.accountKey, [quota]);
  }
  const accounts: QuotaAccountGroup[] = [...byAccount.entries()].map(
    ([accountKey, accountQuotas]) => {
      const used = chatUsedFractions(accountQuotas);
      const peakFraction = used.length === 0 ? null : Math.max(...used);
      const email = accountQuotas.find((quota) => quota.email?.trim())?.email?.trim() ?? null;
      const accountId =
        accountQuotas.find((quota) => quota.accountId?.trim())?.accountId?.trim() ?? null;
      const service = accountQuotas.find((quota) => quota.accountService !== null);
      return {
        accountKey,
        email,
        accountService: service?.accountService ?? null,
        accountHost: service?.accountHost ?? null,
        tags: quotaAccountTags(accountQuotas, email),
        label: email ?? accountId,
        suffix: null,
        quotas: [...accountQuotas].sort((a, b) => (b.usedFraction ?? -1) - (a.usedFraction ?? -1)),
        peakFraction,
        severity: quotaSeverityFromFraction(peakFraction),
      };
    },
  );
  accounts.sort((a, b) => a.accountKey.localeCompare(b.accountKey));
  const labelCounts = new Map<string, number>();
  for (const account of accounts) {
    if (account.label) {
      labelCounts.set(account.label, (labelCounts.get(account.label) ?? 0) + 1);
    }
  }
  const labelIndexes = new Map<string, number>();
  let unnamedAccounts = 0;
  for (const account of accounts) {
    if (!account.label && accounts.length > 1) {
      account.label = `Account ${++unnamedAccounts}`;
      continue;
    }
    if (!account.label) {
      continue;
    }
    const label = account.label;
    const index = (labelIndexes.get(label) ?? 0) + 1;
    labelIndexes.set(label, index);
    if ((labelCounts.get(label) ?? 0) > 1) {
      account.suffix = `Account ${index}`;
    }
  }
  accounts.sort(
    (a, b) =>
      (b.peakFraction ?? -1) - (a.peakFraction ?? -1) || a.accountKey.localeCompare(b.accountKey),
  );
  return accounts;
}

export function quotaResetLabel(resetsAtMs: number | null, nowMs: number = Date.now()): string {
  if (resetsAtMs === null) return "";
  const remainingMs = Math.max(0, resetsAtMs - nowMs);
  const totalHours = Math.floor(remainingMs / 3_600_000);
  const minutes = Math.floor((remainingMs % 3_600_000) / 60_000);
  if (totalHours >= 24) return `resets ${Math.floor(totalHours / 24)}d ${totalHours % 24}h`;
  return totalHours > 0 ? `resets ${totalHours}h ${minutes}m` : `resets ${minutes}m`;
}

export function quotaRecordedLabel(recordedAtMs: number, nowMs: number = Date.now()): string {
  const seconds = Math.max(0, Math.floor((nowMs - recordedAtMs) / 1_000));
  if (seconds < 60) return "Recorded just now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `Recorded ${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `Recorded ${hours}h ago`;
  return `Recorded ${Math.floor(hours / 24)}d ago`;
}

export function quotaDetailLabel(quota: OmpQuota, nowMs: number = Date.now()): string {
  return [
    quota.windowLabel,
    quotaResetLabel(quota.resetsAt, nowMs),
    quotaRecordedLabel(quota.recordedAt, nowMs),
  ]
    .filter(Boolean)
    .join(" · ");
}
