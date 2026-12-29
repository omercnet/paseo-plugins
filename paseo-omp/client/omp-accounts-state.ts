import type {
  OmpAccount,
  OmpAccountProvider,
  OmpAccountsView,
  OmpBalancePreview,
  OmpLogin,
} from "../shared/omp-accounts";

export interface OmpAccountGroup {
  provider: OmpAccountProvider;
  accounts: OmpAccount[];
}

const OPEN_LOGIN_POLL_MS = 1_000;
const IDLE_POLL_MS = 30_000;

/** OMP's limit ids as its own reset listing words them (`formatUsageResetWindow`). */
const RESET_LIMITS: Readonly<Record<string, string>> = {
  "anthropic:5h": "Claude 5h",
  "anthropic:7d": "Claude weekly",
  "anthropic:7d:opus": "Claude Opus weekly",
  "anthropic:7d:sonnet": "Claude Sonnet weekly",
  "anthropic:7d:fable": "Claude Fable weekly",
};

function clearsLabel(clears: readonly string[]): string {
  return clears.map((limit) => RESET_LIMITS[limit] ?? limit).join(", ");
}

/** The line under one listed reset; empty when OMP says nothing but its title. */
export function bankedResetDetail(
  reset: NonNullable<NonNullable<OmpAccount["resets"]>["banked"]>[number],
): string {
  const clears = clearsLabel(reset.clears);
  return [
    clears ? `Clears ${clears}.` : "",
    reset.expiresAt ? `Expires ${reset.expiresAt.slice(0, 10)}.` : "",
    reset.remaining ? `${reset.remaining} left.` : "",
  ]
    .filter(Boolean)
    .join(" ");
}

/** What "Use reset" asks to confirm: the reset OMP offers and what it refills, when OMP says. */
export function resetConfirmBody(account: OmpAccount): string {
  const offered = account.resets?.offered;
  const undone = "A reset can't be undone.";
  if (!offered) {
    return `Spends one banked reset on ${account.label} to refill its limits now. ${undone}`;
  }
  const clears = clearsLabel(offered.clears);
  const covers = clears ? ` It clears: ${clears}.` : "";
  const expires = offered.expiresAt ? ` It expires ${offered.expiresAt.slice(0, 10)}.` : "";
  return `Spends the reset "${offered.title ?? offered.id}" on ${account.label} now.${covers}${expires} ${undone}`;
}

/** Providers that have at least one login, in OMP's provider order; a login's own id names an unlisted provider. */
export function accountGroups(view: OmpAccountsView): OmpAccountGroup[] {
  const known = new Map(view.providers.map((provider) => [provider.id, provider]));
  const ids = [...new Set(view.accounts.map((account) => account.provider))];
  const order = new Map(view.providers.map((provider, index) => [provider.id, index]));
  const sorted = ids.sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0));
  return sorted.map((id) => ({
    provider: known.get(id) ?? { id, name: id, authenticated: true },
    accounts: view.accounts.filter((account) => account.provider === id),
  }));
}

/** Signed-in providers first, because adding a second login to one is the common case. */
export function signInProviders(
  providers: readonly OmpAccountProvider[],
  query: string,
): OmpAccountProvider[] {
  const needle = query.trim().toLocaleLowerCase();
  const matching = providers.filter(
    (provider) =>
      needle === "" ||
      provider.name.toLocaleLowerCase().includes(needle) ||
      provider.id.includes(needle),
  );
  // Hermes, the mobile app's engine, has no Array.prototype.toSorted; `matching` is already a copy.
  return matching.sort(
    (a, b) => Number(b.authenticated) - Number(a.authenticated) || a.name.localeCompare(b.name),
  );
}

export function loginIsOpen(login: Pick<OmpLogin, "step">): boolean {
  return login.step === "starting" || login.step === "waiting" || login.step === "verifying";
}

/**
 * The login to cancel when the sign-in modal closes. A login that was just started may not be in
 * the polled view yet, so an unseen one still counts as open; only a login seen settled is left.
 */
export function loginIdToCancelOnClose(
  loginId: string | undefined,
  login: Pick<OmpLogin, "step"> | undefined,
): string | undefined {
  return loginId && (!login || loginIsOpen(login)) ? loginId : undefined;
}

/** Polls quickly while a sign-in is moving, otherwise slowly: the server already caches reads. */
export function accountsPollInterval(view: OmpAccountsView | undefined): number {
  return view?.logins.some(loginIsOpen) ? OPEN_LOGIN_POLL_MS : IDLE_POLL_MS;
}

export function usedPercent(usedFraction: number): number {
  return Math.min(100, Math.round(usedFraction * 100));
}

/** The value shown for a limit: its amount, else the percentage, else "Unknown" when none is known. */
export function usageValueLabel(usedFraction: number | null, amountLabel: string | null): string {
  if (amountLabel) return amountLabel;
  return usedFraction === null ? "Unknown" : `${usedPercent(usedFraction)}%`;
}

export function balanceLine(preview: OmpBalancePreview): string {
  const shares = preview.shares.map((share) => `${share.label} ${share.percent}%`);
  return `New agents on ${preview.model} go to ${shares.length > 0 ? shares.join(", ") : "no login"}`;
}

const CREDIT_FORMAT = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });

/** Worded as OMP words purchased credits. They are provider units, not dollars. */
export function creditsLabel(credits: NonNullable<OmpAccount["credits"]>): string {
  const { balance, state } = credits;
  let amount = "credit balance unknown";
  if (credits.unlimited) amount = "unlimited credits";
  else if (balance !== null && balance > 0 && balance < 0.01) amount = "<0.01 credits";
  else if (balance !== null && balance < 0 && balance > -0.01) amount = ">-0.01 credits";
  else if (balance !== null) amount = `${CREDIT_FORMAT.format(balance || 0)} credits`;
  else if (credits.hasCredits !== null) {
    amount = credits.hasCredits ? "credits available" : "no credits";
  }
  if (state === null) return amount;
  return `${amount}, ${state === "paying" ? "paying for requests" : state}`;
}

export function resetsLabel(resets: NonNullable<OmpAccount["resets"]>): string {
  const noun = resets.available === 1 ? "reset" : "resets";
  return `${resets.available} banked ${noun}`;
}
