import { useGT } from "gt-react";
import { useSyncExternalStore, type ReactNode } from "react";
import { requestConfirmDialog } from "~/confirmDialog";
import { useRouter } from "@tanstack/react-router";
import { pendingAppSetup, waitForAppSetup } from "./library";
import { useModInstallProgress } from "./useModInstallProgress";
import { useModInstall } from "./ModGetProgress";
import { runModInstall } from "./modInstall";
import { type ModPromotion, isPromoTile, ModCard, ModCollection, ModGrid } from "./ModCard";
import { isExternalNativeApp } from "./nativeExternalClient";
import { NativeReloadBar, canReloadNativeApp } from "./NativeReloadBar";

/** Who the assistant mods talk to, in one line, from the app's bridge. */
export function assistantNote(
  gt: ReturnType<typeof useGT>,
  app: string,
  status: {
    readonly assistantEnabled: boolean;
    readonly running: boolean;
    readonly bridge: { readonly assistants?: readonly { readonly name: string }[] } | null;
  } | null,
  active?: readonly { readonly name: string }[],
) {
  if (!status?.assistantEnabled) return null;
  const assistants = active?.length ? active : (status.bridge?.assistants ?? []);
  return status.running
    ? assistants.length > 0
      ? gt`Connected: ${{ names: assistants.map((a) => `@${a.name}`).join(", ") }}`
      : gt`Open Agent-Native and connect Claude or another assistant.`
    : gt`Launch ${{ app }} from here to connect.`;
}

/** One reviewed mod of a native app, in the terms the shared card needs. */
export interface NativeMod {
  readonly id: string;
  readonly name: string;
  readonly summary: string;
  readonly screenshotName?: string;
  /** What the mod is already doing right now, from the app's own status. */
  readonly installed: boolean;
  readonly status?: string | undefined;
  /** The app Get installs first. Named while that install runs. */
  readonly requiresApp?: string | undefined;
  /** Get stays visible but cannot be pressed. The reason shows on the detail page. */
  readonly unavailable?: string | undefined;
  /** Shown before the person can press Get, when the mod reaches something sensitive. */
  readonly consent?: string | undefined;
  readonly detail?: ReactNode;
  /** Resolves "cancelled" when the person declined a native prompt. Nothing changed then. */
  readonly get: (signal: AbortSignal, saving: () => void) => Promise<"cancelled" | "reload" | void>;
  /** Cancel stays available while Get runs: it stops before turning the mod on. */
  readonly abortable?: boolean;
  readonly remove: () => Promise<void>;
}

