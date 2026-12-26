import {
  BUILDER_PROVIDER_DISPLAY_NAME,
  BUILDER_PROVIDER_INSTANCE_ID,
  ProviderDriverKind,
  ProviderInstanceId,
} from "@t3tools/contracts/providerInstance";
import {
  type ProviderAuthState,
  type ProviderInstallState,
} from "@t3tools/contracts/providerSetup";
import { type ServerProvider } from "@t3tools/contracts/server";
import { describe, expect, it } from "vite-plus/test";

import {
  claudeUpdateCanRunModel,
  currentOnboardingAuth,
  deriveOnboardingPlanSummary,
  formatInstallProgressPercent,
  resolvePreferredModelSelectionForPlan,
} from "./simpleOnboarding.logic";

function makeProvider(
  overrides: Partial<ServerProvider> & Pick<ServerProvider, "instanceId" | "driver">,
): ServerProvider {
  return {
    displayName: overrides.driver,
    enabled: true,
    installed: false,
    version: null,
    status: "error",
    auth: { status: "unauthenticated" },
    checkedAt: "2026-11-25T00:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
    ...overrides,
  };
}

describe("deriveOnboardingPlanSummary", () => {
  it("reports connected when ChatGPT, Claude, or Builder is ready", () => {
    const providers = [
      makeProvider({
        instanceId: ProviderInstanceId.make("codex"),
        driver: ProviderDriverKind.make("codex"),
        installed: true,
        status: "ready",
        auth: { status: "authenticated", email: "alex@example.com" },
      }),
      makeProvider({
        instanceId: ProviderInstanceId.make("claudeAgent"),
        driver: ProviderDriverKind.make("claudeAgent"),
        installed: true,
        status: "ready",
        auth: { status: "authenticated", email: "claude@example.com" },
      }),
      makeProvider({
        instanceId: BUILDER_PROVIDER_INSTANCE_ID,
        driver: ProviderDriverKind.make("pi"),
        displayName: BUILDER_PROVIDER_DISPLAY_NAME,
        installed: true,
        status: "ready",
        auth: { status: "authenticated" },
      }),
    ];

    expect(deriveOnboardingPlanSummary("chatgpt", providers, {})).toMatchObject({
      status: "connected",
      email: "alex@example.com",
    });
    expect(deriveOnboardingPlanSummary("claude", providers, {})).toMatchObject({
      status: "connected",
      email: "claude@example.com",
    });
    expect(deriveOnboardingPlanSummary("builder", providers, {})).toMatchObject({
      status: "connected",
    });
  });

  it("distinguishes not-installed from needs-sign-in for Claude and ChatGPT", () => {
    const providers = [
      makeProvider({
        instanceId: ProviderInstanceId.make("codex"),
        driver: ProviderDriverKind.make("codex"),
        installed: false,
        status: "error",
        auth: { status: "unauthenticated" },
      }),
      makeProvider({
        instanceId: ProviderInstanceId.make("claudeAgent"),
        driver: ProviderDriverKind.make("claudeAgent"),
        installed: true,
        status: "error",
        auth: { status: "unauthenticated" },
      }),
    ];

    expect(deriveOnboardingPlanSummary("chatgpt", providers, {}).status).toBe("not-installed");
    expect(deriveOnboardingPlanSummary("claude", providers, {}).status).toBe("needs-sign-in");
    expect(deriveOnboardingPlanSummary("builder", providers, {}).status).toBe("not-installed");
  });
});

