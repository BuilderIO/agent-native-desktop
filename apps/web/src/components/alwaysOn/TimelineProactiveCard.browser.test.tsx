import type { AppCardSpec } from "@t3tools/contracts/appCard";
import type { ProactiveCard } from "@t3tools/contracts/alwaysOn";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { TimelineRowCtx } from "../chat/timelineRowContext";
import { TimelineProactiveCard } from "./TimelineProactiveCard";

const { openApp } = vi.hoisted(() => ({ openApp: vi.fn() }));

vi.mock("@agent-native/shell", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@agent-native/shell")>()),
  showWorkspaceAppBesideChat: vi.fn(),
  useWorkspaceAppEntries: () => [
    {
      appId: "team-chat",
      workspaceId: "labs",
      profileId: "team-chat",
      displayName: "Slack",
      url: new URL("/slack-2", window.location.href).href,
    },
  ],
}));
vi.mock("../chat/workspaceAppLauncher", () => ({ useWorkspaceAppLauncher: () => ({ openApp }) }));
vi.mock("../../hooks/useSettings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../hooks/useSettings")>()),
  usePrimarySettings: () => true,
}));
vi.mock("./useAlwaysOnConnections", () => ({
  connectedServices: () => new Set(),
  serviceForLabel: () => null,
  useAlwaysOnConnections: () => null,
}));

const proactiveCard: ProactiveCard = {
  kind: "mail_digest",
  title: "Review this reply",
  summary: "A draft is ready",
  reason: "The reply is due today.",
  urgency: "normal",
};

const appCard: AppCardSpec = {
  id: "card-1",
  app: "Mail",
  cardKind: "mail_reply",
  title: "Review conflict",
  subtitle: "A reply draft",
  status: "pending",
  snoozedUntil: null,
  draftPayload: { draft: "Reply" },
  primaryAction: { label: "Review conflict", kind: "send" },
  expandPath: "/mail/1",
};

it("scrolls the chat to the latest message when a card action is clicked", async () => {
  const scrollToEnd = vi.fn();
  const onAction = vi.fn();
  await using screen = await render(
    <TimelineRowCtx value={{ onScrollToEnd: scrollToEnd } as never}>
      <TimelineProactiveCard card={proactiveCard} appCard={appCard} onAppCardAction={onAction} />
    </TimelineRowCtx>,
  );

  expect(screen.getByText("The reply is due today.")).toBeTruthy();

  await screen.getByRole("button", { name: "Review conflict" }).click();
  expect(scrollToEnd).toHaveBeenCalledOnce();
  expect(onAction).toHaveBeenCalledOnce();
});

it("embeds Slack's thread and prefilled composer and opens the app from the card", async () => {
  const path = "/?channel=C123&thread=123.456&draft=Thanks%20%26%20confirmed";
  await using screen = await render(
    <TimelineRowCtx value={{ threadRef: null } as never}>
      <TimelineProactiveCard
        card={{
          ...proactiveCard,
          kind: "slack_watch",
          app: { appId: "team-chat", path },
        }}
      />
    </TimelineRowCtx>,
  );

  const frame = screen.getByTitle("Slack").element();
  expect(frame.tagName).toBe("IFRAME");
  const url = new URL(frame.getAttribute("src")!);
  expect(url.pathname).toBe("/slack-2/");
  expect(Object.fromEntries(url.searchParams)).toEqual({
    channel: "C123",
    thread: "123.456",
    draft: "Thanks & confirmed",
    embedded: "1",
    inline: "1",
    inlineCard: "1",
    agentSidebar: "closed",
    colorScheme: "light",
  });
  await screen.getByRole("button", { name: "Open Slack" }).click();
  expect(openApp).toHaveBeenCalledWith(
    expect.objectContaining({ appId: "team-chat" }),
    path,
    undefined,
  );
});

it("keeps the profile image and edits the Slack draft in the fallback card", async () => {
  const avatarUrl = new URL("/avatar.png", window.location.href).href.replace(/^http:/, "https:");
  const onDraftChange = vi.fn();
  await using screen = await render(
    <TimelineRowCtx value={{ threadRef: null } as never}>
      <TimelineProactiveCard
        card={{ ...proactiveCard, kind: "slack_watch" }}
        appCard={{
          ...appCard,
          app: "Slack",
          cardKind: "slack_reply",
          draftPayload: { draft: "First draft", avatarUrl },
        }}
        onAppCardDraftChange={onDraftChange}
      />
    </TimelineRowCtx>,
  );

  expect(screen.getByTestId("app-card").element().querySelector("img")).toHaveAttribute(
    "src",
    avatarUrl,
  );
  const draft = screen.getByRole("textbox", { name: "Draft" });
  await expect.element(draft).toHaveValue("First draft");
  await draft.fill("Edited reply");
  expect(onDraftChange).toHaveBeenLastCalledWith("Edited reply");
});

it("matches an appCard's embedCardUrl to its workspace app entry even when the label differs", async () => {
  const embedUrl = new URL("/slack-2/?channel=C123&thread=123.456", window.location.href).href;
  await using screen = await render(
    <TimelineRowCtx value={{ threadRef: null } as never}>
      <TimelineProactiveCard
        card={proactiveCard}
        appCard={{
          ...appCard,
          app: "Team Chat Workspace",
          cardKind: "slack_reply",
          embedCardUrl: embedUrl,
        }}
      />
    </TimelineRowCtx>,
  );

  // Uses the matched workspace app entry's displayName ("Slack") rather than falling back to AppCardView's card.title.
  await expect.element(screen.getByTitle("Slack")).toBeVisible();
});
