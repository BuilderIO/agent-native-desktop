import {
  applyWorkspaceStarterSetups,
  DISPATCH_STARTER_SETUP_IDS,
  isDispatchStarterSetupId,
  LABS_ORIGIN,
  onWorkspaceAppGuestReady,
  readWorkspaceStarterSetups,
  type DispatchStarterSetupChange,
  type DispatchStarterSetupFailure,
  type DispatchStarterSetupId,
  type DispatchStarterSetupOverrides,
} from "@agent-native/shell";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useRouter } from "@tanstack/react-router";
import { runModInstall } from "../launcher/modInstall";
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
import {
  changeModStatus,
  allowsRemoteActivation,
  isGuestStarter,
  modStatus,
  starterAvailable,
  type ModState,
} from "./modState";
import { formatWorkspaceModFailure } from "./starterErrorDetail";

type Status = ReturnType<typeof modStatus>;
type ModChange = { readonly id: string; readonly status: Status };
type RemoteError = "sign-in-required" | "unavailable";
type Activity = ModChange &
  (
    | { phase: "queued"; controller: AbortController }
    | { phase: "applying" | "remote-applied" | "settings-pending" | "confirmed" }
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
  readonly check: symbol | null;
  readonly saving: { readonly guest: boolean } | null;
  readonly activity: readonly Activity[];
  readonly generation: number;
  readonly error?: RemoteError | undefined;
  readonly errorFailure?: DispatchStarterSetupFailure | undefined;
};

