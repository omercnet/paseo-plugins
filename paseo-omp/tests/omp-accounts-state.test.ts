import { describe, expect, test } from "vitest";
import {
  accountGroups,
  accountsPollInterval,
  balanceLine,
  bankedResetDetail,
  creditsLabel,
  loginIdToCancelOnClose,
  resetConfirmBody,
  signInProviders,
  usageValueLabel,
  usedPercent,
} from "../client/omp-accounts-state";
import type { OmpAccount, OmpAccountsView, OmpLogin } from "../shared/omp-accounts";

function account(provider: string, credentialId: number): OmpAccount {
  return {
    provider,
    credentialId,
    oauth: true,
    label: `${provider}-${credentialId}`,
    tags: [],
    limits: [],
    usageAt: null,
    usageIsRecorded: false,
    resets: null,
    steering: null,
  };
}

function view(overrides: Partial<OmpAccountsView> = {}): OmpAccountsView {
  return {
    installed: true,
    providers: [],
    accounts: [],
    logins: [],
    balance: [],
    settings: {},
    fetchedAt: 1,
    error: null,
    ...overrides,
  };
}

function login(step: OmpLogin["step"]): OmpLogin {
  return {
    id: step,
    provider: "anthropic",
    step,
    url: null,
    instructions: null,
    codePrompt: null,
    message: null,
  };
}

describe("account groups", () => {
  test("groups logins by provider in OMP's provider order and skips providers without a login", () => {
    const groups = accountGroups(
      view({
        providers: [
          { id: "openai-codex", name: "ChatGPT", authenticated: true },
          { id: "xai", name: "xAI", authenticated: false },
          { id: "anthropic", name: "Anthropic", authenticated: true },
        ],
        accounts: [account("anthropic", 3), account("openai-codex", 2), account("anthropic", 4)],
      }),
    );

    expect(
      groups.map((group) => [group.provider.id, group.accounts.map((a) => a.credentialId)]),
    ).toEqual([
      ["openai-codex", [2]],
      ["anthropic", [3, 4]],
    ]);
  });

  test("a login for a provider OMP no longer lists still shows, named by its id", () => {
    const groups = accountGroups(view({ accounts: [account("retired", 1)] }));

    expect(groups).toEqual([
      {
        provider: { id: "retired", name: "retired", authenticated: true },
        accounts: [account("retired", 1)],
      },
    ]);
  });
});

describe("sign-in provider picker", () => {
  const providers = [
    { id: "zai", name: "Z.ai", authenticated: false },
    { id: "openai-codex", name: "ChatGPT", authenticated: true },
    { id: "anthropic", name: "Anthropic", authenticated: true },
    { id: "xai", name: "xAI", authenticated: false },
  ];

  test("lists providers that already have a login first, then by name", () => {
    expect(signInProviders(providers, "").map((p) => p.id)).toEqual([
      "anthropic",
      "openai-codex",
      "xai",
      "zai",
    ]);
  });

  test("lists providers on mobile, where Hermes has no Array.prototype.toSorted", () => {
    const descriptor = Object.getOwnPropertyDescriptor(Array.prototype, "toSorted");
    Reflect.deleteProperty(Array.prototype, "toSorted");
    let ids: string[];
    try {
      ids = signInProviders(providers, "").map((p) => p.id);
    } finally {
      if (descriptor) Object.defineProperty(Array.prototype, "toSorted", descriptor);
    }
    expect(ids).toEqual(["anthropic", "openai-codex", "xai", "zai"]);
  });

  test("filters by name or id, ignoring case and surrounding space", () => {
    expect(signInProviders(providers, "  CHAT ").map((p) => p.id)).toEqual(["openai-codex"]);
    expect(signInProviders(providers, "zai").map((p) => p.id)).toEqual(["zai"]);
    expect(signInProviders(providers, "nothing")).toEqual([]);
  });
});

describe("polling", () => {
  test("polls quickly only while a sign-in is moving", () => {
    expect(accountsPollInterval(undefined)).toBe(30_000);
    expect(
      accountsPollInterval(view({ logins: [login("done"), login("failed"), login("canceled")] })),
    ).toBe(30_000);
    for (const step of ["starting", "waiting", "verifying"] as const) {
      expect(accountsPollInterval(view({ logins: [login(step)] }))).toBe(1_000);
    }
  });
});

