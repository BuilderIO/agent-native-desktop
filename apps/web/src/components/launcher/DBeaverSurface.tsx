import { nativeDetailListing } from "./nativeDetailListings";
import { nativeRemoval } from "./removalRecovery";
import { registerAppCaptureTarget } from "@agent-native/shell";
import { T, useGT, useMessages } from "gt-react";
import {
  DatabaseIcon,
  ExternalLinkIcon,
  RefreshCwIcon,
  ShieldCheckIcon,
  Undo2Icon,
} from "lucide-react";
import { useEffect, useLayoutEffect, useState } from "react";
import { requestConfirmDialog } from "~/confirmDialog";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { useDBeaverBridge, useDBeaverSurfaceClaim } from "./dbeaverBridge";
import { rememberNativeInstall } from "./library";
import { assistantNote, NativeMods, type NativeMod } from "./NativeMods";
import {
  dbeaverInstall,
  dbeaverLaunch,
  dbeaverLaunchPreview,
  dbeaverSetAssistant,
  dbeaverSetStudio,
  dbeaverSetMermaid,
  dbeaverSetCompare,
  dbeaverSourceDiscard,
  dbeaverSourcePrepare,
  dbeaverSourcePreview,
  dbeaverSourceReview,
  dbeaverSourceRollback,
  dbeaverSourceSave,
  dbeaverSourceStatus,
  dbeaverStatus,
  type DBeaverSourceStatus,
  type DBeaverStatus,
} from "./dbeaverClient";

const DBEAVER_VERSION = "26.3.0";

