import { STARTER_MODS, type StarterModOption } from "../onboarding/starterCatalog";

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

export function discoverMods(appId: string, catalog = STARTER_MODS): readonly StarterModOption[] {
  return catalog.filter((mod) => appId === "all" || mod.appCatalogId === appId);
}

export function activeStarterModsByApp(
  state: ModState,
): Readonly<Record<string, readonly string[]>> {
  const byApp: Record<string, string[]> = {};
  for (const mod of STARTER_MODS) {
    const active = (byApp[mod.appCatalogId] ??= []);
    if (modStatus(state, mod.id) === "installed") active.push(mod.id);
  }
  return byApp;
}
