import {
  ShellIcon,
  SidebarSectionTitle,
  SIDEBAR_SECTION_ADD_TRIGGER_CLASS,
} from "@agent-native/shell";
import { useAtom } from "@effect/atom-react";
import { alwaysOnBotDisplayName } from "@t3tools/shared/alwaysOnPolicy";
import { IconCircle, IconDots, IconPlus, IconSettings } from "@tabler/icons-react";
import { useParams } from "@tanstack/react-router";
import { useGT, plural, part } from "gt-react";
import { useEffect } from "react";

import { unreadCountForBot, useAlwaysOn, useAlwaysOnCommands } from "../../state/alwaysOn";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { AlwaysOnBotGlyph } from "./alwaysOnIcons";
import { AlwaysOnBotDialog } from "./AlwaysOnBotDialog";
import { assistantEditorAtom } from "./useCreateAssistant";
import { isSidebarAssistantVisible } from "./assistantVisibility";
import { useOpenAlwaysOnBot } from "./useOpenAlwaysOnBot";

const ROW_CLASS =
  "flex h-8 w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 pointer-coarse:pe-10 text-left text-ui text-sidebar-foreground hover:bg-sidebar-row-hover aria-[current=page]:bg-sidebar-row-active aria-[current=page]:font-emphasis";

export { isSidebarAssistantVisible };

export function AlwaysOnSidebarSection({
  onNewAssistant,
}: {
  onNewAssistant?: (() => void) | null;
}) {
  const gt = useGT();
  const alwaysOn = useAlwaysOn();
  const commands = useAlwaysOnCommands();
  const params = useParams({ strict: false });
  const { environmentId, state } = alwaysOn;
  const openBot = useOpenAlwaysOnBot(environmentId);
  const [editor, setEditor] = useAtom(assistantEditorAtom);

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

  if (environmentId === null || state === null) return null;
  const bots = state.bots.filter((bot) => isSidebarAssistantVisible(bot, alwaysOn.enabled));

  const dialog =
    editor?.environmentId === environmentId ? (
      <AlwaysOnBotDialog
        open
        bot={editor.bot}
        onOpenChange={(open) => {
          if (!open) setEditor(null);
        }}
        onSave={async (input) =>
          (await commands.upsertBot({ environmentId, input }))._tag === "Success"
        }
      />
    ) : null;
  if (bots.length === 0) return dialog;

  return (
    <section aria-label={gt`Assistants`} data-testid="always-on-sidebar">
      <SidebarSectionTitle
        label={gt`Assistants`}
        action={
          onNewAssistant ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    aria-label={gt`New assistant`}
                    className={SIDEBAR_SECTION_ADD_TRIGGER_CLASS}
                    onClick={onNewAssistant}
                  />
                }
              >
                <ShellIcon icon={IconPlus} size={14} />
              </TooltipTrigger>
              <TooltipPopup side="top">{gt`New assistant`}</TooltipPopup>
            </Tooltip>
          ) : null
        }
      />
      <div className="flex flex-col gap-px px-2 pb-1">
        {bots.map((bot) => {
          const unread = unreadCountForBot(state, bot.id);
          const name = alwaysOnBotDisplayName(bot, bots.length, {
            assistant: gt`Assistant`,
            mainAssistant: gt`Main assistant`,
          });
          return (
            <div key={bot.id} className="group/row relative">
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
                    aria-label={gt`${plural({ count: unread }, { one: part`${{ count: unread }} new`, other: part`${{ count: unread }} new` })}`}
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
                        aria-label={gt`${{ name }} options`}
                      />
                    }
                  >
                    <IconDots aria-hidden="true" />
                  </MenuTrigger>
                  <MenuPopup align="end">
                    <MenuItem onClick={() => setEditor({ environmentId, bot })}>
                      <IconSettings aria-hidden="true" />
                      {gt`Edit assistant`}
                    </MenuItem>
                  </MenuPopup>
                </Menu>
              </span>
            </div>
          );
        })}
      </div>
      {dialog}
    </section>
  );
}
