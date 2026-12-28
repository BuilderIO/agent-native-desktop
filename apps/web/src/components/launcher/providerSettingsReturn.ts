import type { EnvironmentId, ProviderInstanceId, ServerProvider } from "@t3tools/contracts";
import type { AnyRouter } from "@tanstack/react-router";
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
  const enabled = () =>
    appAtomRegistry
      .get(environmentServerConfigsAtom)
      .get(environmentId)
      ?.providers.filter((provider) => provider.enabled) ?? [];
  const connected = (provider: ServerProvider) =>
    provider.installed && isProviderConnected(provider);
  const before = new Map(enabled().map((provider) => [provider.instanceId, provider]));
  const leave = router.subscribe("onResolved", ({ toLocation }) => {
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
      return !old || !connected(old);
    });
    const added = fresh.filter(connected);
    // Added or signed in during this visit, and not checked yet.
    const checking = fresh.filter(
      ({ instanceId, status, auth }) =>
        status === "warning" &&
        auth.status === "unknown" &&
        before.get(instanceId)?.auth.status !== "unknown",
    );
    const found = added.length > 0 ? added : checking;
    answer(changed() ?? (found.length === 1 ? found[0]?.instanceId : undefined));
  });
  void router.navigate({ to: "/settings/providers" }).catch(() => {
    leave();
    answer(undefined);
  });
  return leave;
}