const EMPTY_REMOTE_STATE: RemoteState = {
  overrides: {},
  resolved: false,
  check: null,
  saving: null,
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

// Desktop guest preferences survive Dispatch account changes.
function resetWorkspace(current: RemoteState): RemoteState {
  return {
    ...EMPTY_REMOTE_STATE,
    generation: current.generation + 1,
    activity: current.activity.filter((entry) => isGuestStarter(entry.id)),
    saving: current.saving?.guest ? current.saving : null,
  };
}

async function refreshRemoteState(
  environmentId: EnvironmentId,
  reason: "focus" | "session" | "refresh" = "refresh",
) {
  const current = getRemoteState(environmentId);
  const switched = reason === "session";
  if (!switched && (current.saving || current.check)) return;
  const check = Symbol();
  setRemoteState(environmentId, {
    ...(switched ? resetWorkspace(current) : {}),
    check,
    // A background recheck must not collapse the notice above the restored Store rows.
    error: switched ? undefined : current.error,
    errorFailure: switched ? undefined : current.errorFailure,
  });
  const result = await readWorkspaceStarterSetups(environmentId).catch(() => ({
    status: "unavailable" as const,
    failure: { code: "load-failed" as const },
  }));
  const pending = getRemoteState(environmentId);
  if (pending.check !== check) return;
  if (readPrimaryEnvironmentId() !== environmentId) {
    setRemoteState(environmentId, {
      ...EMPTY_REMOTE_STATE,
      generation: pending.generation + 1,
      error: undefined,
      errorFailure: undefined,
    });
    return;
  }
  if (result.status === "ready") {
    setRemoteState(environmentId, {
      activity: pending.activity.filter(
        (entry) =>
          entry.phase === "queued" ||
          (isGuestStarter(entry.id) && entry.phase !== "confirmed") ||
          (entry.phase === "settings-pending" &&
            isDispatchStarterSetupId(entry.id) &&
            result.overrides[entry.id] === (entry.status === "installed")),
      ),
      overrides: result.overrides,
      available: result.available,
      resolved: true,
      check: null,
      error: undefined,
      errorFailure: undefined,
    });
  } else if (result.status === "sign-in-required") {
    setRemoteState(environmentId, {
      ...resetWorkspace(pending),
      error: result.status,
      errorFailure: undefined,
    });
  } else {
    setRemoteState(environmentId, {
      check: null,
      error: "unavailable",
      errorFailure: result.status === "unavailable" ? result.failure : undefined,
    });
  }
}

function currentMods(local: ModState, remote: RemoteState): ModState {
  return {
    enabledStarterMods: [
      ...local.enabledStarterMods.filter((id) => !isDispatchStarterSetupId(id)),
      ...DISPATCH_STARTER_SETUP_IDS.filter(
        (id) => remote.overrides[id] === true && allowsRemoteActivation(local, id),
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
  const router = useRouter();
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

  const fail = (reason?: RemoteState["error"], failureDetail?: DispatchStarterSetupFailure) => {
    toastManager.add({
      type: "error",
      title: m(msg("Could not update mods")),
      description:
        reason === "sign-in-required"
          ? m(msg("Sign in to the app and try again."))
          : formatWorkspaceModFailure(m, failureDetail),
    });
    return false;
  };

  async function write(updates: readonly ModChange[], agent = false): Promise<boolean> {
    const failure = (reason?: RemoteError, detail?: DispatchStarterSetupFailure) =>
      agent ? false : fail(reason, detail);
    if (updates.length === 0) return true;
    if (
      !ready ||
      readPrimaryEnvironmentId() !== environmentId ||
      !updates.every(({ id }) => STARTER_MODS.some((mod) => mod.id === id))
    )
      return failure();
    const current = getRemoteState(environmentId);
    if (current.saving) return false;
    const guest = updates.every(({ id }) => isGuestStarter(id));
    if (!guest && current.check && !current.resolved) return failure();
    const saving = { guest };
    const stillCurrent = () => {
      const active = getRemoteState(environmentId);
      if (active.saving !== saving) return false;
      if (readPrimaryEnvironmentId() === environmentId) return true;
      setRemoteState(environmentId, {
        ...EMPTY_REMOTE_STATE,
        generation: active.generation + 1,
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
      return failure();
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
    // Only hosted changes supersede a pending workspace read.
    setRemoteState(environmentId, {
      saving,
      check: guest ? current.check : null,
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
        ...resetWorkspace(getRemoteState(environmentId)),
        error: "sign-in-required",
      });
      return failure("sign-in-required");
    }
    const firstFailure = results.find((result) => result.status === "unavailable")?.failure;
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
      overrides: { ...getRemoteState(environmentId).overrides, ...applied },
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
    setRemoteState(environmentId, { saving: null, activity });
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
    return !error || failure(undefined, firstFailure);
  }

  async function queueInstall(id: string) {
    const mod = STARTER_MODS.find((entry) => entry.id === id);
    if (!mod || !ready || readPrimaryEnvironmentId() !== environmentId) return false;
    const current = getRemoteState(environmentId);
    const prior = current.activity.find((entry) => entry.id === id);
    if (
      !starterAvailable(id, { ...current, checking: !!current.check }) ||
      prior?.phase === "queued" ||
      prior?.phase === "applying" ||
      prior?.phase === "remote-applied"
    )
      return false;
    const controller = new AbortController();
    const queued: Activity = { id, status: "installed", phase: "queued", controller };
    setRemoteState(environmentId, {
      activity: [...current.activity.filter((entry) => entry.id !== id), queued],
    });
    const pending = () => getRemoteState(environmentId).activity.includes(queued);
    const release = () => {
      if (pending())
        setRemoteState(environmentId, {
          activity: getRemoteState(environmentId).activity.flatMap((entry) =>
            entry !== queued ? [entry] : prior?.phase === "settings-pending" ? [prior] : [],
          ),
        });
    };
    return runModInstall(
      mod.appCatalogId,
      id,
      m(mod.title),
      router,
      async (signal) => {
        // Only a claimed request may reach the settings writer. Other apps can
        // connect independently while the previous write is in flight.
        while (pending() && !signal.aborted && getRemoteState(environmentId).saving) {
          await new Promise<void>((resolve) => {
            const wake = () => {
              off();
              signal.removeEventListener("abort", wake);
              resolve();
            };
            const off = subscribe(wake);
            signal.addEventListener("abort", wake, { once: true });
          });
        }
        if (
          !pending() ||
          signal.aborted ||
          (!isGuestStarter(id) && current.generation !== getRemoteState(environmentId).generation)
        )
          return false;
        if (prior?.phase === "settings-pending") release();
        return write([{ id, status: "installed" }], true);
      },
      { signal: controller.signal },
    ).finally(release);
  }

  function cancelQueued(id: string) {
    const entry = getRemoteState(environmentId).activity.find((row) => row.id === id);
    if (entry?.phase === "queued") entry.controller.abort();
  }

  function change(id: string, status: Status) {
    return status === "installed" && modStatus(state, id) === "available"
      ? queueInstall(id)
      : write([{ id, status }]);
  }

  return {
    state,
    ready,
    available: remote.resolved ? remote.available : undefined,
    resolved: remote.resolved,
    saving: !!remote.saving,
    activity: remote.activity.map(displayActivity),
    queueInstall,
    cancelQueued,
    checking: !!remote.check,
    error: remote.error,
    errorFailure: remote.errorFailure,
    refresh: () => {
      if (ready) void refreshRemoteState(environmentId);
    },
    change,
    apply: (ids: readonly string[]) =>
      Promise.all([...new Set(ids)].map(queueInstall)).then((results) => results.every(Boolean)),
  };
}
