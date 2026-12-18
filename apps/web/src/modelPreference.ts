import type { ModelSelection, ProviderInstanceId } from "@t3tools/contracts";
import { DEFAULT_MODEL_BY_PROVIDER } from "@t3tools/contracts";
import { useComposerDraftStore } from "./composerDraftStore";
import type { ProviderInstanceEntry } from "./providerInstances";

export type ModelPreferences = {
  /** Explicit per-project override. Beats everything except a pinned account. */
  projectOverride?: ModelSelection | null | undefined;
  /** The user's last explicit pick. Persisted by the composer draft store. */
  stickyActive?: ProviderInstanceId | null | undefined;
  stickyByInstance?: Partial<Record<ProviderInstanceId, ModelSelection>> | undefined;
  /** Environment default written by onboarding. A fallback, never above a later pick. */
  environmentDefault?: ModelSelection | null | undefined;
};

export function readStickyPreferences(): Pick<ModelPreferences, "stickyActive" | "stickyByInstance"> {
  const { stickyActiveProvider, stickyModelSelectionByProvider } = useComposerDraftStore.getState();
  return { stickyActive: stickyActiveProvider, stickyByInstance: stickyModelSelectionByProvider };
}

const offers = (entry: ProviderInstanceEntry, model: string) =>
  entry.models.some((candidate) => candidate.slug === model && !candidate.isLegacy);

/** The cost-efficient default (Sonnet, Sol). Catalog order and isDefault may list premium first. */
export function catalogDefaultModel(entry: ProviderInstanceEntry): string | undefined {
  const usable = entry.models.filter((model) => !model.isLegacy && !model.isCustom);
  const preferred = DEFAULT_MODEL_BY_PROVIDER[entry.driverKind];
  return (
    usable.find((model) => model.slug === preferred)?.slug ??
    usable.find((model) => model.isDefault)?.slug ??
    usable[0]?.slug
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
  for (const candidate of candidates) {
    if (candidate?.instanceId === entry.instanceId && offers(entry, candidate.model))
      return candidate;
  }
  const model = catalogDefaultModel(entry);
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

/**
 * Picks the selection a new chat, install or background update should send.
 * `pinned` forces one account. Without it, only the preference order is used, plus the
 * single ready account when exactly one exists.
 */
export function resolvePreferredSelection(
  entries: ReadonlyArray<ProviderInstanceEntry>,
  prefs: ModelPreferences,
  pinned?: ProviderInstanceId | null,
): ModelSelection | null {
  const find = (id: ProviderInstanceId) => entries.find((entry) => entry.instanceId === id);
  const order = pinned ? [pinned] : preferredInstanceId(prefs);
  for (const id of order) {
    const entry = find(id);
    const selection = entry && preferredModelForEntry(entry, prefs);
    if (selection) return selection;
  }
  if (!pinned && entries.length === 1 && entries[0]) return preferredModelForEntry(entries[0], prefs);
  return null;
}

/** One place to remember an explicit choice so it survives restart and applies everywhere. */
export function rememberModelChoice(selection: ModelSelection | null | undefined) {
  if (selection) useComposerDraftStore.getState().setStickyModelSelection(selection);
}
