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

// Loopback only serves one app. Its client bootstrap cannot render the hosted sign-in page.
export function labsProxyRedirect(location: string, target: string, appId: string): string | null {
  const redirect = URL.parse(location, target);
  if (
    !redirect ||
    redirect.origin !== "https://labs.agent-native.com" ||
    redirect.username ||
    redirect.password
  )
    return null;
  const path = redirect.pathname;
  if (path === "/sign-in" || path === `/${appId}/sign-in`) {
    redirect.pathname = `/${appId}/sign-in`;
    return redirect.href;
  }
  if (path !== `/${appId}` && !path.startsWith(`/${appId}/`)) return null;
  return path + redirect.search + redirect.hash;
}
