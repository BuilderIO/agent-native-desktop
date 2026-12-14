import { registerAppCaptureTarget } from "@agent-native/shell";
import { usePrimaryEnvironmentId } from "~/state/environments";
import { markStoreStep } from "~/lib/storeMilestones";
import { guestCrops, StoreModArt } from "./StoreModArt";
import { StoreHighlights } from "./StoreHighlights";
import { useLocalTab } from "./useLocalTab";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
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
  UsersIcon,
  XIcon,
} from "lucide-react";
import { useStableCallback } from "~/hooks/useStableCallback";
import { requestConfirmDialog } from "~/confirmDialog";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Checkbox } from "../ui/checkbox";
import {
  EMPTY_DRAFT,
  ModIntent,
  ModTransferDescribe,
  PrivacyFindings,
  toDescription,
  type Draft,
  type IntentDetails,
} from "../customApps/ModTransfer";
import { mergeModPrivacy, scanModText, scanPatchPrivacy } from "@t3tools/shared/modPrivacy";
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
import { selectSourceMod, setEditor, t3App, toggleDrawer, useLibrary } from "./library";
import { AppTile } from "./StoreArt";
import {
  InstalledMod,
  ModCode,
  modArtwork,
  orderedT3Mods,
  T3ModArtwork,
  T3ModComparison,
  T3ModCard,
} from "./T3ModCard";
import { T3AppearanceMod } from "./EditorModStore";
import { SourceUpdate } from "./SourceUpdate";
import { SourceModIdeas } from "./SourceModIdeas";
import { ModListingDraft } from "./ModListingDraft";
import { ModPreviewCapture } from "./ModPreviewCapture";
import { EMPTY_LISTING, type ModListing } from "./submitListing";
import { TeamBrowse, TeamSourceLine, teamErrorMessage, toTeamListing } from "./TeamMods";
import { ModReopenNotice } from "./ModReopenNotice";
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
          {gt("Could not display T3.")}
        </p>
      ) : null}
    </div>
  );
}

