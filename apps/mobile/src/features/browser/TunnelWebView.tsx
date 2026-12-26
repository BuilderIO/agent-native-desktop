import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { requireNativeModule, requireNativeView } from "expo";
import { useRef, type Ref } from "react";
import {
  Platform,
  StyleSheet,
  View,
  type NativeSyntheticEvent,
  type ViewProps,
} from "react-native";

import { readPreviewTunnelUrl } from "../../state/previewTunnel";

export interface TunnelNavigation {
  readonly url: string;
  readonly title: string;
  readonly loading: boolean;
  readonly canGoBack: boolean;
  readonly canGoForward: boolean;
  /** iOS only: the page's theme-color, else its background, as #rrggbb; empty when unknown. */
  readonly pageColor?: string;
}

const TUNNEL_FAILURE_CAUSES = ["environment", "port", "outdated"] as const;
type TunnelFailureCause = (typeof TUNNEL_FAILURE_CAUSES)[number];

export interface TunnelWebViewRef {
  readonly loadUrl: (url: string) => Promise<void>;
  readonly goBack: () => Promise<void>;
  readonly goForward: () => Promise<void>;
  readonly reload: () => Promise<void>;
}

const PreviewTunnel = requireNativeModule<{
  syncPhoneApps?(paired: string[]): Promise<void>;
  prunePhoneApps?(mac: string, ids: string[]): Promise<boolean>;
  deletePhoneAppData?(mac: string, id: string, profile: string): Promise<void>;
  phoneAppVersion?(mac: string, id: string): Promise<string | null>;
  hasPhoneAppFiles?(mac: string, id: string): Promise<boolean>;
  keepPhoneApp?(mac: string, id: string, version: string, url: string): Promise<void>;
  resolveAccess(requestId: string, url: string | null): void;
}>("T3PreviewTunnel");

export function syncPhoneApps(paired: string[]) {
  return PreviewTunnel.syncPhoneApps?.(paired);
}

export function prunePhoneApps(mac: string, ids: string[]) {
  return PreviewTunnel.prunePhoneApps?.(mac, ids) ?? Promise.resolve(true);
}

function phoneProfile(mac: string, store: string) {
  return "phone-app:" + JSON.stringify([mac, store]);
}

export async function deletePhoneAppData(mac: string, id: string, seed: string) {
  if (!PreviewTunnel.deletePhoneAppData || !seed) return false;
  await PreviewTunnel.deletePhoneAppData(mac, id, phoneProfile(mac, JSON.stringify([seed, id])));
  return true;
}

export function phoneAppVersion(mac: string, id: string) {
  return PreviewTunnel.phoneAppVersion?.(mac, id) ?? Promise.resolve(null);
}

export function hasPhoneAppFiles(mac: string, id: string) {
  return PreviewTunnel.hasPhoneAppFiles?.(mac, id) ?? Promise.resolve(false);
}

export async function keepPhoneApp(
  mac: EnvironmentId,
  id: string,
  version: string,
  launchId: string,
  signal: AbortSignal,
) {
  if (!PreviewTunnel.keepPhoneApp) return false;
  const base = await readPreviewTunnelUrl(mac);
  if (!base || signal.aborted) return false;
  const url = new URL(base);
  url.searchParams.set("phoneApp", launchId);
  url.searchParams.set("phoneFiles", "1");
  url.searchParams.set("port", "8123");
  await PreviewTunnel.keepPhoneApp(mac, id, version, url.href);
  return true;
}

const NativeTunnelWebView = requireNativeView<
  ViewProps & {
    readonly ref?: Ref<TunnelWebViewRef>;
    readonly environmentId?: string;
    readonly keptApp?: { mac: string; id: string; version: string; profile: string };
    readonly url: string;
    readonly topInset?: number;
    readonly onAccessRequest: (event: NativeSyntheticEvent<{ requestId: string }>) => void;
    readonly onNavigationChange: (event: NativeSyntheticEvent<TunnelNavigation>) => void;
    readonly onLoadError: (
      event: NativeSyntheticEvent<{
        code: number;
        description: string;
        url: string;
        debug?: string;
        cause?: string;
      }>,
    ) => void;
    readonly onPageScroll: (event: NativeSyntheticEvent<{ y: number }>) => void;
  }
