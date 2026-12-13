import { T, useGT } from "gt-react";
import { ExternalLinkIcon, RefreshCwIcon, ShieldAlertIcon, ShieldCheckIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { blenderInstall, blenderLaunch, blenderStatus, type BlenderStatus } from "./blenderClient";

export function BlenderDetailMods() {
  const gt = useGT();
  const [state, setState] = useState<BlenderStatus | null>(null);
  const [error, setError] = useState("");

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Read native desktop Blender installation state on mount.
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
            <Badge variant="outline">
              <ShieldAlertIcon className="size-3" />
              <T>Temporarily paused</T>
            </Badge>
          </div>
          <p className="text-sm text-muted-foreground">
            <T>
              The native Blender mod is temporarily disabled while safety verification completes.
              You can still install and launch official Blender cleanly without add-ons.
            </T>
          </p>
        </div>
      </article>
    </section>
  );
}

export function BlenderSurface() {
  const gt = useGT();
  const [state, setState] = useState<BlenderStatus | null>(null);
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

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Load native Blender status when opening the Blender companion tab.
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
            </div>
            <p className="text-sm text-muted-foreground">
              <T>
                Native macOS desktop app. Installs official verified Blender and launches cleanly
                without modifying your scenes.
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
                    setNotice(gt("Launched official Blender without add-on scripts."));
                  })
                }
              >
                <ExternalLinkIcon />
                {busy === "launch" ? <T>Launching…</T> : <T>Launch Blender</T>}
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

        <section className="space-y-2 rounded-xl border p-4">
          <div className="flex items-center gap-2">
            <ShieldAlertIcon className="size-4 text-muted-foreground" />
            <h2 className="font-semibold">
              <T>Native Blender mod temporarily paused</T>
            </h2>
          </div>
          <p className="text-sm text-muted-foreground">
            <T>
              Apply, Revert, and in-scene bridge actions are disabled while safety verification
              completes. Previously installed add-on scripts are removed automatically without
              modifying any open Blender files.
            </T>
          </p>
        </section>
      </div>
    </div>
  );
}
