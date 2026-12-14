export type ModAdaptationModelResolution =
  | {
      readonly ok: true;
      readonly driverKind: "codex" | "claudeAgent";
      readonly model: string;
      readonly scope: "mod-apply-only";
    }
  | {
      readonly ok: false;
      readonly driverKind: string;
      readonly reason:
        | "no-supported-sol-model"
        | "no-supported-sonnet-model"
        | "unsupported-provider";
      readonly message: string;
    };

/**
 * Resolve mod-apply model on the connected provider: GPT Sol on ChatGPT (`codex`),
 * Claude Sonnet on Claude (`claudeAgent`). Scoped to mod apply; never substitutes.
 */
export function resolveModAdaptationModel(input: {
  readonly driverKind: string;
  readonly availableModels: readonly string[];
}): ModAdaptationModelResolution {
  const unique = [...new Set(input.availableModels.map((m) => m.trim()).filter(Boolean))];
  if (input.driverKind === "codex") {
    const preferred = ["gpt-6.2-sol", "gpt-6.1-sol"];
    for (const candidate of preferred) {
      if (unique.includes(candidate)) {
        return { ok: true, driverKind: "codex", model: candidate, scope: "mod-apply-only" };
      }
    }
    const matchingSol = unique
      .filter((model) => /^gpt-\d+(?:\.\d+)*-sol$/.test(model))
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
    if (matchingSol[0]) {
      return { ok: true, driverKind: "codex", model: matchingSol[0], scope: "mod-apply-only" };
    }
    return {
      ok: false,
      driverKind: input.driverKind,
      reason: "no-supported-sol-model",
      message:
        "No supported GPT Sol model (e.g. gpt-6.2-sol or gpt-6.1-sol) is available on the connected ChatGPT provider. Refusing silent model or provider substitution.",
    };
  }
  if (input.driverKind === "claudeAgent") {
    const preferred = ["claude-sonnet-5-5", "claude-sonnet-4-6", "claude-sonnet-4-5"];
    for (const candidate of preferred) {
      if (unique.includes(candidate)) {
        return { ok: true, driverKind: "claudeAgent", model: candidate, scope: "mod-apply-only" };
      }
    }
    const matchingSonnet = unique
      .filter((model) => /^claude-sonnet-[\d.-]+$/.test(model))
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
    if (matchingSonnet[0]) {
      return {
        ok: true,
        driverKind: "claudeAgent",
        model: matchingSonnet[0],
        scope: "mod-apply-only",
      };
    }
    return {
      ok: false,
      driverKind: input.driverKind,
      reason: "no-supported-sonnet-model",
      message:
        "No supported Claude Sonnet model (e.g. claude-sonnet-5-5) is available on the connected Claude provider. Refusing silent model or provider substitution.",
    };
  }
  return {
    ok: false,
    driverKind: input.driverKind,
    reason: "unsupported-provider",
    message: `Provider "${input.driverKind}" has no default mod-adaptation mapping. Refusing silent cross-provider substitution.`,
  };
}
