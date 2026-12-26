import {
  AlwaysOnBotId,
  AlwaysOnFeedItemId,
  type AlwaysOnFeedItem,
} from "@t3tools/contracts/alwaysOn";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { ProactiveFeedPage } from "./ProactiveFeedPage";

const fixtures = vi.hoisted(() => ({
  feed: [] as AlwaysOnFeedItem[],
  environmentId: null as EnvironmentId | null,
}));
const botId = AlwaysOnBotId.make("assistant");
const threadId = ThreadId.make("always-on-assistant");

vi.mock("~/state/alwaysOn", () => ({
  useAlwaysOn: () => ({
    enabled: true,
    appCardsEnabled: false,
    environmentId: fixtures.environmentId,
    state: { bots: [{ id: botId, threadId }], feed: fixtures.feed },
  }),
}));

vi.mock("~/state/environments", async (original) => ({
  ...(await original<typeof import("~/state/environments")>()),
  useEnvironmentProviders: () => new Map([[EnvironmentId.make("local"), []]]),
}));

it("shows the morning brief prompt in an empty feed when no agent is ready", async () => {
  fixtures.feed = [];
  fixtures.environmentId = EnvironmentId.make("local");
  await using screen = await render(<ProactiveFeedPage />);
  await expect
    .element(screen.getByRole("status"))
    .toHaveTextContent("Connect your agent to get the morning brief");
});

it("shows an empty feed until the Assistant delivers calendar and task cards", async () => {
  fixtures.feed = [];
  fixtures.environmentId = null;
  await using screen = await render(<ProactiveFeedPage />);
  await expect.element(screen.getByRole("status")).toHaveTextContent("No assistant updates yet.");
  await expect.element(screen.getByText("Demo cards", { exact: true })).not.toBeInTheDocument();

  const calendar: AlwaysOnFeedItem = {
    id: AlwaysOnFeedItemId.make("calendar-1"),
    botId,
    threadId,
    status: "delivered",
    createdAt: "2026-12-04T08:00:00.000Z",
    releaseAt: null,
    readAt: null,
    card: {
      kind: "calendar_glance",
      title: "Friday calendar",
      summary: "Two meetings this morning",
      urgency: "normal",
    },
  };
  fixtures.feed = [
    calendar,
    {
      ...calendar,
      id: AlwaysOnFeedItemId.make("tasks-1"),
      card: {
        kind: "task_rollup",
        title: "Friday tasks",
        summary: "Three open tasks need attention",
        details: [
          { label: "Overdue", value: "Review the launch checklist" },
          { label: "Due today", value: "Send feedback and update the brief" },
        ],
        urgency: "normal",
      },
    },
    {
      ...calendar,
      id: AlwaysOnFeedItemId.make("held-1"),
      status: "held",
      card: { ...calendar.card, title: "Held calendar" },
    },
  ];
  await screen.rerender(<ProactiveFeedPage />);

  await expect.element(screen.getByRole("heading", { name: "Friday calendar" })).toBeVisible();
  const tasks = screen.getByRole("region", { name: "Friday tasks" });
  await expect.element(tasks.getByText("Overdue")).toBeVisible();
  await expect.element(tasks.getByText("Send feedback and update the brief")).toBeVisible();
  await expect.element(screen.getByText("No assistant updates yet.")).not.toBeInTheDocument();
  await expect.element(screen.getByText("Held calendar")).not.toBeInTheDocument();
});
