import { nativeDetailListing } from "./nativeDetailListings";
import { nativeRemoval } from "./removalRecovery";
import { registerAppCaptureTarget } from "@agent-native/shell";
import { T, useGT, useMessages } from "gt-react";
import { ExternalLinkIcon, RefreshCwIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useState } from "react";
import { requestConfirmDialog } from "~/confirmDialog";
import { Button } from "../ui/button";
import { rememberNativeInstall } from "./library";
import { useAppFlowyBridge, useAppFlowySelection } from "./appflowyBridge";
import { assistantNote, NativeMods, type NativeMod } from "./NativeMods";
import {
  appflowyLaunch,
  appflowyLaunchPreview,
  appflowyRemoveLegacy,
  appflowySetAssistant,
  appflowySetMentions,
  appflowySetMarkdown,
  appflowySourceDiscard,
  ensureAppFlowy,
  appflowySourcePreview,
  appflowySourceReview,
  appflowySourceSave,
  appflowySourceStatus,
  appflowyStatus,
  type AppFlowySourceStatus,
  type AppFlowyStatus,
} from "./appflowyClient";

function BuildSection({
  state,
  source,
  busy,
  run,
  refresh,
  setNotice,
}: {
  readonly state: AppFlowyStatus | null;
  readonly source: AppFlowySourceStatus | null;
  readonly busy: string | null;
  readonly run: (label: string, work: () => Promise<void>) => Promise<void>;
  readonly refresh: () => Promise<void>;
  readonly setNotice: (text: string) => void;
}) {
  const gt = useGT();
  const [patch, setPatch] = useState("");
  const kept = state?.source === "edition";
  const previewReady = Boolean(source?.previewReady);
  if (!source?.prepared || !(source.changed || previewReady)) return null;
  const needsReview = Boolean(source.changed) && !patch;
  return (
    <section className="space-y-3 rounded-xl border p-4">
      <Button
        size="sm"
        variant={previewReady || kept ? "outline" : "default"}
        disabled={!!busy || needsReview}
        onClick={() =>
          void run("preview", async () => {
            await appflowySourcePreview(patch);
            await refresh();
            setNotice(gt("Built AppFlowy. Try it, then keep or discard it."));
          })
        }
      >
        {busy === "preview" ? (
          <T>Building… this takes a long time</T>
        ) : previewReady || kept ? (
          <T>Build again</T>
        ) : (
          <T>Build AppFlowy</T>
        )}
      </Button>
      {needsReview ? (
        <p className="text-sm text-muted-foreground">
          <T>You changed the source. Review your changes below before building.</T>
        </p>
      ) : null}
      {kept && !previewReady && !source?.changed ? null : (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant="outline"
            disabled={!!busy || !previewReady}
            onClick={() =>
              void run("try", async () => {
                await appflowyLaunchPreview();
                setNotice(gt("Opened the new build. Your pages stay in its own private folder."));
              })
            }
          >
            <ExternalLinkIcon />
            <T>Try the new build</T>
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={!!busy || !previewReady}
            onClick={() =>
              void run("keep", async () => {
                await appflowySourceSave();
                setPatch("");
                await refresh();
                setNotice(gt("Kept. Launch now opens your AppFlowy."));
              })
            }
          >
            <T>Keep</T>
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={!!busy || (!source?.changed && !previewReady)}
            onClick={() =>
              void run("discard", async () => {
                if (
                  !(await requestConfirmDialog(
                    gt("Discard all unsaved source changes to {name}?", { name: "AppFlowy" }),
                    { variant: "destructive" },
                  ))
                )
                  return;
                await appflowySourceDiscard(patch || undefined);
                setPatch("");
                await refresh();
              })
            }
          >
            <T>Discard</T>
          </Button>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          variant="outline"
          disabled={!!busy || !source?.changed}
          onClick={() =>
            void run("review", async () => {
              setPatch(await appflowySourceReview());
            })
          }
        >
          <T>Review changes</T>
        </Button>
      </div>
      {patch ? (
        <pre className="max-h-72 overflow-auto rounded-lg border bg-muted/40 p-3 text-xs">
          {patch}
        </pre>
      ) : null}
    </section>
  );
}

function LegacySection({
  state,
  busy,
  onRemove,
}: {
  readonly state: AppFlowyStatus;
  readonly busy: boolean;
  readonly onRemove: () => void;
}) {
  if (state.legacyManaged) {
    return (
      <section className="space-y-3 rounded-xl border p-4">
        <div className="space-y-1">
          <h2 className="font-semibold">
            <T>Official AppFlowy from an earlier version</T>
          </h2>
          <p className="text-sm text-muted-foreground">
            <T>
              An earlier version of Agent-Native downloaded the official AppFlowy. It cannot be
              opened privately, so it is no longer used. Removing it deletes that copy. Your pages
              and your own AppFlowy stay.
            </T>
          </p>
        </div>
        <Button size="sm" variant="destructive-outline" disabled={busy} onClick={onRemove}>
          <T>Remove old copy</T>
        </Button>
      </section>
    );
  }
  if (state.source === "system") {
    return (
      <section className="space-y-1 rounded-xl border p-4">
        <h2 className="font-semibold">
          <T>AppFlowy in Applications</T>
        </h2>
        <p className="text-sm text-muted-foreground">
          <T>
            Agent-Native cannot open this copy privately, because it shares its settings with every
            AppFlowy on this Mac. Open it from Applications if you want it. Agent-Native does not
            change it.
          </T>
        </p>
      </section>
    );
  }
  return null;
}

export function useAppFlowyDetailMods(enabled: boolean) {
  const gt = useGT();
  const [state, setState] = useState<AppFlowyStatus | null>(null);
  const [error, setError] = useState("");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Read native desktop AppFlowy installation state on mount.
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    void appflowyStatus().then(
      (next) => {
        if (live) {
          setState(next);
          setError("");
        }
      },
      (cause: unknown) =>
        live &&
        setError(cause instanceof Error ? cause.message : gt("Could not read AppFlowy status.")),
    );
    return () => {
      live = false;
    };
  }, [gt, enabled]);
  return {
    mods: useAppFlowyMods({ state: enabled ? state : null, setState, browse: !enabled }),
    error: enabled ? error : "",
  };
}

