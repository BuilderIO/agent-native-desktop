const launcherErrorPrefix =
  /^(?:Error invoking remote method 'desktop:launcher-[^']+':\s*|(?:LauncherPackageError|Error):\s*)+/;

export function formatLauncherError(error: unknown, fallback: string): string {
  if (!(error instanceof Error)) return fallback;
  const cleaned = error.message.trim().replace(launcherErrorPrefix, "").trim();
  return cleaned || fallback;
}