it("keeps a saved Claude Code 2.1.18x account until its channel can run a current model", () => {
  const old = makeProvider({
    instanceId: ProviderInstanceId.make("work"),
    driver: ProviderDriverKind.make("claudeAgent"),
    installed: true,
    version: "2.1.185",
    auth: { status: "authenticated" },
    status: "ready",
    compatibilityAdvisory: {
      status: "graceful",
      recommendedVersion: null,
      recommendedRange: null,
      message: null,
    },
    models: [
      {
        slug: "claude-fable-5",
        name: "Claude Fable 5",
        isLegacy: true,
        isCustom: false,
        capabilities: null,
      },
    ],
    updateRequiredModels: [
      { slug: "claude-opus-5-5", name: "Claude Opus 5.5", minVersion: "2.1.280" },
      { slug: "claude-sonnet-5-5", name: "Claude Sonnet 5.5", minVersion: "2.1.284" },
      { slug: "claude-fable-5-2", name: "Claude Fable 5.2", minVersion: "2.1.321" },
      { slug: "claude-haiku-5-5", name: "Claude Haiku 5.5", minVersion: "2.1.293" },
    ],
  });
  const usable = {
    ...old,
    version: "2.1.280",
    models: [
      { slug: "claude-opus-5-5", name: "Claude Opus 5.5", isCustom: false, capabilities: null },
    ],
    updateRequiredModels: old.updateRequiredModels?.slice(1) ?? [],
  };
  const other = { ...usable, instanceId: ProviderInstanceId.make("personal") };
  for (const provider of [
    old,
    { ...old, status: "warning", auth: { status: "unknown" } },
  ] as const) {
    const summary = deriveOnboardingPlanSummary("claude", [other, provider], {}, old.instanceId);
    expect(summary).toMatchObject({ status: "update", instanceId: old.instanceId });
    expect(resolvePreferredModelSelectionForPlan(summary, null)).toBeNull();
  }
  expect(deriveOnboardingPlanSummary("claude", [usable], {}).status).toBe("connected");
  expect(
    deriveOnboardingPlanSummary("claude", [{ ...usable, status: "warning" }], {}).status,
  ).not.toBe("update");
  for (const latestVersion of [null, "2.1.279", "2.1.280"]) {
    expect(
      claudeUpdateCanRunModel({
        ...old,
        versionAdvisory: {
          status: "behind_latest",
          latestVersion,
          currentVersion: old.version,
          checkedAt: null,
          canUpdate: true,
          updateCommand: "claude update",
          message: null,
        },
      }),
    ).toBe(latestVersion === "2.1.280");
  }
});

describe("currentOnboardingAuth", () => {
  const started: ProviderAuthState = {
    instanceId: ProviderInstanceId.make("claudeAgent"),
    phase: "starting",
    flowId: "new-attempt",
    authorizationUrl: null,
    expiresAt: null,
    message: null,
    interaction: null,
    credentialOwner: "provider",
  };

  it("ignores the last sign-in attempt while the current attempt starts", () => {
    const stale = { ...started, phase: "failed", flowId: "last-attempt" } as const;
    expect(currentOnboardingAuth(null, stale)).toBeNull();
    expect(currentOnboardingAuth(started, stale)).toBe(started);
    const current = { ...started, phase: "succeeded" } as const;
    expect(currentOnboardingAuth(started, current)).toBe(current);
  });

  const idle = { ...started, phase: "idle", flowId: null } as const;
  const waiting = {
    ...started,
    phase: "waiting",
    authorizationUrl: "https://example.com/authorize",
  } as const;

  it("fails an attempt that a restarted server no longer knows", () => {
    for (const phase of ["waiting", "verifying"] as const) {
      const lost = currentOnboardingAuth(started, idle, { ...waiting, phase });
      expect(lost).toMatchObject({ phase: "failed", flowId: "new-attempt" });
      expect(lost?.authorizationUrl).toBeNull();
      // Stays lost when another client then starts its own attempt.
      const other = { ...waiting, flowId: "other-attempt" };
      expect(currentOnboardingAuth(started, other, lost)).toBe(lost);
    }
  });

  it("keeps waiting through an idle or another attempt that is not a restart", () => {
    expect(currentOnboardingAuth(started, idle)).toBe(started);
    expect(currentOnboardingAuth(started, idle, { ...waiting, flowId: "last-attempt" })).toBe(
      started,
    );
    const other = { ...waiting, flowId: "other-attempt" };
    expect(currentOnboardingAuth(started, other, waiting)).toBe(started);
  });

  it("keeps a finished result and ignores a late state from a lost attempt", () => {
    const succeeded = { ...started, phase: "succeeded" } as const;
    expect(currentOnboardingAuth(started, idle, succeeded)).toBe(succeeded);
    const retried = { ...started, flowId: "retried-attempt" };
    expect(currentOnboardingAuth(retried, waiting, waiting)).toBe(retried);
  });
});

