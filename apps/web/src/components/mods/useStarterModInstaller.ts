import {
  applyWorkspaceStarterSetups,
  DISPATCH_STARTER_SETUP_IDS,
  isDispatchStarterSetupId,
  LABS_ORIGIN,
  onWorkspaceAppGuestReady,
  readWorkspaceStarterSetups,
  type DispatchStarterSetupChange,
  type DispatchStarterSetupId,
  type DispatchStarterSetupOverrides,
} from "@agent-native/shell";
import { AuthSettingsWriteScope, type EnvironmentId } from "@t3tools/contracts";
import { msg } from "gt-react";
import { useEffect, useSyncExternalStore } from "react";

import { isElectron } from "../../env";
import { usePrimarySettings } from "../../hooks/useSettings";
import { m } from "../../i18n/messages";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { readPrimaryEnvironmentId, usePrimaryEnvironmentId } from "../../state/environments";
import { primaryServerConfigAtom, serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { STARTER_MODS } from "../onboarding/starterCatalog";
import { trackDesktopEvent } from "../../lib/analytics";
import { toastManager } from "../ui/toast";
import { changeModStatus, allowsRemoteActivation, modStatus, type ModState } from "./modState";

type Status = ReturnType<typeof modStatus>;
type ModChange = { readonly id: string; readonly status: Status };
type Activity = ModChange & { phase: "queued" | "saving" | "failed" | "done" };
type RemoteState = {
  readonly overrides: DispatchStarterSetupOverrides;
  readonly available?: readonly DispatchStarterSetupId[] | undefined;
  readonly resolved: boolean;
  readonly checking: boolean;
  readonly saving: boolean;
  readonly activity: readonly Activity[];
  readonly sessionChanged?: boolean;
  readonly errorDuringSave?: boolean;
  readonly error?: "sign-in-required" | "unavailable" | undefined;
};

const EMPTY_REMOTE_STATE: RemoteState = {
  overrides: {},
  resolved: false,
  checking: false,
  saving: false,
  available: undefined,
  activity: [],
  sessionChanged: false,
  errorDuringSave: false,
};
const remoteStates = new Map<EnvironmentId, RemoteState>();
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function getRemoteState(environmentId: EnvironmentId | null): RemoteState {
  return (
    (environmentId === null ? undefined : remoteStates.get(environmentId)) ?? EMPTY_REMOTE_STATE
  );
}

function setRemoteState(environmentId: EnvironmentId, patch: Partial<RemoteState>) {
  const next = { ...getRemoteState(environmentId), ...patch };
  remoteStates.set(environmentId, next);
  for (const listener of listeners) listener();
  return next;
}

async function refreshRemoteState(
  environmentId: EnvironmentId,
  reason: "focus" | "session" | "refresh" = "refresh",
) {
  const current = getRemoteState(environmentId);
  if (current.saving) {
    // Never carry a queued write across a change of workspace session.
    if (reason === "session") setRemoteState(environmentId, { sessionChanged: true, activity: [] });
    return;
  }
  if (current.checking && reason !== "session") return;
  const pending = setRemoteState(environmentId, {
    // Keep the current rows read-only on focus. A new session must start empty.
    ...(reason === "focus" && current.resolved ? {} : EMPTY_REMOTE_STATE),
    checking: true,
    error: undefined,
  });
  const result = await readWorkspaceStarterSetups(environmentId);
  if (getRemoteState(environmentId) !== pending) return;
  if (result.status === "ready") {
    setRemoteState(environmentId, {
      overrides: result.overrides,
      available: result.available,
      resolved: true,
      checking: false,
    });
  } else {
    setRemoteState(environmentId, {
      ...EMPTY_REMOTE_STATE,
      error: result.status === "sign-in-required" ? result.status : "unavailable",
    });
  }
}

function currentMods(local: ModState, remote: RemoteState): ModState {
  return {
    enabledStarterMods: [
      ...local.enabledStarterMods.filter((id) => !isDispatchStarterSetupId(id)),
      ...DISPATCH_STARTER_SETUP_IDS.filter(
        (id) =>
          allowsRemoteActivation(local, id) &&
          (remote.overrides[id] ??
            (remote.resolved && STARTER_MODS.some((mod) => mod.id === id && mod.defaultEnabled))),
      ),
    ],
    pausedStarterMods: local.pausedStarterMods.filter(
      (id) =>
        !isDispatchStarterSetupId(id) ||
        !allowsRemoteActivation(local, id) ||
        remote.overrides[id] === false,
    ),
  };
}

export function useStarterModInstaller({ observe = false } = {}) {
  const environmentId = usePrimaryEnvironmentId();
  const canWrite = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const enabledStarterMods = usePrimarySettings((settings) => settings.enabledStarterMods);
  const pausedStarterMods = usePrimarySettings((settings) => settings.pausedStarterMods);
  const persist = useAtomCommand(serverEnvironment.updateSettings, { reportFailure: false });
  const remote = useSyncExternalStore(subscribe, () => getRemoteState(environmentId));
  const ready = isElectron && environmentId !== null && canWrite;
  const state = currentMods({ enabledStarterMods, pausedStarterMods }, remote);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refreshes the current signed-in Dispatch session when its status is shown
  useEffect(() => {
    if (!observe || !ready) return;
    const refresh = () => void refreshRemoteState(environmentId, "focus");
    void refreshRemoteState(environmentId);
    const stop = onWorkspaceAppGuestReady((entry) => {
      if (URL.parse(entry.url)?.origin === LABS_ORIGIN)
        void refreshRemoteState(environmentId, "session");
    });
    window.addEventListener("focus", refresh);
    return () => {
      stop();
      window.removeEventListener("focus", refresh);
    };
  }, [observe, ready, environmentId]);

  const fail = (reason?: RemoteState["error"]) => {
    toastManager.add({
      type: "error",
      title: m(msg("Could not update mods")),
      description: m(
        reason === "sign-in-required"
          ? msg("Open a built-in app and sign in, then try again.")
          : msg("Check your connection and try again."),
      ),
    });
    return false;
  };

  async function write(updates: readonly ModChange[]): Promise<boolean> {
    if (updates.length === 0) return true;
    if (
      !ready ||
      readPrimaryEnvironmentId() !== environmentId ||
      !updates.every(({ id }) => STARTER_MODS.some((mod) => mod.id === id))
    )
      return fail();
    const current = getRemoteState(environmentId);
    if (current.saving || current.checking) return false;
    const change = updates.length === 1 ? updates[0] : undefined;
    setRemoteState(environmentId, {
      saving: true,
      activity: change
        ? [
            ...current.activity.filter((entry) => entry.id !== change.id),
            { ...change, phase: "saving" },
          ]
        : [],
    });
    const applyAndConfirm = async () => {
      const local = appAtomRegistry.get(primaryServerConfigAtom)?.settings;
      if (!local) return fail();
      const changes: DispatchStarterSetupChange[] = [];
      for (const { id, status } of updates) {
        if (isDispatchStarterSetupId(id)) changes.push({ id, enabled: status === "installed" });
      }
      const applied: Partial<Record<DispatchStarterSetupChange["id"], boolean>> = {};
      let error: RemoteState["error"];
      if (changes.length > 0) {
        const results = await applyWorkspaceStarterSetups(environmentId, changes);
        for (const [index, change] of changes.entries()) {
          const result = results[index];
          if (
            result?.status === "applied" &&
            result.id === change.id &&
            result.enabled === change.enabled
          ) {
            applied[change.id] = change.enabled;
          } else {
            error = result?.status === "sign-in-required" ? result.status : "unavailable";
            break;
          }
        }
        // A failed write is not a failed catalog read. Removing the catalog here
        // drops the clicked row and clamps the Store scroll position. A lost
        // session must still clear account-specific state immediately.
        if (error === "sign-in-required") {
          setRemoteState(environmentId, {
            ...EMPTY_REMOTE_STATE,
            saving: true,
            error,
            errorDuringSave: true,
          });
        } else if (!error || Object.keys(applied).length) {
          setRemoteState(environmentId, { overrides: { ...current.overrides, ...applied } });
        }
      }
      if (
        readPrimaryEnvironmentId() !== environmentId ||
        getRemoteState(environmentId).sessionChanged
      )
        return fail();
      const confirmed = updates.filter(
        ({ id }) => !isDispatchStarterSetupId(id) || applied[id] !== undefined,
      );
      if (confirmed.length > 0) {
        const latest = appAtomRegistry.get(primaryServerConfigAtom)?.settings ?? local;
        const patch = confirmed.reduce<ModState>(
          (settings, { id, status }) => changeModStatus(settings, id, status),
          latest,
        );
        const result = await persist({ environmentId, input: { patch } });
        if (
          result._tag !== "Success" ||
          !confirmed.every(({ id, status }) => modStatus(result.value, id) === status)
        ) {
          trackDesktopEvent(
            updates.length === 1 ? "desktop.mod.toggled" : "desktop.mod.batch_applied",
            {
              ...(updates.length === 1
                ? { modId: updates[0]!.id, action: updates[0]!.status }
                : {}),
              modCount: updates.length,
              modKind: "starter",
              outcome: "failed",
              errorCategory: error ?? "persist_failed",
            },
            environmentId,
          );
          return fail(error);
        }
      }
      if (error) {
        trackDesktopEvent(
          updates.length === 1 ? "desktop.mod.toggled" : "desktop.mod.batch_applied",
          {
            ...(updates.length === 1 ? { modId: updates[0]!.id, action: updates[0]!.status } : {}),
            modCount: updates.length,
            modKind: "starter",
            outcome: "failed",
            errorCategory: error,
          },
          environmentId,
        );
        return fail(error);
      }
      for (const { id, status } of updates) {
        trackDesktopEvent(
          "desktop.mod.toggled",
          {
            modId: id,
            modKind: "starter",
            action: status,
            outcome: "succeeded",
          },
          environmentId,
        );
      }
      if (updates.length > 1) {
        trackDesktopEvent(
          "desktop.mod.batch_applied",
          {
            modCount: updates.length,
            modKind: "starter",
            outcome: "succeeded",
          },
          environmentId,
        );
      }
      return true;
    };
    const saved = await applyAndConfirm().catch(() => fail());
    const latest = getRemoteState(environmentId);
    if (latest.sessionChanged || readPrimaryEnvironmentId() !== environmentId) {
      setRemoteState(environmentId, EMPTY_REMOTE_STATE);
      if (readPrimaryEnvironmentId() === environmentId)
        void refreshRemoteState(environmentId, "session");
      return false;
    }
    const activity = latest.activity.map((entry): Activity =>
      entry.id === change?.id ? { ...entry, phase: saved ? "done" : "failed" } : entry,
    );
    setRemoteState(environmentId, { saving: false, activity });
    return saved;
  }

  async function save(updates: readonly ModChange[]) {
    const result = await write(updates);
    // Re-read after each write. A waiting choice can be cancelled, or a new
    // workspace session can invalidate the entire queue while a write runs.
    while (ready && readPrimaryEnvironmentId() === environmentId) {
      const current = getRemoteState(environmentId);
      if (current.saving || current.checking || current.error || !current.resolved) break;
      const next = current.activity.find((entry) => entry.phase === "queued");
      if (!next) break;
      await write([{ id: next.id, status: next.status }]);
    }
    return result;
  }

  function queueInstall(id: string) {
    if (!ready || readPrimaryEnvironmentId() !== environmentId) return;
    const current = getRemoteState(environmentId);
    if (!current.resolved || current.checking || current.error || current.sessionChanged) return;
    if (!current.saving) {
      void save([{ id, status: "installed" }]);
      return;
    }
    if (
      current.activity.some(
        (entry) => entry.id === id && (entry.phase === "saving" || entry.phase === "queued"),
      )
    )
      return;
    setRemoteState(environmentId, {
      activity: [
        ...current.activity.filter((entry) => entry.id !== id),
        { id, status: "installed", phase: "queued" },
      ],
    });
  }

  function cancelQueued(id: string) {
    if (!ready) return;
    const current = getRemoteState(environmentId);
    setRemoteState(environmentId, {
      activity: current.activity.filter((entry) => entry.id !== id || entry.phase !== "queued"),
    });
  }

  return {
    state,
    ready,
    available: remote.resolved ? remote.available : undefined,
    resolved: remote.resolved,
    saving: remote.saving,
    activity: remote.activity,
    queueInstall,
    cancelQueued,
    checking: remote.checking || !!remote.sessionChanged,
    error: remote.error,
    errorDuringSave: remote.errorDuringSave,
    refresh: () => {
      if (ready) void refreshRemoteState(environmentId);
    },
    change: (id: string, status: Status) => save([{ id, status }]),
    apply: (ids: readonly string[]) =>
      save([...new Set(ids)].map((id) => ({ id, status: "installed" }))),
  };
}