>("T3PreviewTunnel");

/** A native webview whose localhost is the environment's loopback, reached through its tunnel. */
export function TunnelWebView({
  environmentId,
  url,
  ref,
  onNavigationChange,
  onLoadError,
  onScrollDirection,
  onAccess,
  phoneApp,
  topInset,
  ...props
}: ViewProps & {
  readonly environmentId: EnvironmentId;
  readonly url: string;
  readonly ref?: Ref<TunnelWebViewRef>;
  readonly onNavigationChange: (navigation: TunnelNavigation) => void;
  /**
   * `url` is the address that failed, or empty when the platform does not report it.
   * `unsupported` means this device's webview cannot route localhost at all.
   */
  readonly onLoadError: (failure: {
    readonly url: string;
    readonly unsupported: boolean;
    readonly description: string;
    /** What the native proxy saw, shown with the error so a report carries it. iOS only. */
    readonly debug?: string;
    /**
     * Whether the environment itself was out of reach (`environment`), answered that nothing
     * listens on the port (`port`), or runs a T3 Code server without the tunnel (`outdated`).
     */
    readonly cause?: TunnelFailureCause;
  }) => void;
  /** Whether the last connection could get into the environment's tunnel at all. */
  readonly phoneApp?:
    | { readonly id: string; readonly launchId: string }
    | {
        readonly id: string;
        readonly launchId: null;
        readonly appId: string;
        readonly version: string;
      };
  readonly onAccess?: (available: boolean) => void;
  /** iOS only: room at the top the page scrolls under, for a bar laid over it. */
  readonly topInset?: number;
  /** Reported every few dozen points the page scrolls; "up" also at the top. */
  readonly onScrollDirection?: (direction: "up" | "down") => void;
}) {
  const scrollY = useRef(0);
  const profile = phoneApp ? phoneProfile(environmentId, phoneApp.id) : environmentId;
  // Styling goes on a plain View: a native view from `requireNativeView` ignores className.
  return (
    <View {...props}>
      <NativeTunnelWebView
        style={StyleSheet.absoluteFill}
        ref={ref}
        {...(phoneApp?.launchId === null
          ? {
              keptApp: {
                mac: environmentId,
                id: phoneApp.appId,
                version: phoneApp.version,
                profile,
              },
            }
          : { environmentId: profile })}
        url={url}
        {...(Platform.OS === "ios" ? { topInset: topInset ?? 0 } : {})}
        onAccessRequest={({ nativeEvent }) => {
          if (phoneApp?.launchId === null)
            return PreviewTunnel.resolveAccess(nativeEvent.requestId, null);
          void readPreviewTunnelUrl(environmentId).then((tunnelUrl) => {
            onAccess?.(tunnelUrl !== null);
            if (phoneApp && tunnelUrl) {
              const target = new URL(tunnelUrl);
              target.searchParams.set("phoneApp", phoneApp.launchId);
              PreviewTunnel.resolveAccess(nativeEvent.requestId, target.href);
            } else PreviewTunnel.resolveAccess(nativeEvent.requestId, tunnelUrl);
          });
        }}
        onNavigationChange={({ nativeEvent }) => onNavigationChange(nativeEvent)}
        onPageScroll={({ nativeEvent }) => {
          const down = nativeEvent.y > 0 && nativeEvent.y > scrollY.current;
          scrollY.current = nativeEvent.y;
          onScrollDirection?.(down ? "down" : "up");
        }}
        onLoadError={({ nativeEvent }) =>
          onLoadError({
            url: nativeEvent.url,
            // The view reports a setup failure with no URL and code -1, before any page loads.
            unsupported: nativeEvent.code === -1 && nativeEvent.url === "",
            description: nativeEvent.description,
            debug: nativeEvent.debug,
            cause: TUNNEL_FAILURE_CAUSES.find((cause) => cause === nativeEvent.cause),
          })
        }
      />
    </View>
  );
}
