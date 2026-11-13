export function resolveWorkspaceAppPath(baseUrl: string, path?: string): string {
  const base = new URL(baseUrl);
  if (!/^https?:$/.test(base.protocol) || base.username || base.password)
    throw new Error("Invalid app address.");
  const mount = base.pathname.replace(/\/$/, "");
  if (path === undefined) return base.href;
  if (path.startsWith("//") || path.includes("\\"))
    throw new Error("Use an app-relative path or this app's own URL.");
  const target = /^[a-z][a-z\d+.-]*:/i.test(path)
    ? new URL(path)
    : new URL(`${mount}/${path.replace(/^\//, "")}`, base.origin);
  const decoded = decodeURIComponent(target.pathname);
  if (
    target.origin !== base.origin ||
    target.username ||
    target.password ||
    !(target.pathname === mount || target.pathname.startsWith(`${mount}/`)) ||
    decoded.split("/").some((part) => part === "." || part === "..") ||
    decoded.includes("\\")
  ) {
    throw new Error("That path is outside this app's origin and base path.");
  }
  if (
    target.pathname === `${mount}/_agent-native/open` &&
    target.searchParams.get("view") === "issue"
  ) {
    const issueId = target.searchParams.get("issueId");
    if (issueId && /^[a-zA-Z0-9_-]+$/.test(issueId)) {
      target.pathname = `${mount}/issue/${issueId}`;
      for (const key of ["view", "issueId", "agentSidebar"]) target.searchParams.delete(key);
    }
  }
  return target.href;
}

export function workspaceAppLocationMatches(expected: string, actual: string): boolean {
  const canonical = (value: string) => {
    const url = new URL(value);
    const redirect = url.pathname.match(/^(.*)\/_agent-native\/open$/);
    const issueId = url.searchParams.get("issueId");
    if (
      redirect &&
      url.searchParams.get("view") === "issue" &&
      issueId &&
      /^[a-zA-Z0-9_-]+$/.test(issueId)
    ) {
      url.pathname = `${redirect[1]}/issue/${issueId}`;
      url.searchParams.delete("view");
      url.searchParams.delete("issueId");
    }
    url.searchParams.delete("agentSidebar");
    return url;
  };
  const target = canonical(expected);
  const current = canonical(actual);
  if (target.origin !== current.origin) return false;
  const thread = target.pathname.match(/^(.*)\/thread\/([^/]+)$/);
  if (
    thread &&
    current.pathname === `${thread[1]}/home` &&
    current.searchParams.get("thread") === decodeURIComponent(thread[2]!)
  )
    return true;
  return (
    target.pathname.replace(/\/$/, "") === current.pathname.replace(/\/$/, "") &&
    [...target.searchParams].every(([key, value]) => current.searchParams.get(key) === value) &&
    target.hash === current.hash
  );
}
