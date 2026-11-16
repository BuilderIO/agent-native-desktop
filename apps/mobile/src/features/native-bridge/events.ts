import type { NativeEvent, NativeNetwork } from "@t3tools/contracts/nativeBridge";

export interface BridgeEventSources {
  readonly onAppState: (listener: (appState: string) => void) => () => void;
  readonly onNetwork: (listener: (network: NativeNetwork) => void) => () => void;
}

/**
 * Feeds OS lifecycle and network changes to one page's bridge. Every mounted page, including
 * ones hidden by the pool, runs its own copy, so none depends on being the visible one.
 * `inactive` (control center, app switcher) is not a transition; the state stays as it was.
 */
export function startBridgeEvents(
  bridge: { emit(event: NativeEvent): void },
  sources: BridgeEventSources,
) {
  let state: "foreground" | "background" | undefined;
  const stopAppState = sources.onAppState((appState) => {
    const next =
      appState === "active" ? "foreground" : appState === "background" ? "background" : state;
    if (next === undefined || next === state) return;
    state = next;
    bridge.emit({ capability: "lifecycle", name: "state", value: { state: next, appState } });
  });
  const stopNetwork = sources.onNetwork((value) =>
    bridge.emit({ capability: "device", name: "network", value }),
  );
  return () => {
    stopAppState();
    stopNetwork();
  };
}