export function AppFlowyDetailMods() {
  const { mods, error } = useAppFlowyDetailMods(true);
  return <NativeMods appId="appflowy" mods={mods} error={error} />;
}

function useAppFlowyMods({
  state,
  setState,
  browse = false,
  assistants,
}: {
  state: AppFlowyStatus | null;
  setState: (next: AppFlowyStatus) => void;
  browse?: boolean;
  assistants?: readonly { readonly name: string }[];
}) {
  const m = useMessages();
  const gt = useGT();
  async function enable(signal: AbortSignal, mod?: "agent-mentions" | "export-markdown") {
    if (mod || !state?.assistantAvailable) {
      const version = await ensureAppFlowy(signal, mod);
      if (!version || signal.aborted) return "cancelled" as const;
      rememberNativeInstall("appflowy", version);
    }
    signal.throwIfAborted();
    const next = await (mod === "agent-mentions"
      ? appflowySetMentions(true)
      : mod
        ? appflowySetMarkdown(true)
        : appflowySetAssistant(true));
    setState(next);
    const saved =
      mod === "agent-mentions"
        ? next.mentionsEnabled
        : mod
          ? next.markdownEnabled
          : next.assistantEnabled;
    if (!next.installed || !saved) throw new Error(gt("Something went wrong. Try again."));
  }
  const note = assistantNote(gt, "AppFlowy", state, assistants);
  const availability = {
    requiresApp:
      !state?.assistantAvailable && (browse || state?.supported) ? "AppFlowy" : undefined,
    unavailable:
      browse || state?.supported ? undefined : gt("AppFlowy needs an Apple silicon Mac."),
  };
  const remove = nativeRemoval("appflowy", setState);
  const mods: NativeMod[] =
    state || browse
      ? [
          {
            id: "assistant",
            name: gt("Ask an assistant about selected text"),
            summary: gt(
              "Select text in a page and press the assistant button in the toolbar. Only that selection and your question are sent. Other pages and your workspace stay in AppFlowy, and nothing is changed for you.",
            ),
            installed: !!state?.assistantEnabled,
            ...availability,
            detail: note ? <p className="text-sm text-muted-foreground">{note}</p> : null,
            abortable: true,
            get: (signal) => enable(signal),
            remove: remove("assistant", "assistantEnabled", () => appflowySetAssistant(false)),
          },
          {
            ...nativeDetailListing("appflowy", "agent-mentions", m),
            ...availability,
            installed: !!state?.mentionsEnabled,
            abortable: true,
            get: (signal) => enable(signal, "agent-mentions"),
            remove: remove("agent-mentions", "mentionsEnabled", () => appflowySetMentions(false)),
          },
          {
            ...nativeDetailListing("appflowy", "export-markdown", m),
            ...availability,
            installed: !!state?.markdownEnabled,
            status: state?.markdownEnabled
              ? gt(
                  "Choose Export Markdown beside a page or space, or in Manage data for the whole workspace.",
                )
              : undefined,
            abortable: true,
            get: (signal) => enable(signal, "export-markdown"),
            remove: remove("export-markdown", "markdownEnabled", () => appflowySetMarkdown(false)),
          },
        ]
      : [];
  return mods;
}

