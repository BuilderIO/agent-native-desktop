/**
 * Which company made a model, for the mark shown beside its name in the composer's model picker (Steve 11/5: "use the
 * actual model creator's logo next to model names" instead of one reseller's logo in front of every row).
 *
 * Resolved from the model's own slug/name, never from the provider: an aggregator sells several creators' models, so the
 * provider's mark is the wrong mark for a row. Unknown families return null and the row keeps its provider mark.
 */

export type ModelCreatorFamily = "anthropic" | "openai" | "google";

const FAMILY_PATTERNS: ReadonlyArray<{ family: ModelCreatorFamily; pattern: RegExp }> = [
  // Anthropic: claude-opus-5-5, claude-haiku-4-5, "Claude Sonnet 5.5"
  { family: "anthropic", pattern: /(^|[\s/_-])claude([\s/_-]|$)/i },
  // OpenAI: gpt-6.1-sol, gpt-5.4-mini, codex-*, o3/o4 reasoning slugs, "GPT-5.5"
  { family: "openai", pattern: /(^|[\s/_-])(gpt|codex|o[1-9])([\s./_-]|$)/i },
  // Google: gemini-3.8-flash-high, gemini-pro-agent, "Gemini 3.8 Flash"
  { family: "google", pattern: /(^|[\s/_-])gemini([\s/_-]|$)/i },
];

export const resolveModelCreatorFamily = (model: {
  readonly slug?: string | undefined;
  readonly name?: string | undefined;
}): ModelCreatorFamily | null => {
  const candidates = [model.slug, model.name].filter(
    (value): value is string => typeof value === "string" && value.trim().length > 0,
  );
  for (const candidate of candidates) {
    for (const { family, pattern } of FAMILY_PATTERNS) {
      if (pattern.test(candidate)) return family;
    }
  }
  return null;
};

/** Rows that are not one creator's model: an aggregator's default route, or the picker's own auto route. */
export const isCreatorlessModel = (model: {
  readonly slug?: string | undefined;
  readonly name?: string | undefined;
}): boolean => {
  const text = [model.slug, model.name].filter(Boolean).join(" ");
  return /(^|[\s/_-])(auto|default)([\s/_-]|$)/i.test(text);
};
