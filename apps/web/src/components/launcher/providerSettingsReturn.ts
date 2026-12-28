import type { EnvironmentId, ProviderInstanceId, ServerProvider } from "@t3tools/contracts";
import type { AnyRouter } from "@tanstack/react-router";
import { msg } from "gt-react";
import { toastManager } from "~/components/ui/toast";
import { m } from "~/i18n/messages";
import { isProviderConnected } from "~/providerInstances";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { readPrimaryEnvironmentId } from "~/state/environments";
import { environmentServerConfigsAtom } from "~/state/server";

/**
 * Opens provider settings for a waiting install and answers once, on the way back, with the account
 * connected there. Its check can still be running, so callers wait for it to become usable.
 * Closing settings without connecting answers `undefined`, so a later sign-in never starts anything.
 */
export function visitProviderSettings({
  router,
  environmentId,
  signal,
  changed,
  answer,
}: {
  router: AnyRouter;
  environmentId: EnvironmentId;
  signal: AbortSignal;
  /** The preferred account when it is no longer the one from before the visit. */
  changed: () => ProviderInstanceId | undefined;
  answer: (provider: ProviderInstanceId | undefined) => void;
}) {
  const origin = router.state.location.href;
  const config = () => appAtomRegistry.get(environmentServerConfigsAtom).get(environmentId);
  const enabled = () => config()?.providers.filter((provider) => provider.enabled) ?? [];
  const setup = (id: ProviderInstanceId) =>
    JSON.stringify(config()?.settings.providerInstances[id]);
  const connected = (provider: ServerProvider) =>
    provider.installed && isProviderConnected(provider);
  const before = new Map(
    enabled().map((provider) => [
      provider.instanceId,
      { provider, setup: setup(provider.instanceId) },
    ]),
  );
  const leave = () => {
    unsubscribe();
    signal.removeEventListener("abort", leave);
  };
  const unsubscribe = router.subscribe("onResolved", ({ toLocation }) => {
    if (toLocation.pathname.startsWith("/settings/") || toLocation.pathname === "/settings") return;
    leave();
    if (
      signal.aborted ||
      readPrimaryEnvironmentId() !== environmentId ||
      toLocation.href !== origin
    )
      return answer(undefined);
    const fresh = enabled().filter((provider) => {
      const old = before.get(provider.instanceId);
      return !old || !connected(old.provider);
    });
    const added = fresh.filter(connected);
    // Added, configured or signed in during this visit, and not checked yet.
    const checking = fresh.filter(({ instanceId, status, auth }) => {
      const old = before.get(instanceId);
      return (
        status === "warning" &&
        auth.status === "unknown" &&
        (old?.provider.auth.status !== "unknown" || old.setup !== setup(instanceId))
      );
    });
    const found = added.length > 0 ? added : checking;
    answer(changed() ?? (found.length === 1 ? found[0]?.instanceId : undefined));
  });
  signal.addEventListener("abort", leave, { once: true });
  void router.navigate({ to: "/settings/providers" }).catch(() => {
    leave();
    answer(undefined);
  });
  return leave;
}

/** Says why a waiting install cannot continue with the chosen account, and where to fix it. */
export function reportUnusableAccount(
  environmentId: EnvironmentId,
  provider: ProviderInstanceId,
  router: AnyRouter | undefined,
) {
  const connected = appAtomRegistry
    .get(environmentServerConfigsAtom)
    .get(environmentId)
    ?.providers.some(
      (entry) => entry.instanceId === provider && entry.enabled && isProviderConnected(entry),
    );
  toastManager.add({
    type: "error",
    title: connected
      ? m(msg("No models are available for this provider."))
      : m(msg("Provider setup failed. Try again.")),
    ...(router && {
      actionProps: {
        children: m(msg("Provider settings")),
        onClick: () =>
          void router.navigate({
            to: "/settings/providers",
            search: { environmentId, instanceId: provider },
          }),
      },
    }),
  });
}
