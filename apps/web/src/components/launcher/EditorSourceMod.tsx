import { markStoreStep } from "~/lib/storeMilestones";
import { trackDesktopEvent } from "../../lib/analytics";
import { editorSourceById } from "@agent-native/shell/editorSources";
import { useGT } from "gt-react";
import {
  CheckIcon,
  FileUpIcon,
  LoaderCircleIcon,
  MessageSquareIcon,
  PlusIcon,
  RotateCcwIcon,
} from "lucide-react";
import { useEffect, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { requestConfirmDialog } from "~/confirmDialog";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { ReviewedProgress } from "./ReviewedProgress";
import { ModIcon } from "./ModListing";
import { ModIntent, type IntentDetails } from "../customApps/ModTransfer";
import { ModCode } from "./T3ModCard";
import { TeamBrowse, TeamSourceLine } from "./TeamMods";
import { formatLauncherError, unsupportedSourceChange } from "./launcherError";
import { setEditor } from "./library";
import { modDetails } from "./modDetails";
import { source, type SourceStatus, type TeamEntry } from "./sourceClient";
import { EditorModShare, modPublish } from "./EditorModShare";
import { SourceModIdeas } from "./SourceModIdeas";
import { useSourceChat } from "./useSourceChat";

export type EditionSwitchPending = {
  readonly kind: "failed" | "declined";
  readonly toLocal: boolean;
  readonly host: string;
};

type Props = {
  appId: string;
  name: string;
  version: string;
  visible: boolean;
  needsReopen?: boolean;
  pendingSwitch?: EditionSwitchPending | undefined;
  onEditionChange: () => void;
};

type SessionState = {
  status: Partial<SourceStatus> | null;
  reviewPatch: string | null;
  /** What a file-imported mod says it is for; shown only while its patch is the one under review. */
  importReview: { patch: string; name: string; details: IntentDetails | undefined } | null;
  /** Who shared the team mod currently staged for review, so it never reads as a file or as reviewed. */
  teamSource: { patch: string; by: string; revision: number } | null;
  previewPatch: string;
  busy: string;
  busyKind: "prepare" | "build" | "upgrade" | "other" | null;
  busyStartedAt: number | null;
  error: string;
  note: string;
};

const emptyState: SessionState = {
  status: null,
  reviewPatch: null,
  importReview: null,
  teamSource: null,
  previewPatch: "",
  busy: "",
  busyKind: null,
  busyStartedAt: null,
  error: "",
  note: "",
};

// Keep in-flight build state outside React component lifecycles so closing the drawer or switching tabs never drops a long build.
const sessions = new Map<string, SessionState>();
const listeners = new Map<string, Set<() => void>>();
const editionCallbacks = new Map<string, () => void>();

function readSession(appId: string): SessionState {
  return sessions.get(appId) ?? emptyState;
}

function updateSession(appId: string, patch: Partial<SessionState>) {
  const next = { ...readSession(appId), ...patch };
  sessions.set(appId, next);
  const subs = listeners.get(appId);
  if (subs) {
    for (const fn of subs) fn();
  }
  return next;
}

function subscribeSession(appId: string, listener: () => void) {
  let subs = listeners.get(appId);
  if (!subs) {
    subs = new Set();
    listeners.set(appId, subs);
  }
  subs.add(listener);
  return () => {
    subs?.delete(listener);
  };
}

function formatElapsed(startedAt: number, now: number) {
  const totalSeconds = Math.max(0, Math.floor((now - startedAt) / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return minutes > 0 ? `${minutes}m ${String(seconds).padStart(2, "0")}s` : `${seconds}s`;
}

const subscribeEmpty = () => () => {};

export function EditorSourceMod(props: Props) {
  return <SourceSession key={props.appId + ":" + props.version} {...props} />;
}

function SourceSession({
  appId,
  name,
  version,
  visible,
  needsReopen,
  pendingSwitch,
  onEditionChange,
}: Props) {
  const gt = useGT();
  const environmentId = usePrimaryEnvironmentId();
  const chat = useSourceChat(true);
  const state = useSyncExternalStore(
    (cb) => subscribeSession(appId, cb),
    () => readSession(appId),
  );
  // A reviewed mod can replace the saved build without changing the release version.
  // Hide cached Update controls until the active build has been checked.
  const [checkedForUpdate, setCheckedForUpdate] = useState(false);
  if (checkedForUpdate && (!visible || needsReopen)) setCheckedForUpdate(false);
  const [now, setNow] = useState(() => Date.now());
  const target = useSyncExternalStore(subscribeEmpty, () =>
    visible ? document.querySelector(`[data-style-controls="${CSS.escape(appId)}"]`) : null,
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep latest reload callback registered so background build completion refreshes the editor frame.
  useEffect(() => {
    editionCallbacks.set(appId, onEditionChange);
    return () => {
      if (editionCallbacks.get(appId) === onEditionChange) {
        editionCallbacks.delete(appId);
      }
    };
  }, [appId, onEditionChange]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Sync managed source status (including any active background build) whenever the drawer opens.
  useEffect(() => {
    if (!visible) return;
    let active = true;
    let timer: number | undefined;
    async function refresh() {
      // A local operation owns its completion, even across an unmount. A late
      // status reply must not put a finished or rejected build back in progress.
      const session = readSession(appId);
      if (session.busy) return;
      try {
        const status = await source({ action: "editorStatus", id: appId });
        if (!active || readSession(appId) !== session) return;
        updateSession(appId, { status });
        setCheckedForUpdate(!needsReopen);
        // A build started in another renderer has no local completion callback.
        if (status.building) timer = window.setTimeout(refresh, 2000);
      } catch {
        if (!active || readSession(appId) !== session) return;
        updateSession(appId, {
          error: gt("Could not read source status. Try again."),
        });
      }
    }
    void refresh();
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [appId, visible, needsReopen, gt]);

  const isRunningBuild = Boolean(state.busy || state.status?.building);
  const startedAt = state.busyStartedAt ?? state.status?.buildStartedAt ?? null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Tick elapsed duration while an active build is visible in the drawer.
  useEffect(() => {
    if (!visible || !isRunningBuild || startedAt === null) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [visible, isRunningBuild, startedAt]);

  if (!target) return null;

  const { status, reviewPatch, importReview, teamSource, busy, busyKind, error, note } = state;
  const coldBuild = status?.coldBuild !== false;
  const working = Boolean(
    status?.prepared ||
    status?.saved ||
    status?.previewing ||
    status?.building ||
    pendingSwitch ||
    reviewPatch !== null ||
    busy,
  );

  function setupInterrupted(reply: Partial<SourceStatus>) {
    if (reply.setupIssue === "failed" && !reply.blocked) {
      updateSession(appId, {
        error: gt(
          "Could not set up {name} source. Check your connection and free space, then try again.",
          { name },
        ),
      });
    }
    if (reply.blocked === "identity") {
      updateSession(appId, {
        error: gt("Skyline cannot be edited yet. It needs its own Telegram API identity first."),
      });
    }
    return !!reply.setupIssue;
  }

  async function run(
    label: string,
    kind: "prepare" | "build" | "upgrade" | "other",
    work: () => Promise<void>,
    failure?: string,
  ) {
    if (readSession(appId).busy) return;
    updateSession(appId, {
      error: "",
      note: "",
      busy: label,
      busyKind: kind,
      busyStartedAt: Date.now(),
    });
    try {
      await work();
    } catch (error) {
      const detail = formatLauncherError(error, "");
      const actionableDetail =
        (kind === "upgrade" &&
          /^(?:Could not merge saved |Keep or discard |Discard or keep |Source editing is pinned |The saved |The .* changed)/i.test(
            detail,
          )) ||
        (kind === "other" &&
          /^(?:The previous saved edition |Discard or keep |This mod |Roll back your |Update .* before adding |A file with that name )/i.test(
            detail,
          ))
          ? detail
          : "";
      const message =
        unsupportedSourceChange(detail, gt) ||
        actionableDetail ||
        failure ||
        gt("Couldn’t finish this step. Try again or review your changes.");
      updateSession(appId, { error: message });
      if (kind === "build" || kind === "upgrade") {
        toastManager.add({
          type: "error",
          title:
            kind === "upgrade"
              ? gt("{name} update stopped", { name })
              : gt("{name} preview build failed", { name }),
          description: message,
        });
      }
    }
    updateSession(appId, { busy: "", busyKind: null, busyStartedAt: null });
  }

  // Publishing never diverts to an unsaved draft: the agent is told to leave unsaved edits out.
  function edit(prompt = "", publish = false) {
    void run(
      gt("Preparing {name} source…", { name }),
      "prepare",
      async () => {
        const reply = await source({ action: "editorPrepare", id: appId });
        if (setupInterrupted(reply)) return;
        if (!reply.workspace) {
          updateSession(appId, {
            error: gt("Could not prepare {name} source. Try again.", { name }),
          });
          return;
        }
        if (prompt && !publish) {
          const current = await source({ action: "editorReview", id: appId });
          if (setupInterrupted(current)) return;
          if (current.patch) {
            updateSession(appId, {
              reviewPatch: current.patch,
              status: { ...readSession(appId).status, prepared: true },
            });
            return;
          }
        }
        await chat(reply.workspace, prompt);
        updateSession(appId, {
          reviewPatch: null,
          status: { ...readSession(appId).status, prepared: true },
        });
        setEditor(appId, true, { source: reply.workspace });
      },
      gt("Could not open the mod chat. Check your local server and try again."),
    );
  }

  function inspect() {
    void run(
      gt("Reading changes…"),
      "other",
      async () => {
        const reply = await source({ action: "editorReview", id: appId });
        if (setupInterrupted(reply)) return;
        const patch = reply.patch ?? "";
        updateSession(appId, {
          reviewPatch: patch || null,
          note: patch ? "" : gt("No source changes found."),
        });
      },
      editorSourceById(appId)?.kind !== "rust-trunk"
        ? gt("Could not read changes. Keep edits inside the allowed {name} source folders.", {
            name,
          })
        : gt("Could not read changes. Keep edits inside the editor web and crate source folders."),
    );
  }

  function importMod() {
    void run(
      gt("Reading mod file…"),
      "other",
      async () => {
        const reply = await source({ action: "editorImport", id: appId });
        if (setupInterrupted(reply)) return;
        if (!reply.item) return;
        updateSession(appId, {
          status: { ...readSession(appId).status, prepared: true },
          reviewPatch: reply.patch ?? null,
          importReview: reply.patch
            ? { patch: reply.patch, name: reply.item.name, details: modDetails(reply.item) }
            : null,
          teamSource: null,
          note: gt("Imported from a file. The team has not reviewed it."),
        });
      },
      gt("Could not read that mod file. Choose a file made for {name}.", { name }),
    );
  }

  async function installTeam(entry: TeamEntry) {
    const current = readSession(appId);
    if (current.busy || current.status?.updatePending) return;
    const reply = await source({
      action: "editorStageTeam",
      id: appId,
      teamKey: entry.key,
      ...(environmentId ? { teamEnv: environmentId } : {}),
    });
    if (setupInterrupted(reply)) return;
    if (!reply.item || !reply.patch) throw new Error("not-found");
    updateSession(appId, {
      status: { ...readSession(appId).status, prepared: true },
      reviewPatch: reply.patch,
      importReview: {
        patch: reply.patch,
        name: reply.item.name,
        details: modDetails(reply.item),
      },
      teamSource: {
        patch: reply.patch,
        by: entry.author.name || entry.author.email,
        revision: entry.revision,
      },
      error: "",
      note: "",
    });
  }

  function build() {
    void run(
      gt("Building {name} preview…", { name }),
      "build",
      async () => {
        const current = await source({ action: "editorReview", id: appId });
        if (setupInterrupted(current)) return;
        const patch = current.patch ?? "";
        if (!patch) {
          updateSession(appId, { reviewPatch: null, note: gt("No source changes found.") });
          return;
        }
        const expected = readSession(appId).reviewPatch;
        if (expected !== null && patch !== expected) {
          updateSession(appId, {
            reviewPatch: patch,
            note: gt("Your edits changed. Review them again before building."),
          });
          return;
        }
        const result = await source({ action: "editorPreview", id: appId, reviewedPatch: patch });
        if (setupInterrupted(result)) return;
        updateSession(appId, {
          status: result,
          previewPatch: patch,
          reviewPatch: null,
        });
        editionCallbacks.get(appId)?.();
        toastManager.add({
          type: "success",
          title: gt("{name} preview is ready", { name }),
          description: gt("Return to Mods to keep or discard this build."),
        });
      },
      gt("Could not build this preview. Ask your agent to fix any compiler errors and try again."),
    );
  }

  function change(action: "editorSave" | "editorDiscard" | "editorRollback" | "editorUpgrade") {
    void run(
      gt("Updating {name}…", { name }),
      action === "editorUpgrade" ? "upgrade" : "other",
      async () => {
        const snapshot = readSession(appId);
        let reviewedPatch = snapshot.reviewPatch ?? snapshot.previewPatch;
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
          if (!patch && snapshot.status?.previewing) reviewedPatch = "";
          if (patch !== reviewedPatch) {
            updateSession(appId, {
              reviewPatch: patch || null,
              note: gt("Your edits changed. Review them again before discarding."),
            });
            return;
          }
        }
        if (action === "editorRollback") {
          const current = await source({ action: "editorReview", id: appId });
          if (setupInterrupted(current)) return;
          if (current.patch) {
            updateSession(appId, {
              reviewPatch: current.patch,
              note: gt("Discard or keep your unsaved edits before rolling back."),
            });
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
        trackDesktopEvent("desktop.mod.custom_action", {
          appId,
          modKind: "custom_source",
          action,
          outcome: "succeeded",
        });
        if (action === "editorSave") markStoreStep("customization-kept");
        updateSession(appId, {
          status: reply,
          reviewPatch: null,
          importReview: null,
          teamSource: null,
          previewPatch: "",
          note: action === "editorSave" ? gt("Saved version") : "",
        });
        editionCallbacks.get(appId)?.();
        window.dispatchEvent(new Event("launcher-mods-changed"));
      },
      action === "editorSave"
        ? gt("Could not keep this preview. Review changes and build again.")
        : action === "editorUpgrade"
          ? gt(
              "Could not update {name} with your saved edits. Your current edition is still active; update or roll back your edits in Mods, then try again.",
              { name },
            )
          : undefined,
    );
  }

  const updateTarget = target.closest("aside")?.querySelector("[data-editor-update]");
  const updating = busyKind === "upgrade" || (status?.building && status.buildAction === "upgrade");
  const canUpdate =
    checkedForUpdate &&
    status?.updatePending &&
    !status.previewing &&
    !status.preview &&
    !reviewPatch &&
    !needsReopen;
  const elapsed = startedAt !== null ? formatElapsed(startedAt, now) : "";

  return createPortal(
    <section
      data-style-edit={working || undefined}
      className="space-y-3 text-sm"
      aria-busy={isRunningBuild}
    >
      {updateTarget &&
        (updating || (status?.saved && canUpdate)) &&
        createPortal(
          <div className="flex items-center gap-3 rounded-xl border p-3">
            <div className="min-w-0 flex-1 text-sm">
              <span className="font-medium">{name}</span>
              <p role="status" className="text-xs text-muted-foreground">
                {updating ? gt("Updating…") : gt("Update available")}
              </p>
            </div>
            {updating ? (
              <ReviewedProgress label={gt("Updating…")} name={name} />
            ) : (
              <Button
                size="sm-pill"
                variant="secondary"
                disabled={isRunningBuild}
                aria-label={gt("Update {name}", { name })}
                onClick={() => change("editorUpgrade")}
              >
                {gt("Update")}
              </Button>
            )}
          </div>,
          updateTarget,
        )}
      {working ? (
        <div className="flex items-center gap-3 pb-1">
          <ModIcon id="custom" />
          <div className="min-w-0 flex-1">
            <h3 className="font-semibold tracking-tight">{gt("Custom source mod")}</h3>
            {status?.saved && !status.previewing && !isRunningBuild && !needsReopen ? (
              status.activeVersion && version && status.activeVersion !== version ? (
                <p role="status" className="text-xs text-muted-foreground">
                  {status.canRollback
                    ? gt(
                        "Saved build is for {savedVersion}, while {installedVersion} is installed. Roll back here or update in Updates.",
                        { savedVersion: status.activeVersion, installedVersion: version },
                      )
                    : gt(
                        "Saved build is for {savedVersion}, while {installedVersion} is installed. Update in Updates to use your saved build.",
                        { savedVersion: status.activeVersion, installedVersion: version },
                      )}
                </p>
              ) : (
                <p className="text-xs text-muted-foreground">{gt("Running your saved build")}</p>
              )
            ) : null}
          </div>
        </div>
      ) : null}

      {isRunningBuild ? (
        <div role="status" className="space-y-1.5 rounded-lg bg-muted p-3 text-xs">
          <p className="flex items-center gap-2 font-medium">
            <LoaderCircleIcon className="size-4 shrink-0 animate-spin" />
            <span className="min-w-0 flex-1">
              {busy ||
                (status?.buildAction === "upgrade"
                  ? gt("Updating {name}…", { name })
                  : gt("Building {name} preview…", { name }))}
            </span>
            {elapsed ? <span className="tabular-nums text-muted-foreground">{elapsed}</span> : null}
          </p>
          {busyKind === "build" || busyKind === "upgrade" || status?.building ? (
            <p className="leading-relaxed text-muted-foreground">
              {coldBuild
                ? gt(
                    "The first build compiles the app from source. You can keep working and return here anytime.",
                  )
                : gt(
                    "Rebuilding from your local cache. You can keep working and return here anytime.",
                  )}
            </p>
          ) : null}
        </div>
      ) : null}

      {pendingSwitch ? (
        <div
          role={pendingSwitch.kind === "failed" ? "alert" : "status"}
          className="space-y-2 rounded-lg border bg-muted/40 p-3 text-xs"
        >
          <p className="leading-relaxed text-muted-foreground">
            {pendingSwitch.kind === "failed"
              ? gt("Could not check the {name} edition status. Your live board was kept open.", {
                  name,
                })
              : pendingSwitch.toLocal
                ? gt(
                    "Your local {name} build is ready. Export any unsaved work on {host}, then switch when ready.",
                    { name, host: pendingSwitch.host },
                  )
                : gt(
                    "{name} was reset to the website. Export any unsaved local work, then switch back to {host} when ready.",
                    { name, host: pendingSwitch.host },
                  )}
          </p>
          <Button size="compact" variant="outline" onClick={onEditionChange}>
            {pendingSwitch.kind === "failed"
              ? gt("Retry switch")
              : pendingSwitch.toLocal
                ? gt("Switch to local edition")
                : gt("Switch to website")}
          </Button>
        </div>
      ) : null}

      {error ? (
        <p role="alert" className="wrap-anywhere text-xs text-destructive">
          {error}
        </p>
      ) : null}

      {note ? (
        <p role="status" className="text-xs text-muted-foreground">
          {note}
        </p>
      ) : null}

      <fieldset disabled={isRunningBuild} className="min-w-0 space-y-2.5 disabled:opacity-60">
        {status &&
        !status.updatePending &&
        !status.previewing &&
        !reviewPatch &&
        !isRunningBuild ? (
          <SourceModIdeas
            appId={appId}
            appName={name}
            onChoose={({ instructions }) => edit(instructions)}
          />
        ) : null}
        {canUpdate ? (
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
            {teamSource?.patch === reviewPatch ? (
              <TeamSourceLine by={teamSource.by} revision={teamSource.revision} />
            ) : null}
            {importReview?.patch === reviewPatch ? (
              <div className="space-y-2">
                <p className="text-sm font-medium">{importReview.name}</p>
                <ModIntent details={importReview.details} importing={false} />
              </div>
            ) : null}
            {isRunningBuild ? null : <ModCode patch={reviewPatch} />}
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
            {pendingSwitch ? (
              <div
                role={pendingSwitch.kind === "failed" ? "alert" : "status"}
                className="space-y-2 rounded-lg border bg-muted/40 p-3 text-xs"
              >
                <p className="leading-relaxed text-muted-foreground">
                  {pendingSwitch.kind === "failed"
                    ? gt(
                        "Could not check the {name} edition status. Your live board was kept open.",
                        {
                          name,
                        },
                      )
                    : pendingSwitch.toLocal
                      ? gt(
                          "Your local {name} build is ready. Export any unsaved work on {host}, then switch when ready.",
                          { name, host: pendingSwitch.host },
                        )
                      : gt(
                          "{name} was reset to the website. Export any unsaved local work, then switch back to {host} when ready.",
                          { name, host: pendingSwitch.host },
                        )}
                </p>
                <Button size="compact" variant="outline" onClick={onEditionChange}>
                  {pendingSwitch.kind === "failed"
                    ? gt("Retry switch")
                    : pendingSwitch.toLocal
                      ? gt("Switch to local edition")
                      : gt("Switch to website")}
                </Button>
              </div>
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
          <div className="space-y-2">
            <Button className="w-full" variant="outline" onClick={() => edit()}>
              <PlusIcon />
              {gt("Make your own mod")}
            </Button>
            <Button className="w-full" variant="ghost-muted" onClick={importMod}>
              <FileUpIcon />
              {gt("Import mod file")}
            </Button>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-1.5">
            <Button size="compact" variant="outline" onClick={() => edit()}>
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
            {!status?.saved ? (
              <Button size="compact" variant="ghost-muted" onClick={importMod}>
                <FileUpIcon />
                {gt("Import mod file")}
              </Button>
            ) : null}
            {status?.saved && !status.canRollback && status.rollbackUnavailableReason ? (
              <p role="status" className="w-full text-xs text-muted-foreground">
                {status.rollbackUnavailableReason}
              </p>
            ) : null}
            {status?.saved && !status.updatePending ? (
              <div className="w-full">
                <EditorModShare
                  disabled={!!busy}
                  onShare={() => edit(modPublish.prompt(name), true)}
                />
              </div>
            ) : null}
          </div>
        )}
        {error && (reviewPatch || status?.previewing) ? (
          <Button size="compact" variant="outline" className="w-full" onClick={() => edit()}>
            <MessageSquareIcon />
            {gt("Edit with agent")}
          </Button>
        ) : null}
        {status && !status.previewing && !reviewPatch && !isRunningBuild ? (
          <div className="border-t pt-3">
            <TeamBrowse
              appId={appId}
              disabled={!!busy || !!status.updatePending}
              refreshKey={0}
              onInstall={installTeam}
            />
          </div>
        ) : null}
      </fieldset>
    </section>,
    target,
  );
}
