import {
  ALWAYS_ON_BOT_NAME_MAX,
  AlwaysOnBotApp,
  AlwaysOnBotHandle,
  deriveAlwaysOnBotHandle,
  type AlwaysOnBotId,
} from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { T, useGT } from "gt-react";
import { PlusIcon } from "lucide-react";
import { useState } from "react";

import { BOT_APPS, BotAvatar } from "../components/alwaysOn/botAppearance";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Spinner } from "../components/ui/spinner";
import { StandalonePage, StandalonePageHeader } from "../components/ui/standalone-page";
import { Switch } from "../components/ui/switch";
import { useAlwaysOn, useAlwaysOnCommands } from "../state/alwaysOn";
import { serverEnvironment } from "../state/server";

const isBotApp = Schema.is(AlwaysOnBotApp);
const isBotHandle = Schema.is(AlwaysOnBotHandle);

export const Route = createFileRoute("/connect-bot")({
  validateSearch: (search: Record<string, unknown>) => ({
    app: isBotApp(search.app) ? search.app : undefined,
    slug: isBotHandle(search.slug) ? search.slug : undefined,
    name:
      typeof search.name === "string"
        ? search.name.trim().slice(0, ALWAYS_ON_BOT_NAME_MAX)
        : undefined,
  }),
  component: ConnectBotRoute,
});

function ConnectBotRoute() {
  const { app, name, slug } = Route.useSearch();
  const { authGateState } = Route.useRouteContext();
  const gt = useGT();

  if (!app) {
    return (
      <StandalonePage>
        <StandalonePageHeader
          title={gt("Invalid assistant link")}
          description={gt("Open a new connect link from Slack, Notion, or Mail.")}
        />
        <BackToConnections />
      </StandalonePage>
    );
  }
  if (authGateState.status !== "authenticated" && authGateState.status !== "hosted-static") {
    return (
      <StandalonePage>
        <StandalonePageHeader
          title={gt("Connect a local assistant")}
          description={gt(
            "Open this link in the desktop app or pair this browser with your environment.",
          )}
        />
        <Button className="mt-5" render={<Link to="/pair" />}>
          <T>Pair this browser</T>
        </Button>
      </StandalonePage>
    );
  }
  return (
    <ConnectBotPicker
      key={JSON.stringify([app, name, slug])}
      app={app}
      suggestedName={name || slug || ""}
    />
  );
}

function BackToConnections() {
  return (
    <div className="mt-5 flex justify-end">
      <Button
        variant="ghost"
        size="sm"
        render={<Link to="/settings/connections" hash="local-assistants" />}
      >
        <T>Cancel</T>
      </Button>
    </div>
  );
}

function ConnectBotPicker({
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
  const [allowTeammateMentions, setAllowTeammateMentions] = useState(true);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState(suggestedName);
  const [pending, setPending] = useState(false);
  const appName = BOT_APPS[app].name;

  const connect = async (id?: AlwaysOnBotId) => {
    if (environmentId === null || pending) return;
    setPending(true);
    const connection =
      id === undefined
        ? upsertBot({
            environmentId,
            input: {
              name: name.trim(),
              icon: "bot",
              instructions: "",
              proactive: false,
              wakes: [],
              allowTeammateMentions,
              connectApp: app,
            },
          })
        : configureBotConnection({
            environmentId,
            input: { id, connection: { app, connected: true }, allowTeammateMentions },
          });
    await connection
      .then(async (result) => {
        if (result._tag === "Success") {
          await navigate({ to: "/settings/connections", hash: "local-assistants", replace: true });
        }
      })
      .finally(() => setPending(false));
  };

  return (
    <StandalonePage>
      <StandalonePageHeader
        title={gt("Connect a local assistant to {app}", { app: appName })}
        description={gt("Mentions from {app} arrive in your assistant’s thread on this machine.", {
          app: appName,
        })}
      />
      {!enabled ? (
        <p className="mt-5 text-sm text-muted-foreground">
          <T>Turn on Assistant in Settings to connect an app.</T>
        </p>
      ) : state === null ? (
        <div className="mt-5 flex items-center gap-2 text-sm text-muted-foreground" role="status">
          {environmentId !== null && !error ? <Spinner aria-hidden /> : null}
          {error ??
            (environmentId === null
              ? gt("Connect to your local environment first.")
              : gt("Loading assistants…"))}
        </div>
      ) : (
        <div className="mt-6 space-y-4">
          <label className="flex items-center justify-between gap-3 rounded-lg border px-3 py-2.5 text-sm">
            <T>Allow teammates to @mention</T>
            <Switch
              size="sm"
              checked={allowTeammateMentions}
              disabled={pending}
              onCheckedChange={setAllowTeammateMentions}
            />
          </label>
          {state.bots.length > 0 ? (
            <section className="space-y-2">
              <h2 className="text-sm font-medium">
                <T>Connect to existing assistant</T>
              </h2>
              <ul className="max-h-64 divide-y overflow-y-auto rounded-lg border">
                {state.bots.map((bot) => (
                  <li key={bot.id} className="flex items-center gap-3 p-2.5">
                    <BotAvatar bot={bot} />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm font-medium">{bot.name}</div>
                      <div className="truncate text-xs text-muted-foreground">
                        @{bot.handle ?? deriveAlwaysOnBotHandle(bot.name)}
                      </div>
                    </div>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={pending || !canConnect}
                      aria-label={gt("Connect {name}", { name: bot.name })}
                      onClick={() => void connect(bot.id)}
                    >
                      <T>Connect</T>
                    </Button>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
          {creating ? (
            <form
              className="flex flex-wrap items-center gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                if (name.trim() && canCreate) void connect();
              }}
            >
              <Input
                className="min-w-28 flex-1"
                autoFocus
                maxLength={ALWAYS_ON_BOT_NAME_MAX}
                aria-label={gt("Assistant name")}
                placeholder={gt("Name")}
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
              <Button type="submit" disabled={pending || !name.trim() || !canCreate}>
                <T>Create and connect</T>
              </Button>
            </form>
          ) : (
            <Button
              variant="outline"
              disabled={!canCreate || pending}
              onClick={() => setCreating(true)}
            >
              <PlusIcon aria-hidden />
              <T>Create new assistant</T>
            </Button>
          )}
        </div>
      )}
      <BackToConnections />
    </StandalonePage>
  );
}
