import { useGT, plural, part } from "gt-react";
import { useEffect, useState, useSyncExternalStore } from "react";
import { source } from "./sourceClient";

export type GetStage =
  | "approval"
  | "downloading"
  | "installing"
  | "waiting"
  | "building"
  | "opening";
type Entry = { readonly stage: GetStage; readonly startedAt: number };

// The desktop reports setup stages. The launcher adds opening when it hands over to the app.
let stages: ReadonlyMap<string, Entry> = new Map();
const listeners = new Set<() => void>();
// The desktop pushes each stage once, so the subscription outlives every view. A Store that was
// closed mid-install then reopens on the latest stage, and a finished or cancelled install
// clears its own entry.
let unsubscribe: (() => void) | undefined;
let subscribedTo: unknown;

// Read the desktop bridge at subscribe time, so a launcher without it simply never reports a stage.
function subscribeToGetStage(listener: typeof setGetStage) {
  const { launcherPackages } = globalThis as typeof globalThis & {
    launcherPackages?: {
      onGetStage?: (
        listener: (
          app: string,
          stage: Exclude<GetStage, "opening"> | null,
          startedAt: number,
        ) => void,
      ) => () => void;
    };
  };
  return launcherPackages?.onGetStage?.(listener);
}

export function setGetStage(app: string, stage: GetStage | null, startedAt = Date.now()) {
  if (stages.get(app)?.stage === stage || (!stage && !stages.has(app))) return;
  const next = new Map(stages);
  if (stage) next.set(app, { stage, startedAt });
  else next.delete(app);
  stages = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  const { launcherPackages } = globalThis as typeof globalThis & { launcherPackages?: object };
  // A different bridge (a reloaded host) replaces the old subscription.
  if (!unsubscribe || subscribedTo !== launcherPackages) {
    unsubscribe?.();
    subscribedTo = launcherPackages;
    unsubscribe = subscribeToGetStage(setGetStage);
  }
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export function readGetStage(app: string) {
  return stages.get(app);
}

export function useGetStage(app: string) {
  return useSyncExternalStore(subscribe, () => stages.get(app));
}

export function useGetStages() {
  return useSyncExternalStore(subscribe, () => stages);
}

function formatElapsedSeconds(totalSeconds: number) {
  const clamped = Math.max(0, Math.floor(totalSeconds));
  const minutes = Math.floor(clamped / 60);
  const seconds = clamped % 60;
  return minutes > 0 ? `${minutes}m ${String(seconds).padStart(2, "0")}s` : `${seconds}s`;
}

const SHOW_ELAPSED_AFTER_SECONDS = 10;

export function Elapsed({
  paused = false,
  minSeconds = SHOW_ELAPSED_AFTER_SECONDS,
}: {
  paused?: boolean | undefined;
  minSeconds?: number | undefined;
}) {
  // Count delivered active 1s ticks so sleep and user waits never inflate elapsed time.
  const [seconds, setSeconds] = useState(0);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The active 1s interval is the external source this label displays.
  useEffect(() => {
    if (paused) return;
    const timer = window.setInterval(() => setSeconds((count) => count + 1), 1000);
    return () => window.clearInterval(timer);
  }, [paused]);
  if (paused || seconds < minSeconds) return null;
  return (
    <span aria-hidden className="tabular-nums text-muted-foreground">
      {formatElapsedSeconds(seconds)}
    </span>
  );
}

export function getStageLabel(
  gt: ReturnType<typeof useGT>,
  name: string,
  stage: GetStage | undefined,
) {
  if (stage === "approval") return `${name} · ${gt`Waiting for approval`}`;
  if (stage === "waiting") return `${name} · ${gt`Waiting for another install`}`;
  return stage === "downloading"
    ? gt`Downloading ${{ app: name }}…`
    : stage === "installing"
      ? gt`Installing dependencies for ${{ app: name }}…`
      : stage === "building"
        ? gt`Building ${{ app: name }}…`
        : stage === "opening"
          ? gt`Opening ${{ app: name }}…`
          : gt`Preparing ${{ app: name }}…`;
}

/** The one place a Store Get says what it is doing: a stage in plain words, then the time once it runs long. */
export function GetProgressText({
  app,
  name,
  timer = true,
}: {
  app: string;
  name: string;
  timer?: boolean;
}) {
  const gt = useGT();
  const entry = useGetStage(app);
  const label = getStageLabel(gt, name, entry?.stage);
  return (
    <>
      {label}
      {timer && (
        <Elapsed
          key={entry?.startedAt ?? app}
          paused={entry?.stage === "approval" || entry?.stage === "waiting"}
        />
      )}
    </>
  );
}

/** What this Mac has measured about building an app: whether the next build starts cold, and how long the last one took. */
export type BuildTiming = { readonly cold: boolean; readonly lastMs?: number };

/** Reads the host's own build measurements while an install is running, so its wording can be honest. */
export function useBuildTiming(app: string, running: boolean) {
  const [timing, setTiming] = useState<BuildTiming>();
  const stage = useGetStage(app)?.stage;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Reads the host's measured build history once per stage of a running install.
  useEffect(() => {
    if (!running || stage === "approval") return;
    let live = true;
    void Promise.resolve()
      .then(() => source({ action: "editorStatus", id: app }))
      .then(
        (reply) => {
          if (!live) return;
          const last = reply.lastBuild;
          setTiming({
            cold: reply.coldBuild !== false,
            ...(last?.outcome === "succeeded" ? { lastMs: last.durationMs } : {}),
          });
        },
        () => undefined,
      );
    return () => {
      live = false;
    };
  }, [app, running, stage]);
  return running ? timing : undefined;
}

/** A duration in the words a person would use: "45 seconds", "4 minutes". */
export function roughDuration(gt: ReturnType<typeof useGT>, ms: number) {
  const seconds = Math.max(1, Math.round(ms / 1000));
  if (seconds < 90)
    return gt`${plural({ count: seconds }, { one: part`${{ count: seconds }} second`, other: part`${{ count: seconds }} seconds` })}`;
  const minutes = Math.round(seconds / 60);
  return gt`${plural({ count: minutes }, { one: part`${{ count: minutes }} minute`, other: part`${{ count: minutes }} minutes` })}`;
}
