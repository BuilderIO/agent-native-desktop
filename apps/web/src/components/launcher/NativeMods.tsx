import { useGT } from "gt-react";
import { useSyncExternalStore, type ReactNode } from "react";
import { requestConfirmDialog } from "~/confirmDialog";
import { pendingAppSetup } from "./library";
import { ModCard, ModCollection } from "./ModCard";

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
      ? gt("Connected: {names}", { names: assistants.map((a) => `@${a.name}`).join(", ") })
      : gt("Open Agent Native and connect Claude or another assistant.")
    : gt("Launch {app} from here to connect. A running {app} picks this up on restart.", { app });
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
  readonly requiresApp?: string | undefined;
  /** Get stays visible but cannot be pressed. The reason shows on the detail page. */
  readonly unavailable?: string | undefined;
  /** The mod cannot be offered at all right now. Shown instead of Get. */
  readonly paused?: string | undefined;
  /** Shown before the person can press Get, when the mod reaches something sensitive. */
  readonly consent?: string | undefined;
  readonly detail?: ReactNode;
  /** Resolves "cancelled" when the person declined a native prompt. Nothing changed then. */
  readonly get: () => Promise<"cancelled" | void>;
  readonly remove: () => Promise<void>;
}

// A sheet may disappear before its app is ready. Keep the requests outside the
// view, with one writer per native app and a cancellable wait for each selection.
interface Request {
  id: string;
  abort: AbortController;
  running: boolean;
  run: () => Promise<void>;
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
export function useNativeModsPending(app: string) {
  return useSyncExternalStore(subscribe, () => snapshot(app).jobs.length > 0);
}
async function drain(app: string) {
  let job = snapshot(app).jobs[0];
  while (job) {
    await job.run();
    const current = snapshot(app);
    update(app, { ...current, jobs: current.jobs.slice(1) });
    job = snapshot(app).jobs[0];
  }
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
  const gt = useGT();
  const { jobs, errors } = useSyncExternalStore(subscribe, () => snapshot(appId));

  function change(mod: NativeMod, enable: boolean) {
    const current = snapshot(appId);
    if (busy || current.jobs.some((job) => job.id === mod.id && !job.abort.signal.aborted)) return;
    const opening = pendingAppSetup(appId);
    const abort = new AbortController();
    const job: Request = {
      id: mod.id,
      abort,
      running: false,
      async run() {
        try {
          if (opening && !(await opening)) return;
          if (abort.signal.aborted) return;
          if (enable && mod.consent && !(await requestConfirmDialog(mod.consent))) return;
          if (abort.signal.aborted) return;
          const active = snapshot(appId);
          update(appId, {
            ...active,
            jobs: active.jobs.map((item) => (item === job ? { ...item, running: true } : item)),
          });
          if (enable) await mod.get();
          else await mod.remove();
        } catch (cause) {
          if (abort.signal.aborted) return;
          const latest = snapshot(appId);
          update(appId, {
            ...latest,
            errors: {
              ...latest.errors,
              [mod.id]:
                cause instanceof Error ? cause.message : gt("Something went wrong. Try again."),
            },
          });
        }
      },
    };
    update(appId, { jobs: [...current.jobs, job], errors: { ...current.errors, [mod.id]: "" } });
    if (!current.jobs.length) void drain(appId);
  }

  return (
    <ModCollection>
      <div className="grid gap-4 @2xl:grid-cols-2">
        {error ? (
          <p role="alert" className="py-3 text-xs wrap-anywhere text-destructive">
            {error}
          </p>
        ) : null}
        {mods.map((mod) => {
          const job = jobs.find((item) => item.id === mod.id && !item.abort.signal.aborted);
          const reason = mod.paused ?? mod.unavailable;
          const status = mod.requiresApp
            ? gt("Installs {app} first", { app: mod.requiresApp })
            : mod.status;
          const common = {
            name: mod.name,
            summary: mod.summary,
            screenshotName: mod.screenshotName,
            feedback: status && (
              <p role="status" className="text-xs wrap-anywhere text-muted-foreground">
                {status}
              </p>
            ),
            promoId: appId + ":" + mod.id,
            error: errors[mod.id] || undefined,
          };
          const detail = (
            <>
              {reason && !mod.installed ? (
                <p role="status" className="text-sm wrap-anywhere text-muted-foreground">
                  {reason}
                </p>
              ) : null}
              {mod.detail}
            </>
          );
          return mod.paused && !mod.installed ? (
            <ModCard
              key={mod.id}
              {...common}
              action={
                <span className="text-xs font-medium text-muted-foreground">{gt("Paused")}</span>
              }
            >
              {detail}
            </ModCard>
          ) : (
            <ModCard
              key={mod.id}
              {...common}
              installed={mod.installed}
              pending={!!job}
              onCancel={
                job && !job.running
                  ? () => {
                      const current = snapshot(appId);
                      if (!current.jobs.includes(job)) return;
                      job.abort.abort();
                      update(appId, { ...current, jobs: [...current.jobs] });
                    }
                  : undefined
              }
              disabled={busy || (!mod.installed && !!mod.unavailable)}
              onGet={() => void change(mod, true)}
              onRemove={() => void change(mod, false)}
            >
              {detail}
            </ModCard>
          );
        })}
      </div>
    </ModCollection>
  );
}
