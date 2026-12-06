import { useAtomValue } from "@effect/atom-react";
import {
  ALWAYS_ON_BOT_NAME_MAX,
  AlwaysOnBotApp,
  deriveAlwaysOnBotHandle,
  AlwaysOnBotHandle,
} from "@t3tools/contracts";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { T, useGT } from "gt-react";
import { PlusIcon } from "lucide-react";
import { useId, useState } from "react";

import { BOT_APPS, BotAvatar } from "../components/alwaysOn/botAppearance";
import {
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
} from "../components/settings/settingsLayout";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Radio, RadioGroup } from "../components/ui/radio-group";
import { Spinner } from "../components/ui/spinner";
import { useAlwaysOn, useAlwaysOnCommands } from "../state/alwaysOn";
import { serverEnvironment } from "../state/server";

const isBotApp = Schema.is(AlwaysOnBotApp);
const isBotHandle = Schema.is(AlwaysOnBotHandle);

export const Route = createFileRoute("/_chat/settings/assistants_/connect")({
  validateSearch: (search: Record<string, unknown>) => ({
    app: isBotApp(search.app) ? search.app : undefined,
    slug: isBotHandle(search.slug) ? search.slug : undefined,
    name:
      typeof search.name === "string"
        ? search.name.trim().slice(0, ALWAYS_ON_BOT_NAME_MAX)
        : undefined,
  }),
  component: ConnectAssistantRoute,
});

function ConnectAssistantRoute() {
  const { app, name, slug } = Route.useSearch();
  const gt = useGT();

  return (
    <SettingsPageContainer>
      {app ? (
        <ConnectAssistantPicker
          key={JSON.stringify([app, name, slug])}
          app={app}
          suggestedName={name || slug || ""}
        />
      ) : (
        <SettingsSection title={gt("Invalid assistant link")}>
          <SettingsRow title={gt("Open a new connect link from Slack, Notion, or Mail.")} />
        </SettingsSection>
      )}
      {app ? null : (
        <div className="flex justify-end">
          <CancelConnect />
        </div>
      )}
    </SettingsPageContainer>
  );
}

function CancelConnect() {
  return (
    <Button variant="ghost" render={<Link to="/settings/assistants" />}>
      <T>Cancel</T>
    </Button>
  );
}

function ConnectAssistantPicker({
  app,
  suggestedName,
}: {
  readonly app: AlwaysOnBotApp;
  readonly suggestedName: string;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const { environmentId, enabled, state, error } = useAlwaysOn();
  const { configureBotConnection, upsertBot } = useAlwaysOnCommands();
  const canConnect = useAtomValue(
    serverEnvironment.configureAlwaysOnBotConnection.permissionAtom(environmentId),
  );
  const canCreate = useAtomValue(serverEnvironment.upsertAlwaysOnBot.permissionAtom(environmentId));
  const fieldId = useId();
  const [selection, setSelection] = useState("");
  const [name, setName] = useState(suggestedName);
  const [pending, setPending] = useState(false);
  const { name: appName, icon: AppIcon } = BOT_APPS[app];
  const title = gt("Connect an assistant to {app}", { app: appName });
  const creating = selection === "new";
  const selectedBot = state?.bots.find((bot) => bot.id === selection);
  const ready = enabled && environmentId !== null && state !== null;
  const canCreateSelection = creating && canCreate && name.trim() !== "";
  const existingId = !creating && canConnect ? selectedBot?.id : undefined;
  const canSubmit = ready && (canCreateSelection || existingId !== undefined);

  const connect = async () => {
    if (!ready || pending || (!canCreateSelection && existingId === undefined)) return;
    setPending(true);
    const result =
      existingId === undefined
        ? await upsertBot({
            environmentId,
            input: {
              name: name.trim(),
              icon: "bot",
              instructions: "",
              proactive: false,
              wakes: [],
              allowTeammateMentions: false,
              connectApp: app,
            },
          })
        : await configureBotConnection({
            environmentId,
            input: { id: existingId, connection: { app, connected: true } },
          });
    if (result._tag === "Success") await navigate({ to: "/settings/assistants", replace: true });
    setPending(false);
  };

  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        void connect();
      }}
    >
      <SettingsSection title={title} icon={<AppIcon className="size-4 text-muted-foreground" />}>
        {!enabled ? (
          <SettingsRow title={gt("Turn on Assistant to connect an app.")}>
            <Button
              size="sm"
              variant="outline"
              render={
                <Link
                  to="/settings/threads"
                  search={{ machine: environmentId ?? undefined }}
                  hash={environmentId === null ? "" : "always-on-agent"}
                />
              }
            >
              <T>Open settings</T>
            </Button>
          </SettingsRow>
        ) : !ready ? (
          <SettingsRow
            title={
              error ??
              (environmentId === null
                ? gt("Connect to an environment to manage assistants.")
                : gt("Loading assistants…"))
            }
          >
            {environmentId !== null && !error ? <Spinner aria-hidden /> : null}
          </SettingsRow>
        ) : (
          <RadioGroup
            aria-label={title}
            value={selection}
            onValueChange={(value) => setSelection(String(value))}
            disabled={pending}
            variant="rows"
          >
            {state.bots.map((bot) => (
              <label
                key={bot.id}
                className="flex cursor-pointer items-center gap-3 rounded-[inherit] px-3 py-2.5 hover:bg-accent/30 has-[[data-checked][role=radio]]:bg-accent/40 sm:px-4"
              >
                <BotAvatar bot={bot} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">{bot.name}</span>
                  <span className="block truncate text-xs text-muted-foreground">
                    @{bot.handle ?? deriveAlwaysOnBotHandle(bot.name)}
                  </span>
                </span>
                <Radio value={bot.id} aria-label={bot.name} disabled={!canConnect} />
              </label>
            ))}
            <label className="flex cursor-pointer items-center gap-3 rounded-[inherit] px-3 py-2.5 hover:bg-accent/30 has-[[data-checked][role=radio]]:bg-accent/40 sm:px-4">
              <span className="grid size-9 shrink-0 place-items-center rounded-full border border-dashed text-muted-foreground">
                <PlusIcon aria-hidden className="size-4" />
              </span>
              <span id={`${fieldId}-new`} className="min-w-0 flex-1 text-sm font-medium">
                <T>Create new assistant</T>
              </span>
              <Radio value="new" aria-labelledby={`${fieldId}-new`} disabled={!canCreate} />
            </label>
          </RadioGroup>
        )}
        {ready && creating ? (
          <div className="space-y-1.5 px-3 py-3 sm:px-4">
            <label htmlFor={fieldId} className="text-sm font-medium">
              <T>Assistant name</T>
            </label>
            <Input
              id={fieldId}
              maxLength={ALWAYS_ON_BOT_NAME_MAX}
              autoComplete="off"
              value={name}
              disabled={pending}
              onChange={(event) => setName(event.target.value)}
            />
          </div>
        ) : null}
      </SettingsSection>
      <div className="flex justify-end gap-2">
        <CancelConnect />
        <Button type="submit" disabled={!canSubmit || pending}>
          <T>Connect</T>
        </Button>
      </div>
    </form>
  );
}
