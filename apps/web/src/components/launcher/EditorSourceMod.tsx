import { useGT } from "gt-react";
import {
  CheckIcon,
  LoaderCircleIcon,
  MessageSquareIcon,
  PlusIcon,
  RotateCcwIcon,
} from "lucide-react";
import { useEffect, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { requestConfirmDialog } from "~/confirmDialog";
import { Button } from "../ui/button";
import { ModIcon } from "./ModListing";
import { ModCode } from "./T3ModCard";
import { setEditor } from "./library";
import { source, type SourceStatus } from "./sourceClient";
import { useSourceChat } from "./useSourceChat";

type Props = {
  appId: string;
  name: string;
  version: string;
  visible: boolean;
  onEditionChange: () => void;
};

const subscribe = () => () => {};

export function EditorSourceMod(props: Props) {
  return <SourceSession key={props.appId + ":" + props.version} {...props} />;
}

function SourceSession({ appId, name, visible, onEditionChange }: Omit<Props, "version">) {
  const gt = useGT();
  const chat = useSourceChat();
  const [status, setStatus] = useState<Partial<SourceStatus> | null>(null);
  const [reviewPatch, setReviewPatch] = useState<string | null>(null);
  const [previewPatch, setPreviewPatch] = useState("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const target = useSyncExternalStore(subscribe, () =>
    visible ? document.querySelector(`[data-style-controls="${CSS.escape(appId)}"]`) : null,
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Sync managed source status when opening the editor mods drawer.
  useEffect(() => {
    if (!visible) return;
    let active = true;
    void source({ action: "editorStatus", id: appId })
      .then((reply) => {
        if (active) setStatus(reply);
      })
      .catch(() => {
        if (active) setError(gt("Could not read source status. Try again."));
      });
    return () => {
      active = false;
    };
  }, [appId, visible, gt]);

  if (!target) return null;

  const working = Boolean(
    status?.prepared || status?.saved || status?.previewing || reviewPatch !== null,
  );

  function setupInterrupted(reply: Partial<SourceStatus>) {
    if (reply.setupIssue === "failed") {
      setError(
        gt(
          "Could not set up {name} source. Check your connection and free space, then try again.",
          {
            name,
          },
        ),
      );
    }
    return !!reply.setupIssue;
  }

  async function run(label: string, work: () => Promise<void>, failure?: string) {
    if (busy) return;
    setError("");
    setNote("");
    setBusy(label);
    try {
      await work();
    } catch {
      setError(failure ?? gt("Couldn’t finish this step. Try again or review your changes."));
    }
    setBusy("");
  }

  function edit() {
    void run(
      gt("Preparing {name} source…", { name }),
      async () => {
        const reply = await source({ action: "editorPrepare", id: appId });
        if (setupInterrupted(reply)) return;
        if (!reply.workspace) {
          setError(gt("Could not prepare {name} source. Try again.", { name }));
          return;
        }
        await chat(reply.workspace, "");
        setReviewPatch(null);
        setStatus((prev) => ({ ...prev, prepared: true }));
        setEditor(appId, true, reply.workspace);
      },
      gt("Could not open the mod chat. Check your local server and try again."),
    );
  }

  function inspect() {
    void run(
      gt("Reading changes…"),
      async () => {
        const reply = await source({ action: "editorReview", id: appId });
        if (setupInterrupted(reply)) return;
        const patch = reply.patch ?? "";
        setReviewPatch(patch || null);
        if (!patch) setNote(gt("No source changes found."));
      },
      gt("Could not read changes. Keep edits inside the editor web and crate source folders."),
    );
  }

  function build() {
    void run(
      gt("Building {name} preview…", { name }),
      async () => {
        const current = await source({ action: "editorReview", id: appId });
        if (setupInterrupted(current)) return;
        const patch = current.patch ?? "";
        if (!patch) {
          setReviewPatch(null);
          setNote(gt("No source changes found."));
          return;
        }
        if (reviewPatch !== null && patch !== reviewPatch) {
          setReviewPatch(patch);
          setNote(gt("Your edits changed. Review them again before building."));
          return;
        }
        const result = await source({ action: "editorPreview", id: appId, reviewedPatch: patch });
        if (setupInterrupted(result)) return;
        setStatus(result);
        setPreviewPatch(patch);
        setReviewPatch(null);
        onEditionChange();
      },
      gt("Could not build this preview. Ask your agent to fix any compiler errors and try again."),
    );
  }

  function change(action: "editorSave" | "editorDiscard" | "editorRollback" | "editorUpgrade") {
    void run(
      action === "editorUpgrade"
        ? gt("Updating {name}…", { name })
        : gt("Updating {name}…", { name }),
      async () => {
        let reviewedPatch = reviewPatch ?? previewPatch;
        if (action === "editorDiscard") {
          if (
            !(await requestConfirmDialog(
              gt("Discard all unsaved source changes to {name}?", { name }),
              {
                variant: "destructive",
              },
            ))
          ) {
            return;
          }
          const current = await source({ action: "editorReview", id: appId });
          if (setupInterrupted(current)) return;
          const patch = current.patch ?? "";
          if (!patch && status?.previewing) reviewedPatch = "";
          if (patch !== reviewedPatch) {
            setReviewPatch(patch || null);
            setNote(gt("Your edits changed. Review them again before discarding."));
            return;
          }
        }
        if (action === "editorRollback") {
          const current = await source({ action: "editorReview", id: appId });
          if (setupInterrupted(current)) return;
          if (current.patch) {
            setReviewPatch(current.patch);
            setNote(gt("Discard or keep your unsaved edits before rolling back."));
            return;
          }
          if (
            !(await requestConfirmDialog(gt("Restore the previous version of {name}?", { name })))
          ) {
            return;
          }
        }
        const reply = await source(
          action === "editorDiscard" ? { action, id: appId, reviewedPatch } : { action, id: appId },
        );
        if (setupInterrupted(reply)) return;
        setStatus(reply);
        setReviewPatch(null);
        setPreviewPatch("");
        if (action === "editorSave") setNote(gt("Saved version"));
        onEditionChange();
      },
      action === "editorSave"
        ? gt("Could not keep this preview. Review changes and build again.")
        : undefined,
    );
  }

  return createPortal(
    <section
      data-style-edit={working || undefined}
      className="space-y-3 text-sm"
      aria-busy={!!busy}
    >
      {working ? (
        <div className="flex items-center gap-3 pb-1">
          <ModIcon id="custom" />
          <div className="min-w-0 flex-1">
            <h3 className="font-semibold tracking-tight">{gt("Custom source mod")}</h3>
            {status?.saved && !status.previewing ? (
              <p className="text-xs text-muted-foreground">{gt("Running your saved build")}</p>
            ) : null}
          </div>
        </div>
      ) : null}

      {busy ? (
        <p
          role="status"
          className="flex items-center gap-2 rounded-lg bg-muted p-3 text-xs font-medium"
        >
          <LoaderCircleIcon className="size-4 animate-spin" />
          {busy}
        </p>
      ) : null}

      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}

      {note ? (
        <p role="status" className="text-xs text-muted-foreground">
          {note}
        </p>
      ) : null}

      <fieldset disabled={!!busy} className="min-w-0 space-y-2.5 disabled:opacity-60">
        {status?.updatePending && !status.previewing ? (
          <div className="space-y-2 rounded-lg border bg-muted/30 p-3">
            <p className="text-xs text-muted-foreground">
              {gt("A newer {name} release is available. Replay your source edits onto it.", {
                name,
              })}
            </p>
            <Button size="compact" variant="outline" onClick={() => change("editorUpgrade")}>
              {gt("Update and replay")}
            </Button>
          </div>
        ) : null}

        {reviewPatch ? (
          <>
            {busy ? null : <ModCode patch={reviewPatch} expanded />}
            <p className="text-xs leading-relaxed text-muted-foreground">
              {gt("Preview builds and runs this code locally. Only build changes you trust.")}
            </p>
            <div className="flex flex-wrap gap-2">
              <Button size="compact" className="flex-1" onClick={build}>
                {gt("Build preview")}
              </Button>
              <Button size="compact" variant="outline" onClick={() => change("editorDiscard")}>
                {gt("Discard")}
              </Button>
            </div>
            {error ? (
              <Button size="compact" variant="outline" className="w-full" onClick={edit}>
                <MessageSquareIcon />
                {gt("Edit with agent")}
              </Button>
            ) : null}
          </>
        ) : status?.previewing ? (
          <div className="space-y-3 rounded-xl border bg-muted/40 p-3">
            <div className="flex flex-wrap items-center justify-between gap-1">
              <p className="font-medium">{gt("Preview")}</p>
              <Button size="compact" variant="ghost-muted" onClick={inspect}>
                {gt("Review changes")}
              </Button>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button size="compact" className="flex-1" onClick={() => change("editorSave")}>
                <CheckIcon />
                {gt("Keep")}
              </Button>
              <Button
                size="compact"
                className="flex-1"
                variant="outline"
                onClick={() => change("editorDiscard")}
              >
                {gt("Discard")}
              </Button>
            </div>
          </div>
        ) : !working ? (
          <Button className="w-full" variant="outline" onClick={edit}>
            <PlusIcon />
            {gt("Make your own mod")}
          </Button>
        ) : (
          <div className="flex flex-wrap items-center gap-1.5">
            <Button size="compact" variant="outline" onClick={edit}>
              <MessageSquareIcon />
              {gt("Edit with agent")}
            </Button>
            <Button size="compact" variant="outline" onClick={inspect}>
              {gt("Review changes")}
            </Button>
            {status?.canRollback ? (
              <Button size="compact" variant="ghost-muted" onClick={() => change("editorRollback")}>
                <RotateCcwIcon />
                {gt("Roll back")}
              </Button>
            ) : null}
          </div>
        )}
      </fieldset>
    </section>,
    target,
  );
}
