// The update install fallback, free of Electron imports so a plain Node test can drive it.
// Measured on installed 0.2.426 updating itself to 0.2.427: the download completed and the fallback
// then threw "No update available, can't quit and install" from Electron's built-in updater, which
// had never fetched anything - so the fallback must drive the updater that staged the download.

type InstallDriver = { quitAndInstall?: () => void };

/** Drive the updater that actually staged the download. */
export function drivePlatformInstall(
  platform: NodeJS.Platform,
  updater: InstallDriver | null | undefined,
): { driven: "staging" | "none" | "unavailable"; error?: string } {
  if (platform !== "darwin") return { driven: "none" };
  if (typeof updater?.quitAndInstall !== "function") return { driven: "unavailable" };
  try {
    updater.quitAndInstall();
    return { driven: "staging" };
  } catch (cause) {
    // A failed fallback leaves the app running; the next launch reports the install did not apply.
    return { driven: "staging", error: cause instanceof Error ? cause.message : String(cause) };
  }
}
