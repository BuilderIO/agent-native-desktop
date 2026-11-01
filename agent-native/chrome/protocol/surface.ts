export type Capability = "clipboard-write";
export type ChromeSurface = Readonly<{ path: string; capabilities: readonly Capability[] }>;
export function pathUrl(path: unknown, authority: string): string | null {
  if (
    typeof path !== "string" ||
    !path.startsWith("/") ||
    path.startsWith("//") ||
    path.includes("\\") ||
    /%(?:2e|2f|5c)/i.test(path) ||
    path.split(/[/?#]/).includes("..")
  )
    return null;
  try {
    const url = new URL(path, authority);
    return url.origin === authority && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}
/** An absent declaration is hidden; an invalid or overprivileged declaration rejects the push. */
export function parseSurface(
  app: Record<string, unknown>,
  authority: string,
): { url: string; capabilities: readonly Capability[] } | null | "hidden" {
  const declaration = app.chromeSurface === undefined ? app : app.chromeSurface;
  if (app.chromeSurface === undefined && app.path === undefined) return "hidden";
  if (
    !declaration ||
    typeof declaration !== "object" ||
    Array.isArray(declaration) ||
    app.firstParty !== true
  )
    return null;
  const surface = declaration as Record<string, unknown>;
  if (
    !Array.isArray(surface.capabilities) ||
    surface.capabilities.some((c) => c !== "clipboard-write") ||
    new Set(surface.capabilities).size !== surface.capabilities.length
  )
    return null;
  const url = pathUrl(surface.path, authority);
  return url
    ? Object.freeze({ url, capabilities: Object.freeze([...surface.capabilities]) })
    : null;
}