/** Author intent that came with a mod, if any. Everything in it is self-declared. */
function modDetails(mod: SourceMod): IntentDetails | undefined {
  const { goal, context, author, sharedAt, screenshots } = mod;
  const lists = [
    mod.examples,
    mod.preservedBehaviors,
    mod.surfaces,
    mod.changes,
    mod.acceptanceChecks,
  ];
  if (
    !mod.intent &&
    !goal &&
    !context &&
    !author &&
    !sharedAt &&
    !screenshots?.length &&
    !lists.some((list) => list?.length)
  ) {
    return undefined;
  }
  return {
    intent: mod.intent ?? mod.instructions,
    ...(context && { context }),
    ...(author && { author }),
    ...(goal && { goal }),
    ...(mod.examples && { examples: mod.examples }),
    ...(mod.preservedBehaviors && { preservedBehaviors: mod.preservedBehaviors }),
    ...(mod.surfaces && { surfaces: mod.surfaces }),
    ...(mod.changes && { changes: mod.changes }),
    ...(mod.acceptanceChecks && { acceptanceChecks: mod.acceptanceChecks }),
    ...(screenshots && { screenshots }),
    ...(sharedAt && { sharedAt }),
  };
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
  const { requestedMod: selected, sideChat } = useLibrary();
  const chat = useSourceChat(true);
  const [status, setStatus] = useState<Partial<SourceStatus>>({});
  const [catalog, setCatalog] = useState<Awaited<ReturnType<typeof source>> | "error" | null>(null);
  const request = useRef(0);
  const [previewPatch, setPreviewPatch] = useState("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [startFailure, setStartFailure] = useState({ summary: "", detail: "" });
  const [note, setNote] = useState("");
  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);
  const [consented, setConsented] = useState(false);
  const [imported, setImported] = useState("");
  // Who shared the team mod now under review, so its source line never reads as a file or as reviewed.
  const [teamSource, setTeamSource] = useState<{ patch: string; by: string; revision: number }>();
  const [name, setName] = useState("");
  const [teamFor, setTeamFor] = useState("");
  const [teamListing, setTeamListing] = useState<ModListing>(EMPTY_LISTING);
  const [teamRefresh, setTeamRefresh] = useState(0);
  const [review, setReview] = useState<
    { patch: string; saved: false } | { patch: string; saved: true; base: string } | null
  >(null);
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
  const details = toDescription(draft);
  const patchPrivacy = review?.saved ? scanPatchPrivacy(review.patch) : null;
  const privacy = patchPrivacy
    ? mergeModPrivacy(
        patchPrivacy,
        scanModText(name, "name"),
        scanModText(
          [draft.intent, draft.context, draft.goal, draft.examples, draft.preservedBehaviors]
            .concat(draft.surfaces, draft.changes, draft.acceptanceChecks)
            .join("\n"),
          "details",
        ),
      )
    : null;
  const canShare =
    !status.updatePending &&
    !!name.trim() &&
    !!details &&
    !!privacy &&
    privacy.blocking.length === 0 &&
    consented;
  const describe = (next: Draft) => {
    setDraft(next);
    setConsented(false);
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Subscribe before the native view reports its initial dock state.
  useLayoutEffect(() => (visible ? subscribeToT3Window(setSeparate) : undefined), [visible]);
  const separateCaptureReason = gt("Move T3 back to this tab to capture its screen.");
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
      autoFallback: false,
    });
  }, [visible, separate, status.activeVersion, status.previewing, separateCaptureReason]);
  const slot = useLocalTab(visible, () => setError(gt("Could not display T3.")), appearance);
  const refresh = useStableCallback(() => {
    setCatalog(null);
    const current = ++request.current;
    void Promise.all([
      source({ action: "status" }),
      source({ action: "catalog", ...(selected && { mod: selected }) }),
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
      setName("");
      setDraft(EMPTY_DRAFT);
      setConsented(false);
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
    return () => {
      request.current++;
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
    setReview(patch ? { patch, saved: false } : null);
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
      setError(gt("Could not set up T3. Check your connection and free space, then try again."));
    return !!reply.setupIssue;
  }
  async function checkDraft(expected = "") {
    const reply = await source({ action: "review" });
    return !setupInterrupted(reply) && matchesDraft(reply.patch ?? "", expected);
  }
  function edit(mod?: Pick<SourceMod, "name" | "instructions">) {
    return run(
      gt("Preparing T3…"),
      async () => {
        if (mod && !(await checkDraft())) return;
        const reply = await source({ action: "prepare" });
        if (setupInterrupted(reply)) return;
        const { workspace } = reply;
        if (!workspace) {
          setError(gt("Could not prepare T3. Try again."));
          return;
        }
        await chat(workspace, mod?.instructions ?? "");
        setName(mod?.name ?? "");
        describe(EMPTY_DRAFT);
        setReview(null);
        setStatus((prev) => ({ ...prev, prepared: true }));
        setEditor("t3", true, { source: workspace });
      },
      gt("Could not open the mod chat. Check your local server and try again."),
    );
  }
  function inspect(saved: boolean) {
    return run(
      gt("Reading changes…"),
      async () => {
        const reply = await source({ action: "review" });
        if (setupInterrupted(reply)) return;
        const { patch, savedPatch, base } = reply;
        if (saved) {
          if (savedPatch && base) setReview({ patch: savedPatch, saved: true, base });
          else setNote(gt("The last change you kept cannot be shared on its own."));
        } else {
          if (selected) selectSourceMod(null);
          setReview(patch ? { patch, saved: false } : null);
          if (!patch) setNote(gt("No changes found."));
        }
      },
      gt("Could not read changes. Check that your edits are limited to apps/web/src."),
    );
  }
  function change(action: "save" | "discard" | "rollback") {
    return run(
      gt("Updating T3…"),
      async () => {
        let reviewedPatch = review?.patch ?? previewPatch;
        if (action === "discard") {
          if (
            !(await requestConfirmDialog(gt("Discard all unsaved changes to T3?"), {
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
          if (!(await requestConfirmDialog(gt("Restore the previous version of T3?")))) return;
        }
        setStatus(await source(action === "discard" ? { action, reviewedPatch } : { action }));
        setReview(null);
        setPreviewPatch("");
        if (action !== "save") {
          setName("");
          describe(EMPTY_DRAFT);
        }
        if (action === "save") {
          markStoreStep("customization-kept");
          setNote(gt("Saved version"));
        }
        if (action !== "discard") {
          refresh();
          window.dispatchEvent(new Event("launcher-mods-changed"));
        }
      },
      action === "save"
        ? gt("Could not keep this preview. Review changes and build again.")
        : undefined,
    );
  }
  function share(action: "submit" | "export") {
    if (!review?.saved || !canShare || !details) return;
    const { patch, base } = review;
    const failure = gt("Could not submit this mod. Try again.");
    return run(
      action === "submit" ? gt("Submitting…") : gt("Saving mod…"),
      async () => {
        const result = await source({
          action,
          mod: {
            ...details,
            name: name.trim(),
            instructions: details.intent,
            patch,
            version: 1,
            base,
            app: "t3",
            sharedAt: new Date().toISOString(),
          },
        });
        if (action === "submit") {
          if (!result.location) {
            setError(failure);
            return;
          }
          setReview(null);
          setNote(
            result.proposal
              ? gt("Saved. Upload the file on the GitHub page that opened to send it for review.")
              : gt("Submitted for review"),
          );
        }
      },
      action === "submit" ? failure : undefined,
    );
  }
  function openTeamShare() {
    if (!review?.saved) return;
    setTeamListing({
      ...EMPTY_LISTING,
      title: name.trim(),
      summary: draft.intent.trim().slice(0, 200),
    });
    setTeamFor(review.patch);
    setConsented(false);
  }
  function shareTeam() {
    if (!review?.saved || !canShare || !details || teamFor !== review.patch) return;
    const { patch, base } = review;
    const listing = toTeamListing(teamListing);
    if (!listing.title || !listing.summary) {
      setError(gt("Add a title and a short description before sharing with the team."));
      return;
    }
    return run(gt("Sharing with team…"), async () => {
      try {
        const result = await source({
          action: "teamSubmit",
          ...(environmentId ? { teamEnv: environmentId } : {}),
          mod: {
            ...details,
            name: name.trim(),
            instructions: details.intent,
            patch,
            version: 1,
            base,
            app: "t3",
            sharedAt: new Date().toISOString(),
          },
          listing,
        });
        const submitted = result.team?.available ? result.team.submitted : undefined;
        if (!submitted) {
          setError(gt("Could not share this mod. Try again."));
          return;
        }
        setTeamFor("");
        setTeamRefresh((count) => count + 1);
        setNote(
          submitted.revision > 1
            ? gt("Shared version {revision} with the team", { revision: submitted.revision })
            : gt("Shared with the team"),
        );
      } catch (failure) {
        setError(teamErrorMessage(failure, gt("Could not share this mod. Try again."), gt));
      }
    });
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
          const applied = await source({ action: "apply", mod });
          if (setupInterrupted(applied)) return;
          selectSourceMod(null);
          setName(mod.name);
          describe(EMPTY_DRAFT);
          setStatus((prev) => ({ ...prev, prepared: true }));
          patch = applied.patch;
          setReview(patch ? { patch, saved: false } : null);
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
        <aside className="w-(--launcher-pane) max-w-full shrink-0 overflow-y-auto border-l bg-background text-sm">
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
                  : gt("T3 mods")}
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
            <ModReopenNotice appId={t3App.id} />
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
                    subject="T3"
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
                <p>{gt("Could not load T3 mods. Refresh to try again.")}</p>
                <Button variant="outline" size="sm" onClick={refresh}>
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
                        {gt("This mod was made for another version of T3.")}
                      </p>
                    ) : installed ? (
                      <InstalledMod />
                    ) : (
                      warning
                    )}
                    <div className="space-y-2">
                      {!installed && !incompatible ? (
                        <Button
                          className="w-full"
                          disabled={status.updatePending}
                          onClick={() => void build(requestedMod)}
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
                    <ModTransferDescribe
                      draft={draft}
                      onChange={describe}
                      disabled={!!busy}
                      capture={
                        <ModPreviewCapture draft={draft} onChange={describe} disabled={!!busy} />
                      }
                    />
                    <p className="text-xs leading-relaxed text-muted-foreground">
                      {gt(
                        "Only the last change you kept goes to the team for review. Approved mods appear in the Mod Store.",
                      )}
                    </p>
                    <ModListingDraft
                      compact
                      patch={review.patch}
                      value={{ ...EMPTY_LISTING, title: name, summary: draft.intent }}
                      onChange={(next) => {
                        setName(next.title.slice(0, 100));
                        describe({ ...draft, intent: next.summary.slice(0, 180) });
                      }}
                    />
                    <ModCode patch={review.patch} />
                    {privacy ? <PrivacyFindings privacy={privacy} /> : null}
                    <label className="flex cursor-pointer items-start gap-2.5 text-sm has-data-disabled:cursor-default">
                      <Checkbox
                        checked={consented}
                        disabled={!privacy || privacy.blocking.length > 0 || !details}
                        onCheckedChange={(checked) => setConsented(checked === true)}
                      />
                      <span className="min-w-0">
                        {gt(
                          "I reviewed the changes and details above. Anyone who gets this mod can read them. They leave this computer only when I send them.",
                        )}
                      </span>
                    </label>
                    {review.saved && teamFor === review.patch ? (
                      <div className="space-y-2">
                        <p className="text-xs leading-relaxed text-muted-foreground">
                          {gt(
                            "Team mods go straight to your Builder teammates. They are not reviewed for the public Mod Store.",
                          )}
                        </p>
                        <ModListingDraft
                          patch={review.patch}
                          value={teamListing}
                          onChange={setTeamListing}
                        />
                        <Button
                          className="w-full"
                          disabled={
                            !canShare || !teamListing.title.trim() || !teamListing.summary.trim()
                          }
                          onClick={() => void shareTeam()}
                        >
                          <UsersIcon />
                          {gt("Share with team")}
                        </Button>
                        <Button className="w-full" variant="ghost" onClick={() => setTeamFor("")}>
                          {gt("Back")}
                        </Button>
                      </div>
                    ) : (
                      <div className="space-y-2">
                        <Button
                          className="w-full"
                          disabled={!canShare}
                          onClick={() => void share("export")}
                        >
                          <FileDownIcon />
                          {gt("Save mod file")}
                        </Button>
                        <Button
                          className="w-full"
                          variant="outline"
                          disabled={!canShare}
                          onClick={() => void share("submit")}
                        >
                          {gt("Submit for review")}
                        </Button>
                        <Button
                          className="w-full"
                          variant="outline"
                          disabled={!canShare}
                          onClick={openTeamShare}
                        >
                          <UsersIcon />
                          {gt("Share with team")}
                        </Button>
                      </div>
                    )}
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
                            onClick={() => void inspect(false)}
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
                            onClick={() => void inspect(false)}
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
                              onClick={() => void inspect(true)}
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
                        {catalog.mods?.length ? (
                          <h3 className="text-xs font-medium text-muted-foreground">
                            {gt("Source patches")}
                          </h3>
                        ) : null}
                        <div className="divide-y divide-border/70">
                          {orderedT3Mods(catalog.mods ?? []).map(({ mod, kind }) => (
                            <T3ModCard
                              kind={kind}
                              key={mod.name + mod.patch}
                              mod={mod}
                              installed={catalog.installedPatches?.includes(mod.patch) ?? false}
                              onSelect={() => choose(mod)}
                            />
                          ))}
                        </div>
                        <div className="border-t pt-3">
                          <h3 className="text-xs font-medium text-muted-foreground">
                            {gt("Built-in options")}
                          </h3>
                          <T3AppearanceMod />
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
                      refreshKey={teamRefresh}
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
          </div>
        </aside>
      ) : null}
    </div>
  );
}
