import {
  DEFAULT_MODEL_BY_PROVIDER,
  type ModelSelection,
  ProviderInstanceId,
  type ServerProviderModel,
} from "@t3tools/contracts";
import { useComposerDraftStore } from "./composerDraftStore";
import { availableModelSelection } from "./lib/chatThreadActions";
import { isProviderInstanceHealthy, type ProviderInstanceEntry } from "./providerInstances";

export type ModelPreferences = {
  /** Explicit per-project override. Beats everything except a pinned account. */
  projectOverride?: ModelSelection | null | undefined;
  /** The user's last explicit pick. Persisted by the composer draft store. */
  stickyActive?: ProviderInstanceId | null | undefined;
  stickyByInstance?: Partial<Record<ProviderInstanceId, ModelSelection>> | undefined;
  /** Environment default written by onboarding. A fallback, never above a later pick. */
  environmentDefault?: ModelSelection | null | undefined;
};

export function readStickyPreferences(): Pick<
  ModelPreferences,
  "stickyActive" | "stickyByInstance"
> {
  const { stickyActiveProvider, stickyModelSelectionByProvider } = useComposerDraftStore.getState();
  return { stickyActive: stickyActiveProvider, stickyByInstance: stickyModelSelectionByProvider };
}

const offers = (entry: ProviderInstanceEntry, model: string) =>
  entry.models.some((candidate) => candidate.slug === model && !candidate.isLegacy);

// Claude and Codex catalogs often list or flag the premium tier first. Never upgrade to it implicitly.
const PREMIUM_MODEL = /opus|astra/i;

/** The cost-efficient default: Sonnet 5.5 or Sol, else a non-premium listed model. An account with only premium models keeps them. */
function catalogDefaultModel(entry: ProviderInstanceEntry, strict = false): string | undefined {
  const usable = entry.models.filter((model) => !model.isLegacy && !model.isCustom);
  const guarded = entry.driverKind === "claudeAgent" || entry.driverKind === "codex";
  const allowed = guarded ? usable.filter((model) => !PREMIUM_MODEL.test(model.slug)) : usable;
  const preferred = DEFAULT_MODEL_BY_PROVIDER[entry.driverKind];
  // Strict: the user chose a cost-efficient model that is missing right now. Never substitute premium.
  const pool = allowed.length || strict ? allowed : usable;
  return (
    usable.find((model) => model.slug === preferred)?.slug ??
    pool.find((model) => model.isDefault)?.slug ??
    pool[0]?.slug
  );
}

/** Whether Desktop chose this model by itself, rather than the person. */
export const isAutomaticModel = (entry: ProviderInstanceEntry, model: string) =>
  catalogDefaultModel(entry) === model;

/**
 * Another model that can take over from one the provider refused: the same service (the part of
 * the slug before the slash) of the same account, and never a dearer one. A model without a known
 * price has no stand-in.
 */
export function standInModel(
  entry: ProviderInstanceEntry,
  refused: ServerProviderModel,
  tried: ReadonlyArray<string>,
): ServerProviderModel | undefined {
  const { cost } = refused;
  if (!cost) return undefined;
  const service = (slug: string) => slug.slice(0, slug.indexOf("/") + 1);
  const pool = entry.models.filter(
    (model) =>
      !model.isLegacy &&
      !model.isCustom &&
      !tried.includes(model.slug) &&
      service(model.slug) === service(refused.slug) &&
      model.cost !== undefined &&
      model.cost.input <= cost.input &&
      model.cost.output <= cost.output,
  );
  const preferred = DEFAULT_MODEL_BY_PROVIDER[entry.driverKind];
  return (
    pool.find((model) => model.slug === preferred) ??
    pool.find((model) => model.isDefault) ??
    pool[0]
  );
}

/** Model for one account: override, last pick, environment default, then catalog default. */
export function preferredModelForEntry(
  entry: ProviderInstanceEntry,
  prefs: ModelPreferences,
): ModelSelection | null {
  const candidates = [
    prefs.projectOverride,
    prefs.stickyByInstance?.[entry.instanceId],
    prefs.environmentDefault,
  ];
  let savedCostEfficient = false;
  for (const candidate of candidates) {
    if (candidate?.instanceId !== entry.instanceId) continue;
    if (offers(entry, candidate.model)) return candidate;
    savedCostEfficient ||= !PREMIUM_MODEL.test(candidate.model);
  }
  const model = catalogDefaultModel(
    entry,
    savedCostEfficient && (entry.driverKind === "claudeAgent" || entry.driverKind === "codex"),
  );
  return model ? { instanceId: entry.instanceId, model } : null;
}

/** Account order: override, last pick, environment default. Never guesses between other accounts. */
export function preferredInstanceId(prefs: ModelPreferences): ProviderInstanceId[] {
  return [
    prefs.projectOverride?.instanceId,
    prefs.stickyActive ?? undefined,
    prefs.environmentDefault?.instanceId,
  ].filter((id): id is ProviderInstanceId => id !== undefined);
}

/** One place to remember an explicit choice so it survives restart and applies everywhere. */
export function rememberModelChoice(selection: ModelSelection | null | undefined) {
  if (selection) useComposerDraftStore.getState().setStickyModelSelection(selection);
}

/** The user's last explicit pick, if its account is healthy and still offers that model. */
export function availableStickySelection(
  entries: ReadonlyArray<ProviderInstanceEntry>,
  prefs: Pick<ModelPreferences, "stickyActive" | "stickyByInstance">,
): ModelSelection | null {
  const picked = prefs.stickyActive ? (prefs.stickyByInstance?.[prefs.stickyActive] ?? null) : null;
  const entry = entries.find((candidate) => candidate.instanceId === picked?.instanceId);
  return entry && isProviderInstanceHealthy(entry) ? availableModelSelection(picked, entry) : null;
}
