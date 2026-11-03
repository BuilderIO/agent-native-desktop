import { appAuthOrigin } from "@agent-native/shell/authPolicy";
import type { Session } from "electron";
import type { ShellAppEntry } from "@agent-native/shell/appProfile";

export function createNativeAppRoutes(entries: readonly ShellAppEntry[]) {
  const adapters = new WeakMap<Session, Map<string, Session>>();
  const legacyOrigin = (entry: ShellAppEntry) => `https://beta.${entry.catalogId}.agent-native.com`;
  const normalized = (url: string) => url.replace(/\/$/, "");
  const appUrl = (appId: string): string => {
    const entry = entries.find((candidate) => candidate.appId === appId);
    if (!entry) throw new Error("Unknown native app");
    return entry.url;
  };
  const entryFor = (address: string) =>
    entries.find(
      (entry) => normalized(entry.url) === normalized(address) || legacyOrigin(entry) === address,
    );
  const under = (url: URL, entry: ShellAppEntry) => {
    const base = new URL(entry.url);
    const prefix = base.pathname.replace(/\/$/, "");
    return (
      url.origin === base.origin &&
      (url.pathname === prefix || url.pathname.startsWith(`${prefix}/`))
    );
  };
  const routeTo = (url: URL, entry: ShellAppEntry): URL => {
    if (url.username || url.password) throw new Error("Invalid native app URL");
    const base = new URL(entry.url);
    if (url.origin !== base.origin && url.origin !== legacyOrigin(entry))
      throw new Error("Native app request crossed its origin");
    if (under(url, entry)) return new URL(url.href);
    if (entries.some((candidate) => candidate !== entry && under(url, candidate)))
      throw new Error("Native app request crossed its app path");
    const result = new URL(url.href);
    result.protocol = base.protocol;
    result.host = base.host;
    result.pathname = `${base.pathname.replace(/\/$/, "")}${url.pathname}`;
    return result;
  };
  const route = (url: URL, appId?: string): URL => {
    const entry = appId
      ? entries.find((candidate) => candidate.appId === appId)
      : (entries.find((candidate) => under(url, candidate)) ?? entryFor(url.origin));
    if (!entry) throw new Error("Unknown native app origin");
    return routeTo(url, entry);
  };
  const matches = (url: string, origin: string): boolean => {
    const entry = entryFor(origin);
    if (!entry) return false;
    try {
      const target = new URL(url);
      const base = new URL(entry.url);
      const prefix = base.pathname.replace(/\/$/, "");
      return (
        target.origin === base.origin &&
        !target.username &&
        !target.password &&
        (target.pathname === prefix || target.pathname.startsWith(`${prefix}/`))
      );
    } catch {
      return false;
    }
  };
  return {
    entryFor,
    appUrl,
    activationOnly: (appId: string, target: URL) =>
      normalized(target.href) === normalized(appUrl(appId)),
    route,
    matches,
    ownsGuest(url: string, origin: string, session: object): boolean {
      const entry = entryFor(origin);
      return (
        !!entry && appAuthOrigin(session) === new URL(entry.url).origin && matches(url, origin)
      );
    },
    originForProfile: (profile: string) => {
      const entry = entries.find((candidate) => candidate.profileId === profile);
      return entry?.url;
    },
    session(raw: Session, origin: string): Session {
      let known = adapters.get(raw);
      if (!known) adapters.set(raw, (known = new Map()));
      const existing = known.get(origin);
      if (existing) return existing;
      const scopedUrl = (url: string) => {
        const parsed = new URL(url);
        const entry = entryFor(origin);
        if (!entry) throw new Error("Unknown native app origin");
        return routeTo(parsed, entry).href;
      };
      const cookies = new Proxy(raw.cookies, {
        get(target, key) {
          if (key === "set" || key === "remove")
            return () => {
              throw new Error("Native app cookie writes are unsupported");
            };
          if (key === "get")
            return (filter: Electron.CookiesGetFilter) =>
              target.get(filter.url ? { ...filter, url: scopedUrl(filter.url) } : filter);
          const value = Reflect.get(target, key);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
      const adapter = new Proxy(raw, {
        get(target, key) {
          if (key === "fetch")
            return (url: string, init?: RequestInit) => target.fetch(scopedUrl(url), init);
          if (key === "cookies") return cookies;
          const value = Reflect.get(target, key);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
      known.set(origin, adapter);
      return adapter;
    },
  };
}
