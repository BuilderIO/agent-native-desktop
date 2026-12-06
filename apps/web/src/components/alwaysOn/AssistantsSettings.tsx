import { observeCatalog } from "@agent-native/shell/workspaceCatalog";
import { useAtomValue } from "@effect/atom-react";
import {
  deriveAlwaysOnBotHandle,
  getExternalAssistantProvider,
  isConsumerExternalProvider,
  type AlwaysOnBot,
  type AlwaysOnExternalProviderSpec,
  type AlwaysOnUpsertBotInput,
  type DesktopWorkspaceMetadata,
  type EnvironmentId,
} from "@t3tools/contracts";
import { Navigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { ArrowUpRightIcon, CheckIcon, ChevronDownIcon, CopyIcon, PlusIcon } from "lucide-react";
import { useId, useState, useSyncExternalStore } from "react";

import { namedClipboardTarget, useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { requestConfirmDialog } from "../../confirmDialog";
import { useAlwaysOn, useAlwaysOnCommands } from "../../state/alwaysOn";
import { serverEnvironment } from "../../state/server";
import { resolveAgentNativeMcpUrl } from "../settings/connectAgent.logic";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "../settings/settingsLayout";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { AddAssistantDialog } from "./AddAssistantDialog";
import { AlwaysOnBotDialog } from "./AlwaysOnBotDialog";
import { BotAvatar } from "./botAppearance";
import { useOpenAlwaysOnBot } from "./useOpenAlwaysOnBot";

type WorkspaceCatalogSnapshot = readonly Pick<DesktopWorkspaceMetadata, "connection">[];
const EMPTY_WORKSPACES: WorkspaceCatalogSnapshot = [];
const noSubscribe = () => () => undefined;

function createWorkspaceCatalogStore(bridge: NonNullable<Window["desktopBridge"]>["workspaces"]) {
  let state: WorkspaceCatalogSnapshot = EMPTY_WORKSPACES;
  let stop: (() => void) | undefined;
  const listeners = new Set<() => void>();
  const publish = (next: WorkspaceCatalogSnapshot) => {
    state = next;
    for (const listener of listeners) listener();
  };
  return {
    getSnapshot: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      if (listeners.size === 1) {
        stop = observeCatalog(bridge, (catalog) => {
          publish(
            catalog.status === "ok" ? catalog.rows.map((row) => row.metadata) : EMPTY_WORKSPACES,
          );
        });
      }
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) {
          stop?.();
          stop = undefined;
          state = EMPTY_WORKSPACES;
        }
      };
    },
  };
}

function useConnectedWorkspaces(): WorkspaceCatalogSnapshot {
  const workspacesBridge =
    typeof window === "undefined" ? undefined : window.desktopBridge?.workspaces;
  const [store] = useState(() =>
    workspacesBridge ? createWorkspaceCatalogStore(workspacesBridge) : null,
  );
  return useSyncExternalStore(
    store?.subscribe ?? noSubscribe,
    store?.getSnapshot ?? (() => EMPTY_WORKSPACES),
    () => EMPTY_WORKSPACES,
  );
}

function openExternalUrl(url: string) {
  if (typeof window === "undefined") return;
  const opener = window.desktopBridge?.openExternal;
  if (typeof opener === "function") {
    void opener(url);
    return;
  }
  window.open(url, "_blank", "noopener,noreferrer");
}

