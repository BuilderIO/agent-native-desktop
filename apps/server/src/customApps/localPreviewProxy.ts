export function labsProxyTarget(path: string, appId: string): string | null {
  if (!path.startsWith("/") || path.startsWith("//") || path.includes("\\")) return null;
  try {
    const target = new URL(path, "https://labs.agent-native.com");
    if (
      target.origin !== "https://labs.agent-native.com" ||
      (target.pathname !== `/${appId}` && !target.pathname.startsWith(`/${appId}/`))
    )
      return null;
    return target.href;
  } catch {
    return null;
  }
}

// The runner serves client modules, but attachment paths and mod item IDs can also end in .png.
export function isLocalPreviewAsset(appRelativeUrl: string): boolean {
  const [path = ""] = appRelativeUrl.split("?", 1);
  if (/^\/(?:_agent-native|api|mcp|\.well-known)(?:\/|$)/.test(path)) return false;
  return (
    path.startsWith("/@") ||
    path.startsWith("/node_modules/") ||
    path.startsWith("/app/") ||
    path.startsWith("/shared/") ||
    path.startsWith("/packages/") ||
    /\.(?:css|js|mjs|tsx?|jsx|svg|png|jpg|webp|woff2?|wasm|tflite)$/.test(path)
  );
}
