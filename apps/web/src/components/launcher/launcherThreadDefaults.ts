import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { DEFAULT_MODEL, defaultInstanceIdForDriver, ProviderDriverKind } from "@t3tools/contracts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { resolveProjectDefaultProviderModelSelection } from "~/providerInstances";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { primaryServerProvidersAtom, primaryServerSettingsAtom } from "~/state/server";

export function launcherThreadDefaults(project: EnvironmentProject) {
  const settings = appAtomRegistry.get(primaryServerSettingsAtom);
  const defaults = resolveProjectSettings(settings, project.id, project).settings;
  // thread.create requires a selection even in Explore without AI. It allocates
  // only a shell. Provider setup and turn.start stay on the normal send path.
  const modelSelection = defaults.defaultModelSelection ??
    settings.defaultModelSelection ??
    resolveProjectDefaultProviderModelSelection(
      appAtomRegistry.get(primaryServerProvidersAtom),
      settings,
      project.id,
    ) ?? {
      instanceId: defaultInstanceIdForDriver(ProviderDriverKind.make("codex")),
      model: DEFAULT_MODEL,
    };
  return { modelSelection, runtimeMode: defaults.defaultRuntimeMode };
}
