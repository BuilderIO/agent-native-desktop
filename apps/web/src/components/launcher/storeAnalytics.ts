import type { StoreAppViewSource, StoreTab } from "@t3tools/contracts/telemetry";
import { useEffect, useEffectEvent, useRef } from "react";
import { trackDesktopEvent } from "~/lib/analytics";
import { officialAppSlug } from "./storeLinks";

const SEARCH_SETTLED_MS = 1500;

/** Workspace and imported apps can carry private names, so only a published Store app is named. */
export function trackStoreAppView(id: string | undefined, source: StoreAppViewSource): void {
  trackDesktopEvent("desktop.store.app_viewed", {
    ...(id && officialAppSlug(id) ? { appId: id } : {}),
    source,
  });
}

export function useStoreBrowsingAnalytics({
  tab,
  query,
  foundApps,
  arrival,
}: {
  /** Undefined on My Apps, which shares this page but is not the Store. */
  readonly tab: StoreTab | undefined;
  readonly query: string;
  readonly foundApps: boolean;
  /** The app page this visit opened on, when a chat or a link asked for it. */
  readonly arrival: { readonly id: string | undefined; readonly source: "chat" | "link" } | null;
}): void {
  const trackArrival = useEffectEvent(() => {
    if (arrival) trackStoreAppView(arrival.id, arrival.source);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reports the app page a link opened to external analytics
  useEffect(() => trackArrival(), []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reports the visible Store tab to external analytics
  useEffect(() => {
    if (tab) trackDesktopEvent("desktop.store.viewed", { storeTab: tab });
  }, [tab]);

  // A link or a restored visit fills in the search box. Only words a person typed count.
  const reported = useRef(query);
  const trackSearch = useEffectEvent(() => {
    if (!tab) return;
    trackDesktopEvent("desktop.store.searched", {
      storeTab: tab,
      ...(tab === "discover" || tab === "apps" ? { foundApps } : {}),
    });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- waits for typing to stop before reporting a search to external analytics
  useEffect(() => {
    if (query === reported.current) return;
    const timer = setTimeout(() => {
      reported.current = query;
      if (query) trackSearch();
    }, SEARCH_SETTLED_MS);
    return () => clearTimeout(timer);
  }, [query]);
}
