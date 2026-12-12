import { observeResize } from "~/lib/observeResize";
import { useLayoutEffect, useRef, useState, useEffect } from "react";
import { useGT } from "gt-react";
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  CheckIcon,
  FileDownIcon,
  FileUpIcon,
  PlusIcon,
  RotateCcwIcon,
  ShareIcon,
  MessageSquareIcon,
  LoaderCircleIcon,
  SquareArrowOutUpRightIcon,
  XIcon,
} from "lucide-react";
import { requestConfirmDialog } from "~/confirmDialog";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";
import { source, type SourceMod, type SourceStatus } from "./sourceClient";
import { selectSourceMod, setEditor, toggleDrawer, useLibrary } from "./library";
import { ModCode, T3ModArtwork, T3ModCard } from "./T3ModCard";
import { useSourceChat } from "./useSourceChat";

export function T3Editor({ visible, drawer }: { visible: boolean; drawer: boolean }) {
  const gt = useGT();
  const slot = useRef<HTMLDivElement>(null);
  const { requestedMod } = useLibrary();
  const chat = useSourceChat();
  const [status, setStatus] = useState<Partial<SourceStatus>>({});
  const [mods, setMods] = useState<SourceMod[]>([]);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [description, setDescription] = useState("");
  const [name, setName] = useState("");
  const [review, setReview] = useState<{ patch: string; saved: boolean } | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- A native child view has to follow the renderer slot and yield to shell dialogs.
  useLayoutEffect(() => {
    const node = slot.current;
    if (!node || !visible) return;
    let previous = "";
    const layout = () => {
      const { x, y, width, height } = node.getBoundingClientRect();
      const blocked = Array.from(
        document.querySelectorAll(
          '[role="dialog"],[role="alertdialog"],[aria-modal="true"],[role="menu"]',
        ),
      ).some((item) => item.getClientRects().length > 0);
      const rect = blocked || !width || !height ? null : { x, y, width, height };
      const key = JSON.stringify(rect);
      if (key === previous) return;
      previous = key;
      void source({ action: "bounds", rect }).catch(() =>
        setError(gt("Could not display T3 Code.")),
      );
    };
    const stopResize = observeResize(node, layout);
    const overlays = new MutationObserver(layout);
    overlays.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["hidden", "aria-modal", "role", "data-open", "data-closed"],
    });
    layout();
    return () => {
      stopResize();
      overlays.disconnect();
      void source({ action: "bounds", rect: null }).catch(() => {});
    };
  }, [visible, gt]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Refresh the native edition and catalog when the drawer opens.
  useEffect(() => {
    if (!visible || !drawer) return;
    let active = true;
    void Promise.all([source({ action: "status" }), source({ action: "catalog" })])
      .then(([state, catalog]) => {
        if (active) {
          setStatus(state);
          setMods(catalog.mods ?? []);
        }
      })
      .catch(() => {
        if (active) setError(gt("Could not load T3 Code mods. Refresh to try again."));
      });
    return () => {
      active = false;
    };
  }, [visible, drawer, gt]);
  async function run(label: string, work: () => Promise<void>, failure?: string) {
    setError("");
    setNote("");
    setBusy(label);
    try {
      await work();
    } catch {
      // Native errors can include machine-specific paths and process output.
      setError(failure ?? gt("Couldn’t finish this step. Try again or review your changes."));
      await source({ action: "status" }).then(setStatus, () => {});
    }
    setBusy("");
  }
  function edit(mod?: SourceMod) {
    return run(gt("Preparing T3 Code…"), async () => {
      const { workspace } = await source({ action: "prepare" });
      if (!workspace) {
        setError(gt("Could not prepare T3 Code. Try again."));
        return;
      }
      if (mod) {
        await chat(workspace, mod.instructions);
      } else {
        await chat(workspace, "");
      }
      setName(mod?.name ?? "");
      setDescription("");
      setReview(null);
      setStatus((prev) => ({ ...prev, prepared: true }));
      setEditor("t3", true);
    });
  }
  function inspect(saved: boolean) {
    return run(gt("Reading changes…"), async () => {
      const result = await source({ action: "review" });
      const patch = (saved ? result.savedPatch : result.patch) ?? "";
      setReview(patch ? { patch, saved } : null);
      if (!patch) setNote(gt("No changes found."));
    });
  }
  function change(action: "save" | "discard" | "rollback") {
    return run(gt("Updating T3 Code…"), async () => {
      if (
        action === "discard" &&
        !(await requestConfirmDialog(gt("Discard all unsaved changes to T3 Code?")))
      )
        return;
      if (
        action === "rollback" &&
        !(await requestConfirmDialog(gt("Restore the previous version of T3 Code?")))
      )
        return;
      setStatus(await source({ action }));
      setReview(null);
      if (action !== "save") {
        setName("");
        setDescription("");
      }
      if (action === "save") setNote(gt("Saved version"));
    });
  }
  function share(action: "submit" | "export") {
    if (!review?.saved || !review.patch) return;
    const { patch } = review;
    const failure = gt("Could not submit. Check your GitHub connection and team access.");
    return run(
      action === "submit" ? gt("Submitting…") : gt("Saving mod…"),
      async () => {
        const result = await source({
          action,
          mod: {
            name: name.trim(),
            instructions: description.trim(),
            patch,
            version: 1,
            base: "38bf07b48706076ac2138b0cb508312acc2feb15",
            app: "t3",
          },
        });
        if (action === "submit") {
          if (!result.location) {
            setError(failure);
            return;
          }
          setReview(null);
          setNote(gt("Submitted for review"));
        }
      },
      action === "submit" ? failure : undefined,
    );
  }
  function build(mod?: SourceMod) {
    return run(mod ? gt("Applying mod…") : gt("Building preview…"), async () => {
      let patch = review?.patch;
      if (mod) {
        const draft = await source({ action: "review" });
        if (draft.patch) {
          selectSourceMod(null);
          setReview({ patch: draft.patch, saved: false });
          setNote(gt("You have unsaved changes. Review them before trying another mod."));
          return;
        }
        const applied = await source({ action: "apply", mod });
        selectSourceMod(null);
        setName(mod.name);
        setDescription("");
        setStatus((prev) => ({ ...prev, prepared: true }));
        patch = applied.patch;
        if (patch) setReview({ patch, saved: false });
        // Git regenerates index hashes and hunk positions when a saved mod is present.
        // Anything beyond those differences needs a fresh confirmation.
        const content = (diff: string) =>
          diff.replace(/^index [0-9a-f]+\.\.[0-9a-f]+/gm, "index").replace(/^@@ .*? @@/gm, "@@");
        if (patch && content(patch) !== content(mod.patch)) {
          setNote(gt("The changes differ from this mod. Review them before building."));
          return;
        }
      }
      if (!patch) {
        setNote(gt("No changes found."));
        return;
      }
      setBusy(gt("Building preview…"));
      setStatus(await source({ action: "preview", reviewedPatch: patch }));
      setReview(null);
    });
  }
  function choose(mod: SourceMod | null) {
    selectSourceMod(mod);
    setReview(null);
    setNote("");
    setError("");
  }
  const warning = (
    <p className="text-xs leading-relaxed text-muted-foreground">
      {gt("Preview runs this code locally. Only build changes you trust.")}
    </p>
  );
  const canShare = !!name.trim() && !!description.trim();
  return (
    <div className="absolute inset-0 flex">
      <div ref={slot} data-t3-slot="" className="min-w-0 flex-1" />
      {visible && drawer ? (
        <aside className="w-80 max-w-full overflow-y-auto border-l bg-background text-sm">
          <header className="sticky top-0 z-10 flex items-center gap-2 border-b bg-background px-4 py-3">
            {requestedMod || review ? (
              <Button
                variant="ghost"
                size="icon-xs"
                disabled={!!busy}
                aria-label={gt("Back to mods")}
                onClick={() => choose(null)}
              >
                <ChevronLeftIcon />
              </Button>
            ) : null}
            <h2 className="min-w-0 flex-1 font-semibold tracking-tight">
              {review?.saved && !requestedMod
                ? gt("Share mod")
                : review && !requestedMod
                  ? gt("Review changes")
                  : gt("T3 Code mods")}
            </h2>
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={gt("Close mods")}
              onClick={toggleDrawer}
            >
              <XIcon />
            </Button>
          </header>
          <div className="space-y-4 p-4">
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
            <fieldset disabled={!!busy} className="min-w-0 space-y-4 disabled:opacity-60">
              {requestedMod ? (
                <>
                  <div className="flex items-center gap-3">
                    <T3ModArtwork mod={requestedMod} />
                    <h3 className="text-base font-semibold tracking-tight wrap-anywhere">
                      {requestedMod.name}
                    </h3>
                  </div>
                  <p className="text-sm leading-relaxed wrap-anywhere text-muted-foreground">
                    {requestedMod.instructions}
                  </p>
                  <ModCode patch={requestedMod.patch} />
                  {warning}
                  <div className="space-y-2">
                    <Button className="w-full" onClick={() => void build(requestedMod)}>
                      {gt("Build preview")}
                    </Button>
                    <Button
                      className="w-full"
                      variant="outline"
                      onClick={() => void edit(requestedMod)}
                    >
                      <MessageSquareIcon />
                      {gt("Adapt with agent")}
                    </Button>
                  </div>
                </>
              ) : review?.saved ? (
                <>
                  <label className="block space-y-1.5">
                    <span className="text-xs font-medium">{gt("Name")}</span>
                    <Input
                      value={name}
                      onChange={(event) => setName(event.target.value)}
                      placeholder={gt("Compact rows")}
                      maxLength={100}
                    />
                  </label>
                  <label className="block space-y-1.5">
                    <span className="text-xs font-medium">{gt("Description")}</span>
                    <Textarea
                      value={description}
                      onChange={(event) => setDescription(event.target.value)}
                      rows={3}
                      maxLength={180}
                      placeholder={gt("What does your mod do?")}
                    />
                  </label>
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    {gt(
                      "Your mod and its code go to the team for review. Approved mods appear in the Mod Store.",
                    )}
                  </p>
                  <Button
                    className="w-full"
                    disabled={!canShare}
                    onClick={() => void share("submit")}
                  >
                    {gt("Submit for review")}
                  </Button>
                  <details className="group/advanced border-t pt-3">
                    <summary className="flex cursor-pointer list-none items-center gap-1 text-xs font-medium text-muted-foreground">
                      <ChevronRightIcon className="size-3.5 group-open/advanced:rotate-90" />
                      {gt("Advanced")}
                    </summary>
                    <div className="mt-3">
                      <ModCode patch={review.patch} />
                    </div>
                    <Button
                      className="mt-2"
                      size="sm"
                      variant="ghost"
                      disabled={!canShare}
                      onClick={() => void share("export")}
                    >
                      <FileDownIcon />
                      {gt("Export file")}
                    </Button>
                  </details>
                </>
              ) : review ? (
                <>
                  <ModCode patch={review.patch} />
                  {warning}
                  <div className="flex gap-2">
                    <Button className="flex-1" onClick={() => void build()}>
                      {gt("Build preview")}
                    </Button>
                    <Button variant="outline" onClick={() => void change("discard")}>
                      {gt("Discard")}
                    </Button>
                  </div>
                </>
              ) : (
                <>
                  {status.previewing ? (
                    <div className="space-y-3 rounded-xl border bg-muted/40 p-3">
                      <p className="font-medium">{gt("Preview")}</p>
                      <div className="flex gap-2">
                        <Button className="flex-1" onClick={() => void change("save")}>
                          <CheckIcon />
                          {gt("Keep")}
                        </Button>
                        <Button
                          className="flex-1"
                          variant="outline"
                          onClick={() => void change("discard")}
                        >
                          {gt("Discard")}
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <>
                      {status.saved ? (
                        <div className="flex items-center justify-between gap-2">
                          <Button size="sm" variant="outline" onClick={() => void inspect(true)}>
                            <ShareIcon />
                            {gt("Share mod")}
                          </Button>
                          {status.canRollback ? (
                            <Button
                              size="sm"
                              variant="ghost-muted"
                              onClick={() => void change("rollback")}
                            >
                              <RotateCcwIcon />
                              {gt("Roll back")}
                            </Button>
                          ) : null}
                        </div>
                      ) : null}
                      <div className="divide-y divide-border/70">
                        {mods.map((mod) => (
                          <T3ModCard
                            key={mod.name + mod.patch}
                            mod={mod}
                            onSelect={() => choose(mod)}
                          />
                        ))}
                      </div>
                      <div className="space-y-2">
                        <Button variant="outline" className="w-full" onClick={() => void edit()}>
                          <PlusIcon />
                          {gt("Make your own mod")}
                        </Button>
                        {status.prepared ? (
                          <Button
                            variant="ghost"
                            className="w-full"
                            onClick={() => void inspect(false)}
                          >
                            {gt("Review changes")}
                          </Button>
                        ) : null}
                      </div>
                    </>
                  )}
                  <details className="group/advanced border-t pt-3">
                    <summary className="flex cursor-pointer list-none items-center gap-1 text-xs font-medium text-muted-foreground">
                      <ChevronRightIcon className="size-3.5 group-open/advanced:rotate-90" />
                      {gt("Advanced")}
                    </summary>
                    <div className="mt-2 flex flex-col items-start gap-1">
                      {!status.previewing ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() =>
                            void run(gt("Opening mod…"), async () => {
                              const { item } = await source({ action: "import" });
                              if (item) choose(item);
                            })
                          }
                        >
                          <FileUpIcon />
                          {gt("Import file")}
                        </Button>
                      ) : null}
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() =>
                          void run(gt("Opening window…"), async () => {
                            await source({ action: "pop" });
                          })
                        }
                      >
                        <SquareArrowOutUpRightIcon />
                        {gt("Open in separate window")}
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() =>
                          void run(gt("Creating shortcut…"), async () => {
                            const { path } = await source({ action: "shortcut" });
                            if (path) setNote(gt("Mac app shortcut added."));
                          })
                        }
                      >
                        {gt("Add Mac app shortcut")}
                      </Button>
                    </div>
                  </details>
                </>
              )}
            </fieldset>
          </div>
        </aside>
      ) : null}
    </div>
  );
}