describe("formatInstallProgressPercent", () => {
  it("clamps downloading progress and reports 98% while verifying", () => {
    const base: ProviderInstallState = {
      driver: ProviderDriverKind.make("claudeAgent"),
      operationId: "op-1",
      phase: "downloading",
      downloadedBytes: 50,
      totalBytes: 100,
      version: "2.1.332",
      installedVersion: null,
      canRemove: false,
      message: null,
    };

    expect(formatInstallProgressPercent(base)).toBe(50);
    expect(formatInstallProgressPercent({ ...base, downloadedBytes: 100 })).toBe(99);
    expect(formatInstallProgressPercent({ ...base, phase: "verifying" })).toBe(98);
    expect(formatInstallProgressPercent({ ...base, phase: "succeeded" })).toBe(100);
    expect(formatInstallProgressPercent({ ...base, totalBytes: null })).toBeNull();
  });
});

describe("resolvePreferredModelSelectionForPlan", () => {
  it("selects the first built-in model of the connected plan", () => {
    const providers = [
      makeProvider({
        instanceId: ProviderInstanceId.make("claudeAgent"),
        driver: ProviderDriverKind.make("claudeAgent"),
        installed: true,
        status: "ready",
        auth: { status: "authenticated" },
        models: [
          {
            slug: "claude-sonnet-4-6",
            name: "Claude Sonnet 4.6",
            isCustom: false,
            capabilities: null,
          },
        ],
      }),
    ];

    expect(
      resolvePreferredModelSelectionForPlan(
        deriveOnboardingPlanSummary("claude", providers, {}),
        null,
      ),
    ).toEqual({
      instanceId: ProviderInstanceId.make("claudeAgent"),
      model: "claude-sonnet-4-6",
    });
  });
});

it.each([
  ["chatgpt", "codex"],
  ["claude", "claudeAgent"],
] as const)(
  "continues on the eligible %s account with its saved model and options",
  (plan, driver) => {
    const model = (slug: string) => ({ slug, name: slug, isCustom: false, capabilities: null });
    const first = makeProvider({
      instanceId: ProviderInstanceId.make(driver),
      driver: ProviderDriverKind.make(driver),
      installed: true,
      status: "ready",
      auth: { status: "authenticated" },
      models: [model("first")],
    });
    const other = {
      ...first,
      instanceId: ProviderInstanceId.make("work"),
      models: [model("base"), model("picked")],
    };
    const saved = {
      instanceId: other.instanceId,
      model: "picked",
      options: [{ id: "effort", value: "medium" }],
    };
    const summary = deriveOnboardingPlanSummary(plan, [first, other], {}, saved.instanceId);
    expect(summary.instanceId).toBe(other.instanceId);
    expect(resolvePreferredModelSelectionForPlan(summary, saved)).toEqual(saved);
    expect(resolvePreferredModelSelectionForPlan(summary, { ...saved, model: "removed" })).toEqual({
      instanceId: other.instanceId,
      model: "base",
    });
    for (const stale of [
      { ...other, enabled: false },
      { ...other, availability: "unavailable" as const },
      { ...other, installed: false },
      { ...other, auth: { status: "unauthenticated" as const } },
    ]) {
      const fallback = deriveOnboardingPlanSummary(plan, [stale, first], {}, saved.instanceId);
      expect(resolvePreferredModelSelectionForPlan(fallback, saved)).toEqual({
        instanceId: first.instanceId,
        model: "first",
      });
    }
  },
);
