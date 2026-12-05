import { EnvironmentId, ThreadId, type ProactiveCard } from "@t3tools/contracts";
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
vi.mock("gt-react-native", () => ({
  useGT: () => (text: string, values?: { app?: string }) =>
    text.replace("{app}", values?.app ?? ""),
}));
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
  Button: ({ label, onPress }: { label: string; onPress: () => void }) => (
    <button onClick={onPress}>{label}</button>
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
