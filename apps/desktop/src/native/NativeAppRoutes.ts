import { appAuthOrigin } from "@agent-native/shell/authPolicy";
import type { Session } from "electron";
import type { ShellAppEntry } from "@agent-native/shell/appProfile";

export function createNativeAppRoutes(entries: readonly ShellAppEntry[]) {
  const adapters = new WeakMap<Session, Map<string, Session>>();
  const entryFor = (origin: string) =>
    entries.find((entry) => `https://beta.${entry.catalogId}.agent-native.com` === origin);
  const route = (url: URL): URL => {
    if (url.username || url.password) throw new Error("Invalid native app URL");
    const entry = entryFor(url.origin);
    if (!entry) throw new Error("Unknown native app origin");
    const base = new URL(entry.url);
    const result = new URL(url.href);
    result.protocol = base.protocol;
    result.host = base.host;
    result.pathname = `${base.pathname.replace(/\/$/, "")}${url.pathname}`;
    return result;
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
      return entry?.catalogId ? `https://beta.${entry.catalogId}.agent-native.com` : undefined;
    },
    session(raw: Session, origin: string): Session {
      let known = adapters.get(raw);
      if (!known) adapters.set(raw, (known = new Map()));
      const existing = known.get(origin);
      if (existing) return existing;
      const scopedUrl = (url: string) => {
        const parsed = new URL(url);
        if (parsed.origin !== origin || parsed.username || parsed.password) {
          throw new Error("Native app request crossed its origin");
        }
        return route(parsed).href;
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
