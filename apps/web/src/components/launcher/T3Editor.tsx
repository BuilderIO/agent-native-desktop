import { T3_APP_NAME } from "@agent-native/shell/appNames";
import { registerAppCaptureTarget } from "@agent-native/shell";
import { ModRowsSkeleton } from "./StoreSkeleton";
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
  PlusIcon,
  MessageSquareIcon,
  LoaderCircleIcon,
} from "lucide-react";
import { randomUUID } from "~/lib/utils";
import { useStableCallback } from "~/hooks/useStableCallback";
import { requestConfirmDialog } from "~/confirmDialog";
import { Button } from "../ui/button";
import { ModIntent } from "../customApps/ModTransfer";
import { source, subscribeToT3Window, type SourceMod, type SourceStatus } from "./sourceClient";
import { LauncherErrorDetails } from "./LauncherErrorDetails";
import { formatLauncherError, isT3StartFailure, splitLauncherError } from "./launcherError";
import { modDetails } from "./modDetails";
import {
  didReloadT3,
  selectSourceMod,
  setEditor,
  showModsDrawer,
  subscribeT3Reload,
  t3App,
  useLibrary,
} from "./library";
import { SeparateWindowCard } from "./SeparateWindowCard";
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
import { SourceUpdateStatus, useSourceUpdate } from "./SourceUpdate";
import { registerAdvancedActions } from "./customModAdvanced";
import { ModListing } from "./ModListing";
import { useModRequest } from "./useModRequest";
import { useSourceChat } from "./useSourceChat";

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
  const [separate, setSeparate] = useState(false);
  const { requestedMod: selected, requestedModDigest } = useLibrary();
  const chat = useSourceChat(true);
  const [status, setStatus] = useState<Partial<SourceStatus>>({});
  const [catalog, setCatalog] = useState<Awaited<ReturnType<typeof source>> | "error" | null>(null);
  const request = useRef(0);
  const [previewPatch, setPreviewPatch] = useState("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [startFailure, setStartFailure] = useState({ summary: "", detail: "" });
  const [note, setNote] = useState("");
  const [review, setReview] = useState<{ patch: string } | null>(null);
  // Who shared the team mod now under review, so its source line never reads as a file or as reviewed.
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
  const separateCaptureReason = gt`Move ${{ appName: T3_APP_NAME }} back to this tab to capture its screen.`;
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
    // Source edits replace the embedded document without changing the app version.
    const register = () =>
      registerAppCaptureTarget({
        key: "editor:t3",
        appId: "t3",
        appName: t3App.name,
        kind: "t3-view",
        routeKind: "local",
        token: `t3:embedded:${status.activeVersion ?? "stock"}:${status.previewing ? "preview" : "saved"}:${randomUUID()}`,
      });
    let unregister = register();
    const stop = subscribeT3Reload(() => {
      unregister = register();
    });
    return () => {
      stop();
      unregister();
    };
  }, [visible, separate, status.activeVersion, status.previewing, separateCaptureReason]);
  const slot = useLocalTab(
    visible && !drawer,
    () => setError(gt`Could not display ${{ appName: T3_APP_NAME }}.`),
    appearance,
  );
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
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The ... menu needs the save and review state even while the drawer, and its catalog, stay closed.
  useEffect(() => {
    if (!visible || drawer) return;
    let live = true;
    source({ action: "status" }).then(
      (state) => {
        // The reopen prompt belongs to the open drawer, which reads it fresh.
        if (live) setStatus({ ...state, reopenRequired: false });
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [visible, drawer]);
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
        setError(failure ?? gt`Couldn’t finish this step. Try again or review your changes.`);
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
        ? gt`No changes found.`
        : expected
          ? gt`Your edits changed. Review them again before continuing.`
          : gt`You have unsaved changes. Review them before trying another mod.`,
    );
    return false;
  }
  function setupInterrupted(reply: Partial<SourceStatus>) {
    if (reply.setupIssue === "failed")
      setError(
        gt`Could not set up ${{ appName: T3_APP_NAME }}. Check your connection and free space, then try again.`,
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
      gt`Preparing ${{ appName: T3_APP_NAME }}…`,
      async () => {
        if (mod && !publish && !(await checkDraft())) return;
        const reply = await source({ action: "prepare" });
        if (setupInterrupted(reply)) return;
        const { workspace } = reply;
        if (!workspace) {
          setError(gt`Could not prepare ${{ appName: T3_APP_NAME }}. Try again.`);
          return;
        }
        await chat(workspace, mod?.instructions ?? "");
        setReview(null);
        setStatus((prev) => ({ ...prev, prepared: true }));
        setEditor("t3", true, { source: workspace });
      },
      gt`Could not open the mod chat. Check your local server and try again.`,
    );
  }
  useModRequest(t3App.id, () => edit());
  function inspect() {
    return run(
      gt`Reading changes…`,
      async () => {
        const reply = await source({ action: "review" });
        if (setupInterrupted(reply)) return;
        const { patch } = reply;
        if (selected) selectSourceMod(null);
        setReview(patch ? { patch } : null);
        if (!patch) setNote(gt`No changes found.`);
      },
      gt`Could not read changes. Check that your edits are limited to apps/web/src.`,
    );
  }
  function change(action: "save" | "discard" | "rollback") {
    return run(
      gt`Updating ${{ appName: T3_APP_NAME }}…`,
      async () => {
        let reviewedPatch = review?.patch ?? previewPatch;
        if (action === "discard") {
          if (
            !(await requestConfirmDialog(
              gt`Discard all unsaved changes to ${{ appName: T3_APP_NAME }}?`,
              {
                variant: "destructive",
              },
            ))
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
          if (
            !(await requestConfirmDialog(
              gt`Restore the previous version of ${{ appName: T3_APP_NAME }}?`,
            ))
          )
            return;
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
          setNote(gt`Saved version`);
        }
        window.dispatchEvent(new Event("launcher-mods-changed"));
      },
      action === "save"
        ? gt`Could not keep this preview. Review changes and build again.`
        : undefined,
    );
  }
  function choose(mod: SourceMod | null) {
    selectSourceMod(mod);
    setReview(null);
    setNote("");
    setError("");
  }
  function build(mod?: SourceMod) {
    if (mod && (incompatible || installed || status.updatePending)) return;
    return run(
      mod ? gt`Applying mod…` : gt`Building preview…`,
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
            setNote(gt`The changes differ from this mod. Review them before building.`);
            return;
          }
        } else if (!(await checkDraft(patch))) return;
        if (!patch) {
          setNote(gt`No changes found.`);
          return;
        }
        setBusy(gt`Building preview…`);
        const result = await source({ action: "preview", reviewedPatch: patch });
        if (setupInterrupted(result)) return;
        setStatus(result);
        setPreviewPatch(patch);
        setReview(null);
      },
      mod
        ? gt`Could not preview this mod. Review your changes or try editing with your agent.`
        : gt`Could not build this preview. Check your changes with your agent and try again.`,
    );
  }
  const reviewChanges = useStableCallback(() => {
    showModsDrawer();
    void inspect();
  });
  const restorePrevious = useStableCallback(() => void change("rollback"));
  const updater = useSourceUpdate();
  const latest = useStableCallback(() => void updater.update());
  const updating = updater.busy || !!status.updating;
  const canUpdate = !!status.updatePending && !status.previewing;
  const canReview = !!status.prepared || !!status.previewing;
  const canRestore = !!status.canRollback;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The app's single `...` menu lives in the tab bar, so lend it these rare actions.
  useEffect(() => {
    if (!visible) return;
    return registerAdvancedActions("t3", [
      ...(canUpdate ? [{ action: "latest" as const, run: latest, updating }] : []),
      ...(canReview ? [{ action: "review" as const, run: reviewChanges }] : []),
      ...(canRestore ? [{ action: "restore" as const, run: restorePrevious }] : []),
    ]);
  }, [visible, canUpdate, canReview, canRestore, updating, latest, reviewChanges, restorePrevious]);
  const savedBadge = status.reopenRequired ? (
    <span className="text-sm text-muted-foreground">{gt`Saved version`}</span>
  ) : (
    <InstalledMod />
  );
  const warning = (
    <p className="text-xs leading-relaxed text-muted-foreground">
      {gt`Preview runs this code locally. Only build changes you trust.`}
    </p>
  );
  return (
    <div className="absolute inset-0">
      <div
        ref={slot}
        data-t3-slot=""
        className="size-full overflow-auto"
        inert={drawer || undefined}
      >
        {visible && separate ? (
          <SeparateWindowCard
            app={t3App}
            onBringToFront={() => source({ action: "pop" })}
            onOpenHere={() => source({ action: "dock" })}
          />
        ) : null}
      </div>
      {visible && drawer ? (
        <div className="absolute inset-0 z-10 bg-background">
          <EditorModStore
            fullPane
            t3={{
              requested: requestedMod,
              privateMod: false,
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
                    <p>
                      {gt`Could not load ${{ appName: T3_APP_NAME }} mods. Refresh to try again.`}
                    </p>
                    <Button variant="outline" size="sm" onClick={() => refresh()}>
                      {gt`Retry`}
                    </Button>
                  </div>
                ) : !catalog ? (
                  <ModRowsSkeleton />
                ) : (
                  <fieldset disabled={!!busy} className="min-w-0 space-y-4 disabled:opacity-60">
                    {status.updatePending && !status.previewing && (!review || requestedMod) ? (
                      <SourceUpdateStatus
                        status={status}
                        busy={updater.busy}
                        issue={updater.issue}
                      />
                    ) : null}
                    {requestedMod ? (
                      <>
                        <div className="flex items-center gap-3">
                          <T3ModArtwork kind={art} mod={requestedMod} />
                          <h3 className="text-base font-semibold tracking-tight wrap-anywhere">
                            {requestedMod.name}
                          </h3>
                        </div>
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
                            {gt`This mod was made for another version of ${{ appName: T3_APP_NAME }}.`}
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
                              {gt`Build preview`}
                            </Button>
                          ) : null}
                          <Button
                            className="w-full"
                            variant="outline"
                            onClick={() => void edit(requestedMod)}
                          >
                            <MessageSquareIcon />
                            {gt`Adapt with agent`}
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
                            {gt`Build preview`}
                          </Button>
                          <Button variant="outline" onClick={() => void change("discard")}>
                            {gt`Discard`}
                          </Button>
                        </div>
                      </>
                    ) : (
                      <>
                        {status.previewing ? (
                          <div className="space-y-3 rounded-xl border bg-muted/40 p-3">
                            <div className="flex flex-wrap items-center justify-between gap-1">
                              <p className="font-medium">{gt`Preview`}</p>
                            </div>
                            <div className="flex flex-wrap gap-2">
                              <Button className="flex-1" onClick={() => void change("save")}>
                                <CheckIcon />
                                {gt`Keep`}
                              </Button>
                              <Button
                                className="flex-1"
                                variant="outline"
                                onClick={() => void change("discard")}
                              >
                                {gt`Discard`}
                              </Button>
                            </div>
                          </div>
                        ) : (
                          <>
                            <div className="divide-y divide-border/70">
                              {orderedT3Mods(catalog.mods ?? [])
                                .filter(({ mod }) => !reviewedT3Item(mod, reviewed))
                                .map(({ mod, kind }) => (
                                  <ModListing
                                    key={mod.name + mod.patch}
                                    name={mod.name}
                                    summary={mod.intent ?? mod.instructions}
                                    icon={<T3ModArtwork kind={kind} mod={mod} />}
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
                            {!catalog.mods?.length && (
                              <p role="status" className="py-2 text-sm text-muted-foreground">
                                {gt`No custom mods yet.`}
                              </p>
                            )}
                            <Button
                              variant="outline"
                              className="w-full"
                              onClick={() => void edit()}
                            >
                              <PlusIcon />
                              {gt`Create a mod`}
                            </Button>
                          </>
                        )}
                      </>
                    )}
                  </fieldset>
                )}
              </>
            )}
          />
        </div>
      ) : null}
    </div>
  );
}
