function readLauncherPreview() {
  if (import.meta.env.VITE_AGENT_NATIVE_LAUNCHER === "1") return true;
  try {
    return globalThis.localStorage?.getItem("agent-native:launcher-preview") === "1";
  } catch {
    return false;
  }
}

// Read once at startup so a tab keeps one navigation model throughout its session.
export const launcherPreview = readLauncherPreview();

export function isLauncherHome(location: { pathname: string; search: { newThread?: boolean } }) {
  return launcherPreview && location.pathname === "/" && location.search.newThread !== true;
}
