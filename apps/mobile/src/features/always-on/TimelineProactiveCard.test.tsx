import {
  ALWAYS_ON_DEFAULT_BOT_ID,
  AlwaysOnFeedItemId,
  type AlwaysOnFeedItem,
  type ProactiveCard,
} from "@t3tools/contracts/alwaysOn";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

const { app } = vi.hoisted(() => ({
  app: {
    app: "team-chat",
    name: "Slack",
    ready: true,
    baseUrl: "https://apps.example.test/slack-2",
  },
}));

vi.mock("react-native", () => ({
  View: ({ children, style }: { children?: ReactNode; style?: React.CSSProperties }) => (
    <div style={style}>{children}</div>
  ),
  Pressable: ({
    children,
    accessibilityLabel,
  }: {
    children?: ReactNode;
    accessibilityLabel: string;
  }) => <button aria-label={accessibilityLabel}>{children}</button>,
}));
vi.mock("gt-react-native", async (importOriginal) => {
  const gt = await importOriginal<typeof import("gt-react-native")>();
  const sourceGT = await gt.getGT();
  return { ...gt, useGT: () => sourceGT, useMessages: () => gt.mSource };
});
vi.mock("expo-image", () => ({
  Image: ({ source }: { source: { uri: string } }) => <img alt="" src={source.uri} />,
}));
vi.mock("react-native-webview", () => ({
  WebView: ({ source }: { source: { uri: string } }) => <div data-inline-preview={source.uri} />,
}));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  AppTextInput: ({ value }: { value: string }) => <textarea defaultValue={value} />,
}));
vi.mock("../../components/ui/Button", () => ({
  Button: ({
    label,
    onPress,
    disabled,
  }: {
    label: string;
    onPress: () => void;
    disabled?: boolean;
  }) => (
    <button disabled={disabled} onClick={onPress}>
      {label}
    </button>
  ),
}));
vi.mock("../../components/ui/Menu", () => ({
  Menu: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("../workspace-apps/mobileApps", () => ({
  useReadyApps: () => [app],
  findCatalogAppById: (appId: string) => (appId === app.app ? app : undefined),
}));

import { AppCardView } from "./AppCardView";
import { TimelineProactiveCard } from "./TimelineProactiveCard";

it("loads the live Slack thread in the card and places overflow at the end", async () => {
  const host = document.createElement("div");
  const root = createRoot(host);
  const threadRef = {
    environmentId: EnvironmentId.make("local"),
    threadId: ThreadId.make("advisor"),
  };
  const card: ProactiveCard = {
    kind: "slack_watch",
    title: "Slack thread",
    summary: "A reply is ready.",
    urgency: "normal",
    app: { appId: app.app, path: "/?channel=C123&thread=123.456&draft=Thanks" },
    actions: [
      { label: "First", prompt: "First" },
      { label: "Second", prompt: "Second" },
      { label: "Third", prompt: "Third" },
    ],
  };
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  try {
    await act(async () => {
      root.render(
        <TimelineProactiveCard
          card={card}
          threadRef={threadRef}
          appCardsEnabled
          onSendPrompt={vi.fn()}
        />,
      );
    });
    const url = new URL(
      host.querySelector("[data-inline-preview]")!.getAttribute("data-inline-preview")!,
    );
    expect(url.pathname).toBe("/slack-2/");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      channel: "C123",
      thread: "123.456",
      draft: "Thanks",
      embedded: "1",
      inline: "1",
      inlineCard: "1",
      agentSidebar: "closed",
    });
    const overflow = host.querySelector('button[aria-label="More actions"]');
    expect(overflow?.parentElement?.parentElement?.style.marginLeft).toBe("auto");
    expect(host.textContent).toContain("Open Slack");
    expect(host.textContent).not.toContain("Third");
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("preserves the avatar URL and draft when a Slack card has no live thread", async () => {
  const host = document.createElement("div");
  const root = createRoot(host);
  const avatarUrl = "https://avatars.example.test/slack-profile.png";
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  try {
    await act(async () => {
      root.render(
        <AppCardView
          card={{
            id: "slack-fallback",
            app: "Slack",
            cardKind: "slack_reply",
            title: "Reply to Sam",
            subtitle: "Design",
            status: "pending",
            snoozedUntil: null,
            draftPayload: { avatarUrl, draft: "First draft" },
            primaryAction: { label: "Post reply", kind: "post_reply" },
            expandPath: "/",
          }}
        />,
      );
    });
    expect(host.querySelector("img")?.src).toBe(avatarUrl);
    expect(host.querySelector("textarea")?.value).toBe("First draft");
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("only offers graduation for the eligible accepted card and makes the receipt reversible", async () => {
  const host = document.createElement("div");
  const root = createRoot(host);
  const threadRef = {
    environmentId: EnvironmentId.make("local"),
    threadId: ThreadId.make("advisor"),
  };
  const card: ProactiveCard = {
    kind: "task_rollup",
    title: "Follow-up tasks",
    summary: "Turn meeting notes into tasks.",
    urgency: "normal",
    actions: [{ label: "Add tasks", prompt: "Add these tasks to my list." }],
  };
  const item: AlwaysOnFeedItem = {
    id: AlwaysOnFeedItemId.make("card-3"),
    botId: ALWAYS_ON_DEFAULT_BOT_ID,
    threadId: threadRef.threadId,
    card,
    status: "delivered",
    createdAt: "2026-12-01T12:00:00Z",
    releaseAt: null,
    readAt: null,
    pattern: { key: "task_rollup:tasks", label: "Add tasks from meeting notes" },
  };
  const onFeedAction = vi.fn(async () => undefined);
  const render = async (feedItem: AlwaysOnFeedItem, canRevokeAutoHandle = false) => {
    await act(async () => {
      root.render(
        <TimelineProactiveCard
          card={card}
          threadRef={threadRef}
          appCardsEnabled
          feedItem={feedItem}
          canGraduate
          canRevokeAutoHandle={canRevokeAutoHandle}
          onFeedAction={onFeedAction}
        />,
      );
    });
  };
  const button = (label: string) =>
    [...host.querySelectorAll("button")].find((candidate) => candidate.textContent === label);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  try {
    await render(item);
    expect(button("Auto-handle similar")).toBeUndefined();
    await act(async () => button("Add tasks")?.click());
    expect(onFeedAction).toHaveBeenLastCalledWith({
      action: "accept",
      itemId: item.id,
      actionIndex: 0,
    });

    const accepted = { ...item, acceptedActionIndex: 0 };
    const eligible = { ...accepted, canGraduateToAutonomous: true };
    await render(eligible);
    expect(button("Add tasks")).toBeUndefined();
    expect(button("Auto-handle similar")).toBeDefined();
    await act(async () => button("Auto-handle similar")?.click());
    expect(onFeedAction).toHaveBeenLastCalledWith({ action: "graduate", itemId: item.id });
    await render(accepted);
    expect(button("Auto-handle similar")).toBeUndefined();

    await render(eligible);
    await act(async () => button("Not now")?.click());
    expect(onFeedAction).toHaveBeenLastCalledWith({ action: "decline", itemId: item.id });
    await render(accepted);
    expect(button("Auto-handle similar")).toBeUndefined();

    await render({ ...accepted, autoHandled: true }, true);
    expect(host.textContent).toContain("Auto-handled");
    await act(async () => button("Ask me next time")?.click());
    expect(onFeedAction).toHaveBeenLastCalledWith({
      action: "revoke",
      patternKey: item.pattern?.key,
    });
    await render({ ...accepted, autoHandled: true });
    expect(button("Ask me next time")).toBeUndefined();
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
