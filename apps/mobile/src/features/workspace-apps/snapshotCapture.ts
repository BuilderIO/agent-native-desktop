import type { RefObject } from "react";
import type { ViewInstance } from "react-native";

import { snapshotFileFor } from "./snapshotStorage";
import { workspaceAppSnapshots } from "./warmRuntime";

// A sign-in page is not worth showing as an app's picture.
const SIGN_IN_PATH = /\/(sign-in|signin|login)(\/|$)/i;
export const isSignInUrl = (url: string | undefined) =>
  url !== undefined &&
  SIGN_IN_PATH.test(url.replace(/^[a-z]+:\/\/[^/]+/i, "").split(/[?#]/)[0] ?? "");

const CAPTURE_WIDTH_FACTOR = 2;
// Native view capture ships in newer builds; an older dev client simply goes without pictures.
let unavailable = false;

/** Takes a picture of the app's view and keeps it as the poster for its next launch. */
export async function captureAppSnapshot(
  key: string,
  container: RefObject<ViewInstance | null>,
  options: { readonly width: number; readonly pageUrl?: string },
): Promise<boolean> {
  const view = container.current;
  if (unavailable || view === null || isSignInUrl(options.pageUrl)) return false;
  try {
    const { captureRef } = await import("react-native-view-shot");
    const taken = await captureRef(view, {
      format: "jpg",
      quality: 0.6,
      result: "tmpfile",
      width: Math.round(options.width * CAPTURE_WIDTH_FACTOR),
    });
    const target = snapshotFileFor(key, Date.now());
    const { File } = await import("expo-file-system");
    await new File(taken).move(target);
    workspaceAppSnapshots.put(key, target.uri);
    return true;
  } catch (error) {
    if (String(error).includes("RNViewShot is undefined")) unavailable = true;
    if (__DEV__) console.debug("[launch] snapshot skipped", key, String(error));
    return false;
  }
}
