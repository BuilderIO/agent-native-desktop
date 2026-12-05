import { useAtomValue } from "@effect/atom-react";
import {
  deriveAlwaysOnBotHandle,
  type AlwaysOnBot,
  type AlwaysOnBotConnectionInput,
  type AlwaysOnUpsertBotInput,
  type EnvironmentId,
} from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import { ArrowUpRightIcon, EllipsisIcon, PencilIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { requestConfirmDialog } from "../../confirmDialog";
import { useAlwaysOn, useAlwaysOnCommands } from "../../state/alwaysOn";
import { serverEnvironment } from "../../state/server";
import { SettingsRow, SettingsSection } from "../settings/settingsLayout";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";
import { AlwaysOnBotDialog } from "./AlwaysOnBotDialog";
import { BOT_APPS, BOT_APP_IDS, BotAvatar } from "./botAppearance";
import { useOpenAlwaysOnBot } from "./useOpenAlwaysOnBot";

export function AssistantConnectionsSettings() {
  const gt = useGT();
  const { environmentId, enabled, state, error } = useAlwaysOn();
  const commands = useAlwaysOnCommands();
  const [editor, setEditor] = useState<{ bot: AlwaysOnBot | null } | null>(null);
  const canSave = useAtomValue(serverEnvironment.upsertAlwaysOnBot.permissionAtom(environmentId));
  const save = async (input: AlwaysOnUpsertBotInput) => {
    if (environmentId === null) return false;
    return (await commands.upsertBot({ environmentId, input }))._tag === "Success";
  };

  if (environmentId === null) return null;

  return (
    <SettingsSection
      id="local-assistants"
      title={gt("Local assistants")}
      headerAction={
        enabled && state && canSave ? (
          <Button size="sm" variant="outline" onClick={() => setEditor({ bot: null })}>
            <PlusIcon aria-hidden />
            <T>New assistant</T>
          </Button>
        ) : null
      }
    >
      {!enabled ? (
        <SettingsRow
          title={gt("Assistant is off")}
          description={gt("Turn on Assistant to manage connections.")}
        >
          <Button size="sm" variant="outline" render={<Link to="/settings/labs" />}>
            <T>Open Labs</T>
          </Button>
        </SettingsRow>
      ) : state === null ? (
        <SettingsRow title={error ?? gt("Loading assistants…")}>
          {error === null ? <Spinner aria-hidden /> : null}
        </SettingsRow>
      ) : state.bots.length === 0 ? (
        <SettingsRow
          title={gt("No assistants yet")}
          description={gt(
            "Create an assistant to give it a handle and connect your workspace apps.",
          )}
        />
      ) : (
        state.bots.map((bot) => (
          <AssistantConnectionCard
            key={bot.id}
            bot={bot}
            environmentId={environmentId}
            onEdit={canSave ? () => setEditor({ bot }) : undefined}
          />
        ))
      )}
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
    </SettingsSection>
  );
}

function AssistantConnectionCard({
  bot,
  environmentId,
  onEdit,
}: {
  readonly bot: AlwaysOnBot;
  readonly environmentId: EnvironmentId;
  readonly onEdit: (() => void) | undefined;
}) {
  const gt = useGT();
  const commands = useAlwaysOnCommands();
  const openBot = useOpenAlwaysOnBot(environmentId);
  const canConfigure = useAtomValue(
    serverEnvironment.configureAlwaysOnBotConnection.permissionAtom(environmentId),
  );
  const canDelete = useAtomValue(serverEnvironment.deleteAlwaysOnBot.permissionAtom(environmentId));
  const canOpen = useAtomValue(serverEnvironment.ensureAlwaysOnBot.permissionAtom(environmentId));
  const [pending, setPending] = useState(false);
  const handle = bot.handle ?? deriveAlwaysOnBotHandle(bot.name);
  const setConnection = async (input: Omit<AlwaysOnBotConnectionInput, "id">) => {
    setPending(true);
    try {
      await commands.configureBotConnection({ environmentId, input: { id: bot.id, ...input } });
    } finally {
      setPending(false);
    }
  };
  const remove = async () => {
    if (
      await requestConfirmDialog(
        `${gt('Delete "{name}"?', { name: bot.name })}\n${gt("Its chat stays in your threads. Its app connections and wake times are removed.")}`,
        { variant: "destructive" },
      )
    ) {
      await commands.deleteBot({ environmentId, input: { id: bot.id } });
    }
  };

  return (
    <article aria-label={bot.name} className="space-y-4 px-3 py-4 sm:px-4">
      <div className="flex flex-wrap items-center gap-2">
        <BotAvatar bot={bot} />
        <div className="min-w-24 flex-1">
          <h3 className="truncate text-sm font-semibold">{bot.name}</h3>
          <p className="truncate text-xs text-muted-foreground">@{handle}</p>
        </div>
        {canOpen || bot.threadId !== null ? (
          <Button size="sm" variant="outline" onClick={() => void openBot(bot)}>
            <T>Open bot thread</T>
            <ArrowUpRightIcon aria-hidden />
          </Button>
        ) : null}
        {onEdit || (canDelete && !bot.isDefault) ? (
          <Menu>
            <MenuTrigger
              render={
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label={gt("{name} options", { name: bot.name })}
                />
              }
            >
              <EllipsisIcon aria-hidden />
            </MenuTrigger>
            <MenuPopup align="end">
              {onEdit ? (
                <MenuItem onClick={onEdit}>
                  <PencilIcon aria-hidden />
                  <T>Edit</T>
                </MenuItem>
              ) : null}
              {canDelete && !bot.isDefault ? (
                <MenuItem variant="destructive" onClick={() => void remove()}>
                  <Trash2Icon aria-hidden />
                  <T>Delete</T>
                </MenuItem>
              ) : null}
            </MenuPopup>
          </Menu>
        ) : null}
      </div>

      <div className="space-y-2">
        <h4 className="text-xs font-medium text-muted-foreground">
          <T>Connected apps</T>
        </h4>
        <div className="flex flex-wrap gap-2">
          {BOT_APP_IDS.map((app) => {
            const { icon: Icon, name } = BOT_APPS[app];
            const connected = bot.connectedApps?.includes(app) ?? false;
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
                {connected ? (
                  <Badge variant="success" size="sm">
                    <T>Connected</T>
                  </Badge>
                ) : (
                  <PlusIcon aria-hidden />
                )}
              </Button>
            );
          })}
        </div>
      </div>

      <label className="flex w-fit items-center gap-2.5 text-sm">
        <Switch
          size="sm"
          checked={bot.allowTeammateMentions ?? true}
          disabled={!canConfigure || pending}
          onCheckedChange={(checked) => void setConnection({ allowTeammateMentions: checked })}
        />
        <T>Allow teammates to @mention</T>
      </label>
    </article>
  );
}
