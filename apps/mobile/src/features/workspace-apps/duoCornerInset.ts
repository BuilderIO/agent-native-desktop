import { isDuoDevice, type DeviceType } from "../../lib/device-type";
import { deriveSharedTopBand, type NativeLayoutMetrics } from "../../lib/reserved-regions";

/**
 * Minimum right-corner clearance in points for iPhone Duo portrait so top-right app controls
 * clear the system time + Wi-Fi/status ring HUD even when UIKit's occlusion rect reports a
 * tighter edge (e.g. 134pt on unfolded Duo portrait).
 */
export const DUO_PORTRAIT_MIN_CORNER_WIDTH = 148;

export function isDuoPortraitViewport(input: {
  readonly deviceType: DeviceType;
  readonly width: number;
  readonly height: number;
  readonly split?: boolean;
}): boolean {
  return isDuoDevice(input.deviceType) && input.split !== true && input.height >= input.width;
}

/**
 * Computes the top-right corner width (in points) occupied by the iPhone Duo portrait status HUD
 * for apps that opt into edge-to-edge top rendering. Returns 0 in landscape, on non-Duo devices,
 * or for apps that do not opt in.
 */
export function deriveDuoCornerWidth(input: {
  readonly deviceType: DeviceType;
  readonly nativeMetrics: NativeLayoutMetrics | null;
  readonly width: number;
  readonly height: number;
  readonly split?: boolean;
  readonly supportsDuoEdgeToEdge: boolean;
}): number {
  if (!input.supportsDuoEdgeToEdge) return 0;
  if (!isDuoPortraitViewport(input)) return 0;
  const band = deriveSharedTopBand(input.nativeMetrics);
  if (!band || band.right <= 0) return 0;
  return Math.max(Math.ceil(band.right), DUO_PORTRAIT_MIN_CORNER_WIDTH);
}

/**
 * Builds the script injected into hosted workspace WebViews to synchronize
 * `--agent-native-duo-corner-width` and `data-ios-duo-portrait` on `document.documentElement`.
 */
export function buildDuoCornerInsetScript(cornerWidth: number): string {
  const safeWidth = Number.isFinite(cornerWidth) && cornerWidth > 0 ? Math.round(cornerWidth) : 0;
  const isDuoPortrait = safeWidth > 0 ? "true" : "false";
  // oxlint-disable-next-line t3code/no-untranslated-copy -- injected WebView JS snippet, not user-facing copy
  return `(function(){var set=function(){if(!document.documentElement)return false;document.documentElement.style.setProperty('--agent-native-duo-corner-width','${safeWidth}px');document.documentElement.dataset.iosDuoPortrait='${isDuoPortrait}';return true};if(!set()){var observer=new MutationObserver(function(){if(set())observer.disconnect()});observer.observe(document,{childList:true,subtree:true})}})();true;`;
}
