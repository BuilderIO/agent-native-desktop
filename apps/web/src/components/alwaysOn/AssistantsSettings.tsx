import { useAtomValue } from "@effect/atom-react";
import {
  deriveAlwaysOnBotHandle,
  type AlwaysOnBot,
  type AlwaysOnUpsertBotInput,
  type EnvironmentId,
} from "@t3tools/contracts";
import { Navigate } from "@tanstack/react-router";
import { ArrowUpRightIcon, ChevronDownIcon, PlusIcon } from "lucide-react";
import { T, useGT } from "gt-react";
import { useId, useState } from "react";

import { requestConfirmDialog } from "../../confirmDialog";
import { useAlwaysOn, useAlwaysOnCommands } from "../../state/alwaysOn";
import { serverEnvironment } from "../../state/server";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "../settings/settingsLayout";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { AlwaysOnBotDialog } from "./AlwaysOnBotDialog";
import { BotAvatar } from "./botAppearance";
import { useOpenAlwaysOnBot } from "./useOpenAlwaysOnBot";

export function AssistantsSettings() {
  const gt = useGT();
  const { environmentId, enabled, state, error } = useAlwaysOn();
  const { upsertBot } = useAlwaysOnCommands();
  const [editor, setEditor] = useState<{ bot: AlwaysOnBot | null } | null>(null);
  const canSave = useAtomValue(serverEnvironment.upsertAlwaysOnBot.permissionAtom(environmentId));
  const save = async (input: AlwaysOnUpsertBotInput) => {
    if (environmentId === null) return false;
    return (await upsertBot({ environmentId, input }))._tag === "Success";
  };

  if (!enabled) {
    return (
      <Navigate
        to="/settings/threads"
        search={{ machine: environmentId ?? undefined }}
        hash={environmentId === null ? "" : "always-on-agent"}
        replace
      />
    );
  }

  return (
    <SettingsPageContainer searchTargetFallbacks={{ "local-assistants": "assistants" }}>
      <SettingsSection
        id="assistants"
        title={gt("Assistants")}
        hideTitle
        headerAction={
          state && canSave ? (
            <Button size="sm" variant="outline" onClick={() => setEditor({ bot: null })}>
              <PlusIcon aria-hidden />
              {gt("New assistant")}
            </Button>
          ) : null
        }
      >
        {environmentId === null ? (
          <SettingsRow title={gt("Connect to an environment to manage assistants.")} />
        ) : state === null ? (
          <SettingsRow title={error ?? gt("Loading assistants…")}>
            {error === null ? <Spinner aria-hidden /> : null}
          </SettingsRow>
        ) : state.bots.length === 0 ? (
          <SettingsRow title={gt("No assistants yet")} />
        ) : (
          state.bots.map((bot) => (
            <AssistantRow
              key={bot.id}
              bot={bot}
              environmentId={environmentId}
              canSave={canSave}
              onEdit={canSave ? () => setEditor({ bot }) : undefined}
            />
          ))
        )}
      </SettingsSection>
      {editor ? (
        <AlwaysOnBotDialog
          open
          bot={editor.bot}
          onOpenChange={(open) => {
            if (!open) setEditor(null);
          }}
          onSave={save}
        />
      ) : null}
    </SettingsPageContainer>
  );
}

function AssistantRow({
  bot,
  environmentId,
  canSave,
  onEdit,
}: {
  readonly bot: AlwaysOnBot;
  readonly environmentId: EnvironmentId;
  readonly canSave: boolean;
  readonly onEdit: (() => void) | undefined;
}) {
  const gt = useGT();
  const { upsertBot, deleteBot } = useAlwaysOnCommands();
  const openBot = useOpenAlwaysOnBot(environmentId);
  const canDelete = useAtomValue(serverEnvironment.deleteAlwaysOnBot.permissionAtom(environmentId));
  const canOpen = useAtomValue(serverEnvironment.ensureAlwaysOnBot.permissionAtom(environmentId));
  const sharingId = useId();
  const [pending, setPending] = useState(false);
  const handle = bot.handle ?? deriveAlwaysOnBotHandle(bot.name);
  const shared = bot.allowTeammateMentions === true;

  const setShared = async (allowTeammateMentions: boolean) => {
    setPending(true);
    await upsertBot({ environmentId, input: { id: bot.id, allowTeammateMentions } }).finally(() =>
      setPending(false),
    );
  };

  const remove = async () => {
    if (
      await requestConfirmDialog(
        `${gt('Delete "{name}"?', { name: bot.name })}\n${gt("Its chat stays in your threads; its wake times stop.")}`,
        { variant: "destructive" },
      )
    ) {
      await deleteBot({ environmentId, input: { id: bot.id } });
    }
  };

  return (
    <Collapsible render={<article aria-label={bot.name} />}>
      <div className="flex items-center gap-2 px-3 py-3 sm:px-4">
        <div className="flex min-w-0 flex-1 items-center gap-2.5">
          <BotAvatar bot={bot} />
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className="min-w-0 truncate text-sm font-medium">{bot.name}</span>
              {shared ? null : (
                <Badge size="sm" variant="secondary">
                  <T>Private</T>
                </Badge>
              )}
            </div>
            <div className="truncate text-xs text-muted-foreground">@{handle}</div>
          </div>
        </div>
        {canOpen || bot.threadId !== null ? (
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  size="sm"
                  variant="ghost-muted"
                  aria-label={gt("Open thread")}
                  onClick={() => void openBot(bot)}
                />
              }
            >
              <ArrowUpRightIcon aria-hidden />
              <span className="hidden sm:inline">{gt("Open thread")}</span>
            </TooltipTrigger>
            <TooltipPopup>{gt("Open thread")}</TooltipPopup>
          </Tooltip>
        ) : null}
        <CollapsibleTrigger
          className="group"
          aria-label={gt("{name} options", { name: bot.name })}
          render={<Button size="icon-sm" variant="ghost-muted" />}
        >
          <ChevronDownIcon
            aria-hidden
            className="transition-transform group-data-panel-open:rotate-180 motion-reduce:transition-none"
          />
        </CollapsibleTrigger>
      </div>
      <CollapsiblePanel>
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3 border-t border-border/50 px-3 py-3 sm:px-4 sm:ps-15.5">
          <div className="flex items-center gap-2.5">
            <Switch
              size="sm"
              id={sharingId}
              checked={shared}
              disabled={!canSave || pending}
              aria-labelledby={`${sharingId}-label`}
              aria-describedby={`${sharingId}-description`}
              onCheckedChange={(checked) => void setShared(checked)}
            />
            <div className="flex flex-col gap-0.5">
              <label id={`${sharingId}-label`} htmlFor={sharingId} className="text-sm font-medium">
                <T>Shared</T>
              </label>
              <span id={`${sharingId}-description`} className="text-xs text-muted-foreground">
                {shared
                  ? gt("Teammates can @mention in shared spaces.")
                  : gt("Only you can @mention.")}
              </span>
            </div>
          </div>
          {onEdit || (canDelete && !bot.isDefault) ? (
            <div className="flex items-center gap-1.5">
              {onEdit ? (
                <Button size="sm" variant="outline" onClick={onEdit}>
                  {gt("Edit")}
                </Button>
              ) : null}
              {canDelete && !bot.isDefault ? (
                <Button size="sm" variant="ghost-destructive" onClick={() => void remove()}>
                  {gt("Delete")}
                </Button>
              ) : null}
            </div>
          ) : null}
        </div>
      </CollapsiblePanel>
    </Collapsible>
  );
}