export function AssistantsSettings() {
  const gt = useGT();
  const { environmentId, enabled, state, error } = useAlwaysOn();
  const { upsertBot } = useAlwaysOnCommands();
  const [pickerOpen, setPickerOpen] = useState(false);
  const [editor, setEditor] = useState<{ bot: AlwaysOnBot | null } | null>(null);
  const canSave = useAtomValue(serverEnvironment.upsertAlwaysOnBot.permissionAtom(environmentId));
  const workspaces = useConnectedWorkspaces();
  const mcpUrl = resolveAgentNativeMcpUrl(workspaces);

  const { copyToClipboard: copyMcpUrl } = useCopyToClipboard({
    timeout: 1500,
    target: namedClipboardTarget("MCP link"),
  });

  const save = async (input: AlwaysOnUpsertBotInput) => {
    if (environmentId === null) return false;
    return (await upsertBot({ environmentId, input }))._tag === "Success";
  };

  const quickAddExternal = async (
    spec: AlwaysOnExternalProviderSpec,
    input: AlwaysOnUpsertBotInput,
  ) => {
    const ok = await save(input);
    if (!ok) return false;
    if (spec.kind === "mcp") {
      copyMcpUrl(mcpUrl);
      toastManager.add({
        type: "success",
        title: gt("{name} added", { name: spec.label }),
        description: gt("MCP link copied. Paste it into {name} connectors to reply in threads.", {
          name: spec.label,
        }),
      });
      if (spec.connectorsUrl) {
        openExternalUrl(spec.connectorsUrl);
      }
    } else {
      toastManager.add({
        type: "success",
        title: gt("{name} added", { name: spec.label }),
        description: gt("Tag @{handle} in any workspace app.", {
          handle:
            input.name !== undefined ? (input.handle ?? spec.defaultHandle) : spec.defaultHandle,
        }),
      });
    }
    return true;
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
            <Button size="sm" variant="outline" onClick={() => setPickerOpen(true)}>
              <PlusIcon aria-hidden />
              {gt("Add assistant")}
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
              mcpUrl={mcpUrl}
              onEdit={canSave ? () => setEditor({ bot }) : undefined}
            />
          ))
        )}
      </SettingsSection>
      {environmentId === null ? null : (
        <AddAssistantPicker
          open={pickerOpen}
          environmentId={environmentId}
          existingBots={state?.bots ?? []}
          onOpenChange={setPickerOpen}
          onCreateLocal={() => setEditor({ bot: null })}
          onQuickAddExternal={quickAddExternal}
        />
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
    </SettingsPageContainer>
  );
}

function AddAssistantPicker({
  open,
  environmentId,
  existingBots,
  onOpenChange,
  onCreateLocal,
  onQuickAddExternal,
}: {
  readonly open: boolean;
  readonly environmentId: EnvironmentId;
  readonly existingBots: ReadonlyArray<AlwaysOnBot>;
  readonly onOpenChange: (open: boolean) => void;
  readonly onCreateLocal: () => void;
  readonly onQuickAddExternal: (
    spec: AlwaysOnExternalProviderSpec,
    input: AlwaysOnUpsertBotInput,
  ) => Promise<boolean>;
}) {
  const providers = useAtomValue(serverEnvironment.providersValueAtom(environmentId));
  const detectedHarnesses = new Set<"claude-code" | "codex">();
  for (const provider of providers ?? []) {
    if (provider.status !== "ready") continue;
    if (provider.driver === "claudeAgent") detectedHarnesses.add("claude-code");
    if (provider.driver === "codex") detectedHarnesses.add("codex");
  }
  return (
    <AddAssistantDialog
      open={open}
      existingBots={existingBots}
      detectedHarnesses={detectedHarnesses}
      onOpenChange={onOpenChange}
      onCreateLocal={onCreateLocal}
      onQuickAddExternal={onQuickAddExternal}
    />
  );
}

