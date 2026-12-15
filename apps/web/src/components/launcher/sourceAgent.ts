import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  DESKTOP_APP_ACTIVATION_PROTOCOL_VERSION,
  type DesktopAppActivationPlatform,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { newThreadId, newMessageId, randomUUID } from "~/lib/utils";
import {
  providerInstanceEntriesFor,
  sourceModModel,
  type ProviderInstanceEntry,
} from "~/providerInstances";
import type { useAdaptationHost } from "./useAdaptationHost";
function accountName(entry: ProviderInstanceEntry) {
  const { endpoint, email, label } = entry.snapshot.auth;
  return [entry.displayName, email || label, endpoint].filter(Boolean).join(" · ");
}
export function choices(config: ReturnType<typeof useAdaptationHost>["config"]) {
  if (!config) return [];
  const entries = providerInstanceEntriesFor(config.providers, config.settings, null);
  return entries.flatMap((entry) => {
    try {
      const selection = sourceModModel(entries, entry.instanceId);
      return selection ? [{ selection, name: accountName(entry), auth: entry.snapshot.auth }] : [];
    } catch {
      return [];
    }
  });
}

export async function startSourceAgent(
  host: ReturnType<typeof useAdaptationHost>,
  platform: DesktopAppActivationPlatform,
  { selection, name, auth }: ReturnType<typeof choices>[number],
  workspace: string,
  prompt: string,
  title: string,
  onStart: (ref: ScopedThreadRef) => void,
) {
  const { local, localId, currentConfig, start } = host;
  let ref: ScopedThreadRef | undefined;
  const result = await local.open(
    {
      version: DESKTOP_APP_ACTIVATION_PROTOCOL_VERSION,
      requestId: randomUUID(),
      type: "open-workspace",
      workspaceRoot: workspace,
      platform,
    },
    async ({ environmentId, projectId }) => {
      const now = currentConfig();
      const entries = now ? providerInstanceEntriesFor(now.providers, now.settings, projectId) : [];
      const actual = sourceModModel(entries, selection.instanceId);
      const account = entries.find((entry) => entry.instanceId === selection.instanceId);
      if (
        environmentId !== localId ||
        !account ||
        accountName(account) !== name ||
        account.snapshot.auth.profileId !== auth.profileId ||
        account.snapshot.auth.workspaceId !== auth.workspaceId ||
        !actual ||
        actual.model !== selection.model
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
      const response = await start({
        environmentId,
        input: {
          ...shared,
          threadId,
          titleSeed: title,
          message: { messageId: newMessageId(), role: "user", text: prompt, attachments: [] },
          bootstrap: {
            createThread: { ...shared, projectId, title, branch: null, worktreePath: null },
          },
        },
      });
      if (response._tag === "Failure") throw squashAtomCommandFailure(response);
      ref = scopeThreadRef(environmentId, threadId);
      onStart(ref);
      return { threadId };
    },
  );
  if (!result.ok) throw new Error(result.message);

  if (!ref) throw new Error("The agent could not start.");
  return ref;
}
