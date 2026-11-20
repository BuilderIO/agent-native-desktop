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
