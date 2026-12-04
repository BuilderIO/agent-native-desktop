import { useSyncExternalStore } from "react";

import { demoAppCardFeedStore } from "@t3tools/client-runtime/app-card-feed";

export function useAppCardFeed() {
  const cards = useSyncExternalStore(
    demoAppCardFeedStore.subscribe,
    demoAppCardFeedStore.getSnapshot,
    demoAppCardFeedStore.getSnapshot,
  );
  return { cards, dispatch: demoAppCardFeedStore.dispatch, replace: demoAppCardFeedStore.replace };
}