export function AppFlowySurface({ visible = true }: { readonly visible?: boolean } = {}) {
  const gt = useGT();
  const externalCaptureReason = gt("AppFlowy runs in its own window and cannot be captured here.");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- report truthfully that the native AppFlowy window is not captured via Electron.
  useLayoutEffect(() => {
    if (!visible) return;
    return registerAppCaptureTarget({
      key: "editor:appflowy",
      appId: "appflowy",
      appName: "AppFlowy",
      kind: "unsupported",
      token: "appflowy:external",
      unsupportedReason: externalCaptureReason,
    });
  }, [visible, externalCaptureReason]);
  const [state, setState] = useState<AppFlowyStatus | null>(null);
  const [source, setSource] = useState<AppFlowySourceStatus | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const { assistants } = useAppFlowyBridge(state, setState);
  const mods = useAppFlowyMods({ state, setState, assistants });
  useAppFlowySelection(visible && Boolean(state?.running));

  async function refresh() {
    const [next, nextSource] = await Promise.all([
      appflowyStatus(),
      appflowySourceStatus().catch(() => null),
    ]);
    setState(next);
    setSource(nextSource);
  }

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Load native AppFlowy status when opening the AppFlowy tab.
  useEffect(() => {
    let live = true;
    void Promise.all([appflowyStatus(), appflowySourceStatus().catch(() => null)]).then(
      ([next, nextSource]) => {
        if (!live) return;
        setState(next);
        setSource(nextSource);
      },
      (cause: unknown) => {
        if (live)
          setError(cause instanceof Error ? cause.message : gt("Could not check AppFlowy status."));
      },
    );
    return () => {
      live = false;
    };
  }, [gt]);

  async function run(label: string, work: () => Promise<void>) {
    setBusy(label);
    setError("");
    try {
      await work();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : gt("AppFlowy action failed."));
    }
    setBusy(null);
  }

  return (
    <div className="flex size-full min-h-0 flex-col overflow-y-auto scrollbar-gutter-both bg-background text-foreground">
      <div className="mx-auto w-full max-w-4xl space-y-6 px-6 py-6">
        <header className="flex flex-wrap items-center justify-between gap-4 border-b pb-5">
          <div className="space-y-1">
            <h1 className="text-xl font-semibold tracking-tight">
              <T>AppFlowy</T>
            </h1>
            <p className="text-sm text-muted-foreground">
              <T>Notes and docs that stay on this Mac.</T>
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={!!busy}
              onClick={() => void run("refresh", refresh)}
            >
              <RefreshCwIcon className={busy === "refresh" ? "animate-spin" : ""} />
              <T>Refresh</T>
            </Button>
            {state?.source === "edition" ? (
              <Button
                size="sm"
                disabled={!!busy}
                onClick={() =>
                  void run("launch", async () => {
                    const next = await appflowyLaunch(state.assistantEnabled);
                    setState(next);
                    setNotice(
                      next.assistantEnabled
                        ? gt("Launched AppFlowy with the assistant button.")
                        : gt("Launched AppFlowy."),
                    );
                  })
                }
              >
                <ExternalLinkIcon />
                {busy === "launch" ? <T>Launching…</T> : <T>Launch AppFlowy</T>}
              </Button>
            ) : null}
          </div>
        </header>

        {error ? (
          <p
            role="alert"
            className="rounded-lg border border-destructive/40 px-4 py-2.5 text-sm text-destructive"
          >
            {error}
          </p>
        ) : null}
        {notice ? (
          <p
            role="status"
            className="rounded-lg border bg-muted/40 px-4 py-2.5 text-sm text-muted-foreground"
          >
            {notice}
          </p>
        ) : null}

        {state?.supported === false ? (
          <p role="status" className="rounded-lg border px-4 py-2.5 text-sm text-muted-foreground">
            <T>AppFlowy is built on this Mac and needs an Apple silicon Mac.</T>
          </p>
        ) : (
          <BuildSection
            state={state}
            source={source}
            busy={busy}
            run={run}
            refresh={refresh}
            setNotice={setNotice}
          />
        )}
        {state ? (
          <LegacySection
            state={state}
            busy={!!busy}
            onRemove={() =>
              void run("remove", async () => {
                if (
                  !(await requestConfirmDialog(
                    gt(
                      "Remove the official AppFlowy that an earlier version downloaded? Your pages and your own AppFlowy stay.",
                    ),
                    { variant: "destructive" },
                  ))
                )
                  return;
                const next = await appflowyRemoveLegacy();
                setState(next);
                if (next.legacyManaged) throw new Error(gt("Could not remove the old copy."));
                setNotice(gt("Removed the old official copy."));
              })
            }
          />
        ) : null}
        <NativeMods appId="appflowy" mods={mods} busy={!!busy} />
      </div>
    </div>
  );
}