describe("closing the sign-in modal", () => {
  test("cancels a started login the poll has not reported yet", () => {
    expect(loginIdToCancelOnClose("L", undefined)).toBe("L");
  });

  test("cancels an open login and leaves a settled one alone", () => {
    expect(loginIdToCancelOnClose("L", { step: "waiting" })).toBe("L");
    for (const step of ["done", "failed", "canceled"] as const) {
      expect(loginIdToCancelOnClose("L", { step })).toBeUndefined();
    }
  });

  test("cancels nothing before a login has started", () => {
    expect(loginIdToCancelOnClose(undefined, undefined)).toBeUndefined();
  });
});

describe("use reset confirmation", () => {
  const resets = { available: 2, usableNow: true, blockedReason: null, soonestExpiry: null };
  const confirm = (offered?: NonNullable<OmpAccount["resets"]>["offered"]) =>
    resetConfirmBody({ ...account("anthropic", 3), label: "me", resets: { ...resets, offered } });

  test("names the offered reset, what it clears and when it expires", () => {
    const body = confirm({
      id: "g1",
      title: "Fable limit reset",
      clears: ["anthropic:7d:fable", "anthropic:reset:new"],
      expiresAt: "2099-01-02T03:00:00Z",
    });
    expect(body).toBe(
      `Spends the reset "Fable limit reset" on me now. It clears: Claude Fable weekly, anthropic:reset:new. It expires 2099-01-02. A reset can't be undone.`,
    );
  });

  test("falls back to the id, and to the unnamed wording when OMP offers no detail", () => {
    expect(confirm({ id: "g1", title: null, clears: [], expiresAt: null })).toBe(
      `Spends the reset "g1" on me now. A reset can't be undone.`,
    );
    expect(confirm()).toBe(
      "Spends one banked reset on me to refill its limits now. A reset can't be undone.",
    );
  });
});

describe("listed reset line", () => {
  const reset = { title: "t", clears: [], expiresAt: null, next: false };

  test("words the limits, expiry day and uses left, and leaves out what OMP does not say", () => {
    expect(
      bankedResetDetail({
        ...reset,
        clears: ["anthropic:5h", "anthropic:7d", "anthropic:reset:new"],
        expiresAt: "2099-01-02T03:00:00Z",
        remaining: 2,
      }),
    ).toBe("Clears Claude 5h, Claude weekly, anthropic:reset:new. Expires 2099-01-02. 2 left.");
    expect(bankedResetDetail(reset)).toBe("");
  });
});

describe("labels", () => {
  test("a limit past its cap still draws as a full bar", () => {
    expect(usedPercent(0.256)).toBe(26);
    expect(usedPercent(1.4)).toBe(100);
    expect(usageValueLabel(null, null)).toBe("Unknown");
    expect(usageValueLabel(null, "$2.00 debt")).toBe("$2.00 debt");
    expect(usageValueLabel(0.256, null)).toBe("26%");
  });

  test("the balance line names every login that gets agents, or says none does", () => {
    const shares = [
      { label: "a", percent: 70 },
      { label: "b", percent: 30 },
    ];
    expect(balanceLine({ provider: "anthropic", model: "anthropic/m", shares })).toBe(
      "New agents on anthropic/m go to a 70%, b 30%",
    );
    expect(balanceLine({ provider: "anthropic", model: "anthropic/m", shares: [] })).toBe(
      "New agents on anthropic/m go to no login",
    );
  });
});

describe("purchased credits line", () => {
  const base = { balance: 1234.5, unlimited: false, hasCredits: true, state: null, blocked: false };
  test.each([
    [{}, "1,234.5 credits"],
    [{ state: "paying" as const }, "1,234.5 credits, paying for requests"],
    [{ state: "spend cap reached" as const }, "1,234.5 credits, spend cap reached"],
    [{ state: "overage cap reached" as const }, "1,234.5 credits, overage cap reached"],
    [{ unlimited: true, balance: null }, "unlimited credits"],
    [{ balance: 0.001 }, "<0.01 credits"],
    [{ balance: -0.001 }, ">-0.01 credits"],
    [{ balance: null }, "credits available"],
    [{ balance: null, hasCredits: false }, "no credits"],
    [{ balance: null, hasCredits: null }, "credit balance unknown"],
  ])("%o reads %s", (change, text) => {
    expect(creditsLabel({ ...base, ...change })).toBe(text);
  });
});
