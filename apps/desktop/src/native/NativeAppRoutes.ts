import { appAuthOrigin } from "@agent-native/shell/authPolicy";
import type { Event, Input, Session } from "electron";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type { ShellAppEntry } from "@agent-native/shell/appProfile";
import type { NativeCookieFetch } from "./NativeCookieFetch.ts";

export type NativeCookieFetchFactory = (session: Session, origin: string) => NativeCookieFetch;

export interface NativeAppRouteOptions {
  createCookieFetch?: NativeCookieFetchFactory;
  directSessionFetchAppId?: string;
}

export function createNativeAppRoutes(
  entries: readonly ShellAppEntry[],
  options: NativeAppRouteOptions = {},
) {
  const adapters = new WeakMap<Session, Map<string, Session>>();
  const raws = new WeakMap<Session, Session>();
  const brokers = new Map<Session, Map<string, NativeCookieFetch>>();
  let disposed = false;
  const brokerFor = (raw: Session, origin: string): NativeCookieFetch | undefined => {
    if (
      !options.createCookieFetch ||
      (entryFor(origin)?.appId === options.directSessionFetchAppId &&
        options.directSessionFetchAppId !== undefined)
    )
      return undefined;
    let known = brokers.get(raw);
    if (!known) brokers.set(raw, (known = new Map()));
    const existing = known.get(origin);
    if (existing) return existing;
    const created = options.createCookieFetch(raw, origin);
    known.set(origin, created);
    return created;
  };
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
  const dispose = () => {
    disposed = true;
    for (const known of brokers.values()) for (const broker of known.values()) broker.dispose();
    brokers.clear();
  };
  return {
    dispose,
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
            return (url: string, init?: RequestInit) => {
              const scoped = scopedUrl(url);
              if (disposed) return Promise.reject(new Error("Native app routes are closed"));
              const broker = brokerFor(raw, origin);
              return broker ? broker.fetch(scoped, init) : target.fetch(scoped, init);
            };
          if (key === "cookies") return cookies;
          const value = Reflect.get(target, key);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
      known.set(origin, adapter);
      raws.set(adapter, raw);
      return adapter;
    },
    // Electron reads a window's session from native internals, so a proxied adapter silently becomes the default session.
    raw(adapter: Session): Session {
      const raw = raws.get(adapter);
      if (!raw) throw new Error("Unknown native app session");
      return raw;
    },
  };
}

/**
 * Moves a guest that is already on its app through the app's own router, so the page changes in
 * place. Only a guest that cannot run the script or is showing a server/gateway error document
 * (no SPA runtime mounted) is loaded again.
 */
export async function navigateAppGuest(
  contents: Pick<Electron.WebContents, "executeJavaScript" | "loadURL">,
  href: string,
): Promise<void> {
  try {
    const navigated = await contents.executeJavaScript(
      `(() => { const hasApp = Boolean(window.__reactRouterDataRouter || window.__reactRouterContext || window.__AGENT_NATIVE_BUILD_ID__ || document.querySelector('script[type="module"]')); const text = document.body?.innerText ?? ""; if (location.protocol === "chrome-error:" || (!hasApp && /\\b(?:this function has crashed|an unhandled error in the function code|netlify internal id|502 bad gateway|503 service unavailable|504 gateway timeout)\\b/i.test(text))) return false; history.pushState(null, "", ${JSON.stringify(href)}); window.dispatchEvent(new PopStateEvent("popstate")); return true; })()`,
    );
    if (navigated === false) await contents.loadURL(href);
  } catch {
    await contents.loadURL(href);
  }
}

export async function readVisibleAppGuestIds(
  contents: Pick<Electron.WebContents, "executeJavaScript">,
): Promise<unknown> {
  return Effect.runPromise(
    Effect.promise(async () => {
      try {
        return await contents.executeJavaScript(`Array.from(
          document.querySelectorAll("[data-workspace-app]:not([inert]) webview"),
          (view) => view.checkVisibility() && !view.closest("[data-workspace-app]").querySelector("[data-workspace-app-settings]")
            ? view.getWebContentsId() : null,
        )`);
      } catch {
        return undefined;
      }
    }).pipe(Effect.timeoutOption("2 seconds"), Effect.map(Option.getOrUndefined)),
  );
}

type ObservedContents = Pick<
  Electron.WebContents,
  "isDestroyed" | "on" | "once" | "removeListener"
> &
  Partial<Pick<Electron.WebContents, "getType">>;

export function observeNativeAppContents<T extends ObservedContents>(options: {
  changed(contents: T): void;
  watchesFocus(contents: T): boolean;
  focused(): void;
  beforeInput?(contents: T, event: Event, input: Input): void;
}) {
  const listeners = new Map<T, () => void>();
  return {
    track(contents: T) {
      if (listeners.has(contents) || contents.isDestroyed()) return;
      let watchingFocus = false;
      const watchesInput = options.beforeInput && contents.getType?.() === "webview";
      const beforeInput = (event: Event, input: Input) =>
        options.beforeInput?.(contents, event, input);
      const focus = () => {
        if (options.watchesFocus(contents)) options.focused();
      };
      const syncFocus = () => {
        const watch = options.watchesFocus(contents);
        if (watch === watchingFocus) return;
        watchingFocus = watch;
        if (watch) contents.on("focus", focus);
        else contents.removeListener("focus", focus);
      };
      const changed = () => {
        syncFocus();
        options.changed(contents);
      };
      const destroyed = () => {
        remove();
        options.changed(contents);
      };
      const remove = () => {
        listeners.delete(contents);
        contents.removeListener("did-finish-load", changed);
        contents.removeListener("did-navigate-in-page", changed);
        if (watchingFocus) contents.removeListener("focus", focus);
        if (watchesInput) contents.removeListener("before-input-event", beforeInput);
        contents.removeListener("destroyed", destroyed);
      };
      listeners.set(contents, remove);
      contents.on("did-finish-load", changed);
      contents.on("did-navigate-in-page", changed);
      contents.once("destroyed", destroyed);
      if (watchesInput) contents.on("before-input-event", beforeInput);
      syncFocus();
    },
    dispose() {
      for (const remove of listeners.values()) remove();
    },
  };
}
