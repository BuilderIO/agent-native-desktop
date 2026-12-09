import {
  SIDEBAR_SECTION_ADD_TRIGGER_CLASS,
  ShellIcon,
  SidebarSectionTitle,
} from "@agent-native/shell";
import { alwaysOnBotDisplayName } from "@t3tools/shared/alwaysOnPolicy";
import { IconCircle, IconDots, IconPlus, IconSettings } from "@tabler/icons-react";
import { useLocation, useNavigate, useParams } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { useEffect } from "react";

import { useUiStateStore } from "../../uiStateStore";

import { cn } from "../../lib/utils";
import { unreadCountForBot, useAlwaysOn, useAlwaysOnCommands } from "../../state/alwaysOn";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { AlwaysOnBotGlyph } from "./alwaysOnIcons";
import { useCreateAssistant } from "./AssistantCreateButton";
import { useOpenAlwaysOnBot } from "./useOpenAlwaysOnBot";

const ROW_CLASS =
  "flex h-8 w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 pointer-coarse:pe-10 text-left text-ui text-sidebar-foreground hover:bg-sidebar-row-hover aria-[current=page]:bg-sidebar-row-active aria-[current=page]:font-emphasis";

/** The Agents section: the bots, each a long-running chat, above the thread list. */
export function AlwaysOnSidebarSection() {
  const gt = useGT();
  const navigate = useNavigate();
  const alwaysOn = useAlwaysOn();
  const commands = useAlwaysOnCommands();
  const params = useParams({ strict: false });
  const pathname = useLocation({ select: (location) => location.pathname });
  const { environmentId, state } = alwaysOn;
  const openBot = useOpenAlwaysOnBot(environmentId);
  const createAssistant = useCreateAssistant();
  const collapsed = useUiStateStore((store) => store.agentsSectionCollapsed);
  const setCollapsed = useUiStateStore((store) => store.setAgentsSectionCollapsed);

  const activeThreadId = typeof params.threadId === "string" ? params.threadId : null;
  const activeBot =
    params.environmentId === environmentId
      ? (state?.bots.find((bot) => bot.threadId !== null && bot.threadId === activeThreadId) ??
        null)
      : null;
  const activeUnread = state && activeBot ? unreadCountForBot(state, activeBot.id) : 0;
  const activeBotId = activeBot?.id ?? null;

  // Reading the chat, however it was reached, is what clears its cards on the server.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the server's read marks in step with the chat on screen
  useEffect(() => {
    if (environmentId === null || activeBotId === null || activeUnread === 0) return;
    void commands.feedAction({ environmentId, input: { botId: activeBotId, action: "read" } });
  }, [commands, environmentId, activeBotId, activeUnread]);

  const defaultBot = alwaysOn.enabled ? (state?.bots.find((bot) => bot.isDefault) ?? null) : null;
  const expanded = activeBot !== null || pathname === "/assistant";
  const bots = defaultBot === null ? [] : expanded ? (state?.bots ?? []) : [defaultBot];

  const unreadTotal = state?.unreadCount ?? 0;
  return (
    <section aria-label={gt("Agents")} className="flex flex-col pt-1.5">
      <SidebarSectionTitle
        label={gt("Agents")}
        divider={false}
        listId="sidebar-agents-list"
        collapsed={collapsed}
        onCollapsedChange={setCollapsed}
        action={
          createAssistant ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    aria-label={gt("New assistant")}
                    className={SIDEBAR_SECTION_ADD_TRIGGER_CLASS}
                    onClick={() => void createAssistant()}
                  >
                    <ShellIcon icon={IconPlus} size={14} />
                  </button>
                }
              />
              <TooltipPopup side="top">{gt("New assistant")}</TooltipPopup>
            </Tooltip>
          ) : null
        }
      />
      <div
        id="sidebar-agents-list"
        hidden={collapsed || undefined}
        className="flex flex-col gap-px px-2 pb-2"
        data-testid="always-on-sidebar"
      >
        {defaultBot === null ? (
          <button
            type="button"
            className={ROW_CLASS}
            disabled={alwaysOn.enabled && environmentId !== null && alwaysOn.error === null}
            onClick={() =>
              void (environmentId === null
                ? navigate({ to: "/settings/connections" })
                : navigate({
                    to: "/settings/threads",
                    search: { machine: environmentId },
                    hash: "always-on-agent",
                  }))
            }
          >
            <ShellIcon icon={IconCircle} className="shrink-0 text-icon" />
            <span className="min-w-0 flex-1 truncate">{gt("Assistant")}</span>
          </button>
        ) : (
          bots.map((bot) => {
            const unread = bot.isDefault
              ? expanded
                ? 0
                : unreadTotal
              : state === null
                ? 0
                : unreadCountForBot(state, bot.id);
            const name = alwaysOnBotDisplayName(bot, state?.bots.length ?? 1, {
              assistant: gt("Assistant"),
              mainAssistant: gt("Main assistant"),
            });
            return (
              <div key={bot.id} className={cn("group/row relative", !bot.isDefault && "ms-5")}>
                <button
                  type="button"
                  className={ROW_CLASS}
                  aria-current={bot.id === activeBotId ? "page" : undefined}
                  onClick={() => void openBot(bot)}
                >
                  {bot.isDefault ? (
                    <ShellIcon icon={IconCircle} className="shrink-0 text-icon" />
                  ) : (
                    <AlwaysOnBotGlyph icon={bot.icon} className="size-4 shrink-0" />
                  )}
                  <span className="min-w-0 flex-1 truncate">{name}</span>
                  {unread > 0 ? (
                    <span
                      role="img"
                      aria-label={gt("{count, plural, one {# new} other {# new}}", {
                        count: unread,
                      })}
                      className="mr-1 size-1.5 shrink-0 rounded-full bg-working pointer-fine:group-hover/row:invisible pointer-fine:group-focus-within/row:invisible"
                    />
                  ) : null}
                </button>
                <span className="absolute top-1/2 right-1.5 -translate-y-1/2 pointer-fine:opacity-0 pointer-fine:group-hover/row:opacity-100 pointer-fine:focus-within:opacity-100 pointer-fine:has-[[data-popup-open]]:opacity-100">
                  <Menu>
                    <MenuTrigger
                      render={
                        <Button
                          variant="ghost-muted"
                          size="icon-xs"
                          aria-label={gt("{name} options", { name })}
                        />
                      }
                    >
                      <IconDots aria-hidden="true" />
                    </MenuTrigger>
                    <MenuPopup align="end">
                      <MenuItem onClick={() => void navigate({ to: "/settings/assistants" })}>
                        <IconSettings aria-hidden="true" />
                        {gt("Manage assistants")}
                      </MenuItem>
                    </MenuPopup>
                  </Menu>
                </span>
              </div>
            );
          })
        )}
      </div>
    </section>
  );
}
