import type { AlwaysOnBot, AlwaysOnUpsertBotInput, EnvironmentId } from "@t3tools/contracts";
import {
  ALWAYS_ON_AGENT_DISPLAY_NAME,
  alwaysOnBotDisplayName,
} from "@t3tools/shared/alwaysOnPolicy";
import {
  IconDots,
  IconBrain,
  IconInbox,
  IconPencil,
  IconPlus,
  IconStarFilled,
  IconTrash,
} from "@tabler/icons-react";
import { useLocation, useNavigate, useParams } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { useEffect, useState } from "react";

import { requestConfirmDialog } from "../../confirmDialog";
import { cn } from "../../lib/utils";
import { unreadCountForBot, useAlwaysOn, useAlwaysOnCommands } from "../../state/alwaysOn";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { AlwaysOnBotDialog } from "./AlwaysOnBotDialog";
import { AlwaysOnMemoryDialog } from "./AlwaysOnMemoryDialog";
import { AlwaysOnBotGlyph } from "./alwaysOnIcons";
import { useAlwaysOnMemory } from "./useAlwaysOnMemory";
import { useOpenAlwaysOnBot } from "./useOpenAlwaysOnBot";

const ROW_CLASS =
  "flex h-9 w-full cursor-pointer items-center gap-2.5 rounded-md px-2.5 pointer-coarse:pe-10 text-left text-sm text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground aria-[current=page]:bg-sidebar-row-active aria-[current=page]:text-sidebar-foreground";

/** The bots, each a long-running chat, above the thread list. Hidden when Labs turns the assistant off. */
export function AlwaysOnSidebarSection() {
  const gt = useGT();
  const navigate = useNavigate();
  const alwaysOn = useAlwaysOn();
  const commands = useAlwaysOnCommands();
  const params = useParams({ strict: false });
  const pathname = useLocation({ select: (location) => location.pathname });
  const [editor, setEditor] = useState<{ readonly bot: AlwaysOnBot | null } | null>(null);
  const [memoryEnvironment, setMemoryEnvironment] = useState<EnvironmentId | null>(null);
  const { environmentId, state } = alwaysOn;
  const openBot = useOpenAlwaysOnBot(environmentId);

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

  const saveBot = async (input: AlwaysOnUpsertBotInput) => {
    if (environmentId === null) return false;
    const result = await commands.upsertBot({ environmentId, input });
    if (result._tag !== "Success") return false;
    if (input.id === undefined) void openBot(result.value.bot);
    return true;
  };

  const deleteBot = async (bot: AlwaysOnBot) => {
    if (environmentId === null) return;
    const confirmed = await requestConfirmDialog(
      `${gt('Delete "{name}"?', { name: bot.name })}\n${gt("Its chat stays in your threads; its wake times stop.")}`,
      { variant: "destructive" },
    );
    if (confirmed !== true) return;
    await commands.deleteBot({ environmentId, input: { id: bot.id } });
  };

  const unreadTotal = state?.unreadCount ?? 0;
  return (
    <div className="flex flex-col gap-px px-2 pt-1 pb-2" data-testid="always-on-sidebar">
      {defaultBot === null ? (
        <button
          type="button"
          className={ROW_CLASS}
          disabled={alwaysOn.enabled && environmentId !== null && alwaysOn.error === null}
          onClick={() =>
            void navigate({
              to: environmentId === null ? "/settings/connections" : "/settings/labs",
            })
          }
        >
          <IconStarFilled aria-hidden="true" className="size-4 shrink-0 text-warning" />
          <span className="min-w-0 flex-1 truncate">{ALWAYS_ON_AGENT_DISPLAY_NAME}</span>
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
          const name = alwaysOnBotDisplayName(bot);
          return (
            <div key={bot.id} className={cn("group/row relative", !bot.isDefault && "ms-5")}>
              <button
                type="button"
                className={ROW_CLASS}
                aria-current={bot.id === activeBotId ? "page" : undefined}
                onClick={() => void openBot(bot)}
              >
                {bot.isDefault ? (
                  <IconStarFilled aria-hidden="true" className="size-4 shrink-0 text-warning" />
                ) : (
                  <AlwaysOnBotGlyph icon={bot.icon} className="size-4 shrink-0" />
                )}
                <span className="min-w-0 flex-1 truncate">{name}</span>
                {unread > 0 ? (
                  <span
                    role="img"
                    aria-label={gt("{count, plural, one {# new} other {# new}}", { count: unread })}
                    className="mr-1 size-1.5 shrink-0 rounded-full bg-primary pointer-fine:group-hover/row:invisible pointer-fine:group-focus-within/row:invisible"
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
                    <MenuItem onClick={() => setEditor({ bot })}>
                      <IconPencil aria-hidden="true" />
                      {gt("Edit")}
                    </MenuItem>
                    {bot.isDefault ? null : (
                      <MenuItem variant="destructive" onClick={() => void deleteBot(bot)}>
                        <IconTrash aria-hidden="true" />
                        {gt("Delete")}
                      </MenuItem>
                    )}
                  </MenuPopup>
                </Menu>
              </span>
            </div>
          );
        })
      )}
      {expanded && defaultBot !== null ? (
        <div className="ms-5">
          <button
            type="button"
            className={ROW_CLASS}
            onClick={() => void navigate({ to: "/assistant" })}
            aria-current={pathname === "/assistant" ? "page" : undefined}
          >
            <IconInbox aria-hidden="true" className="size-4 shrink-0" />
            <span className="min-w-0 flex-1 truncate">{gt("Updates")}</span>
            {unreadTotal > 0 ? (
              <span
                role="img"
                aria-label={gt("{count, plural, one {# new} other {# new}}", {
                  count: unreadTotal,
                })}
                className="mr-1 size-1.5 shrink-0 rounded-full bg-primary"
              />
            ) : null}
          </button>
          <button type="button" className={ROW_CLASS} onClick={() => setEditor({ bot: null })}>
            <IconPlus aria-hidden="true" className="size-4 shrink-0" />
            <span className="min-w-0 flex-1 truncate">{gt("New agent")}</span>
          </button>
          <button
            type="button"
            className={ROW_CLASS}
            onClick={() => setMemoryEnvironment(environmentId)}
          >
            <IconBrain aria-hidden="true" className="size-4 shrink-0" />
            <span className="min-w-0 flex-1 truncate">{gt("Memory & skills")}</span>
          </button>
        </div>
      ) : null}
      <AlwaysOnBotDialog
        open={editor !== null}
        bot={editor?.bot ?? null}
        onOpenChange={(open) => {
          if (!open) setEditor(null);
        }}
        onSave={saveBot}
      />
      {memoryEnvironment !== null ? (
        <ConnectedMemoryDialog
          key={memoryEnvironment}
          environmentId={memoryEnvironment}
          onClose={() => setMemoryEnvironment(null)}
        />
      ) : null}
    </div>
  );
}

function ConnectedMemoryDialog(props: {
  readonly environmentId: EnvironmentId;
  readonly onClose: () => void;
}) {
  const view = useAlwaysOnMemory(props.environmentId);
  return (
    <AlwaysOnMemoryDialog
      {...view}
      open
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    />
  );
}
