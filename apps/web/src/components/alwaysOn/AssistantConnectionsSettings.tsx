import { useAtomValue } from "@effect/atom-react";
import {
  deriveAlwaysOnBotHandle,
  type AlwaysOnBot,
  type AlwaysOnBotConnectionInput,
  type AlwaysOnUpsertBotInput,
  type EnvironmentId,
} from "@t3tools/contracts";
import { Navigate } from "@tanstack/react-router";
import {
  ArrowUpRightIcon,
  CheckIcon,
  ChevronDownIcon,
  PencilIcon,
  PlusIcon,
  Trash2Icon,
} from "lucide-react";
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
import { BOT_APPS, BOT_APP_IDS, BotAvatar } from "./botAppearance";
import { useOpenAlwaysOnBot } from "./useOpenAlwaysOnBot";

export function AssistantConnectionsSettings() {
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
              <T>New assistant</T>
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
  onEdit,
}: {
  readonly bot: AlwaysOnBot;
  readonly environmentId: EnvironmentId;
  readonly onEdit: (() => void) | undefined;
}) {
  const gt = useGT();
  const { configureBotConnection, deleteBot } = useAlwaysOnCommands();
  const openBot = useOpenAlwaysOnBot(environmentId);
  const canConfigure = useAtomValue(
    serverEnvironment.configureAlwaysOnBotConnection.permissionAtom(environmentId),
  );
  const canDelete = useAtomValue(serverEnvironment.deleteAlwaysOnBot.permissionAtom(environmentId));
  const canOpen = useAtomValue(serverEnvironment.ensureAlwaysOnBot.permissionAtom(environmentId));
  const sharingId = useId();
  const [pending, setPending] = useState(false);
  const handle = bot.handle ?? deriveAlwaysOnBotHandle(bot.name);
  const connectedApps = BOT_APP_IDS.filter((app) => bot.connectedApps?.includes(app));
  const shared = bot.allowTeammateMentions === true;
  const showThread = canOpen || bot.threadId !== null;
  const setConnection = async (input: Omit<AlwaysOnBotConnectionInput, "id">) => {
    setPending(true);
    await configureBotConnection({ environmentId, input: { id: bot.id, ...input } });
    setPending(false);
  };
  const remove = async () => {
    if (
      await requestConfirmDialog(
        `${gt('Delete "{name}"?', { name: bot.name })}\n${gt("Its chat stays in your threads. Its app connections and wake times are removed.")}`,
        { variant: "destructive" },
      )
    ) {
      await deleteBot({ environmentId, input: { id: bot.id } });
    }
  };

  return (
    <Collapsible render={<article aria-label={bot.name} />}>
      <div className="relative">
        <CollapsibleTrigger className="group grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2 rounded-[inherit] px-3 py-3 text-start outline-none hover:bg-accent/30 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:flex sm:px-4">
          <span className="flex min-w-0 items-center gap-2.5 sm:flex-1">
            <BotAvatar bot={bot} />
            <span className="min-w-0">
              <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className="min-w-0 truncate text-sm font-medium">{bot.name}</span>
                {shared ? null : (
                  <Badge size="sm" variant="secondary">
                    <T>Private</T>
                  </Badge>
                )}
              </span>
              <span className="block truncate text-xs text-muted-foreground">@{handle}</span>
            </span>
          </span>
          {connectedApps.length > 0 ? (
            <span className="col-start-1 row-start-2 flex flex-wrap items-center gap-1.5 ps-11.5 sm:p-0">
              {connectedApps.map((app) => {
                const { icon: Icon, name } = BOT_APPS[app];
                return (
                  <Badge key={app} variant="secondary">
                    <Icon aria-hidden />
                    {name}
                  </Badge>
                );
              })}
            </span>
          ) : null}
          <span className="col-start-2 row-start-1 flex items-center">
            {showThread ? <span aria-hidden className="w-9" /> : null}
            <ChevronDownIcon
              aria-hidden
              className="size-4 text-muted-foreground transition-transform group-data-panel-open:rotate-180 motion-reduce:transition-none"
            />
          </span>
        </CollapsibleTrigger>
        {showThread ? (
          <div className="absolute top-4.5 end-9 sm:end-10">
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    size="icon-sm"
                    variant="ghost-muted"
                    aria-label={gt("Open thread")}
                    onClick={() => void openBot(bot)}
                  />
                }
              >
                <ArrowUpRightIcon aria-hidden />
              </TooltipTrigger>
              <TooltipPopup>{gt("Open thread")}</TooltipPopup>
            </Tooltip>
          </div>
        ) : null}
      </div>
      <CollapsiblePanel>
        <div className="space-y-3 border-t border-border/50 px-3 py-3 sm:px-4 sm:ps-15.5">
          <div className="flex flex-wrap gap-1.5">
            {BOT_APP_IDS.map((app) => {
              const { icon: Icon, name } = BOT_APPS[app];
              const connected = connectedApps.includes(app);
              return (
                <Button
                  key={app}
                  size="sm"
                  variant={connected ? "secondary" : "outline"}
                  disabled={!canConfigure || pending}
                  aria-pressed={connected}
                  aria-label={
                    connected
                      ? gt("Disconnect {app}", { app: name })
                      : gt("Connect {app}", { app: name })
                  }
                  onClick={() => void setConnection({ connection: { app, connected: !connected } })}
                >
                  <Icon aria-hidden />
                  {name}
                  {connected ? <CheckIcon aria-hidden /> : <PlusIcon aria-hidden />}
                </Button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <Switch
              size="sm"
              id={sharingId}
              checked={shared}
              disabled={!canConfigure || pending}
              aria-labelledby={`${sharingId}-label`}
              aria-describedby={`${sharingId}-description`}
              onCheckedChange={(checked) => void setConnection({ allowTeammateMentions: checked })}
            />
            <label id={`${sharingId}-label`} htmlFor={sharingId} className="text-sm font-medium">
              <T>Shared</T>
            </label>
            <span id={`${sharingId}-description`} className="text-xs text-muted-foreground">
              {shared
                ? gt("Teammates can @mention in Slack and Notion.")
                : gt("Only you can @mention.")}
            </span>
          </div>

          {onEdit || (canDelete && !bot.isDefault) ? (
            <div className="flex flex-wrap items-center gap-1.5">
              {onEdit ? (
                <Button size="sm" variant="outline" onClick={onEdit}>
                  <PencilIcon aria-hidden />
                  <T>Edit</T>
                </Button>
              ) : null}
              {canDelete && !bot.isDefault ? (
                <Button size="sm" variant="ghost-destructive" onClick={() => void remove()}>
                  <Trash2Icon aria-hidden />
                  <T>Delete</T>
                </Button>
              ) : null}
            </div>
          ) : null}
        </div>
      </CollapsiblePanel>
    </Collapsible>
  );
}
