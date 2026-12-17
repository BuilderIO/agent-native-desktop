import { T, useGT } from "gt-react";
import { ExternalLinkIcon, Undo2Icon } from "lucide-react";
import { useEffect, useState } from "react";
import { requestConfirmDialog } from "~/confirmDialog";
import { Button } from "../ui/button";
import {
  gitLaunchPreview,
  gitSourceDiscard,
  gitSourcePrepare,
  gitSourcePreview,
  gitSourceReview,
  gitSourceRollback,
  gitSourceSave,
  gitSourceStatus,
  type GitDesktopSourceStatus,
} from "./gitSourceClient";

/** Edit, review, preview and keep Agent Native Git's own source. Lives in the app, not the Store. */
export function GitDesktopSourceEditor() {
  const gt = useGT();
  const [state, setState] = useState<GitDesktopSourceStatus | null>(null);
  const [patch, setPatch] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Read native desktop source-editing state on mount.
  useEffect(() => {
    let live = true;
    void gitSourceStatus().then(
      (next) => live && setState(next),
      (cause: unknown) =>
        live &&
        setError(
          cause instanceof Error ? cause.message : gt("Could not read Agent Native Git source."),
        ),
    );
    return () => {
      live = false;
    };
  }, [gt]);

  async function run(label: string, work: () => Promise<void>) {
    setBusy(label);
    setError("");
    setNotice("");
    await work().catch((cause: unknown) =>
      setError(cause instanceof Error ? cause.message : gt("Something went wrong. Try again.")),
    );
    setBusy(null);
  }

  async function prepared() {
    if (state?.prepared) return state;
    const reply = await gitSourcePrepare();
    if (reply.setupIssue === "cancelled") return null;
    if (reply.setupIssue || !reply.status)
      throw new Error(gt("Could not set up source editing. Try again."));
    setState(reply.status);
    return reply.status;
  }

  return (
    <div className="space-y-4">
      <section className="space-y-3 rounded-xl border p-4">
        <div className="space-y-1">
          <h2 className="font-semibold">
            <T>Edit GitHub Desktop source</T>
          </h2>
          <p className="text-sm text-muted-foreground">
            <T>
              Edit the interface, rebuild it on this Mac and keep the build only after you have
              tried it. The preview opens with its own empty settings, so your repositories are not
              touched. Roll back returns to the previous build.
            </T>
          </p>
        </div>
        {!state?.prepared ? (
          <Button
            size="sm"
            disabled={!!busy}
            onClick={() =>
              void run("prepare", async () => {
                await prepared();
              })
            }
          >
            {busy === "prepare" ? <T>Setting up…</T> : <T>Set up source editing</T>}
          </Button>
        ) : (
          <div className="space-y-3">
            <p className="break-all text-xs text-muted-foreground">
              {gt(
                "Source folder: {path}. Ask your assistant to change files under {roots} there.",
                {
                  path: state.workspace,
                  roots: state.editableRoots.join(", "),
                },
              )}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                variant="outline"
                disabled={!!busy || !state.changed}
                onClick={() =>
                  void run("review", async () => {
                    setPatch(await gitSourceReview());
                  })
                }
              >
                <T>Review changes</T>
              </Button>
              <Button
                size="sm"
                disabled={!!busy || !state.changed || !patch}
                onClick={() =>
                  void run("preview", async () => {
                    const reply = await gitSourcePreview(patch);
                    if (reply.status) setState(reply.status);
                    setNotice(gt("Built a preview. Try it, then keep or discard it."));
                  })
                }
              >
                {busy === "preview" ? (
                  <T>Building… this takes a few minutes</T>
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
                    await gitLaunchPreview();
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
                    const reply = await gitSourceSave();
                    if (reply.status) setState(reply.status);
                    setPatch("");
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
                        gt("Discard all unsaved source changes to {name}?", {
                          name: "Agent Native Git",
                        }),
                        { variant: "destructive" },
                      ))
                    )
                      return;
                    const reply = await gitSourceDiscard(patch || undefined);
                    if (reply.status) setState(reply.status);
                    setPatch("");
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
                        gt("Restore the previous version of {name}?", {
                          name: "Agent Native Git",
                        }),
                      ))
                    )
                      return;
                    const reply = await gitSourceRollback();
                    if (reply.status) setState(reply.status);
                    setPatch("");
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
      {notice ? (
        <p role="status" className="text-sm text-muted-foreground">
          {notice}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}
