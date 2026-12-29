import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  AlwaysOnBotId,
  AlwaysOnFeedItemId,
  type AlwaysOnFeedItem,
} from "@t3tools/contracts/alwaysOn";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { AlwaysOnAppReveal } from "./AlwaysOnAppReveal";

const fixtures = vi.hoisted(() => ({
  feed: [] as AlwaysOnFeedItem[],
  show: vi.fn(),
  selected: null as string | null,
}));
const environmentId = EnvironmentId.make("fixture");
const threadId = ThreadId.make("fixture-agent");
const botId = AlwaysOnBotId.make("assistant");
const threadRef = scopeThreadRef(environmentId, threadId);

vi.mock("../../state/alwaysOn", () => ({
  useAlwaysOn: () => ({
    environmentId,
    appCardsEnabled: true,
    state: { bots: [{ id: botId, threadId }], feed: fixtures.feed },
  }),
}));
vi.mock("@agent-native/shell", () => ({
  effectiveWorkspaceAppMode: () => "panel",
  selectedWorkspaceAppKey: () => fixtures.selected,
  workspaceAppEntries: () => [{ appId: "calendar", url: "https://calendar.example.test" }],
  showWorkspaceAppBesideChat: fixtures.show,
  shellAppKey: (entry: { appId: string }) => entry.appId,
  workspaceRpcAppId: (entry: { appId: string }) => entry.appId,
}));

function deliveredCard(minute: number): AlwaysOnFeedItem {
  return {
    id: AlwaysOnFeedItemId.make(`card-${minute}`),
    botId,
    threadId,
    status: "delivered",
    createdAt: `2026-11-29T12:0${minute}:00.000Z`,
    releaseAt: null,
    readAt: null,
    card: {
      kind: "calendar_glance",
      title: "Today",
      summary: "Two meetings",
      urgency: "normal",
      app: { appId: "calendar", path: `/day?view=${minute}` },
    },
  };
}

it("shows new focused card views, skips automatic receipts, and respects closing the pane", async () => {
  fixtures.feed = [deliveredCard(1)];
  fixtures.selected = null;
  fixtures.show.mockReset().mockImplementation(async (_entry, _url, canShow: () => boolean) => {
    if (!canShow()) return false;
    fixtures.selected = "calendar";
    return true;
  });
  const previousBridge = Object.getOwnPropertyDescriptor(window, "desktopBridge");
  Object.defineProperty(window, "desktopBridge", { configurable: true, value: {} });
  try {
    using focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
    using _visible = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    const view = () => (
      <AlwaysOnAppReveal visibleThread={threadRef} selectedAppKey={fixtures.selected} />
    );
    await using screen = await render(view(), { router: false });
    expect(fixtures.show).not.toHaveBeenCalled();

    focus.mockReturnValue(false);
    fixtures.feed = [deliveredCard(2), ...fixtures.feed];
    await screen.rerender(view());
    expect(fixtures.show).not.toHaveBeenCalled();

    focus.mockReturnValue(true);
    fixtures.feed = [{ ...deliveredCard(3), autoHandled: true }, ...fixtures.feed];
    await screen.rerender(view());
    expect(fixtures.show).not.toHaveBeenCalled();

    fixtures.feed = [deliveredCard(4), ...fixtures.feed];
    await screen.rerender(view());
    expect(fixtures.show).toHaveBeenCalledExactlyOnceWith(
      { appId: "calendar", url: "https://calendar.example.test" },
      "https://calendar.example.test/day?view=4",
      expect.any(Function),
    );
    await screen.rerender(view());
    fixtures.selected = null;
    await screen.rerender(view());

    fixtures.feed = [deliveredCard(5), ...fixtures.feed];
    await screen.rerender(view());
    expect(fixtures.show).toHaveBeenCalledTimes(1);
  } finally {
    if (previousBridge === undefined) Reflect.deleteProperty(window, "desktopBridge");
    else Object.defineProperty(window, "desktopBridge", previousBridge);
  }
});
