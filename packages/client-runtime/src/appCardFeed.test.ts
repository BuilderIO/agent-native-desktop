import { describe, expect, it } from "vite-plus/test";

import { createAppCardFeedStore, DEMO_APP_CARDS, updateAppCardFeed } from "./appCardFeed.ts";

describe("updateAppCardFeed", () => {
  it("updates only the target card and preserves draft content", () => {
    const next = updateAppCardFeed(DEMO_APP_CARDS, {
      type: "snooze",
      id: "mail-reply-1",
      until: "2026-12-04T12:00:00.000Z",
    });

    expect(next[0]).toMatchObject({ status: "snoozed", snoozedUntil: "2026-12-04T12:00:00.000Z" });
    expect(next[0]?.draftPayload).toEqual(DEMO_APP_CARDS[0]?.draftPayload);
    expect(next[1]).toBe(DEMO_APP_CARDS[1]);
  });

  it("updates a draft without changing the card status", () => {
    const next = updateAppCardFeed(DEMO_APP_CARDS, {
      type: "draft",
      id: "slack-reply-1",
      value: "A revised reply",
    });

    expect(next[1]).toMatchObject({
      status: "pending",
      draftPayload: { draft: "A revised reply" },
    });
  });

  it("publishes store updates and accepts a live feed replacement", () => {
    const store = createAppCardFeedStore(DEMO_APP_CARDS);
    let notifications = 0;
    const unsubscribe = store.subscribe(() => notifications++);

    store.dispatch({ type: "done", id: "mail-reply-1" });
    expect(store.getSnapshot()[0]?.status).toBe("done");
    expect(notifications).toBe(1);

    const liveCards = DEMO_APP_CARDS.slice(0, 1);
    store.replace(liveCards);
    expect(store.getSnapshot()).toBe(liveCards);
    expect(notifications).toBe(2);
    unsubscribe();
  });
});
