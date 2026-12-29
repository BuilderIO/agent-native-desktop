import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  DESKTOP_APP_ACTIVATION_PROTOCOL_VERSION,
  type DesktopAppActivationPlatform,
} from "@t3tools/contracts/desktopAppActivation";
import { type ScopedThreadRef, type ScopedProjectRef } from "@t3tools/contracts/environment";
import { type ThreadId, type ProjectId } from "@t3tools/contracts/baseSchemas";
import { type ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { type ModelSelection } from "@t3tools/contracts/modelSelection";
import { type RuntimeMode } from "@t3tools/contracts/providerPolicy";
import { type OrchestrationMessageContext } from "@t3tools/contracts/composerContext";
import { newThreadId, newMessageId, randomUUID } from "~/lib/utils";
import {
  providerInstanceEntriesFor,
  isProviderConnected,
  isProviderInstanceHealthy,
  sourceModModel,
  type ProviderInstanceEntry,
} from "~/providerInstances";
import {
  preferredInstanceId,
  preferredModelForEntry,
  readStickyPreferences,
  type ModelPreferences,
} from "~/modelPreference";
import { useComposerDraftStore, markPromotedDraftThreadByRef } from "~/composerDraftStore";
import { readThreadShell } from "~/state/entities";
import type { useAdaptationHost } from "./useAdaptationHost";
function accountName(entry: ProviderInstanceEntry) {
  const { endpoint, email, label } = entry.snapshot.auth;
  return [entry.displayName, email || label, endpoint].filter(Boolean).join(" · ");
}
const appReady = (entry: ProviderInstanceEntry) =>
  entry.enabled &&
  entry.isAvailable &&
  entry.installed &&
  entry.status === "ready" &&
  isProviderConnected(entry.snapshot);

function appPreferences(
  config: NonNullable<ReturnType<typeof useAdaptationHost>["config"]>,
  projectId: ProjectId | null,
): ModelPreferences {
  const project = projectId
    ? config.settings.projectSettingsOverrides?.[projectId]?.defaultModelSelection
    : null;
  return {
    ...readStickyPreferences(),
    projectOverride: project ?? null,
    environmentDefault: config.settings.defaultModelSelection ?? null,
  };
}

// GitHub imports start a regular app chat. The Sol/Sonnet restriction applies only to mods.
// Each account sends the user's saved model when it still exists, else its cost-efficient default.
export function choices(
  config: ReturnType<typeof useAdaptationHost>["config"],
  purpose: "app" | "mod" = "mod",
  projectId: ProjectId | null = null,
) {
  if (!config) return [];
  const entries = providerInstanceEntriesFor(config.providers, config.settings, projectId);
  const prefs = purpose === "app" ? appPreferences(config, projectId) : null;
  return entries.flatMap((entry) => {
    try {
      const selection = prefs
        ? appReady(entry)
          ? preferredModelForEntry(entry, prefs)
          : null
        : sourceModModel(entries, entry.instanceId);
      return selection
        ? [{ selection, name: entry.displayName, auth: entry.snapshot.auth, purpose }]
        : [];
    } catch {
      return [];
    }
  });
}

/**
 * The one answer to "which app model do I send?" for installs, background updates and imports.
 * `instanceId` pins an account (a connect or repair result). Otherwise the user's saved account
 * wins, and an unavailable saved account yields undefined, never another account. Only when nothing
 * is saved is a single signed-in account used, or else a single one that needs no sign-in.
 */
export function preferredAppChoice(
  config: ReturnType<typeof useAdaptationHost>["config"],
  {
    instanceId,
    projectId = null,
    purpose = "app",
  }: {
    instanceId?: ProviderInstanceId | undefined;
    projectId?: ProjectId | null;
    purpose?: "app" | "mod";
  } = {},
) {
  if (!config) return undefined;
  const available = choices(config, "app", projectId);
  const target = instanceId ?? preferredInstanceId(appPreferences(config, projectId))[0];
  const signedIn = available.filter((candidate) => candidate.auth.status === "authenticated");
  const unsaved = signedIn.length > 0 ? signedIn : available;
  const choice = target
    ? available.find((candidate) => candidate.selection.instanceId === target)
    : unsaved.length === 1
      ? unsaved[0]
      : undefined;
  if (!choice || purpose === "app") return choice;
  // Source changes require a capable account. That check must not replace the user's model.
  const capable = choices(config, "mod", projectId).some(
    (candidate) => candidate.selection.instanceId === choice.selection.instanceId,
  );
  return capable ? { ...choice, purpose } : undefined;
}

async function openSourceProject(
  host: ReturnType<typeof useAdaptationHost>,
  platform: DesktopAppActivationPlatform,
  workspace: string | null,
  begin: (project: ScopedProjectRef) => Promise<{ threadId: ThreadId }>,
) {
  // A reviewed edit copy disappears after apply. Keep its chat in the same
  // durable scratch project as other Store jobs, including after a restart.
  if (workspace === null) {
    if (!host.localId) throw new Error("The local environment is unavailable.");
    const opened = await host.openScratch({ environmentId: host.localId, input: {} });
    if (opened._tag === "Failure") throw squashAtomCommandFailure(opened);
    await begin({ environmentId: opened.value.environmentId, projectId: opened.value.id });
    return;
  }
  const result = await host.local.open(
    {
      version: DESKTOP_APP_ACTIVATION_PROTOCOL_VERSION,
      requestId: randomUUID(),
      type: "open-workspace",
      workspaceRoot: workspace,
      platform,
    },
    begin,
  );
  if (!result.ok) throw new Error(result.message);
}

export async function startSourceAgent(
  host: ReturnType<typeof useAdaptationHost>,
  platform: DesktopAppActivationPlatform,
  { selection, name, auth, purpose }: ReturnType<typeof choices>[number],
  workspace: string | null,
  prompt: string,
  title: string,
  onStart: (ref: ScopedThreadRef, runtimeMode: RuntimeMode) => void,
  prepared?: {
    context: OrchestrationMessageContext;
    messageId: ReturnType<typeof newMessageId>;
    claim?: ((ref: ScopedThreadRef) => Promise<boolean>) | undefined;
  },
  signal?: AbortSignal,
) {
  const { localId, currentConfig, start } = host;
  let ref: ScopedThreadRef | undefined;
  await openSourceProject(host, platform, workspace, async ({ environmentId, projectId }) => {
    signal?.throwIfAborted();
    const now = currentConfig();
    const actual = preferredAppChoice(now, {
      instanceId: selection.instanceId,
      projectId,
      purpose,
    });
    if (
      environmentId !== localId ||
      !actual ||
      actual.name !== name ||
      actual.auth.endpoint !== auth.endpoint ||
      actual.auth.email !== auth.email ||
      actual.auth.label !== auth.label ||
      actual.auth.profileId !== auth.profileId ||
      actual.auth.workspaceId !== auth.workspaceId ||
      actual.selection.model !== selection.model
    )
      throw new Error("The connected model changed. Choose the account again.");
    const threadId = newThreadId();
    const createdAt = new Date().toISOString();

    const shared = {
      modelSelection: selection,
      runtimeMode:
        now?.settings.projectSettingsOverrides?.[projectId]?.defaultRuntimeMode ??
        now?.settings.defaultRuntimeMode ??
        "auto",
      interactionMode: "default" as const,
      createdAt,
    };
    if (prepared?.claim && !(await prepared.claim(scopeThreadRef(environmentId, threadId))))
      throw new Error("The update changed.");
    signal?.throwIfAborted();
    const response = await start({
      environmentId,
      input: {
        ...shared,
        threadId,
        titleSeed: title,
        message: {
          messageId: prepared?.messageId ?? newMessageId(),
          role: "user",
          text: prompt,
          attachments: [],
          ...(prepared && { context: prepared.context }),
        },
        bootstrap: {
          createThread: { ...shared, projectId, title, branch: null, worktreePath: null },
        },
      },
    });
    if (response._tag === "Failure") throw squashAtomCommandFailure(response);
    ref = scopeThreadRef(environmentId, threadId);
    onStart(ref, shared.runtimeMode);
    return { threadId };
  });
  if (!ref) throw new Error("The agent could not start.");
  return ref;
}

export type SourceChatTarget = {
  ref: ScopedThreadRef;
  modelSelection: ModelSelection;
  runtimeMode: RuntimeMode;
};

// An in-app request belongs to the existing chat. A local draft already owns
// its future server thread ID. Bootstrap that ID without touching the composer.
export async function startBoundSourceTurn(
  host: Pick<
    ReturnType<typeof useAdaptationHost>,
    "localId" | "start" | "currentConfig" | "config"
  > & { local: { ready: boolean } },
  target: SourceChatTarget,
  title: string,
  text: string,
  context: OrchestrationMessageContext,
  messageId = newMessageId(),
  interactionMode?: "plan",
) {
  const { ref, modelSelection, runtimeMode } = target;
  const { environmentId, threadId } = ref;
  const shell = readThreadShell(ref);
  const draft = shell ? null : useComposerDraftStore.getState().getDraftSessionByRef(ref);
  const chat = shell ?? draft;
  if (
    !chat ||
    shell?.archivedAt ||
    shell?.deletedAt ||
    draft?.promotedTo ||
    environmentId !== host.localId ||
    !host.local.ready
  )
    throw new Error("The original local chat is no longer available.");
  const connection = (config: typeof host.config) =>
    config
      ? providerInstanceEntriesFor(config.providers, config.settings, chat.projectId).find(
          (entry) => entry.instanceId === modelSelection.instanceId,
        )
      : undefined;
  const before = connection(host.config);
  const now = connection(host.currentConfig());
  if (
    !before ||
    !now ||
    !isProviderInstanceHealthy(now) ||
    !now.installed ||
    !isProviderConnected(now.snapshot) ||
    !now.models.some((m) => m.slug === modelSelection.model) ||
    accountName(before) !== accountName(now) ||
    before.snapshot.auth.profileId !== now.snapshot.auth.profileId ||
    before.snapshot.auth.workspaceId !== now.snapshot.auth.workspaceId
  )
    throw new Error("The connected model changed. Try again.");
  const response = await host.start({
    environmentId,
    input: {
      threadId,
      modelSelection,
      runtimeMode,
      interactionMode: interactionMode ?? chat.interactionMode,
      createdAt: new Date().toISOString(),
      message: { messageId, role: "user", text, context, attachments: [] },
      ...(draft
        ? {
            titleSeed: title,
            bootstrap: {
              createThread: {
                projectId: draft.projectId,
                title,
                modelSelection,
                runtimeMode,
                interactionMode: draft.interactionMode,
                branch: draft.branch,
                worktreePath: draft.worktreePath,
                createdAt: draft.createdAt,
                ...(draft.originApp ? { originApp: draft.originApp } : {}),
              },
            },
          }
        : {}),
    },
  });
  if (response._tag === "Failure") throw new Error("The chat could not start. Try again.");
  if (draft) markPromotedDraftThreadByRef(ref);
  return messageId;
}
