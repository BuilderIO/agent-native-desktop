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

/** The page an app should move to: one that names no mailbox stays in the mailbox already open. */
export function workspaceAppDestination(current: string, target: string): string {
  const account = new URL(current).searchParams.get("account");
  const destination = new URL(target);
  if (!account || destination.searchParams.has("account")) return target;
  destination.searchParams.set("account", account);
  return destination.href;
}

export function sameWorkspaceAppView(left: string, right: string): boolean {
  const canonical = (value: string) => {
    const url = new URL(value);
    url.pathname = url.pathname.replace(/\/$/, "");
    url.searchParams.delete("agentSidebar");
    url.searchParams.sort();
    return url.href;
  };
  return canonical(left) === canonical(right);
}

const OPEN_ROUTE = "/_agent-native/open";
/** Sign-in, files and API responses are not pages the app's router can show. */
const NOT_A_PAGE = /^\/(?:_agent-native|api)(?:\/|$)/;

/** The page the open route redirects to, or the route itself when only the server can tell. */
function openRoutePath(search: URLSearchParams, mount: string): string | null {
  const to = search.get("to");
  // The server builds the draft that `compose` carries.
  if (to === null || search.has("compose")) return `${OPEN_ROUTE}?${search}`;
  if (!to.startsWith("/") || to.startsWith("//") || to.includes("\\")) return null;
  const target = new URL(to, "https://app.invalid");
  for (const [key, value] of search) if (key.startsWith("f_")) target.searchParams.set(key, value);
  const mounted = target.pathname === mount || target.pathname.startsWith(`${mount}/`);
  const page = (mounted ? target.pathname.slice(mount.length) : target.pathname) || "/";
  return NOT_A_PAGE.test(page) ? null : `${page}${target.search}${target.hash}`;
}

/**
 * The installed app a link points into, and its page there. Accepts the app's own URLs and the
 * framework's `/_agent-native/open?app=<id>&to=<path>`. App tools return both without an origin
 * (`/mail-2/home?thread=1`); such a path that names a file is a file on the host instead.
 */
export function matchWorkspaceAppLink<App>(
  href: string,
  apps: ReadonlyArray<App>,
  describe: (app: App) => { readonly id: string; readonly url: string },
): { readonly app: App; readonly path: string; readonly url: string } | null {
  const relative = /^\/(?!\/)/.test(href);
  if (!relative && !/^https?:\/\//i.test(href)) return null;
  try {
    const link = new URL(href, "https://app.invalid");
    if (link.username || link.password) return null;
    if (relative && /\.[a-z\d]+(?::\d+)*$/i.test(link.pathname)) return null;
    const named = link.pathname === OPEN_ROUTE ? link.searchParams.get("app") : null;
    let best: { app: App; url: string; mount: string; rank: number } | undefined;
    for (const app of apps) {
      const { id, url } = describe(app);
      if (!/^https?:\/\//i.test(url)) continue;
      const base = new URL(url);
      if (!relative && base.origin !== link.origin) continue;
      const mount = base.pathname.replace(/\/$/, "");
      let rank = -1;
      if (named !== null && id === named) rank = Infinity;
      else if (named !== null && mount.split("/").at(-1) === named) rank = Number.MAX_VALUE;
      else if (
        (mount !== "" || !relative) &&
        (link.pathname === mount || link.pathname.startsWith(`${mount}/`))
      )
        rank = mount.length;
      if (rank > (best?.rank ?? -1)) best = { app, url, mount, rank };
    }
    if (!best) return null;
    const { app, url, mount } = best;
    const page = link.pathname === OPEN_ROUTE ? OPEN_ROUTE : link.pathname.slice(mount.length);
    if (page === OPEN_ROUTE) {
      const path = openRoutePath(link.searchParams, mount);
      return path === null ? null : { app, path, url: resolveWorkspaceAppPath(url, path) };
    }
    if (NOT_A_PAGE.test(page)) return null;
    const path = `${page || "/"}${link.search}${link.hash}`;
    return {
      app,
      path,
      url: page ? resolveWorkspaceAppPath(url, path) : `${url}${link.search}${link.hash}`,
    };
  } catch {
    return null;
  }
}
