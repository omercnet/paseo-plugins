import type { OmpUsageAmount } from "../shared/usage-details";

function trim(value: number): string {
  return String(Number(value.toFixed(4)));
}

function dollars(value: number): string {
  return `${value < 0 ? "-" : ""}$${Math.abs(value).toFixed(2)}`;
}

/** kWh and dollar balances; other units keep the percentage display they have today. */
export function usageAmountLabel(amount: OmpUsageAmount | undefined): string | null {
  if (!amount) return null;
  if (amount.unit === "kwh") {
    if (amount.remaining !== undefined) return `${trim(amount.remaining)} kWh left`;
    return amount.used === undefined ? null : `${trim(amount.used)} kWh used`;
  }
  if (amount.unit !== "usd") return null;
  if (amount.remaining !== undefined) {
    return amount.remaining < 0
      ? `${dollars(-amount.remaining)} debt`
      : `${dollars(amount.remaining)} credit`;
  }
  return amount.used === undefined ? null : `${dollars(amount.used)} used`;
}
