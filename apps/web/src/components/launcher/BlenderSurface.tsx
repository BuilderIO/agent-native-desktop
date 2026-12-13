import { T, useGT } from "gt-react";
import {
  CheckCircle2Icon,
  ExternalLinkIcon,
  MessageSquarePlusIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  ShieldCheckIcon,
  SlidersHorizontalIcon,
} from "lucide-react";
import { useEffect, useState } from "react";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { ModAction } from "./ModListing";
import {
  blenderAction,
  blenderInstall,
  blenderLaunch,
  blenderSetMod,
  blenderStatus,
  type BlenderStatus,
} from "./blenderClient";

export function BlenderDetailMods() {
  const gt = useGT();
  const [state, setState] = useState<BlenderStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Read native desktop Blender installation and mod state on mount.
  useEffect(() => {
    let live = true;
    void blenderStatus().then(
      (next) => {
        if (!live) return;
        setState(next);
        setError("");
      },
      (cause: unknown) => {
        if (!live) return;
        setError(cause instanceof Error ? cause.message : gt("Could not read Blender status."));
      },
    );
    return () => {
      live = false;
    };
  }, [gt]);

  async function toggle(enabled: boolean) {
    setBusy(true);
    setError("");
    try {
      setState(await blenderSetMod(enabled));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : gt("Could not update the Blender mod."));
    }
    setBusy(false);
  }

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold tracking-tight">
          <T>Native Blender mod</T>
        </h2>
        {state?.verified ? (
          <Badge variant="outline">
            <ShieldCheckIcon className="size-3" />
            {gt("Verified · {version}", { version: state.version ?? "5.3.1" })}
          </Badge>
        ) : null}
      </div>
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      <article className="flex flex-wrap items-center gap-4 rounded-xl border p-4">
        <div className="min-w-52 flex-1 space-y-1">
          <div className="flex items-center gap-2">
            <h3 className="font-semibold">
              <T>Agent Native Bridge &amp; Scene Comments</T>
            </h3>
            <Badge variant="secondary">
              <T>Native add-on</T>
            </Badge>
          </div>
          <p className="text-sm text-muted-foreground">
            <T>
              Adds an Agent Native panel inside Blender’s 3D Viewport with @agent 3D comments,
              one-click studio lighting staging, live selection sharing, and safe Undo/Revert.
            </T>
          </p>
          <p className="text-xs text-muted-foreground">
            <T>
              Loads via isolated BLENDER_USER_SCRIPTS without modifying Blender.app or your personal
              Blender preferences.
            </T>
          </p>
        </div>
        <ModAction
          name={gt("Agent Native Bridge & Scene Comments")}
          installed={state?.modEnabled ?? true}
          disabled={busy || !state?.supported}
          onChange={(enabled) => void toggle(enabled)}
        />
      </article>
    </section>
  );
}

