import {
  ProviderInstanceId,
  type ProviderInstanceConfig,
} from "@t3tools/contracts/providerInstance";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ServerProvider } from "@t3tools/contracts/server";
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
  const read = () => {
    const config = appAtomRegistry.get(environmentServerConfigsAtom).get(environmentId);
    return {
      settings: config?.settings.providerInstances ?? {},
      accounts: new Map(config?.providers.map((provider) => [provider.instanceId, provider])),
    };
  };
  const setup = (instance: ProviderInstanceConfig | undefined) =>
    JSON.stringify([instance?.enabled, instance?.environment, instance?.config]);
  const connected = (provider: ServerProvider | undefined) =>
    !!provider?.enabled && provider.installed && isProviderConnected(provider);
  const pending = (provider: ServerProvider | undefined) =>
    !!provider?.enabled && provider.status === "warning" && provider.auth.status === "unknown";
  const before = read();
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
    const now = read();
    // Settings arrive before the account's new check, so its status can still be the old one.
    const configured = Object.entries(now.settings).flatMap(([key, instance]) => {
      const id = ProviderInstanceId.make(key);
      return instance.enabled !== false && setup(instance) !== setup(before.settings[id])
        ? [id]
        : [];
    });
    const ids = [...new Set([...now.accounts.keys(), ...configured])];
    const added = ids.filter(
      (id) =>
        connected(now.accounts.get(id)) &&
        (configured.includes(id) || !connected(before.accounts.get(id))),
    );
    const checking = ids.filter(
      (id) =>
        configured.includes(id) ||
        (pending(now.accounts.get(id)) && !pending(before.accounts.get(id))),
    );
    const found = added.length > 0 ? added : checking;
    answer(changed() ?? (found.length === 1 ? found[0] : undefined));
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
