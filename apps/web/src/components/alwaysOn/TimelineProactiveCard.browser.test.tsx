import type { AppCardSpec, ProactiveCard } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { TimelineRowCtx } from "../chat/timelineRowContext";
import { TimelineProactiveCard } from "./TimelineProactiveCard";

vi.mock("@agent-native/shell", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@agent-native/shell")>()),
  showWorkspaceAppBesideChat: vi.fn(),
  useWorkspaceAppEntries: () => [],
}));
vi.mock("../chat/workspaceAppLauncher", () => ({ useWorkspaceAppLauncher: () => null }));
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
