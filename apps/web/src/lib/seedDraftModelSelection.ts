import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { resolveNewThreadModelSelection } from "@t3tools/shared/usageLimits";

import { type DraftId, useComposerDraftStore } from "../composerDraftStore";
import { resolveProjectDefaultProviderModelSelection } from "../providerInstances";
import { readProject } from "../state/entities";
import { readEnvironment, readEnvironmentProviders } from "../state/environments";
import {
  hasExplicitComposerModelSelection,
  resolveConfiguredDefaultModelSelection,
} from "./chatThreadActions";

/** Gives a draft that moved project or machine the model a new thread there would start with. */
export function seedDraftModelSelection(draftId: DraftId, projectRef: ScopedProjectRef): void {
  const store = useComposerDraftStore.getState();
  if (hasExplicitComposerModelSelection(store.getComposerDraft(draftId))) return;
  store.applyStickyState(draftId);
  const project = readProject(projectRef);
  const settings = readEnvironment(projectRef.environmentId)?.serverConfig?.settings;
  const providers = readEnvironmentProviders(projectRef.environmentId) ?? [];
  const defaultSelection = settings
    ? resolveConfiguredDefaultModelSelection(
        resolveProjectSettings(settings, projectRef.projectId, project ?? undefined).settings
          .defaultModelSelection ?? null,
        settings.defaultModelSelection ?? null,
      )
    : (project?.defaultModelSelection ?? null);
  const projectOverride = settings
    ? (resolveProjectSettings(settings, projectRef.projectId, project ?? undefined).overrides
        .defaultModelSelection ?? project?.defaultModelSelection)
    : project?.defaultModelSelection;
  // The last explicit pick (applied above) outranks the environment default, not a project override.
  const stickyHeld =
    !projectOverride && useComposerDraftStore.getState().stickyActiveProvider !== null;
  const resolution = resolveNewThreadModelSelection({
    defaultSelection:
      defaultSelection ??
      (useComposerDraftStore.getState().stickyActiveProvider !== null || !settings
        ? null
        : resolveProjectDefaultProviderModelSelection(providers, settings, projectRef.projectId)),
    fallbackSelection: settings?.fallbackModelSelection ?? null,
    providers,
    ...(settings ? { settings } : {}),
    projectId: projectRef.projectId,
    now: Date.now(),
  });
  const selection = resolution.fallback
    ? resolution.selection
    : stickyHeld
      ? null
      : defaultSelection;
  if (selection) store.setModelSelection(draftId, selection, { replaceOptions: true });
}