function AssistantRow({
  bot,
  environmentId,
  canSave,
  mcpUrl,
  onEdit,
}: {
  readonly bot: AlwaysOnBot;
  readonly environmentId: EnvironmentId;
  readonly canSave: boolean;
  readonly mcpUrl: string;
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
  const providerSpec = getExternalAssistantProvider(bot.externalProvider);
  const consumerExternal = isConsumerExternalProvider(bot.externalProvider);
  const shared = !consumerExternal && bot.allowTeammateMentions === true;

  const { copyToClipboard: copyMcpUrl, isCopied } = useCopyToClipboard({
    timeout: 1500,
    target: namedClipboardTarget("MCP link"),
    onCopy: () => {
      toastManager.add({
        type: "success",
        title: gt("MCP link copied"),
        description: mcpUrl,
      });
    },
  });

  const setShared = async (allowTeammateMentions: boolean) => {
    setPending(true);
    await upsertBot({ environmentId, input: { id: bot.id, allowTeammateMentions } }).finally(() =>
      setPending(false),
    );
  };

  const remove = async () => {
    const prompt = consumerExternal
      ? gt('Disconnect "{name}"?', { name: bot.name })
      : `${gt('Delete "{name}"?', { name: bot.name })}\n${gt("Its chat stays in your threads; its wake times stop.")}`;
    if (await requestConfirmDialog(prompt, { variant: "destructive" })) {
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
              {providerSpec &&
              bot.name.trim().toLowerCase() !== providerSpec.label.toLowerCase() &&
              bot.name.trim().toLowerCase() !== providerSpec.defaultName.toLowerCase() ? (
                <Badge size="sm" variant="outline">
                  {providerSpec.label}
                </Badge>
              ) : null}
              {shared ? null : (
                <Badge size="sm" variant="secondary">
                  <T>Private</T>
                </Badge>
              )}
            </div>
            <div className="truncate text-xs text-muted-foreground">@{handle}</div>
          </div>
        </div>
        {consumerExternal && providerSpec?.launchUrl ? (
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  size="sm"
                  variant="ghost-muted"
                  aria-label={gt("Continue in {name}", { name: providerSpec.defaultName })}
                  onClick={() => openExternalUrl(providerSpec.launchUrl!)}
                />
              }
            >
              <ArrowUpRightIcon aria-hidden />
              <span className="hidden sm:inline">
                {gt("Continue in {name}", { name: providerSpec.defaultName })}
              </span>
            </TooltipTrigger>
            <TooltipPopup>
              {gt("Continue in {name}", { name: providerSpec.defaultName })}
            </TooltipPopup>
          </Tooltip>
        ) : canOpen || bot.threadId !== null ? (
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
          {consumerExternal ? (
            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" variant="outline" onClick={() => copyMcpUrl(mcpUrl)}>
                {isCopied ? (
                  <CheckIcon aria-hidden className="size-3.5" />
                ) : (
                  <CopyIcon aria-hidden className="size-3.5" />
                )}
                {isCopied ? gt("Copied MCP link") : gt("Copy MCP link")}
              </Button>
              {providerSpec?.connectorsUrl ? (
                <Button
                  size="sm"
                  variant="ghost-muted"
                  onClick={() => openExternalUrl(providerSpec.connectorsUrl!)}
                >
                  {gt("Connectors")}
                  <ArrowUpRightIcon aria-hidden className="size-3.5" />
                </Button>
              ) : null}
            </div>
          ) : (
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
                <label
                  htmlFor={sharingId}
                  id={`${sharingId}-label`}
                  className="text-sm font-medium leading-none"
                >
                  <T>Shared</T>
                </label>
                <span id={`${sharingId}-description`} className="text-xs text-muted-foreground">
                  <T>Let teammates @tag this assistant in connected apps.</T>
                </span>
              </div>
            </div>
          )}
          {onEdit !== undefined || (canDelete && !bot.isDefault) ? (
            <div className="flex items-center gap-2">
              {onEdit !== undefined ? (
                <Button size="sm" variant="outline" onClick={onEdit}>
                  {gt("Edit")}
                </Button>
              ) : null}
              {canDelete && !bot.isDefault ? (
                <Button size="sm" variant="ghost-destructive" onClick={() => void remove()}>
                  {consumerExternal ? gt("Disconnect") : gt("Delete")}
                </Button>
              ) : null}
            </div>
          ) : null}
        </div>
      </CollapsiblePanel>
    </Collapsible>
  );
}
