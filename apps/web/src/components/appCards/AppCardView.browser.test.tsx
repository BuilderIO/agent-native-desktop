import type { AppCardSpec } from "@t3tools/contracts/appCard";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { AppCardView } from "./AppCardView";

const card: AppCardSpec = {
  id: "card-1",
  app: "Calendar",
  cardKind: "meeting_prep",
  title: "Meeting prep",
  subtitle: "A quick overview",
  status: "pending",
  snoozedUntil: null,
  draftPayload: { context: "Context", draft: "Draft" },
  primaryAction: { label: "Review conflict", kind: "send" },
  expandPath: "/meeting/1",
  embedCardUrl: "https://calendar.example/meeting/1",
};

it("shows one open pill when the primary action only reviews the live app", async () => {
  const onExpand = vi.fn();
  await using screen = await render(
    <AppCardView
      card={{ ...card, primaryAction: { label: "Review calendar", kind: "send" } }}
      onExpand={onExpand}
      onPrimaryAction={vi.fn()}
    />,
  );

  const appCard = screen.getByTestId("app-card").element();
  expect(appCard.className).not.toContain("border");
  expect(appCard.querySelector("h2, textarea")).toBeNull();
  await expect.element(screen.getByText("A quick overview")).toBeVisible();
  expect(appCard.querySelectorAll("button")).toHaveLength(1);
  await screen.getByRole("button", { name: "Open Calendar" }).click();
  expect(onExpand).toHaveBeenCalledOnce();
});

it("keeps a real action alongside opening the live app", async () => {
  await using screen = await render(
    <AppCardView
      card={{ ...card, primaryAction: { label: "Send reply", kind: "send" } }}
      onExpand={vi.fn()}
      onPrimaryAction={vi.fn()}
    />,
  );

  await expect.element(screen.getByRole("button", { name: "Send reply" })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Open Calendar" })).toBeVisible();
});

it("keeps a review action when there is no separate open action", async () => {
  const onPrimaryAction = vi.fn();
  await using screen = await render(<AppCardView card={card} onPrimaryAction={onPrimaryAction} />);

  await screen.getByRole("button", { name: "Review conflict" }).click();
  expect(onPrimaryAction).toHaveBeenCalledOnce();
});

it("does not fall back to an unpartitioned iframe on desktop when inlinePreview is omitted", async () => {
  Object.defineProperty(window, "desktopBridge", { configurable: true, value: {} });
  try {
    await using screen = await render(<AppCardView card={card} onPrimaryAction={vi.fn()} />);

    expect(screen.container.querySelector("iframe, webview")).toBeNull();
    await expect.element(screen.getByRole("heading", { name: "Meeting prep" })).toBeVisible();
  } finally {
    Reflect.deleteProperty(window, "desktopBridge");
  }
});