// A sheet may disappear before its app is ready. Keep the requests outside the
// view, with one writer per native app and a cancellable wait for each selection.
interface Request {
  id: string;
  abort: AbortController;
  installing: boolean;
  phase: "waiting" | "running" | "saving";
  done: Promise<void>;
}
type Queue = { jobs: readonly Request[]; errors: Readonly<Record<string, string>> };
const queues = new Map<string, Queue>();
const empty: Queue = { jobs: [], errors: {} };
const listeners = new Set<() => void>();
function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
function snapshot(id: string) {
  return queues.get(id) ?? empty;
}
function update(id: string, queue: Queue) {
  queues.set(id, queue);
  for (const listener of listeners) listener();
}
export function NativeModCard({
  promotion,
  appId,
  mod,
  busy = false,
  appName,
  compact = false,
  sidebar = false,
  installedStatus,
  error,
}: {
  promotion?: ModPromotion | undefined;
  appId: string;
  mod: NativeMod;
  busy?: boolean;
  appName?: string;
  compact?: boolean;
  sidebar?: boolean;
  installedStatus?: ReactNode;
  error?: string | undefined;
}) {
  const gt = useGT();
  const router = useRouter();
  const { jobs, errors } = useSyncExternalStore(subscribe, () => snapshot(appId));

  function change(enable: boolean) {
    const current = snapshot(appId);
    if (busy || current.jobs.some((job) => job.id === mod.id && !job.abort.signal.aborted)) return;
    const opening = pendingAppSetup(appId);
    const abort = new AbortController();
    const setPhase = (phase: Request["phase"]) => {
      const active = snapshot(appId);
      update(appId, {
        ...active,
        jobs: active.jobs.map((item) => (item.abort === abort ? { ...item, phase } : item)),
      });
    };
    const previous = current.jobs.at(-1)?.done;
    const completion = Promise.withResolvers<void>();
    const job: Request = {
      installing: enable,
      id: mod.id,
      abort,
      phase: "waiting",
      // A queued Get can stop before apply waits for the preceding writer.
      done: previous ? previous.then(() => completion.promise) : completion.promise,
    };
    update(appId, { jobs: [...current.jobs, job], errors: { ...current.errors, [mod.id]: "" } });

    async function apply(signal: AbortSignal) {
      if (previous) await previous;
      if (signal.aborted || (opening && !(await waitForAppSetup(opening, signal)))) return false;
      if (mod.consent && !(await requestConfirmDialog(mod.consent))) return false;
      if (signal.aborted) return false;
      setPhase("running");
      const outcome = await mod.get(signal, () => setPhase("saving"));
      if (signal.aborted || outcome === "cancelled") return false;
      return outcome === "reload" ? outcome : true;
    }

    async function changeSelection() {
      try {
        if (enable) {
          await runModInstall(appId, mod.id, mod.name, router, apply, {
            fromEditor: sidebar,
            nativeMod: true,
            signal: abort.signal,
            cancel: () => abort.abort(),
          });
        } else {
          if (previous) await previous;
          if (abort.signal.aborted) return;
          setPhase("saving");
          await mod.remove();
        }
      } catch (cause) {
        if (enable || abort.signal.aborted) return;
        const latest = snapshot(appId);
        update(appId, {
          ...latest,
          errors: {
            ...latest.errors,
            [mod.id]: cause instanceof Error ? cause.message : gt`Something went wrong. Try again.`,
          },
        });
      }
    }
    void changeSelection().finally(() => {
      const latest = snapshot(appId);
      update(appId, { ...latest, jobs: latest.jobs.filter((item) => item.abort !== abort) });
      completion.resolve();
    });
  }

  const job = jobs.find((item) => item.id === mod.id && !item.abort.signal.aborted);
  const reason = mod.unavailable;

  const viewProgress = useModInstallProgress(appId, mod.id);
  // A Get picked up again after a restart has no job here.
  const install = useModInstall(appId, mod.id);
  const resumed = job ? undefined : install;
  const externalCard = !compact && isExternalNativeApp({ id: appId });
  const showExternalStatus = !!mod.unavailable && mod.installed;
  const common = {
    name: mod.name,
    summary: mod.summary,
    screenshotName: mod.screenshotName,
    requiresApp: job?.phase === "running" ? mod.requiresApp : undefined,
    feedback: (!externalCard || showExternalStatus) && mod.status && (
      <p role="status" className="text-xs wrap-anywhere text-muted-foreground">
        {mod.status}
      </p>
    ),
    appId,
    promoId: appId + ":" + mod.id,
    error: errors[mod.id] || error,
  };
  const detail = (
    <>
      {reason && !mod.installed ? (
        <p role="status" className="text-sm wrap-anywhere text-muted-foreground">
          {reason}
        </p>
      ) : null}
      {externalCard && !showExternalStatus && mod.status && (
        <p className="text-sm text-muted-foreground">{mod.status}</p>
      )}
      {mod.detail}
    </>
  );
  return (
    <ModCard
      {...common}
      promotion={promotion}
      modId={mod.id}
      appName={appName}
      compact={compact}
      sidebar={sidebar}
      installedStatus={!job && installedStatus}
      installed={mod.installed}
      pending={!!job || !!resumed}
      setupNote={
        install?.state !== "connecting" &&
        (resumed?.state === "queued" || (job?.phase === "waiting" && job.installing))
          ? gt`Queued`
          : undefined
      }
      viewProgress={(job ? job.installing : resumed || mod.installed) ? viewProgress : undefined}
      onCancel={
        job && (job.phase === "waiting" || (job.phase === "running" && mod.abortable))
          ? () => {
              const current = snapshot(appId);
              if (!current.jobs.includes(job)) return;
              job.abort.abort();
              update(appId, { ...current, jobs: [...current.jobs] });
            }
          : resumed?.state === "queued"
            ? resumed.cancel
            : undefined
      }
      disabled={busy || (!mod.installed && !!mod.unavailable)}
      onGet={() => void change(true)}
      onRemove={() => void change(false)}
    >
      {detail}
    </ModCard>
  );
}

/** The one place a native mod becomes a Store card: shared pending ring, errors and consent. */
export function NativeMods({
  appId,
  mods,
  busy = false,
  error,
}: {
  readonly appId: string;
  readonly mods: readonly NativeMod[];
  readonly busy?: boolean | undefined;
  readonly error?: string | undefined;
}) {
  return (
    <ModCollection>
      {!isExternalNativeApp({ id: appId }) && canReloadNativeApp(appId) ? (
        <NativeReloadBar appId={appId} className="justify-start" />
      ) : null}
      {error ? (
        <p role="alert" className="py-3 text-xs wrap-anywhere text-destructive">
          {error}
        </p>
      ) : null}
      <ModGrid
        items={mods.map((mod) => ({
          key: mod.id,
          promo: isPromoTile({ promoId: appId + ":" + mod.id }),
          node: <NativeModCard appId={appId} mod={mod} busy={busy} />,
        }))}
      />
    </ModCollection>
  );
}
