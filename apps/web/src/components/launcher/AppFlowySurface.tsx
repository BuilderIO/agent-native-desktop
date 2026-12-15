import { registerAppCaptureTarget } from "@agent-native/shell";
import { T, useGT } from "gt-react";
import {
  CircleAlertIcon,
  CircleCheckIcon,
  CircleIcon,
  DatabaseIcon,
  ExternalLinkIcon,
  RefreshCwIcon,
  Undo2Icon,
} from "lucide-react";
import { useEffect, useLayoutEffect, useState, type ReactNode } from "react";
import { requestConfirmDialog } from "~/confirmDialog";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { useAppFlowyBridge } from "./appflowyBridge";
import {
  appflowyLaunch,
  appflowyLaunchPreview,
  appflowyRemove,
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
  type AppFlowyTool,
} from "./appflowyClient";

const TOOL_NAMES: Record<AppFlowyTool, string> = {
  xcode: "Xcode",
  flutter: "Flutter 3.27.4",
  rust: "Rust",
  "cargo-make": "cargo-make",
  duckscript: "duckscript",
  cocoapods: "CocoaPods",
};

function ToolHint({ tool }: { readonly tool: AppFlowyTool }) {
  switch (tool) {
    case "xcode":
      return <T>Install Xcode from the Mac App Store, then open it once to accept its license.</T>;
    case "flutter":
      return (
        <T>
          Install exactly this version from docs.flutter.dev/release/archive. Other versions do not
          build this AppFlowy.
        </T>
      );
    case "rust":
      return <T>Install Rust with rustup from rustup.rs.</T>;
    case "cargo-make":
      return (
        <T>
          Run <code>cargo install --locked cargo-make</code> in Terminal.
        </T>
      );
    case "duckscript":
      return (
        <T>
          Run <code>cargo install --locked duckscript_cli</code> in Terminal.
        </T>
      );
    case "cocoapods":
      return (
        <T>
          Run <code>brew install cocoapods</code> in Terminal.
        </T>
      );
  }
}

function Step({
  done,
  title,
  children,
}: {
  readonly done: boolean;
  readonly title: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <li className="flex gap-3">
      {done ? (
        <CircleCheckIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-success-foreground" />
      ) : (
        <CircleIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
      )}
      <div className="min-w-0 flex-1 space-y-2">
        <h3 className="text-sm font-medium">{title}</h3>
        {children}
      </div>
    </li>
  );
}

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
          {state && !state.assistantAvailable ? (
            <p className="text-sm text-muted-foreground">
              <T>
                The assistant button comes with the AppFlowy you build on this Mac. Build and keep
                it from the AppFlowy page to use this.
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
  const prepared = Boolean(source?.prepared);
  const missing = source?.missingTools ?? [];
  const toolsReady = source !== null && missing.length === 0;
  const kept = state?.source === "edition";
  const previewReady = Boolean(source?.previewReady);
  const needsReview = Boolean(source?.changed) && !patch;
  return (
    <section className="space-y-4 rounded-xl border p-4">
      <div className="space-y-1">
        <h2 className="font-semibold">
          <T>Build AppFlowy on this Mac</T>
        </h2>
        <p className="text-sm text-muted-foreground">
          <T>
            Agent Native builds AppFlowy 0.15.3 from its open source with a small reviewed change,
            so it has its own settings and workspace. You do not need to edit anything. The build
            takes a long time and several GB of disk space.
          </T>
        </p>
      </div>
      <ol className="space-y-4">
        <Step
          done={toolsReady}
          title={toolsReady ? <T>Build tools are ready</T> : <T>Install the build tools</T>}
        >
          {source === null ? (
            <p role="status" className="text-sm text-muted-foreground">
              <T>Could not check this Mac&apos;s build tools. Try Refresh.</T>
            </p>
          ) : missing.length > 0 ? (
            <div role="status" className="space-y-2">
              <p className="text-sm text-muted-foreground">
                <T>Agent Native installs none of these. Install them, then press Check again.</T>
              </p>
              <ul className="space-y-1.5 text-sm">
                {missing.map((tool) => (
                  <li key={tool} className="flex gap-2">
                    <CircleAlertIcon
                      aria-hidden
                      className="mt-0.5 size-3.5 shrink-0 text-muted-foreground"
                    />
                    <span className="min-w-0">
                      <span className="font-medium">{TOOL_NAMES[tool]}</span>
                      {" · "}
                      <span className="text-muted-foreground">
                        <ToolHint tool={tool} />
                      </span>
                    </span>
                  </li>
                ))}
              </ul>
              <Button
                size="sm"
                variant="outline"
                disabled={!!busy}
                onClick={() => void run("check", refresh)}
              >
                <RefreshCwIcon className={busy === "check" ? "animate-spin" : ""} />
                <T>Check again</T>
              </Button>
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">
              <T>Xcode, Flutter, Rust, cargo-make, duckscript and CocoaPods were found.</T>
            </p>
          )}
        </Step>
        <Step
          done={prepared}
          title={
            prepared ? <T>AppFlowy source is on this Mac</T> : <T>Get AppFlowy&apos;s source</T>
          }
        >
          {prepared ? (
            <p className="break-all text-xs text-muted-foreground">
              {gt("Source folder: {path}", { path: source?.workspace ?? "" })}
            </p>
          ) : (
            <>
              <p className="text-sm text-muted-foreground">
                <T>
                  Downloads about 90 MB from AppFlowy&apos;s GitHub at the exact commit that built
                  0.15.3, then applies the reviewed change. You are asked before anything downloads.
                </T>
              </p>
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
                {busy === "prepare" ? <T>Setting up…</T> : <T>Set up AppFlowy</T>}
              </Button>
            </>
          )}
        </Step>
        <Step
          done={previewReady || kept}
          title={previewReady || kept ? <T>AppFlowy is built</T> : <T>Build AppFlowy</T>}
        >
          <Button
            size="sm"
            variant={previewReady || kept ? "outline" : "default"}
            disabled={!!busy || !prepared || !toolsReady || needsReview}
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
        </Step>
        <Step done={kept} title={kept ? <T>Kept as your AppFlowy</T> : <T>Try it, then keep it</T>}>
          {kept && !previewReady && !source?.changed ? null : (
            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                variant="outline"
                disabled={!!busy || !previewReady}
                onClick={() =>
                  void run("try", async () => {
                    await appflowyLaunchPreview();
                    setNotice(
                      gt("Opened the new build. Your pages stay in its own private folder."),
                    );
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
        </Step>
      </ol>
      {prepared ? (
        <div className="space-y-3 border-t pt-4">
          <div className="space-y-1">
            <h3 className="text-sm font-medium">
              <T>Edit AppFlowy&apos;s source (optional)</T>
            </h3>
            <p className="text-sm text-muted-foreground">
              {gt(
                "Ask your assistant to change Dart files under frontend/appflowy_flutter/lib/ in {path}, review the changes here, then build again.",
                { path: source?.workspace ?? "" },
              )}
            </p>
          </div>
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
              disabled={!!busy || !source?.canRollback}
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
          <p className="text-sm text-muted-foreground">
            <T>
              Roll back returns to the AppFlowy you kept before this one. If there is none, it
              removes this one and the source goes back to the reviewed starting point, so there is
              nothing to launch until you build again. It does not change your pages, and it does
              not bring back the official app.
            </T>
          </p>
          {patch ? (
            <pre className="max-h-72 overflow-auto rounded-lg border bg-muted/40 p-3 text-xs">
              {patch}
            </pre>
          ) : null}
        </div>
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
      </div>
    </div>
  );
}
