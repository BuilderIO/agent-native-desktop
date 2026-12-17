import { registerAppCaptureTarget } from "@agent-native/shell";
import { usePrimaryEnvironmentId } from "~/state/environments";
import { markStoreStep } from "~/lib/storeMilestones";
import { trackDesktopEvent } from "../../lib/analytics";
import { guestCrops, StoreModArt } from "./StoreModArt";
import { StoreHighlights } from "./StoreHighlights";
import { useLocalTab } from "./useLocalTab";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useGT } from "gt-react";
import {
  ChevronRightIcon,
  CheckIcon,
  FileUpIcon,
  PlusIcon,
  RotateCcwIcon,
  ShareIcon,
  MessageSquareIcon,
  LoaderCircleIcon,
  SquareArrowOutUpRightIcon,
} from "lucide-react";
import { useStableCallback } from "~/hooks/useStableCallback";
import { requestConfirmDialog } from "~/confirmDialog";
import { Button } from "../ui/button";
import { ModIntent } from "../customApps/ModTransfer";
import {
  hasT3Shortcut,
  source,
  subscribeToT3Window,
  type SourceMod,
  type SourceStatus,
  type TeamEntry,
} from "./sourceClient";
import { LauncherErrorDetails } from "./LauncherErrorDetails";
import { formatLauncherError, isT3StartFailure, splitLauncherError } from "./launcherError";
import { modDetails } from "./modDetails";
import { didReloadT3, selectSourceMod, setEditor, t3App, useLibrary } from "./library";
import { AppTile } from "./StoreArt";
import {
  InstalledMod,
  ModCode,
  modArtwork,
  orderedT3Mods,
  T3ModArtwork,
  T3ModComparison,
  reviewedT3Item,
} from "./T3ModCard";
import { EditorModStore } from "./EditorModStore";
import { SourceUpdate } from "./SourceUpdate";
import { SourceModIdeas } from "./SourceModIdeas";
import { modPublish } from "./EditorModShare";
import { TeamBrowse, TeamSourceLine } from "./TeamMods";
import { ModListing } from "./ModListing";
import { useSourceChat } from "./useSourceChat";

function SeparateWindow() {
  const gt = useGT();
  const [failed, setFailed] = useState(false);
  function move(action: "pop" | "dock") {
    setFailed(false);
    void source({ action }).catch(() => setFailed(true));
  }
  return (
    <div className="flex min-h-full flex-col items-center justify-center gap-4 p-6 text-center">
      <AppTile app={t3App} />
      <h2 className="text-base font-semibold tracking-tight">
        {gt("{name} is open in another window", { name: t3App.name })}
      </h2>
      <div className="flex flex-wrap justify-center gap-2">
        <Button variant="outline" onClick={() => move("pop")}>
          {gt("Show window")}
        </Button>
        <Button onClick={() => move("dock")}>{gt("Move to this tab")}</Button>
      </div>
      {failed ? (
        <p role="alert" className="text-sm text-destructive">
          {gt("Could not display T3 Code.")}
        </p>
      ) : null}
    </div>
  );
}

