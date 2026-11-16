import type { NativeNetwork, NativeNetworkType } from "@t3tools/contracts/nativeBridge";
import * as Network from "expo-network";

const TYPES: Record<string, NativeNetworkType> = {
  WIFI: "wifi",
  CELLULAR: "cellular",
  ETHERNET: "ethernet",
  BLUETOOTH: "bluetooth",
  VPN: "vpn",
  OTHER: "other",
  NONE: "none",
  UNKNOWN: "unknown",
};

export function toNativeNetwork(state: Network.NetworkState): NativeNetwork {
  const type = TYPES[state.type ?? "UNKNOWN"] ?? "unknown";
  return {
    online: state.isConnected === true && state.isInternetReachable !== false && type !== "none",
    type,
  };
}

export const getNativeNetwork = async () => toNativeNetwork(await Network.getNetworkStateAsync());

export function subscribeNativeNetwork(listener: (network: NativeNetwork) => void) {
  let last: NativeNetwork | undefined;
  const subscription = Network.addNetworkStateListener((state) => {
    const next = toNativeNetwork(state);
    if (last?.online === next.online && last.type === next.type) return;
    last = next;
    listener(next);
  });
  return () => subscription.remove();
}
