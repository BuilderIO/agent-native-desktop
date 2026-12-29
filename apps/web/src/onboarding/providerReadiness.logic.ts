import type { ServerProvider } from "@t3tools/contracts/server";
import { isProviderCheckPending } from "@t3tools/client-runtime/state/provider-instance-display";

export function getOnboardingProviderState(provider: ServerProvider | undefined) {
  if (provider === undefined) return "checking";
  if (!provider.enabled || provider.status === "disabled") return "disabled";
  if (isProviderCheckPending(provider)) return "checking";
  if (!provider.installed) return "install";
  if (provider.driver === "claudeAgent") {
    const compatibility = provider.compatibilityAdvisory?.status;
    // Older Claude Code can authenticate and expose only legacy models. A newer
    // optional model alone doesn't invalidate an otherwise usable installation.
    if (
      compatibility === "broken" ||
      compatibility === "unsupported" ||
      (provider.updateRequiredModels?.length &&
        !provider.models.some((model) => !model.isLegacy && !model.isCustom))
    )
      return "update";
    if (provider.auth.status === "unknown") return "attention";
  }
  if (provider.auth.status === "unauthenticated") return "signIn";
  if (provider.status === "ready") return "ready";
  return "attention";
}
