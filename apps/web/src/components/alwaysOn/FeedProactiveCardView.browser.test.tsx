import "../../index.css";
import {
  AlwaysOnBotId,
  AlwaysOnFeedItemId,
  type AlwaysOnFeedItem,
} from "@t3tools/contracts/alwaysOn";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { FeedProactiveCardContent } from "./FeedProactiveCardView";

const item: AlwaysOnFeedItem = {
  id: AlwaysOnFeedItemId.make("card-1"),
  botId: AlwaysOnBotId.make("assistant"),
  threadId: ThreadId.make("always-on-assistant"),
  status: "delivered",
  readAt: null,
  releaseAt: null,
  createdAt: "2026-12-04T08:00:00.000Z",
  pattern: { key: "mail_digest:mail:Draft reply", label: "Draft reply in Mail" },
  card: {
    kind: "mail_digest",
    title: "A message needs a reply",
    summary: "The meeting organizer is waiting.",
    urgency: "normal",
    actions: [{ label: "Draft reply", prompt: "Draft a reply for the organizer." }],
  },
};

it("sends the selected follow-up and offers graduation only when the server marks it eligible", async () => {
  const onFeedAction = vi.fn().mockResolvedValue(true);
  const renderCard = (value: AlwaysOnFeedItem, ruleActive = false) => (
    <FeedProactiveCardContent
      item={value}
      appName={null}
      ruleActive={ruleActive}
      canManageRules
      onFeedAction={onFeedAction}
    />
  );
  await using screen = await render(renderCard(item));
  const graduate = screen.getByRole("button", { name: "Auto-handle similar" });
  await expect.element(graduate).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Draft reply" }).click();
  expect(onFeedAction).toHaveBeenCalledWith({ action: "accept", itemId: item.id, actionIndex: 0 });

  const accepted = { ...item, acceptedActionIndex: 0, canGraduateToAutonomous: true };
  await screen.rerender(renderCard(accepted));
  await expect.element(graduate).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Draft reply" })).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Not now" }).click();
  expect(onFeedAction).toHaveBeenCalledWith({ action: "decline", itemId: item.id });
  await screen.rerender(renderCard({ ...accepted, canGraduateToAutonomous: false }));
  await expect.element(graduate).not.toBeInTheDocument();
  await screen.rerender(renderCard({ ...accepted, status: "dismissed" }));
  await expect.element(graduate).not.toBeInTheDocument();

  await screen.rerender(renderCard(accepted));
  await graduate.click();
  expect(onFeedAction).toHaveBeenCalledWith({ action: "graduate", itemId: item.id });
  await screen.rerender(renderCard(accepted, true));
  await expect.element(graduate).not.toBeInTheDocument();
});

it("sends an explicit dismissal directly from the card actions", async () => {
  const onFeedAction = vi.fn().mockResolvedValue(true);
  await using screen = await render(
    <FeedProactiveCardContent
      item={item}
      appName={null}
      ruleActive={false}
      canManageRules
      onFeedAction={onFeedAction}
    />,
  );
  await screen.getByRole("button", { name: "Dismiss card" }).click();
  expect(onFeedAction).toHaveBeenCalledWith({ action: "dismiss", itemId: item.id });
});

it("shows an autonomous receipt with an ask-first action while the rule is active", async () => {
  const onFeedAction = vi.fn().mockResolvedValue(true);
  const receipt = { ...item, autoHandled: true };
  const renderReceipt = (ruleActive: boolean) => (
    <FeedProactiveCardContent
      item={receipt}
      appName={null}
      ruleActive={ruleActive}
      canManageRules
      onFeedAction={onFeedAction}
    />
  );
  await using screen = await render(renderReceipt(true));
  const revoke = screen.getByRole("button", { name: "Ask me next time" });
  await expect.element(screen.getByText("Auto-handled")).toBeVisible();
  await revoke.click();
  expect(onFeedAction).toHaveBeenCalledWith({ action: "revoke", patternKey: item.pattern?.key });
  await screen.rerender(renderReceipt(false));
  await expect.element(revoke).not.toBeInTheDocument();
});

it("replaces an open-only action with the inline card's Open button", async () => {
  const onFeedAction = vi.fn().mockResolvedValue(true);
  const onOpenApp = vi.fn();
  await using screen = await render(
    <FeedProactiveCardContent
      item={{
        ...item,
        card: {
          ...item.card,
          app: { appId: "mail", path: "/card/digest" },
          actions: [
            { label: "Review Mail", prompt: "Review Mail." },
            { label: "Draft reply", prompt: "Draft a reply for the organizer." },
          ],
        },
      }}
      appName="Mail"
      onOpenApp={onOpenApp}
      inlinePreview={<div>Inbox preview</div>}
      ruleActive={false}
      canManageRules
      onFeedAction={onFeedAction}
    />,
  );

  await expect.element(screen.getByRole("button", { name: "Review Mail" })).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Open Mail" }).click();
  expect(onOpenApp).toHaveBeenCalledOnce();
  await screen.getByRole("button", { name: "Draft reply" }).click();
  expect(onFeedAction).toHaveBeenCalledWith({ action: "accept", itemId: item.id, actionIndex: 1 });
});
