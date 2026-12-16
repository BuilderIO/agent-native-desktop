import { registerAppCaptureTarget } from "@agent-native/shell";
import { T, useGT } from "gt-react";
import { DatabaseIcon, ExternalLinkIcon, RefreshCwIcon, Undo2Icon } from "lucide-react";
import { useEffect, useLayoutEffect, useState } from "react";
import { requestConfirmDialog } from "~/confirmDialog";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { rememberNativeInstall } from "./library";
import { useAppFlowyBridge } from "./appflowyBridge";
import { assistantNote, NativeMods, type NativeMod } from "./NativeMods";
import {
  appflowyLaunch,
  appflowyLaunchPreview,
  appflowyRemove,
  appflowySetAssistant,
  appflowySourceDiscard,
  ensureAppFlowy,
  appflowySourcePreview,
  appflowySourceReview,
  appflowySourceRollback,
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
  if (!source?.prepared) return null;
  const kept = state?.source === "edition";
  const previewReady = Boolean(source?.previewReady);
  const needsReview = Boolean(source?.changed) && !patch;
  return (
    <details open={source.changed || previewReady} className="space-y-3 rounded-xl border p-4">
      <summary className="cursor-pointer text-sm font-medium">
        <T>Edit AppFlowy&apos;s source (optional)</T>
      </summary>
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
                await appflowySourceDiscard();
                setPatch("");
                await refresh();
              })
            }
          >
            <T>Discard</T>
          </Button>
        </div>
      )}
      <p className="text-sm text-muted-foreground">
        {gt(
          "Ask your assistant to change Dart files under frontend/appflowy_flutter/lib/ in {path}, review the changes here, then build again.",
          { path: source?.workspace ?? "" },
        )}
      </p>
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
        <Button
          size="sm"
          variant="ghost"
          disabled={!!busy || !source?.canRollback || !!source?.changed || previewReady}
          onClick={() =>
            void run("rollback", async () => {
              if (
                !(await requestConfirmDialog(
                  gt("Restore the previous version of {name}?", { name: "AppFlowy" }),
                ))
              )
                return;
              await appflowySourceRollback();
              setPatch("");
              await refresh();
              setNotice(gt("Rolled back."));
            })
          }
        >
          <Undo2Icon className="size-3.5" />
          <T>Roll back</T>
        </Button>
      </div>
      <p className="text-sm text-muted-foreground">
        <T>
          Roll back returns to the AppFlowy you kept before this one. If there is none, it removes
          this one and the source goes back to the reviewed starting point, so there is nothing to
          launch until you build again. It does not change your pages, and it does not bring back
          the official app.
        </T>
      </p>
      {patch ? (
        <pre className="max-h-72 overflow-auto rounded-lg border bg-muted/40 p-3 text-xs">
          {patch}
        </pre>
      ) : null}
    </details>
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
              An earlier version of Agent Native downloaded the official AppFlowy. It cannot be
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
            Agent Native cannot open this copy privately, because it shares its settings with every
            AppFlowy on this Mac. Open it from Applications if you want it. Agent Native does not
            change it.
          </T>
        </p>
      </section>
    );
  }
  return null;
}

export function AppFlowyDetailMods() {
  const gt = useGT();
  const [state, setState] = useState<AppFlowyStatus | null>(null);
  const [error, setError] = useState("");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Read native desktop AppFlowy installation state on mount.
  useEffect(() => {
    let live = true;
    void appflowyStatus().then(
      (next) => live && setState(next),
      (cause: unknown) =>
        live &&
        setError(cause instanceof Error ? cause.message : gt("Could not read AppFlowy status.")),
    );
    return () => {
      live = false;
    };
  }, [gt]);
  return (
    <>
      {" "}
      {error && <p role="alert">{error}</p>} <AppFlowyCards state={state} setState={setState} />
    </>
  );
}

function AppFlowyCards({
  state,
  setState,
  busy,
  assistants,
}: {
  state: AppFlowyStatus | null;
  setState: (next: AppFlowyStatus) => void;
  busy?: boolean;
  assistants?: readonly { readonly name: string }[];
}) {
  const gt = useGT();
  async function enable() {
    if (!state?.assistantAvailable) {
      const version = await ensureAppFlowy();
      if (!version) return "cancelled" as const;
      rememberNativeInstall("appflowy", version);
    }
    setState(await appflowySetAssistant(true));
  }
  const note = assistantNote(gt, "AppFlowy", state, assistants);
  const mods: NativeMod[] = state
    ? [
        {
          id: "assistant",
          name: gt("Ask an assistant about selected text"),
          summary: gt(
            "Select text in a page and press the assistant button in the toolbar. Only that selection and your question are sent. Other pages and your workspace stay in AppFlowy, and nothing is changed for you.",
          ),
          installed: state.assistantEnabled,
          requiresApp: !state.assistantAvailable && state.supported ? "AppFlowy" : undefined,
          unavailable: state.supported ? undefined : gt("AppFlowy needs an Apple silicon Mac."),
          detail: note ? <p className="text-sm text-muted-foreground">{note}</p> : null,
          get: enable,
          remove: async () => setState(await appflowySetAssistant(false)),
        },
      ]
    : [];
  return <NativeMods appId="appflowy" mods={mods} busy={busy} />;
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
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-xl font-semibold tracking-tight">
                <T>AppFlowy</T>
              </h1>
              {state?.source === "edition" ? (
                <Badge variant="outline">
                  <DatabaseIcon className="size-3" />
                  <T>Your edition</T>
                </Badge>
              ) : null}
            </div>
            <p className="text-sm text-muted-foreground">
              <T>
                Notes and docs on this Mac. You build it here from AppFlowy&apos;s open source, so
                it opens with its own local workspace. No account or server is needed and your own
                AppFlowy data is never read.
              </T>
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
                setState(await appflowyRemove());
                setNotice(gt("Removed the old official copy."));
              })
            }
          />
        ) : null}
        <AppFlowyCards state={state} setState={setState} busy={!!busy} assistants={assistants} />
        <section className="space-y-1 rounded-xl border p-4">
          <h2 className="font-semibold">
            <T>Bring pages from Notion</T>
          </h2>
          <p className="text-sm text-muted-foreground">
            <T>
              Notion sync is not included, because AppFlowy&apos;s own Notion import needs AppFlowy
              Cloud. Export from Notion as Markdown and CSV, then use AppFlowy&apos;s Import to add
              the files.
            </T>
          </p>
        </section>
      </div>
    </div>
  );
}
