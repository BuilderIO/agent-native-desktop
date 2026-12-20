import {
  parseNativeManifest,
  type NativeManifest,
} from "../upstream/packages/core/src/app-config/native-capabilities.ts";
export {
  parseNativeManifest,
  desktopCapabilities as nativeCapabilities,
  type NativeManifest,
  type NativeCapability,
} from "../upstream/packages/core/src/app-config/native-capabilities.ts";

/** Reserved declarations are data only; only desktop declarations leave this boundary. */
export function desktopManifest(
  manifest: NativeManifest,
  firstParty: boolean,
): Omit<NativeManifest, "chrome" | "mobile"> {
  if (!firstParty) throw new Error("Native execution requires a first-party app");
  const { chrome: _chrome, mobile: _mobile, ...desktop } = parseNativeManifest(manifest);
  return desktop;
}
