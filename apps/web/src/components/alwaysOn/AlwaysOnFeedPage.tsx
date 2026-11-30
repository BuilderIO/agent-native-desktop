import type { AlwaysOnFeedItem } from "@t3tools/contracts";
import { IconInbox, IconStarFilled, IconX } from "@tabler/icons-react";
import { alwaysOnBotDisplayName, isSafeAlwaysOnAppPath } from "@t3tools/shared/alwaysOnPolicy";
import { useWorkspaceAppEntries } from "@agent-native/shell";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { Link, useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";

import { isElectron } from "~/env";
import { resolveOriginAppLabel } from "../../lib/originAppLabel";
import { useAlwaysOn, useAlwaysOnCommands } from "../../state/alwaysOn";
import { formatRelativeTimeLabel } from "../../timestampFormat";
import { Button } from "../ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia } from "../ui/empty";
import { SidebarInset } from "../ui/sidebar";
import { Skeleton } from "../ui/skeleton";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { useWorkspaceAppLauncher } from "../chat/workspaceAppLauncher";
import { AlwaysOnBotGlyph } from "./alwaysOnIcons";
import { ProactiveCardView } from "./ProactiveCardView";

export function AlwaysOnFeedPage() {
  const gt = useGT();
  const alwaysOn = useAlwaysOn();
  const commands = useAlwaysOnCommands();
  const { environmentId, state } = alwaysOn;
  const unread = state?.unreadCount ?? 0;

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        <WorkspacePageHeader electron={isElectron} className="border-b">
          <h1 className="min-w-0 flex-1 truncate text-sm font-medium">{gt("Updates")}</h1>
          {environmentId !== null && unread > 0 ? (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => void commands.feedAction({ environmentId, input: { action: "read" } })}
            >
              {gt("Mark all read")}
            </Button>
          ) : null}
        </WorkspacePageHeader>
        <div className="min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both">
          {!alwaysOn.enabled ? (
            <FeedEmpty>
              <T>
                The assistant is off. Turn it on in{" "}
                <Link to="/settings/labs" className="underline underline-offset-2">
                  Settings → Labs
                </Link>
                .
              </T>
            </FeedEmpty>
          ) : environmentId === null ? (
            <FeedEmpty>{gt("Connect an environment to see your bots' updates.")}</FeedEmpty>
          ) : state === null ? (
            alwaysOn.error !== null ? (
              <FeedEmpty>{alwaysOn.error}</FeedEmpty>
            ) : (
              <FeedSkeleton />
            )
          ) : state.feed.length === 0 ? (
            <FeedEmpty>{gt("Cards your bots share show up here.")}</FeedEmpty>
          ) : (
            <ul className="mx-auto flex w-full max-w-(--chat-content-max-width) flex-col gap-4 p-4 pb-8">
              {state.feed.map((item) => (
                <li key={item.id}>
                  <FeedEntry item={item} />
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </SidebarInset>
  );
}

function FeedEntry({ item }: { readonly item: AlwaysOnFeedItem }) {
  const gt = useGT();
  const messages = useMessages();
  const navigate = useNavigate();
  const alwaysOn = useAlwaysOn();
  const commands = useAlwaysOnCommands();
  const bot = alwaysOn.state?.bots.find((candidate) => candidate.id === item.botId) ?? null;
  const { environmentId } = alwaysOn;
  const apps = useWorkspaceAppEntries();
  const launcher = useWorkspaceAppLauncher();
  const app = alwaysOn.appCardsEnabled ? item.card.app : undefined;
  const entry =
    app === undefined || !isSafeAlwaysOnAppPath(app.path)
      ? null
      : resolveOriginAppLabel(apps, app.appId);
  const openChat = async () => {
    if (environmentId === null) return;
    await navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId, threadId: item.threadId },
    });
  };
  return (
    <ProactiveCardView
      card={item.card}
      className="max-w-none"
      metadata={
        <div className="mb-2 flex items-center gap-2 text-xs text-muted-foreground">
          {bot === null ? null : bot.isDefault ? (
            <IconStarFilled className="size-3.5 shrink-0 text-warning" aria-hidden="true" />
          ) : (
            <AlwaysOnBotGlyph icon={bot.icon} className="size-3.5 shrink-0" />
          )}
          <span className="min-w-0 truncate">
            {bot === null
              ? gt("Deleted bot")
              : alwaysOnBotDisplayName(bot, alwaysOn.state?.bots.length ?? 1, {
                  assistant: gt("Assistant"),
                  mainAssistant: gt("Main assistant"),
                })}
          </span>
          <span aria-hidden="true">·</span>
          <time dateTime={item.createdAt}>
            {formatRelativeTimeLabel(item.createdAt, undefined, messages)}
          </time>
          {item.readAt === null ? (
            <span
              role="img"
              aria-label={gt("Unread")}
              className="size-1.5 shrink-0 rounded-full bg-primary"
            />
          ) : null}
          <div className="ms-auto flex items-center gap-0.5">
            <Button size="xs" variant="ghost" onClick={() => void openChat()}>
              {gt("Open chat")}
            </Button>
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label={gt("Dismiss")}
              onClick={() => {
                if (environmentId === null) return;
                void commands.feedAction({
                  environmentId,
                  input: { itemId: item.id, action: "dismiss" },
                });
              }}
            >
              <IconX aria-hidden="true" />
            </Button>
          </div>
        </div>
      }
      appName={entry?.displayName ?? null}
      onOpenApp={
        app === undefined || entry === null || launcher === null || environmentId === null
          ? undefined
          : () => {
              void openChat().then(() =>
                launcher.openApp(entry, app.path, scopeThreadRef(environmentId, item.threadId)),
              );
            }
      }
    />
  );
}

function FeedEmpty({ children }: { readonly children: React.ReactNode }) {
  return (
    <Empty>
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <IconInbox aria-hidden="true" />
        </EmptyMedia>
        <EmptyDescription>{children}</EmptyDescription>
      </EmptyHeader>
      <EmptyContent />
    </Empty>
  );
}

function FeedSkeleton() {
  return (
    <div
      className="mx-auto flex w-full max-w-(--chat-content-max-width) flex-col gap-4 p-4"
      aria-hidden="true"
    >
      {[0, 1, 2].map((index) => (
        <Skeleton key={index} className="h-24 w-full" />
      ))}
    </div>
  );
}
