/** Failures that surface in the support report instead of as errors. Only Hub cleanup reports them. */
export const OMP_OPERATIONAL_FAILURES = [
  { category: "session-close", stage: "hub-cleanup" },
  // A closed OMP agent named no OMP session, so its Hub services could not be looked up.
  { category: "session-close", stage: "hub-cleanup-no-session" },
] as const;

export type OmpOperationalFailure = (typeof OMP_OPERATIONAL_FAILURES)[number];
export type OmpOperationalFailureReporter = (failure: OmpOperationalFailure) => void;

export type OmpOperationalFailureSummary = OmpOperationalFailure & {
  occurrenceCount: number;
  firstAt: string | null;
  lastAt: string | null;
};

const FAILURE_KEYS: Readonly<Record<string, true>> = Object.fromEntries(
  OMP_OPERATIONAL_FAILURES.map(({ category, stage }) => [`${category}:${stage}`, true]),
);

function timestamp(now: () => Date): string | null {
  try {
    const value = now();
    return Number.isFinite(value.getTime()) ? value.toISOString() : null;
  } catch {
    return null;
  }
}

/** Fixed category/stage cells make aggregation constant-space for one plugin subprocess lifetime. */
export class OmpOperationalFailureCollector {
  private readonly summaries = Object.fromEntries(
    OMP_OPERATIONAL_FAILURES.map(({ category, stage }) => [
      `${category}:${stage}`,
      { category, stage, occurrenceCount: 0, firstAt: null, lastAt: null },
    ]),
  ) as Record<string, OmpOperationalFailureSummary>;

  constructor(private readonly now: () => Date = () => new Date()) {}

  report: OmpOperationalFailureReporter = (failure) => {
    try {
      const key = `${failure.category}:${failure.stage}`;
      if (!FAILURE_KEYS[key]) return;
      const summary = this.summaries[key];
      if (!summary) return;
      summary.occurrenceCount = Math.min(Number.MAX_SAFE_INTEGER, summary.occurrenceCount + 1);
      const recordedAt = timestamp(this.now);
      if (recordedAt) {
        summary.firstAt ??= recordedAt;
        summary.lastAt = recordedAt;
      }
    } catch {
      // Diagnostics must never affect provider or session flow.
    }
  };

  snapshot(): OmpOperationalFailureSummary[] {
    return OMP_OPERATIONAL_FAILURES.map(({ category, stage }) => ({
      ...this.summaries[`${category}:${stage}`],
    }));
  }
}