export function BlenderSurface() {
  const gt = useGT();
  const [state, setState] = useState<BlenderStatus | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [commentText, setCommentText] = useState(() => gt("Soften rim light and bevel hero edge"));
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  async function refresh() {
    try {
      setState(await blenderStatus());
      setError("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : gt("Could not check Blender status."));
    }
  }

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Load native Blender status and live bridge state when opening the Blender companion tab.
  useEffect(() => {
    let live = true;
    void blenderStatus().then(
      (next) => {
        if (!live) return;
        setState(next);
        setError("");
      },
      (cause: unknown) => {
        if (!live) return;
        setError(cause instanceof Error ? cause.message : gt("Could not check Blender status."));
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
      setError(cause instanceof Error ? cause.message : gt("Blender action failed."));
    }
    setBusy(null);
  }

  async function refreshPreview() {
    const reply = await blenderAction("render_preview", { width: 480, height: 270 });
    if (reply.dataUrl) setPreviewUrl(reply.dataUrl);
    await refresh();
  }

  const bridge = state?.bridge;

  return (
    <div className="flex size-full min-h-0 flex-col overflow-y-auto scrollbar-gutter-both bg-background text-foreground">
      <div className="mx-auto w-full max-w-4xl space-y-6 px-6 py-6">
        <header className="flex flex-wrap items-center justify-between gap-4 border-b pb-5">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-xl font-semibold tracking-tight">
                <T>Blender</T>
              </h1>
              {state?.verified ? (
                <Badge variant="outline">
                  <ShieldCheckIcon className="size-3" />
                  {gt("Official {version} · Verified", { version: state.version ?? "5.3.1" })}
                </Badge>
              ) : null}
              {state?.running ? (
                <Badge variant="secondary">
                  <CheckCircle2Icon className="size-3" />
                  <T>Native bridge live</T>
                </Badge>
              ) : null}
            </div>
            <p className="text-sm text-muted-foreground">
              <T>
                Native macOS desktop app. Launches outside the browser with an isolated, reversible
                Blender Python add-on.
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
                    const next = await blenderInstall();
                    setState(next);
                    setNotice(gt("Installed and verified official Blender 5.3.1."));
                  })
                }
              >
                {busy === "install" ? <T>Installing verified Blender…</T> : <T>Install Blender</T>}
              </Button>
            ) : (
              <Button
                size="sm"
                disabled={!!busy}
                onClick={() =>
                  void run("launch", async () => {
                    const next = await blenderLaunch();
                    setState(next);
                    setNotice(
                      next.running
                        ? gt("Blender launched with the native Agent Native panel connected.")
                        : gt("Blender launched."),
                    );
                  })
                }
              >
                <ExternalLinkIcon />
                {busy === "launch" ? (
                  <T>Launching…</T>
                ) : state.running ? (
                  <T>Focus Blender</T>
                ) : (
                  <T>Launch Blender</T>
                )}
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

        <section className="grid gap-4 md:grid-cols-2">
          <div className="space-y-4 rounded-xl border p-4">
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-semibold">
                <T>Native Agent Native Mod</T>
              </h2>
              <ModAction
                name={gt("Agent Native Bridge & Scene Comments")}
                installed={state?.modEnabled ?? true}
                disabled={!!busy || !state?.supported}
                onChange={(enabled) =>
                  void run("mod", async () => {
                    const next = await blenderSetMod(enabled);
                    setState(next);
                    setNotice(
                      enabled
                        ? gt("Enabled native Blender mod. Launch or focus Blender to use it.")
                        : gt("Disabled native Blender mod and reverted managed scene changes."),
                    );
                  })
                }
              />
            </div>
            <p className="text-xs leading-relaxed text-muted-foreground">
              <T>
                Opens an Agent Native tab in Blender’s 3D Viewport sidebar (N-panel). Apply
                reversible 3-point studio lighting, pin @agent comments in 3D space, or revert back
                to the untouched scene.
              </T>
            </p>
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                disabled={!!busy || !state?.running}
                onClick={() =>
                  void run("studio", async () => {
                    await blenderAction("apply_studio_showcase", {
                      accentHex: "#2563EB",
                      commentText: gt("Applied 3-point studio lighting + metallic hero accent"),
                    });
                    await refreshPreview();
                    setNotice(gt("Applied studio showcase inside Blender (reversible)."));
                  })
                }
              >
                <SlidersHorizontalIcon />
                {busy === "studio" ? <T>Staging scene…</T> : <T>Apply Studio Showcase</T>}
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={!!busy || !state?.running}
                onClick={() =>
                  void run("revert", async () => {
                    await blenderAction("revert_changes");
                    await refreshPreview();
                    setNotice(gt("Reverted Agent Native changes in Blender."));
                  })
                }
              >
                <RotateCcwIcon />
                <T>Revert changes</T>
              </Button>
            </div>
            <div className="flex gap-2">
              <Input
                value={commentText}
                onChange={(e) => setCommentText(e.currentTarget.value)}
                placeholder={gt("Pin a 3D @claude comment…")}
                aria-label={gt("3D comment text")}
              />
              <Button
                size="sm"
                variant="outline"
                disabled={!!busy || !state?.running || !commentText.trim()}
                onClick={() =>
                  void run("comment", async () => {
                    await blenderAction("add_comment", {
                      agent: "@claude",
                      text: commentText.trim(),
                    });
                    await refresh();
                    setNotice(gt("Pinned @claude 3D comment in Blender viewport."));
                  })
                }
              >
                <MessageSquarePlusIcon />
                <T>Pin</T>
              </Button>
            </div>
          </div>

          <div className="space-y-3 rounded-xl border p-4">
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-semibold">
                <T>Live Viewport &amp; Scene Context</T>
              </h2>
              <Button
                size="xs"
                variant="outline"
                disabled={!!busy || !state?.running}
                onClick={() => void run("render", refreshPreview)}
              >
                {busy === "render" ? <T>Rendering…</T> : <T>Capture preview</T>}
              </Button>
            </div>
            {previewUrl ? (
              <img
                src={previewUrl}
                alt={gt("Blender viewport preview")}
                className="aspect-video w-full rounded-lg border object-cover"
              />
            ) : (
              <div className="flex aspect-video items-center justify-center rounded-lg border border-dashed text-xs text-muted-foreground">
                {state?.running ? (
                  <T>Click Apply Studio Showcase or Capture preview to render live from Blender.</T>
                ) : (
                  <T>Launch Blender with the native mod enabled to inspect live 3D state.</T>
                )}
              </div>
            )}
            {bridge ? (
              <dl className="grid grid-cols-2 gap-2 text-xs">
                <div>
                  <dt className="text-muted-foreground">
                    <T>Selected</T>
                  </dt>
                  <dd className="font-medium">
                    {bridge.selectedObjects?.length
                      ? bridge.selectedObjects.join(", ")
                      : (bridge.activeObject ?? gt("None"))}
                  </dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">
                    <T>Objects / Comments</T>
                  </dt>
                  <dd className="font-medium">
                    {bridge.objectCount ?? 0} / {bridge.commentCount ?? 0}
                  </dd>
                </div>
              </dl>
            ) : null}
          </div>
        </section>
      </div>
    </div>
  );
}