export function T3Editor({
  visible,
  drawer,
  appearance = null,
}: {
  visible: boolean;
  drawer: boolean;
  appearance?: "dark" | "light" | null;
}) {
  const gt = useGT();
  const environmentId = usePrimaryEnvironmentId();
  const [separate, setSeparate] = useState(false);
  const { requestedMod: selected, requestedModDigest, sideChat } = useLibrary();
  const chat = useSourceChat(true);
  const [status, setStatus] = useState<Partial<SourceStatus>>({});
  const [catalog, setCatalog] = useState<Awaited<ReturnType<typeof source>> | "error" | null>(null);
  const request = useRef(0);
  const [previewPatch, setPreviewPatch] = useState("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [startFailure, setStartFailure] = useState({ summary: "", detail: "" });
  const [note, setNote] = useState("");
  const [imported, setImported] = useState("");
  const [review, setReview] = useState<{ patch: string } | null>(null);
  // Who shared the team mod now under review, so its source line never reads as a file or as reviewed.
  const [teamSource, setTeamSource] = useState<{ patch: string; by: string; revision: number }>();
  const requestedMod = status.previewing ? null : selected;
  const art = requestedMod ? modArtwork(requestedMod) : "custom";
  const intentDetails = requestedMod ? modDetails(requestedMod) : undefined;
  const incompatible =
    requestedMod &&
    catalog &&
    catalog !== "error" &&
    catalog.base &&
    requestedMod.base !== catalog.base;
  const installed =
    !incompatible &&
    requestedMod &&
    catalog &&
    catalog !== "error" &&
    catalog.installedPatches?.includes(requestedMod.patch);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Subscribe before the native view reports its initial dock state.
  useLayoutEffect(() => (visible ? subscribeToT3Window(setSeparate) : undefined), [visible]);
  const separateCaptureReason = gt("Move T3 Code back to this tab to capture its screen.");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- register embedded T3 WebContentsView for explicit active-app capture.
  useLayoutEffect(() => {
    if (!visible) return;
    if (separate) {
      return registerAppCaptureTarget({
        key: "editor:t3",
        appId: "t3",
        appName: t3App.name,
        kind: "unsupported",
        token: "t3:separate",
        unsupportedReason: separateCaptureReason,
      });
    }
    return registerAppCaptureTarget({
      key: "editor:t3",
      appId: "t3",
      appName: t3App.name,
      kind: "t3-view",
      routeKind: "local",
      token: `t3:embedded:${status.activeVersion ?? "stock"}:${status.previewing ? "preview" : "saved"}`,
    });
  }, [visible, separate, status.activeVersion, status.previewing, separateCaptureReason]);
  const slot = useLocalTab(visible, () => setError(gt("Could not display T3 Code.")), appearance);
  const refresh = useStableCallback((mod: SourceMod | null = selected) => {
    setCatalog(null);
    const current = ++request.current;
    void Promise.all([
      source({ action: "status" }),
      source({ action: "catalog", ...(mod && { mod }) }),
    ]).then(
      ([state, result]) => {
        if (current !== request.current) return;
        setStatus(state);
        setCatalog(result);
      },
      () => {
        if (current === request.current) setCatalog("error");
      },
    );
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Updates can replace the managed checkout from the launcher while this tab is hidden.
  useEffect(() => {
    function updated() {
      setReview(null);
      setNote("");
      setError("");
      refresh();
    }
    window.addEventListener("launcher-source-updated", updated);
    return () => window.removeEventListener("launcher-source-updated", updated);
  }, [refresh]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Read saved mods and the active native preview together when opening or refreshing the drawer.
  useEffect(() => {
    if (!visible || !drawer) return;
    refresh();
    const changed = () => refresh();
    window.addEventListener("launcher-mods-changed", changed);
    return () => {
      window.removeEventListener("launcher-mods-changed", changed);
      request.current++;
      // T3 can activate a saved build while the drawer isn't listening. Live tab
      // changes still prompt immediately while we fetch the next host status.
      setStatus((prev) => (prev.reopenRequired ? { ...prev, reopenRequired: false } : prev));
    };
  }, [visible, drawer, refresh]);
  async function run(label: string, work: () => Promise<void>, failure?: string) {
    if (busy) return;
    setError("");
    setNote("");
    setBusy(label);
    try {
      await work();
    } catch (cause) {
      // Native errors can include machine-specific paths and process output, so only the T3 host's
      // own scrubbed start failures are shown; everything else keeps the generic sentence.
      const { summary, detail } = splitLauncherError(formatLauncherError(cause, ""));
      if (isT3StartFailure(summary)) {
        setError(summary);
        setStartFailure({ summary, detail });
      } else {
        setError(failure ?? gt("Couldn’t finish this step. Try again or review your changes."));
      }
      refresh();
    }
    setBusy("");
  }
  function matchesDraft(patch: string, expected: string) {
    if (patch === expected) return true;
    if (selected) selectSourceMod(null);
    setReview(patch ? { patch } : null);
    setNote(
      !patch
        ? gt("No changes found.")
        : expected
          ? gt("Your edits changed. Review them again before continuing.")
          : gt("You have unsaved changes. Review them before trying another mod."),
    );
    return false;
  }
  function setupInterrupted(reply: Partial<SourceStatus>) {
    if (reply.setupIssue === "failed")
      setError(
        gt("Could not set up T3 Code. Check your connection and free space, then try again."),
      );
    return !!reply.setupIssue;
  }
  async function checkDraft(expected = "") {
    const reply = await source({ action: "review" });
    return !setupInterrupted(reply) && matchesDraft(reply.patch ?? "", expected);
  }
  // Publishing never diverts to an unsaved draft: the agent is told to leave unsaved edits out.
  function edit(mod?: Pick<SourceMod, "instructions">, publish = false) {
    return run(
      gt("Preparing T3 Code…"),
      async () => {
        if (mod && !publish && !(await checkDraft())) return;
        const reply = await source({ action: "prepare" });
        if (setupInterrupted(reply)) return;
        const { workspace } = reply;
        if (!workspace) {
          setError(gt("Could not prepare T3 Code. Try again."));
          return;
        }
        await chat(workspace, mod?.instructions ?? "");
        setReview(null);
        setStatus((prev) => ({ ...prev, prepared: true }));
        setEditor("t3", true, { source: workspace });
      },
      gt("Could not open the mod chat. Check your local server and try again."),
    );
  }
  function inspect() {
    return run(
      gt("Reading changes…"),
      async () => {
        const reply = await source({ action: "review" });
        if (setupInterrupted(reply)) return;
        const { patch } = reply;
        if (selected) selectSourceMod(null);
        setReview(patch ? { patch } : null);
        if (!patch) setNote(gt("No changes found."));
      },
      gt("Could not read changes. Check that your edits are limited to apps/web/src."),
    );
  }
  function change(action: "save" | "discard" | "rollback") {
    return run(
      gt("Updating T3 Code…"),
      async () => {
        let reviewedPatch = review?.patch ?? previewPatch;
        if (action === "discard") {
          if (
            !(await requestConfirmDialog(gt("Discard all unsaved changes to T3 Code?"), {
              variant: "destructive",
            }))
          )
            return;
          const reply = await source({ action: "review" });
          if (setupInterrupted(reply)) return;
          const { patch = "" } = reply;
          if (!patch && status.previewing) reviewedPatch = "";
          if (!matchesDraft(patch, reviewedPatch)) return;
        }
        if (action === "rollback") {
          if (!(await checkDraft())) return;
          if (!(await requestConfirmDialog(gt("Restore the previous version of T3 Code?")))) return;
        }
        const next = await source(action === "discard" ? { action, reviewedPatch } : { action });
        setStatus(next);
        trackDesktopEvent("desktop.mod.custom_action", {
          appId: "t3",
          modKind: "t3_source",
          action,
          outcome: next.updateError ? "failed" : "succeeded",
        });
        if (action === "rollback" && !next.setupIssue && !next.updateError) didReloadT3();
        setReview(null);
        setPreviewPatch("");
        if (action === "save") {
          markStoreStep("customization-kept");
          setNote(gt("Saved version"));
        }
        window.dispatchEvent(new Event("launcher-mods-changed"));
      },
      action === "save"
        ? gt("Could not keep this preview. Review changes and build again.")
        : undefined,
    );
  }
  function choose(mod: SourceMod | null) {
    selectSourceMod(mod);
    setReview(null);
    setNote("");
    setError("");
  }
  async function installTeam(entry: TeamEntry) {
    if (busy || status.updatePending) return;
    const result = await source({
      action: "teamInstall",
      teamKey: entry.key,
      ...(environmentId ? { teamEnv: environmentId } : {}),
    });
    if (!result.item) throw new Error("not-found");
    trackDesktopEvent(
      "desktop.mod.custom_action",
      {
        appId: entry.app || "t3",
        modId: entry.id,
        modKind: "team",
        action: "team_install",
        outcome: "succeeded",
      },
      environmentId,
    );
    request.current++;
    setCatalog(result);
    choose(result.item);
    setImported(result.item.patch);
    setTeamSource({
      patch: result.item.patch,
      by: entry.author.name || entry.author.email,
      revision: entry.revision,
    });
  }
  function build(mod?: SourceMod) {
    if (mod && (incompatible || installed || status.updatePending)) return;
    return run(
      mod ? gt("Applying mod…") : gt("Building preview…"),
      async () => {
        let patch = review?.patch;
        if (mod) {
          if (!(await checkDraft())) return;
          const applied = await source(
            mod === selected && requestedModDigest !== undefined
              ? { action: "apply", reviewedDigest: requestedModDigest }
              : { action: "apply", mod },
          );
          if (setupInterrupted(applied)) return;
          if (applied.item && applied.installedPatches?.includes(applied.item.patch)) {
            choose(applied.item);
            refresh(applied.item);
            return;
          }
          selectSourceMod(null);
          setStatus((prev) => ({ ...prev, prepared: true }));
          patch = applied.patch;
          setReview(patch ? { patch } : null);
          if (patch && !applied.matchesMod) {
            setNote(gt("The changes differ from this mod. Review them before building."));
            return;
          }
        } else if (!(await checkDraft(patch))) return;
        if (!patch) {
          setNote(gt("No changes found."));
          return;
        }
        setBusy(gt("Building preview…"));
        const result = await source({ action: "preview", reviewedPatch: patch });
        if (setupInterrupted(result)) return;
        setStatus(result);
        setPreviewPatch(patch);
        setReview(null);
      },
      mod
        ? gt("Could not preview this mod. Review your changes or try editing with your agent.")
        : gt("Could not build this preview. Check your changes with your agent and try again."),
    );
  }
  const savedBadge = status.reopenRequired ? (
    <span className="text-sm text-muted-foreground">{gt("Saved version")}</span>
  ) : (
    <InstalledMod />
  );
  const warning = (
    <p className="text-xs leading-relaxed text-muted-foreground">
      {gt("Preview runs this code locally. Only build changes you trust.")}
    </p>
  );
  return (
    <div className="absolute inset-0 flex">
      <div ref={slot} data-t3-slot="" className="min-w-0 flex-1 overflow-auto">
        {visible && separate ? <SeparateWindow /> : null}
      </div>
      {visible && drawer ? (
        <EditorModStore
          t3={{
            requested: requestedMod,
            privateMod:
              !!requestedMod &&
              (imported === requestedMod.patch || teamSource?.patch === requestedMod.patch),
            busy: !!busy,
            reopenRequired: !!status.reopenRequired,
            review: !!review,
            back: () => choose(null),
          }}
          renderTools={(reviewed, stayInTools) => (
            <>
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
                <div role="alert" className="space-y-2 text-xs text-destructive">
                  <p>{error}</p>
                  <div className="text-muted-foreground">
                    <LauncherErrorDetails
                      summary={error}
                      detail={startFailure.summary === error ? startFailure.detail : ""}
                      subject={t3App.name}
                    />
                  </div>
                </div>
              ) : null}
              {note ? (
                <p role="status" className="text-xs text-muted-foreground">
                  {note}
                </p>
              ) : null}
              {catalog === "error" ? (
                <div role="alert" className="space-y-2 text-xs text-muted-foreground">
                  <p>{gt("Could not load T3 Code mods. Refresh to try again.")}</p>
                  <Button variant="outline" size="sm" onClick={() => refresh()}>
                    {gt("Retry")}
                  </Button>
                </div>
              ) : !catalog ? (
                <p role="status" className="text-xs text-muted-foreground">
                  {gt("Loading mods…")}
                </p>
              ) : (
                <fieldset disabled={!!busy} className="min-w-0 space-y-4 disabled:opacity-60">
                  {status.updatePending && !status.previewing && (!review || requestedMod) ? (
                    <SourceUpdate />
                  ) : null}
                  {requestedMod ? (
                    <>
                      <div className="flex items-center gap-3">
                        <T3ModArtwork kind={art} />
                        <h3 className="text-base font-semibold tracking-tight wrap-anywhere">
                          {requestedMod.name}
                        </h3>
                      </div>
                      {teamSource?.patch === requestedMod.patch ? (
                        <TeamSourceLine by={teamSource.by} revision={teamSource.revision} />
                      ) : imported === requestedMod.patch ? (
                        <p role="status" className="text-xs text-muted-foreground">
                          {gt("Imported from a file. The team has not reviewed it.")}
                        </p>
                      ) : null}
                      {intentDetails ? (
                        <ModIntent details={intentDetails} importing={false} />
                      ) : (
                        <p className="text-sm leading-relaxed wrap-anywhere text-muted-foreground">
                          {requestedMod.instructions}
                        </p>
                      )}
                      {guestCrops.has(art) ? (
                        <StoreModArt key={art} modId={art} name={requestedMod.name} detail />
                      ) : null}
                      {art === "rows" ? <T3ModComparison name={requestedMod.name} /> : null}
                      <ModCode patch={requestedMod.patch} />
                      {incompatible ? (
                        <p role="status" className="text-xs text-muted-foreground">
                          {gt("This mod was made for another version of T3 Code.")}
                        </p>
                      ) : installed ? (
                        savedBadge
                      ) : (
                        warning
                      )}
                      <div className="space-y-2">
                        {!installed && !incompatible ? (
                          <Button
                            className="w-full"
                            disabled={status.updatePending}
                            onClick={() => {
                              // Direct Store selections clear when the patch becomes a draft.
                              stayInTools();
                              void build(requestedMod);
                            }}
                          >
                            {gt("Build preview")}
                          </Button>
                        ) : null}
                        <Button
                          className="w-full"
                          variant="outline"
                          onClick={() => void edit(requestedMod)}
                        >
                          <MessageSquareIcon />
                          {gt("Adapt with agent")}
                        </Button>
                      </div>
                      <StoreHighlights id={art} />
                    </>
                  ) : review ? (
                    <>
                      {busy ? null : <ModCode patch={review.patch} />}
                      {warning}
                      <div className="flex flex-wrap gap-2">
                        <Button className="flex-1" onClick={() => void build()}>
                          {gt("Build preview")}
                        </Button>
                        <Button variant="outline" onClick={() => void change("discard")}>
                          {gt("Discard")}
                        </Button>
                      </div>
                      {error ? (
                        <Button variant="outline" className="w-full" onClick={() => void edit()}>
                          <MessageSquareIcon />
                          {gt("Edit with agent")}
                        </Button>
                      ) : null}
                    </>
                  ) : (
                    <>
                      {status.previewing ? (
                        <div className="space-y-3 rounded-xl border bg-muted/40 p-3">
                          <div className="flex flex-wrap items-center justify-between gap-1">
                            <p className="font-medium">{gt("Preview")}</p>
                            <Button
                              size="compact"
                              variant="ghost-muted"
                              onClick={() => void inspect()}
                            >
                              {gt("Review changes")}
                            </Button>
                          </div>
                          <div className="flex flex-wrap gap-2">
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
                          {status.prepared ? (
                            <Button
                              variant={sideChat || status.preview ? "default" : "outline"}
                              className="w-full"
                              onClick={() => void inspect()}
                            >
                              {gt("Review changes")}
                            </Button>
                          ) : null}
                          {status.saved ? (
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={status.updatePending}
                                onClick={() =>
                                  void edit({ instructions: modPublish.prompt(t3App.name) }, true)
                                }
                              >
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
                          {!status.updatePending && (
                            <SourceModIdeas
                              appId="t3"
                              appName={t3App.name}
                              onChoose={(idea) => void edit(idea)}
                            />
                          )}
                          <div className="divide-y divide-border/70">
                            {orderedT3Mods(catalog.mods ?? [])
                              .filter(({ mod }) => !reviewedT3Item(mod, reviewed))
                              .map(({ mod, kind }) => (
                                <ModListing
                                  key={mod.name + mod.patch}
                                  name={mod.name}
                                  summary={mod.intent ?? mod.instructions}
                                  icon={<T3ModArtwork kind={kind} />}
                                  action={
                                    catalog.installedPatches?.includes(mod.patch) ? (
                                      savedBadge
                                    ) : (
                                      <ChevronRightIcon className="size-4 text-muted-foreground" />
                                    )
                                  }
                                  onSelect={() => choose(mod)}
                                />
                              ))}
                          </div>
                          <Button variant="outline" className="w-full" onClick={() => void edit()}>
                            <PlusIcon />
                            {gt("Make your own mod")}
                          </Button>
                        </>
                      )}
                      <TeamBrowse
                        appId="t3"
                        disabled={!!busy || !!status.updatePending}
                        refreshKey={0}
                        onInstall={installTeam}
                      />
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
                                  const result = await source({ action: "import" });
                                  if (!result.item) return;
                                  request.current++;
                                  setCatalog(result);
                                  choose(result.item);
                                  setImported(result.item.patch);
                                  setTeamSource(undefined);
                                })
                              }
                            >
                              <FileUpIcon />
                              {gt("Import file")}
                            </Button>
                          ) : null}
                          {!separate ? (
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
                          ) : null}
                          {hasT3Shortcut ? (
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
                          ) : null}
                        </div>
                      </details>
                    </>
                  )}
                </fieldset>
              )}
            </>
          )}
        />
      ) : null}
    </div>
  );
}
