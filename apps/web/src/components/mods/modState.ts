import {
  DISPATCH_STARTER_SETUP_APPS,
  GUEST_STARTER_APPS,
  isDispatchStarterSetupId,
} from "@agent-native/shell";
import { firstPartyStoreApps } from "@t3tools/shared/storeLink";
import {
  ASSISTANT_MENTIONS_MOD,
  STARTER_MODS,
  type StarterModOption,
} from "../onboarding/starterCatalog";

export interface ModState {
  readonly enabledStarterMods: readonly string[];
  readonly pausedStarterMods: readonly string[];
}

export function modStatus(state: ModState, id: string) {
  if (state.pausedStarterMods.includes(id)) return "paused";
  return state.enabledStarterMods.includes(id) ? "installed" : "available";
}

export function changeModStatus(
  state: ModState,
  id: string,
  status: ReturnType<typeof modStatus>,
): ModState {
  const active = state.enabledStarterMods.filter((item) => item !== id);
  const paused = state.pausedStarterMods.filter((item) => item !== id);
  if (status === "installed") active.push(id);
  if (status === "paused") paused.push(id);
  return { enabledStarterMods: active, pausedStarterMods: paused };
}

// A team setting cannot enable delivery to a local assistant on this device by itself.
export function allowsRemoteActivation(state: ModState, id: string) {
  return id !== ASSISTANT_MENTIONS_MOD || modStatus(state, id) === "installed";
}

export function isGuestStarter(id: string) {
  return Object.hasOwn(GUEST_STARTER_APPS, id);
}

export function starterAvailable(
  id: string,
  workspace: {
    readonly resolved: boolean;
    readonly checking: boolean;
    readonly error?: string | undefined;
  },
) {
  return isGuestStarter(id) || (workspace.resolved && !workspace.checking && !workspace.error);
}

function targets(mod: StarterModOption): readonly string[] {
  return isDispatchStarterSetupId(mod.id)
    ? DISPATCH_STARTER_SETUP_APPS[mod.id]
    : [mod.appCatalogId];
}

// Installing a shared setup enables it for all its targets. Keep the full catalog for installed mods.
export const storeStarterMods = STARTER_MODS.filter((mod) =>
  targets(mod).every((id) => firstPartyStoreApps.has(id)),
);

export function discoverMods(appId: string, catalog = STARTER_MODS): readonly StarterModOption[] {
  return catalog.filter(
    (mod) => appId === "all" || mod.appCatalogId === appId || targets(mod).includes(appId),
  );
}

export function activeStarterModsByApp(
  state: ModState,
  catalog = STARTER_MODS,
): Readonly<Record<string, readonly string[]>> {
  const byApp: Record<string, string[]> = {};
  for (const mod of catalog) {
    for (const target of targets(mod)) {
      const active = (byApp[target] ??= []);
      if (modStatus(state, mod.id) === "installed") active.push(mod.id);
    }
  }
  return byApp;
}