function SourceSection({
  state,
  busy,
  run,
  refresh,
  setNotice,
}: {
  readonly state: DBeaverSourceStatus | null;
  readonly busy: string | null;
  readonly run: (label: string, work: () => Promise<void>) => Promise<void>;
  readonly refresh: () => Promise<void>;
  readonly setNotice: (text: string) => void;
}) {
  const gt = useGT();
  const [patch, setPatch] = useState("");
  return (
    <section className="space-y-3 rounded-xl border p-4">
      <div className="space-y-1">
        <h2 className="font-semibold">
          <T>Edit DBeaver&apos;s source</T>
        </h2>
        <p className="text-sm text-muted-foreground">
          <T>
            Change the full Community source for DBeaver 26.3.0, rebuild it here and keep the build
            only after you have tried it. The official app stays installed and Roll back returns to
            it.
          </T>
        </p>
      </div>
      {!state?.prepared ? (
        <Button
          size="sm"
          disabled={!!busy}
          onClick={() =>
            void run("prepare", async () => {
              const reply = await dbeaverSourcePrepare();
              if (reply.setupIssue === "failed")
                throw new Error(gt("Could not set up source editing. Try again."));
              await refresh();
            })
          }
        >
          {busy === "prepare" ? <T>Setting up…</T> : <T>Set up source editing</T>}
        </Button>
      ) : (
        <div className="space-y-3">
          <p className="break-all text-xs text-muted-foreground">
            {gt("Source folder: {path}. Ask your assistant to change files under plugins/ there.", {
              path: state.workspace,
            })}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={!!busy || !state.changed}
              onClick={() =>
                void run("review", async () => {
                  setPatch(await dbeaverSourceReview());
                })
              }
            >
              <T>Review changes</T>
            </Button>
            <Button
              size="sm"
              disabled={!!busy || !patch}
              onClick={() =>
                void run("preview", async () => {
                  await dbeaverSourcePreview(patch);
                  await refresh();
                  setNotice(gt("Built a preview. Try it, then keep or discard it."));
                })
              }
            >
              {busy === "preview" ? (
                <T>Building… this takes several minutes</T>
              ) : (
                <T>Build preview</T>
              )}
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={!!busy || !state.previewReady}
              onClick={() =>
                void run("try", async () => {
                  await dbeaverLaunchPreview();
                  setNotice(gt("Launched the preview."));
                })
              }
            >
              <ExternalLinkIcon />
              <T>Try preview</T>
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={!!busy || !state.previewReady}
              onClick={() =>
                void run("keep", async () => {
                  await dbeaverSourceSave();
                  setPatch("");
                  await refresh();
                  setNotice(gt("Kept. Launch now opens your edition."));
                })
              }
            >
              <T>Keep</T>
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={!!busy || (!state.changed && !state.previewReady)}
              onClick={() =>
                void run("discard", async () => {
                  if (
                    !(await requestConfirmDialog(
                      gt("Discard all unsaved source changes to {name}?", { name: "DBeaver" }),
                      { variant: "destructive" },
                    ))
                  )
                    return;
                  await dbeaverSourceDiscard(patch || undefined);
                  setPatch("");
                  await refresh();
                })
              }
            >
              <T>Discard</T>
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={!!busy || !state.canRollback || state.changed || state.previewReady}
              onClick={() =>
                void run("rollback", async () => {
                  if (
                    !(await requestConfirmDialog(
                      gt("Restore the previous version of {name}?", { name: "DBeaver" }),
                    ))
                  )
                    return;
                  await dbeaverSourceRollback();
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
          {patch ? (
            <pre className="max-h-72 overflow-auto rounded-lg border bg-muted/40 p-3 text-xs">
              {patch}
            </pre>
          ) : null}
        </div>
      )}
    </section>
  );
}

export function useDBeaverDetailMods(enabled: boolean) {
  const gt = useGT();
  const [state, setState] = useState<DBeaverStatus | null>(null);
  const [error, setError] = useState("");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Read native desktop DBeaver installation state on mount.
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    void dbeaverStatus().then(
      (next) => {
        if (live) {
          setState(next);
          setError("");
        }
      },
      (cause: unknown) =>
        live &&
        setError(cause instanceof Error ? cause.message : gt("Could not read DBeaver status.")),
    );
    return () => {
      live = false;
    };
  }, [gt, enabled]);
  return {
    mods: useDBeaverMods({ state: enabled ? state : null, setState, browse: !enabled }),
    error: enabled ? error : "",
  };
}

export function DBeaverDetailMods() {
  const { mods, error } = useDBeaverDetailMods(true);
  return <NativeMods appId="dbeaver" mods={mods} error={error} />;
}

function useDBeaverMods({
  state,
  setState,
  browse = false,
  assistants,
}: {
  state: DBeaverStatus | null;
  setState: (next: DBeaverStatus) => void;
  browse?: boolean;
  assistants?: readonly { readonly name: string }[];
}) {
  const m = useMessages();
  const gt = useGT();
  async function set(toggle: typeof dbeaverSetAssistant, enabled: boolean, signal?: AbortSignal) {
    let current = state;
    if (enabled && !current?.installed) {
      current = await dbeaverInstall();
      signal?.throwIfAborted();
      setState(current);
      if (!current.installed) throw new Error(gt("Could not install DBeaver. Try again."));
      rememberNativeInstall("dbeaver", current.version ?? DBEAVER_VERSION);
    }
    signal?.throwIfAborted();
    const next = await toggle(enabled);
    setState(next);
    const saved =
      toggle === dbeaverSetAssistant
        ? next.assistantEnabled
        : toggle === dbeaverSetMermaid
          ? next.mermaidEnabled
          : toggle === dbeaverSetCompare
            ? next.compareEnabled
            : next.studioEnabled;
    if (enabled && (!next.installed || !saved))
      throw new Error(gt("Something went wrong. Try again."));
  }
  const note = assistantNote(gt, "DBeaver", state, assistants);
  const remove = nativeRemoval("dbeaver", setState);
  const mods: NativeMod[] =
    state || browse
      ? [
          {
            ...nativeDetailListing("dbeaver", "assistant", m),
            installed: !!state?.assistantEnabled,
            requiresApp: !state?.installed ? "DBeaver" : undefined,
            abortable: true,
            get: (signal) => set(dbeaverSetAssistant, true, signal),
            remove: remove("assistant", "assistantEnabled", () => dbeaverSetAssistant(false)),
            detail: note ? <p className="text-sm text-muted-foreground">{note}</p> : null,
          },
          {
            ...nativeDetailListing("dbeaver", "copy-mermaid", m),
            installed: !!state?.mermaidEnabled,
            requiresApp: !state?.installed ? "DBeaver" : undefined,
            status: state?.mermaidEnabled
              ? gt("Select tables, then right-click and choose Copy Mermaid.")
              : undefined,
            abortable: true,
            get: (signal) => set(dbeaverSetMermaid, true, signal),
            remove: remove("copy-mermaid", "mermaidEnabled", () => dbeaverSetMermaid(false)),
          },
          {
            ...nativeDetailListing("dbeaver", "compare-results", m),
            installed: !!state?.compareEnabled,
            requiresApp: !state?.installed ? "DBeaver" : undefined,
            status: state?.compareEnabled
              ? gt("Right-click a results grid and choose Compare results.")
              : undefined,
            abortable: true,
            get: (signal) => set(dbeaverSetCompare, true, signal),
            remove: remove("compare-results", "compareEnabled", () => dbeaverSetCompare(false)),
          },
          {
            id: "query-studio",
            name: gt("Query studio"),
            summary: gt(
              "See more of your SQL and results with fewer toolbar buttons and compact, striped rows.",
            ),
            installed: !!state?.studioEnabled,
            requiresApp: !state?.installed ? "DBeaver" : undefined,
            abortable: true,
            get: (signal) => set(dbeaverSetStudio, true, signal),
            remove: remove("query-studio", "studioEnabled", () => dbeaverSetStudio(false)),
          },
        ]
      : [];
  return mods;
}

export function DBeaverSurface({ visible = true }: { readonly visible?: boolean } = {}) {
  const gt = useGT();
  const externalCaptureReason = gt("DBeaver runs in its own window and cannot be captured here.");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- report truthfully that the native DBeaver window is not captured via Electron.
  useLayoutEffect(() => {
    if (!visible) return;
    return registerAppCaptureTarget({
      key: "editor:dbeaver",
      appId: "dbeaver",
      appName: "DBeaver",
      kind: "unsupported",
      token: "dbeaver:external",
      unsupportedReason: externalCaptureReason,
    });
  }, [visible, externalCaptureReason]);
  const [state, setState] = useState<DBeaverStatus | null>(null);
  const [source, setSource] = useState<DBeaverSourceStatus | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  useDBeaverSurfaceClaim();
  const { assistants } = useDBeaverBridge(state, setState);
  const mods = useDBeaverMods({ state, setState, assistants });

  async function refresh() {
    const [next, nextSource] = await Promise.all([
      dbeaverStatus(),
      dbeaverSourceStatus().catch(() => null),
    ]);
    setState(next);
    setSource(nextSource);
  }

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Load native DBeaver status when opening the DBeaver tab.
  useEffect(() => {
    let live = true;
    void Promise.all([dbeaverStatus(), dbeaverSourceStatus().catch(() => null)]).then(
      ([next, nextSource]) => {
        if (!live) return;
        setState(next);
        setSource(nextSource);
      },
      (cause: unknown) => {
        if (live)
          setError(cause instanceof Error ? cause.message : gt("Could not check DBeaver status."));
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
      setError(cause instanceof Error ? cause.message : gt("DBeaver action failed."));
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
                <T>DBeaver</T>
              </h1>
              {state?.verified ? (
                <Badge variant="outline">
                  <ShieldCheckIcon className="size-3" />
                  {gt("Official {version} · Verified", {
                    version: state.version ?? DBEAVER_VERSION,
                  })}
                </Badge>
              ) : state?.source === "edition" ? (
                <Badge variant="outline">
                  <DatabaseIcon className="size-3" />
                  <T>Your edition</T>
                </Badge>
              ) : null}
            </div>
            <p className="text-sm text-muted-foreground">
              <T>
                Native macOS database tool. It opens with its own workspace, so your other DBeaver
                connections and passwords are never read.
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
            {!state?.installed ? (
              <Button
                size="sm"
                disabled={!!busy || state?.supported === false}
                onClick={() =>
                  void run("install", async () => {
                    setState(await dbeaverInstall());
                    setNotice(gt("Installed and verified official DBeaver 26.3.0."));
                  })
                }
              >
                {busy === "install" ? <T>Installing verified DBeaver…</T> : <T>Install DBeaver</T>}
              </Button>
            ) : (
              <Button
                size="sm"
                disabled={!!busy}
                onClick={() =>
                  void run("launch", async () => {
                    const next = await dbeaverLaunch(state.assistantEnabled);
                    setState(next);
                    setNotice(
                      next.assistantEnabled
                        ? gt("Launched DBeaver with the assistant command.")
                        : gt("Launched DBeaver."),
                    );
                  })
                }
              >
                <ExternalLinkIcon />
                {busy === "launch" ? <T>Launching…</T> : <T>Launch DBeaver</T>}
              </Button>
            )}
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

        <NativeMods appId="dbeaver" mods={mods} busy={!!busy} />
        {state?.supported !== false ? (
          <SourceSection
            state={source}
            busy={busy}
            run={run}
            refresh={refresh}
            setNotice={setNotice}
          />
        ) : null}
      </div>
    </div>
  );
}
