import { registerAppCaptureTarget } from "@agent-native/shell";
import { T, useGT } from "gt-react";
import {
  DatabaseIcon,
  ExternalLinkIcon,
  RefreshCwIcon,
  ShieldCheckIcon,
  Undo2Icon,
} from "lucide-react";
import { useEffect, useLayoutEffect, useState } from "react";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { useAppFlowyBridge } from "./appflowyBridge";
import {
  appflowyInstall,
  appflowyLaunch,
  appflowyLaunchPreview,
  appflowySetAssistant,
  appflowySourceDiscard,
  appflowySourcePrepare,
  appflowySourcePreview,
  appflowySourceReview,
  appflowySourceRollback,
  appflowySourceSave,
  appflowySourceStatus,
  appflowyStatus,
  type AppFlowySourceStatus,
  type AppFlowyStatus,
} from "./appflowyClient";

const APPFLOWY_VERSION = "0.15.3";

function AssistantSection({
  state,
  assistants,
  busy,
  onToggle,
}: {
  readonly state: AppFlowyStatus | null;
  readonly assistants: readonly { readonly handle: string; readonly name: string }[];
  readonly busy: boolean;
  readonly onToggle: (enabled: boolean) => void;
}) {
  const gt = useGT();
  const enabled = Boolean(state?.assistantEnabled);
  return (
    <section className="space-y-3 rounded-xl border p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-52 flex-1 space-y-1">
          <h2 className="font-semibold">
            <T>Ask an assistant about selected text</T>
          </h2>
          <p className="text-sm text-muted-foreground">
            <T>
              Select text in a page and press the assistant button in the toolbar. Only that
              selection and your question are sent. Other pages and your workspace stay in AppFlowy,
              and nothing is changed for you.
            </T>
          </p>
          {state?.installed && !state.assistantAvailable ? (
            <p className="text-sm text-muted-foreground">
              <T>
                The official release has no assistant button. Build and keep your own edition to use
                it.
              </T>
            </p>
          ) : null}
        </div>
        <Switch
          size="sm"
          aria-label={gt("Ask an assistant about selected text")}
          checked={enabled}
          disabled={busy || !state?.assistantAvailable}
          onCheckedChange={onToggle}
        />
      </div>
      {enabled ? (
        <p className="text-sm text-muted-foreground">
          {state?.running
            ? assistants.length > 0
              ? gt("Connected: {names}", { names: assistants.map((a) => `@${a.name}`).join(", ") })
              : gt("Open Agent Native and connect Claude or another assistant.")
            : gt(
                "Launch AppFlowy from here to connect. A running AppFlowy picks this up on restart.",
              )}
        </p>
      ) : null}
    </section>
  );
}

function SourceSection({
  state,
  busy,
  run,
  refresh,
  setNotice,
}: {
  readonly state: AppFlowySourceStatus | null;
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
          <T>Edit AppFlowy&apos;s source</T>
        </h2>
        <p className="text-sm text-muted-foreground">
          <T>
            Change the full source for AppFlowy 0.15.3, rebuild it on this Mac and keep the build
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
              const reply = await appflowySourcePrepare();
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
            {gt(
              "Source folder: {path}. Ask your assistant to change Dart files under frontend/appflowy_flutter/lib/ there.",
              { path: state.workspace },
            )}
          </p>
          {state.missingTools.length > 0 ? (
            <p role="status" className="text-sm text-muted-foreground">
              {gt("To build, install: {tools}.", { tools: state.missingTools.join(", ") })}
            </p>
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={!!busy || !state.changed}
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
              disabled={!!busy || state.missingTools.length > 0 || (state.changed && !patch)}
              onClick={() =>
                void run("preview", async () => {
                  await appflowySourcePreview(patch);
                  await refresh();
                  setNotice(gt("Built a preview. Try it, then keep or discard it."));
                })
              }
            >
              {busy === "preview" ? <T>Building… this takes a long time</T> : <T>Build preview</T>}
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={!!busy || !state.previewReady}
              onClick={() =>
                void run("try", async () => {
                  await appflowyLaunchPreview();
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
                  await appflowySourceSave();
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
                  await appflowySourceDiscard();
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
              disabled={!!busy || !state.canRollback}
              onClick={() =>
                void run("rollback", async () => {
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
    <section className="space-y-3">
      <h2 className="text-lg font-semibold tracking-tight">
        <T>Ask an assistant about selected text</T>
      </h2>
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      <AssistantSection
        state={state}
        assistants={state?.bridge?.assistants ?? []}
        busy={false}
        onToggle={(enabled) =>
          void appflowySetAssistant(enabled).then(setState, (cause: unknown) =>
            setError(cause instanceof Error ? cause.message : gt("Could not update AppFlowy.")),
          )
        }
      />
    </section>
  );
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
              {state?.verified ? (
                <Badge variant="outline">
                  <ShieldCheckIcon className="size-3" />
                  {gt("Official {version} · Verified", {
                    version: state.version ?? APPFLOWY_VERSION,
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
                Notes and docs on this Mac. It opens with its own local workspace, so no account or
                server is needed and your own AppFlowy data is never read.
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
                    setState(await appflowyInstall());
                    setNotice(gt("Installed and verified official AppFlowy 0.15.3."));
                  })
                }
              >
                {busy === "install" ? (
                  <T>Installing verified AppFlowy…</T>
                ) : (
                  <T>Install AppFlowy</T>
                )}
              </Button>
            ) : (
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

        <AssistantSection
          state={state}
          assistants={assistants.length > 0 ? assistants : (state?.bridge?.assistants ?? [])}
          busy={!!busy}
          onToggle={(enabled) =>
            void run("assistant", async () => {
              setState(await appflowySetAssistant(enabled));
            })
          }
        />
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
