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
type RemoteError = "sign-in-required" | "unavailable";
type Activity = ModChange &
  (
    | { phase: "queued" | "applying" | "remote-applied" | "settings-pending" | "confirmed" }
    | { phase: "rejected"; reason: RemoteError }
  );

function displayActivity(entry: Activity) {
  const phase =
    entry.phase === "queued"
      ? "queued"
      : entry.phase === "confirmed"
        ? "done"
        : entry.phase === "rejected" || entry.phase === "settings-pending"
          ? "failed"
          : "saving";
  return { id: entry.id, status: entry.status, phase } as const;
}
type RemoteState = {
  readonly overrides: DispatchStarterSetupOverrides;
  readonly available?: readonly DispatchStarterSetupId[] | undefined;
  readonly resolved: boolean;
  readonly checking: boolean;
  readonly saving: boolean;
  readonly activity: readonly Activity[];
  readonly generation: number;
  readonly error?: RemoteError | undefined;
};

const EMPTY_REMOTE_STATE: RemoteState = {
  overrides: {},
  resolved: false,
  checking: false,
  saving: false,
  available: undefined,
  activity: [],
  generation: 0,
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
  const switched = reason === "session";
  if (!switched && (current.saving || current.checking)) return;
  const pending = setRemoteState(environmentId, {
    ...(switched ? { ...EMPTY_REMOTE_STATE, generation: current.generation + 1 } : {}),
    checking: true,
    error: undefined,
  });
  const result = await readWorkspaceStarterSetups(environmentId).catch(() => ({
    status: "unavailable" as const,
  }));
  if (getRemoteState(environmentId) !== pending) return;
  if (readPrimaryEnvironmentId() !== environmentId) {
    setRemoteState(environmentId, {
      ...EMPTY_REMOTE_STATE,
      generation: pending.generation + 1,
      error: undefined,
    });
    return;
  }
  if (result.status === "ready") {
    setRemoteState(environmentId, {
      activity: pending.activity.filter(
        (entry) =>
          entry.phase === "settings-pending" &&
          (!isDispatchStarterSetupId(entry.id) ||
            result.overrides[entry.id] === (entry.status === "installed")),
      ),
      overrides: result.overrides,
      available: result.available,
      resolved: true,
      checking: false,
    });
  } else if (result.status === "sign-in-required") {
    setRemoteState(environmentId, {
      ...EMPTY_REMOTE_STATE,
      generation: pending.generation + 1,
      error: result.status,
    });
  } else {
    setRemoteState(environmentId, { checking: false, error: "unavailable" });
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
      if (readPrimaryEnvironmentId() !== environmentId) {
        const generation = getRemoteState(environmentId).generation + 1;
        setRemoteState(environmentId, { ...EMPTY_REMOTE_STATE, generation, error: undefined });
      }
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
    if (current.saving) return false;
    if (current.checking && !current.resolved) return fail();
    const generation = current.generation;
    const stillCurrent = () => {
      if (getRemoteState(environmentId).generation !== generation) return false;
      if (readPrimaryEnvironmentId() === environmentId) return true;
      setRemoteState(environmentId, {
        ...EMPTY_REMOTE_STATE,
        generation: generation + 1,
        error: undefined,
      });
      return false;
    };
    const local = appAtomRegistry.get(primaryServerConfigAtom)?.settings;
    if (!local) {
      setRemoteState(environmentId, {
        activity: current.activity.map((entry): Activity =>
          entry.phase === "queued" && updates.some((update) => update.id === entry.id)
            ? { ...entry, phase: "rejected", reason: "unavailable" }
            : entry,
        ),
      });
      return fail();
    }
    const changes: DispatchStarterSetupChange[] = [];
    const batch = updates.map((update): Activity => {
      const { id, status } = update;
      const prior = current.activity.find((entry) => entry.id === id && entry.status === status);
      if (prior?.phase === "confirmed") return prior;
      if (isDispatchStarterSetupId(id) && prior?.phase !== "settings-pending") {
        changes.push({ id, enabled: status === "installed" });
        return { ...update, phase: "applying" };
      }
      return { ...update, phase: "remote-applied" };
    });
    // A write supersedes any background read of this session's previous settings.
    setRemoteState(environmentId, {
      saving: true,
      checking: false,
      activity: [
        ...current.activity.filter((entry) => !batch.some((update) => update.id === entry.id)),
        ...batch,
      ],
    });
    const results = changes.length
      ? await applyWorkspaceStarterSetups(environmentId, changes).catch(() => [])
      : [];
    if (!stillCurrent()) return false;
    if (results.some((result) => result.status === "sign-in-required")) {
      setRemoteState(environmentId, {
        ...EMPTY_REMOTE_STATE,
        generation: generation + 1,
        error: "sign-in-required",
      });
      return fail("sign-in-required");
    }
    const applied: Partial<Record<DispatchStarterSetupId, boolean>> = {};
    for (const result of results) {
      if (
        result.status === "applied" &&
        changes.some((change) => change.id === result.id && change.enabled === result.enabled)
      )
        applied[result.id] = result.enabled;
    }
    const reconciled = getRemoteState(environmentId).activity.map((entry): Activity => {
      if (entry.phase !== "applying") return entry;
      return isDispatchStarterSetupId(entry.id) && applied[entry.id] !== undefined
        ? { ...entry, phase: "remote-applied" }
        : { ...entry, phase: "rejected", reason: "unavailable" };
    });
    setRemoteState(environmentId, {
      overrides: { ...current.overrides, ...applied },
      activity: reconciled,
    });
    const pending = reconciled.filter((entry) => entry.phase === "remote-applied");
    const confirmed = new Set<string>();
    if (pending.length) {
      if (!stillCurrent()) return false;
      const latest = appAtomRegistry.get(primaryServerConfigAtom)?.settings ?? local;
      const patch = pending.reduce<ModState>(
        (settings, { id, status }) => changeModStatus(settings, id, status),
        latest,
      );
      const result = await persist({ environmentId, input: { patch } }).catch(() => undefined);
      if (!stillCurrent()) return false;
      if (result?._tag === "Success") {
        for (const { id, status } of pending)
          if (modStatus(result.value, id) === status) confirmed.add(id);
      }
    }
    const activity = getRemoteState(environmentId).activity.map((entry): Activity =>
      entry.phase === "remote-applied"
        ? { ...entry, phase: confirmed.has(entry.id) ? "confirmed" : "settings-pending" }
        : entry,
    );
    setRemoteState(environmentId, { saving: false, activity });
    let error: RemoteError | "persist_failed" | undefined;
    for (const { id, status } of updates) {
      const item = activity.find((entry) => entry.id === id);
      const reason =
        item?.phase === "rejected"
          ? item.reason
          : item?.phase === "settings-pending"
            ? "persist_failed"
            : undefined;
      error = error ?? reason;
      trackDesktopEvent(
        "desktop.mod.toggled",
        {
          modId: id,
          modKind: "starter",
          action: status,
          ...(reason ? { outcome: "failed", errorCategory: reason } : { outcome: "succeeded" }),
        },
        environmentId,
      );
    }
    if (updates.length > 1)
      trackDesktopEvent(
        "desktop.mod.batch_applied",
        {
          modCount: updates.length,
          modKind: "starter",
          ...(error ? { outcome: "failed", errorCategory: error } : { outcome: "succeeded" }),
        },
        environmentId,
      );
    return !error || fail();
  }

  async function save(updates: readonly ModChange[]) {
    const generation = getRemoteState(environmentId).generation;
    const result = await write(updates);
    // Re-read after each write. A waiting choice can be cancelled, or a new
    // workspace session can invalidate the entire queue while a write runs.
    if (!ready) return result;
    while (readPrimaryEnvironmentId() === environmentId) {
      const current = getRemoteState(environmentId);
      if (
        current.generation !== generation ||
        current.saving ||
        current.checking ||
        current.error ||
        !current.resolved
      )
        break;
      const next = current.activity.find((entry) => entry.phase === "queued");
      if (!next) break;
      await write([{ id: next.id, status: next.status }]);
    }
    return result;
  }

  function queueInstall(id: string) {
    if (!ready || readPrimaryEnvironmentId() !== environmentId) return;
    const current = getRemoteState(environmentId);
    if (current.error) {
      fail(current.error);
      return;
    }
    if (!current.resolved || current.checking) return;
    if (!current.saving) {
      void save([{ id, status: "installed" }]);
      return;
    }
    if (
      current.activity.some(
        (entry) =>
          entry.id === id &&
          (entry.phase === "applying" ||
            entry.phase === "remote-applied" ||
            entry.phase === "queued"),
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
    activity: remote.activity.map(displayActivity),
    queueInstall,
    cancelQueued,
    checking: remote.checking,
    error: remote.error,
    refresh: () => {
      if (ready) void refreshRemoteState(environmentId);
    },
    change: (id: string, status: Status) => save([{ id, status }]),
    apply: (ids: readonly string[]) =>
      save([...new Set(ids)].map((id) => ({ id, status: "installed" }))),
  };
}
