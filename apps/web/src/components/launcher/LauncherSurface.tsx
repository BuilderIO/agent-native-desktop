import { visibleConnectAi, registerConnectAiPane, subscribeConnectAi } from "~/lib/connectAi";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { showThreadTab, threadSelection, useLauncherThreads } from "~/launcherThreadTabs";
import { sessionForThread, subscribeInstalls } from "./installSession";
import { canOpenTabMods, hasLocalWebMods } from "./LocalWebMods";
import { isExternalNativeApp } from "./nativeExternalClient";
import type { LauncherControl } from "@agent-native/shell/launcherControl";
import { useQuietThreadShell } from "~/state/entities";
import { readPrimaryEnvironmentId } from "~/state/environments";
import { ReviewMod } from "./CommunityMods";
import { currentAppCaptureTarget, registerAppCaptureTarget } from "@agent-native/shell";
import { ModNotifications } from "./ModActivity";
import { BlockedAppInPane, RevokedMods } from "./RevokedMods";
import {
  useLayoutEffect,
  useSyncExternalStore,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { useLocation, useRouter } from "@tanstack/react-router";
import { Button } from "../ui/button";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { useGT } from "gt-react";
import { isLocalWebId } from "@t3tools/shared/localWebApps";
import { isDeveloperToolApp } from "./developerToolsCatalog";
import { useLauncherPresentation } from "./ListingAccount";
import { activeWorkspaceNotes } from "@agent-native/shell";
import { requestConfirmDialog } from "~/confirmDialog";
import { RESIZABLE_WIDTH_PROPERTY, useResizableWidth } from "~/hooks/useResizableWidth";
import { useStableCallback } from "~/hooks/useStableCallback";
import { observeResize } from "~/lib/observeResize";
import { RightPanelResizeHandle } from "../preview/RightPanelResizeHandle";
import { useRenderedAppearance } from "~/hooks/useTheme";
import { isLauncherIndex, LauncherSetupContext, LauncherSideChatContext } from "~/lib/appLauncher";
import { cn } from "~/lib/utils";
import {
  closeEditor,
  dismissSetupPage,
  editors,
  restoreEditorTab,
  showModsDrawer,
  subscribeLauncherControl,
  subscribePhoneEdits,
  canMatchTheme,
  editorMatchesTheme,
  isAppTab,
  usesLocalWeb,
  isLocalApp,
  isNativeApp,
  setPickerOpen,
  isChatShown,
  browserMailTab,
  editionTabs,
  liveTab,
  noteModChanges,
  tabGeneration,
  setTabEdition,
  toggleDrawer,
} from "./library";
import { AppPanePicker } from "./AppPanePicker";
import { AppLaunching } from "./AppLaunching";
import { NativeSeparateWindow } from "./SeparateWindowCard";
import { LauncherTabs } from "./LauncherTabs";
import { GenOfficeSurface } from "./GenOfficeSurface";
import { MailCraftSurface } from "./MailCraftSurface";
import { AppFlowySurface } from "./AppFlowySurface";
import { MailspringSurface } from "./MailspringSurface";
import { DBeaverSurface } from "./DBeaverSurface";
import { EditorModStore } from "./EditorModStore";
import { isSourceEditableEditor } from "@agent-native/shell/editorSources";
import { EditorSourceMod, type EditionSwitchPending } from "./EditorSourceMod";
import { EditorStyles } from "./EditorStyles";
import { localTabPlaced, useLocalTab } from "./useLocalTab";
import { LocalWebAskDialog } from "./LocalWebAskDialog";
import { confirmEditorReopen } from "./reopenEditor";
import {
  handleAppReloads,
  reportReloadPaint,
  trackAppRestart,
  waitForReloadPaint,
  type ReloadOutcome,
} from "./appRestarts";
import { changeGuestWindow } from "./guestWindow";
import { SeparateWindowCard } from "./SeparateWindowCard";
import type { ArtcraftApp } from "@agent-native/shell/artcraftCatalog";
import {
  hasSource,
  source,
  subscribeTrialEnds,
  subscribeToT3Window,
  subscribeToTabStop,
} from "./sourceClient";
import { LocalAppEditor } from "./LocalAppEditor";
import { CodeServerActions } from "./CodeServerActions";
import { localWebMods } from "./localWebClient";
import { useLocalWebEditableProject } from "./useLocalWebEditableProject";
import { EditorFrame } from "./FigcraftTabs";
import { editorSaved, refreshPhotoCraft } from "./editorDirty";
import { hasPendingGets } from "./reviewedGetQueue";
import { ReviewedActivation } from "./ReviewedActivation";
import { ExcalidrawEditions } from "./ExcalidrawEditions";
import { T3Editor } from "./T3Editor";

const CHAT_PANE_MIN_WIDTH = 300;
const CHAT_PANE_MAX_WIDTH = 640;
const CHAT_PANE_DEFAULT_WIDTH = 360;
// The editor beside the chat keeps this much room however wide the chat is dragged.
const EDITOR_MIN_WIDTH = 320;

function ConnectPane({ appId }: { appId: string }) {
  const attach = useStableCallback((node: HTMLDivElement | null) =>
    node ? registerConnectAiPane(appId, node) : undefined,
  );
  return <div className="flex size-full flex-col empty:hidden" ref={attach} />;
}
/** The chat column beside an editor tab. Drag its right edge to resize; the width is remembered. */
function LauncherChatPane({
  split,
  right,
  hidden,
  children,
}: {
  split: boolean;
  right: boolean;
  hidden: boolean;
  children: ReactNode;
}) {
  const gt = useGT();
  const [maxWidth, setMaxWidth] = useState(CHAT_PANE_MAX_WIDTH);
  const [defaultWidth, setDefaultWidth] = useState(CHAT_PANE_DEFAULT_WIDTH);
  const { width, setWidth, handlers } = useResizableWidth({
    storageKey: "agent-native:launcher-chat-width:v1",
    defaultWidth,
    minWidth: CHAT_PANE_MIN_WIDTH,
    maxWidth,
    edge: right ? "left" : "right",
  });
  const hostRef = useRef<HTMLDivElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the width limits in step with the row's measured size through a ResizeObserver.
  useEffect(() => {
    const row = hostRef.current?.parentElement;
    if (!row || !split) return;
    const measure = () => {
      setMaxWidth(
        Math.max(
          CHAT_PANE_MIN_WIDTH,
          Math.min(CHAT_PANE_MAX_WIDTH, row.clientWidth - EDITOR_MIN_WIDTH),
        ),
      );
      // Matches the pane's previous fixed size: a quarter of the window, 300px to 360px.
      setDefaultWidth(
        Math.max(
          CHAT_PANE_MIN_WIDTH,
          Math.min(CHAT_PANE_DEFAULT_WIDTH, Math.round(window.innerWidth * 0.25)),
        ),
      );
    };
    measure();
    return observeResize(row, measure);
  }, [split]);
  return (
    <div
      ref={hostRef}
      className={cn(
        "min-h-0 min-w-0 flex-1",
        hidden && "hidden",
        // Keep fixed thread controls inside the chat pane.
        split && "relative max-w-full flex-none bg-background [contain:layout]",
        split && (right ? "order-last border-l" : "border-r"),
      )}
      style={
        split
          ? ({
              [RESIZABLE_WIDTH_PROPERTY]: `${width}px`,
              width: `var(${RESIZABLE_WIDTH_PROPERTY})`,
            } as CSSProperties)
          : undefined
      }
      data-app-split-chat={split ? "true" : undefined}
      data-chat-edge={split ? (right ? "right" : "left") : undefined}
    >
      {children}
      {split ? (
        <RightPanelResizeHandle
          handlers={handlers}
          label={gt`Resize chat`}
          className={
            right
              ? "left-0 right-auto any-pointer-coarse:left-0 any-pointer-coarse:right-auto"
              : "right-0 left-auto any-pointer-coarse:right-0 any-pointer-coarse:left-auto"
          }
          tabIndex={0}
          aria-valuenow={width}
          aria-valuemin={CHAT_PANE_MIN_WIDTH}
          aria-valuemax={maxWidth}
          onKeyDown={(event) => {
            if (event.altKey || event.ctrlKey || event.metaKey) return;
            let nextWidth: number;
            switch (event.key) {
              case "ArrowRight":
                nextWidth = width + (right ? -16 : 16);
                break;
              case "ArrowLeft":
                nextWidth = width + (right ? 16 : -16);
                break;
              case "Home":
                nextWidth = CHAT_PANE_MIN_WIDTH;
                break;
              case "End":
                nextWidth = maxWidth;
                break;
              default:
                return;
            }
            event.preventDefault();
            event.stopPropagation();
            setWidth(nextWidth);
          }}
        />
      ) : null}
    </div>
  );
}

function ReviewResult({ text }: { text: string }) {
  const gt = useGT();
  const { copyToClipboard, isCopied } = useCopyToClipboard<void>({});
  return (
    <div className="mx-auto flex h-full max-w-3xl flex-col gap-4 p-5">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-sm font-medium">{gt`Local feedback`}</h2>
        <Button size="sm" onClick={() => copyToClipboard(text)}>
          {isCopied ? gt`Copied` : gt`Copy`}
        </Button>
      </div>
      <pre className="min-h-0 flex-1 select-text overflow-y-auto font-sans text-sm whitespace-pre-wrap wrap-anywhere">
        {text}
      </pre>
    </div>
  );
}

function AppTab({ app, visible, hosted }: { hosted: boolean; app: ArtcraftApp; visible: boolean }) {
  const { id, name } = app;
  const [separate, setSeparate] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Follow the live guest even when the user closes its Mac window.
  useLayoutEffect(
    () => (id === "code-server" ? subscribeToT3Window(setSeparate, id) : undefined),
    [id],
  );
  const [feedback, setFeedback] = useState<string>();
  const gt = useGT();
  const stopped = useStableCallback(() =>
    closeEditor(
      id,
      id === "hyperframes"
        ? gt`HyperFrames stopped. Reopen it to continue editing.`
        : id === "opencode"
          ? gt`OpenCode stopped. Reopen it to continue.`
          : isLocalWebId(id) ||
              id === "actual-budget" ||
              id === "affine" ||
              id === "opendaw" ||
              id === "pireel" ||
              isDeveloperToolApp(id)
            ? gt`${{ name }} stopped. Reopen it to continue.`
            : gt`Could not open this app. Try again.`,
    ),
  );
  const slot = useLocalTab(visible && feedback === undefined, stopped, null, id);
  const separateReason = gt`Move ${{ appName: name }} back to this tab to capture its screen.`;
  const closedReason = gt`${{ name }} has already closed.`;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- expose explicit-only capture target for active WebContentsView app tabs.
  useLayoutEffect(() => {
    if (!visible) return;
    const placed = localTabPlaced(id);
    if (placed)
      void placed.then((ok) => {
        if (ok && localTabPlaced(id) === placed) reportReloadPaint(id);
      });
    if (feedback !== undefined || separate) {
      return registerAppCaptureTarget({
        key: "editor:" + id,
        appId: id,
        appName: name,
        kind: "unsupported",
        token: separate ? `${id}:separate` : `${id}:closed`,
        unsupportedReason: separate ? separateReason : closedReason,
      });
    }
    return registerAppCaptureTarget({
      key: "editor:" + id,
      appId: id,
      appName: name,
      kind: "app-tab",
      routeKind: hosted ? "hosted" : "local",
      token: `${id}:open`,
    });
  }, [visible, id, name, feedback, closedReason, hosted, separate, separateReason]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- A failed native process must also close a hidden tab.
  useEffect(
    () =>
      subscribeToTabStop((closed, result) => {
        if (closed !== id) return;
        if (id === "code-server" && result === "") closeEditor(id, "", { skipSource: true });
        else if (id !== "plannotator" || result === undefined) stopped();
        else if (result) setFeedback(result);
        else closeEditor(id);
      }),
    [id, stopped],
  );
  if (feedback) return <ReviewResult text={feedback} />;
  return (
    <div ref={slot} className="size-full overflow-auto">
      {visible && separate && id === "code-server" ? (
        <SeparateWindowCard
          app={app}
          onBringToFront={() => changeGuestWindow(id, "pop")}
          onOpenHere={() => changeGuestWindow(id, "dock")}
        />
      ) : null}
    </div>
  );
}

export function LauncherSurface({
  children,
  thread,
}: {
  readonly children: ReactNode;
  readonly thread?: ScopedThreadRef | null;
}) {
  useLocalWebEditableProject();
  const { launcher, workspaceApp, signingIn, editorChatOpen } = useLauncherPresentation();
  const {
    tabs,
    active,
    sideChat,
    library,
    panel,
    modsBesideChat,
    pickerOpen,
    appPaneHidden,
    proposalMessage,
    proposalWorkspace,
    setupPage,
    sourceChat,
    opening,
  } = launcher;
  const drawer = panel === "mods";
  const appearance = useRenderedAppearance();
  const home = useLocation({ select: isLauncherIndex });
  const gt = useGT();
  const [localAppActions, setLocalAppActions] = useState<HTMLDivElement | null>(null);
  const [editions, setEditions] = useState<Record<string, number>>({});
  const [modernEdition, setModernEdition] = useState<number>();
  const codeEdition = editions["code-server"] ?? 0;
  const modern = active === "code-server" && modernEdition === codeEdition;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Read the desktop mod state when the active Code OSS tab starts or reloads.
  useEffect(() => {
    if (active !== "code-server") return;
    let live = true;
    void localWebMods("code-server").then(
      (mods) => {
        if (live)
          setModernEdition(
            mods.some((mod) => mod.id === "modern-workbench" && mod.enabled)
              ? codeEdition
              : undefined,
          );
      },
      () => {
        if (live) setModernEdition(undefined);
      },
    );
    return () => {
      live = false;
    };
  }, [active, codeEdition]);
  const [pendingSwitches, setPendingSwitches] = useState<
    Record<string, EditionSwitchPending & { readonly urlAtDecision: string }>
  >({});
  const reloadEditionNow = async (
    id: string,
    automatic?: ReadonlySet<string>,
    agent?: () => boolean,
    restore?: "blank" | "confirm",
  ): Promise<ReloadOutcome> => {
    const currentTab = liveTab(id);
    const generation = tabGeneration(id);
    const target = () => currentAppCaptureTarget("editor:" + id);
    const original = agent && target();
    const current = () =>
      liveTab(id) === currentTab &&
      tabGeneration(id) === generation &&
      (!agent || (agent() && !!original && target() === original && !hasPendingGets(id)));
    if (!currentTab || !current()) return "blocked";
    if (id === "mailcraft" && isNativeApp(currentTab.app)) {
      if (automatic || agent) return "blocked";
      window.dispatchEvent(new Event("mailcraft-open"));
      return "unverified";
    }
    const verify = () => {
      if (!agent) return "unverified";
      const edition = liveTab(id);
      // Returning to the still-mounted website does not reload its document.
      // Check that the local guest is gone and the original board is visible.
      if (
        id === "excalidraw" &&
        edition?.url === "https://excalidraw.com/" &&
        original?.getElement
      ) {
        const previous = original.getElement();
        return new Promise<ReloadOutcome>((resolve) => {
          requestAnimationFrame(() => {
            const next = target();
            const frame = next?.getElement?.()?.querySelector("iframe");
            resolve(
              agent() &&
                tabGeneration(id) === generation &&
                next !== original &&
                next?.appId === id &&
                !previous?.isConnected &&
                frame?.src === edition.url &&
                frame.getClientRects().length > 0
                ? "reopened"
                : "unverified",
            );
          });
        });
      }
      return waitForReloadPaint(id, (frame) => {
        const next = target();
        return (
          agent() &&
          tabGeneration(id) === generation &&
          !!next &&
          next !== original &&
          next.appId === id &&
          liveTab(id)?.url === edition?.url &&
          liveTab(id)?.version === edition?.version &&
          (frame ? !!next.getElement?.()?.contains(frame) : next.kind === "app-tab")
        );
      });
    };
    const confirm = async (skipSavedCheck = false) => {
      return (
        current() &&
        confirmEditorReopen(id, currentTab.app.name, current, undefined, skipSavedCheck)
      );
    };
    // Background activation may only remount the exact saved build the user
    // left open. Never close a native tab, prompt to switch origins or replace
    // an editor that became dirty while the status request was in flight.
    if ((automatic && isAppTab(id)) || id.startsWith("photo-copy-")) return "blocked";
    if (id === "photocraft") {
      const ready = () => current() && !hasPendingGets(id);
      if (restore !== "blank" && (await refreshPhotoCraft(ready))) return verify();
      if (!restore || !ready()) return "blocked";
      if (restore === "confirm" && !(await confirm(true)))
        return current() ? "declined" : "blocked";
      if (!ready()) return "blocked";
      if (currentTab.pendingMods?.size) setTabEdition(id, currentTab.url);
      setEditions((prev) => ({ ...prev, [id]: (prev[id] ?? 0) + 1 }));
      return verify();
    }
    if (
      isAppTab(id) &&
      !["worldmonitor", "plannotator"].includes(id) &&
      (id !== "drawdb" || usesLocalWeb(id))
    ) {
      if (agent && !(await confirm())) return current() ? "declined" : "blocked";
      if (!current()) return "blocked";
      let closed = false;
      try {
        const closeReply = await source({
          action: "close",
          id,
          ...(agent ? { force: true } : { reload: true }),
        });
        if (closeReply?.closed !== true) return current() ? "declined" : "blocked";
        closed = true;
        if (!current()) return "blocked";
        const reply = await source({ action: "open", id });
        if (!current()) return "blocked";
        if (agent && (reply.cancelled || reply.setupIssue === "cancelled")) return "declined";
        if (agent && (!reply.version || reply.setupIssue)) return "failed";
        if (reply.version) setTabEdition(id, "", reply.version);
      } catch {
        if (!current() || (agent && !closed)) return "failed";
        closeEditor(
          id,
          id === "opencode"
            ? gt`OpenCode stopped. Reopen it to continue.`
            : id !== "hyperframes"
              ? gt`${{ name: liveTab(id)?.app.name ?? "" }} stopped. Reopen it to continue.`
              : gt`HyperFrames stopped. Reopen it to continue editing.`,
        );
        return "failed";
      }
      setEditions((prev) => ({ ...prev, [id]: (prev[id] ?? 0) + 1 }));
      return verify();
    }
    if (!currentTab.app.web && hasSource && isSourceEditableEditor(id)) {
      let reply: Awaited<ReturnType<typeof source>>;
      try {
        reply = await source({ action: "editorStatus", id });
      } catch {
        if (!current()) return "failed";
        setPendingSwitches((prev) => ({
          ...prev,
          [id]: {
            kind: "failed",
            toLocal: !currentTab.url.includes(".artcraft.invalid"),
            host: new URL(currentTab.app.url).host,
            urlAtDecision: currentTab.url,
          },
        }));
        return "failed";
      }
      if (!current()) return "blocked";
      if (agent && (reply.cancelled || reply.setupIssue === "cancelled")) return "declined";
      if (agent && (reply.setupIssue || reply.setupError || reply.building)) return "blocked";
      const nextUrl = reply.editionUrl ?? currentTab.app.url;
      const nextVersion = reply.editionUrl
        ? (reply.activeVersion ?? reply.version ?? currentTab.version)
        : "web";
      const originKey = (raw: string) => {
        const parsed = new URL(raw);
        return `${parsed.protocol}//${parsed.host}`;
      };
      const originChanging =
        Boolean(currentTab.url) &&
        Boolean(nextUrl) &&
        originKey(currentTab.url) !== originKey(nextUrl);
      if (
        automatic &&
        (originChanging ||
          !(await editorSaved(id)) ||
          liveTab(id)?.pendingMods !== automatic ||
          hasPendingGets(id))
      )
        return "blocked";
      if (originChanging && restore !== "blank") {
        const toLocal = Boolean(reply.editionUrl);
        const host = new URL(toLocal ? currentTab.url : nextUrl).host;
        const prompt = toLocal
          ? `${gt`Switch ${{ name: currentTab.app.name }} to your local edition?`}\n${
              id === "squoosh"
                ? gt`Download any images you want to keep before leaving ${{ host }}.`
                : id === "excalidraw"
                  ? gt`Your drawing stays open on ${{ host }}. In the local edition, choose Copy website drawing to bring it into an empty board.`
                  : gt`Your website board stays on ${{ host }}. Export any unsaved work there first if you want to open it in your local edition.`
            }`
          : `${gt`Switch ${{ name: currentTab.app.name }} back to the website?`}\n${gt`Export any unsaved local work first before leaving your local edition for ${{ host }}.`}`;
        let approved = false;
        try {
          const dialog = requestConfirmDialog(prompt);
          approved = dialog ? await dialog : window.confirm(prompt);
        } catch {
          approved = false;
        }
        if (!current()) return "blocked";
        if (!approved) {
          setPendingSwitches((prev) => ({
            ...prev,
            [id]: {
              kind: "declined",
              toLocal,
              host,
              urlAtDecision: currentTab.url,
            },
          }));
          return "declined";
        }
      } else if ((agent || restore === "confirm") && !(await confirm()))
        return current() ? "declined" : "blocked";
      if (!current()) return "blocked";
      setPendingSwitches((prev) => {
        if (!(id in prev)) return prev;
        const next = { ...prev };
        delete next[id];
        return next;
      });
      setTabEdition(id, nextUrl, nextVersion);
    } else {
      if (automatic) return "blocked";
      if ((agent || restore === "confirm") && !(await confirm()))
        return current() ? "declined" : "blocked";
      if (!current()) return "blocked";
      if (currentTab.pendingMods?.size) setTabEdition(id, currentTab.url);
    }
    setEditions((prev) => ({ ...prev, [id]: (prev[id] ?? 0) + 1 }));
    return verify();
  };
  // A second reload that closes the app while the first is still starting aborts that start, and
  // the failed start would close the whole pane. Reload one at a time per app, and let a reload
  // queued behind a running one serve every later request, because it reads the latest folder.
  const reloadSlots = useRef(
    new Map<
      string,
      { running?: Promise<ReloadOutcome> | undefined; queued?: Promise<ReloadOutcome> | undefined }
    >(),
  );
  const reloadEdition = (id: string, automatic?: ReadonlySet<string>): Promise<void> =>
    trackAppRestart(id, () => queueReload(id, automatic)).then(() => undefined);
  const restoreEdition = async (id: string, blockedBeforeOpen: boolean) => {
    const opened = liveTab(id);
    const generation = tabGeneration(id);
    const outcome = await trackAppRestart(id, () =>
      queueReload(id, undefined, undefined, blockedBeforeOpen ? "blank" : "confirm"),
    );
    if (
      outcome !== "reopened" &&
      outcome !== "unverified" &&
      opened &&
      liveTab(id) === opened &&
      tabGeneration(id) === generation
    ) {
      noteModChanges([{ appId: id, id: "source-edition", update: true }]);
    }
  };
  const queueReload = (
    id: string,
    automatic?: ReadonlySet<string>,
    agent?: () => boolean,
    restore?: "blank" | "confirm",
  ): Promise<ReloadOutcome> => {
    const slot = reloadSlots.current.get(id) ?? {};
    reloadSlots.current.set(id, slot);
    if (slot.queued) return slot.queued;
    if (automatic && slot.running) return slot.running;
    const start = () => {
      const run = reloadEditionNow(id, automatic, agent, restore)
        .catch(() => "failed" as const)
        .finally(() => {
          if (slot.running === run) slot.running = undefined;
        });
      slot.running = run;
      return run;
    };
    if (!slot.running) return start();
    const queued = slot.running.then(() => {
      slot.queued = undefined;
      return start();
    });
    slot.queued = queued;
    return queued;
  };
  const tab = tabs.find((t) => t.app.id === active);
  // Keep the workspace mounted when the first editor opens or the last one closes.
  const listing = panel === "chat" && active && proposalMessage && proposalWorkspace;
  // A hidden app pane keeps its tabs mounted and gives the chat the whole window.
  // A saved app that is still starting already owns the saved split, so the chat never fills the window.
  const owner = thread && scopedThreadKey(thread);
  const building =
    !!tab?.buildDraft || (!!tab?.buildThread && (!owner || tab.buildThread === owner));
  const show =
    !signingIn &&
    ((!!tab && !appPaneHidden && !(sideChat && building) && (home || sideChat)) || !!opening);
  const editionId = tab?.app.id.startsWith("photo-copy-") ? "photocraft" : tab?.app.id;
  const browserMailbox = !!tab && browserMailTab(tab);
  const warningApp =
    show &&
    tab &&
    !opening &&
    !workspaceApp &&
    !listing &&
    !drawer &&
    !pickerOpen &&
    editionId &&
    (editionId === "t3" || isSourceEditableEditor(editionId)) &&
    (browserMailbox || editionTabs(editionId).includes(tab))
      ? editionId
      : undefined;
  const session = useSyncExternalStore(subscribeInstalls, () =>
    thread ? sessionForThread(thread)?.snapshot : undefined,
  );
  const request = session?.items.findLast((item) => !item.modId);
  const app = session && editors.find((editor) => editor.id === session.appId);
  const verified = request?.state === "installed";
  const hasLayout = useLauncherThreads((threads) => !!owner && threads.has(owner));
  const arriving = verified && !!app && !active && !hasLayout && !!library.installed[app.id];
  const [dismissed, dismiss] = useState<AbortSignal>();
  const offer =
    !home &&
    app &&
    request &&
    !workspaceApp &&
    !pickerOpen &&
    !opening &&
    !appPaneHidden &&
    (!active || active === app.id) &&
    request.signal !== dismissed &&
    (["queued", "starting", "installing", "connecting", "storage", "model"].includes(
      request.state,
    ) ||
      (arriving && isExternalNativeApp(app))) &&
    hasSource &&
    (isExternalNativeApp(app) || isSourceEditableEditor(app.id) || hasLocalWebMods(app.id))
      ? app
      : null;
  const setup = home && !show && !workspaceApp && !pickerOpen ? setupPage : undefined;
  const preparing = setup?.app ?? (show ? null : offer);
  const installing = preparing;
  const installShell = useQuietThreadShell(offer ? (thread ?? null) : null);
  const [expandedSetup, expandSetup] = useState<AbortSignal>();
  const showSetupChat =
    !!offer &&
    (request?.signal === expandedSetup ||
      request?.state === "storage" ||
      request?.state === "connecting" ||
      installShell?.hasPendingApprovals ||
      installShell?.hasPendingUserInput);
  const native =
    show && tab && isExternalNativeApp(tab.app) && !pickerOpen && !listing ? tab : null;
  const embeddedMods =
    drawer &&
    show &&
    tab &&
    !pickerOpen &&
    !listing &&
    !isLocalApp(tab.app) &&
    !isNativeApp(tab.app) &&
    (!isAppTab(tab.app.id) || isSourceEditableEditor(tab.app.id) || hasLocalWebMods(tab.app.id)) &&
    tab.app.id !== "t3"
      ? tab
      : null;
  const modsApp = installing ?? native?.app;
  const guests = tabs.filter(({ app }) => !isExternalNativeApp(app));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a background install has no tab until its conversation is visited. Respect an explicitly hidden or closed pane.
  useLayoutEffect(() => {
    if (
      home ||
      !owner ||
      owner !== threadSelection.current ||
      !app ||
      !arriving ||
      opening ||
      pickerOpen ||
      workspaceApp ||
      useLauncherThreads.getState().has(owner)
    )
      return;
    showThreadTab(owner, `editor:${app.id}`, true, app.name);
    restoreEditorTab(app.id, true);
  }, [home, owner, app, arriving, opening, pickerOpen, workspaceApp]);
  const split = opening ? opening.chat !== undefined : editorChatOpen;
  const paneId = installing?.id ?? native?.app.id ?? (show && !appPaneHidden ? active : null);
  const connecting = useSyncExternalStore(subscribeConnectAi, () => {
    const request = visibleConnectAi();
    return !!request?.pane && !request.anchor && request.appId === paneId;
  });
  const chatHidden = opening ? !opening.chat : !isChatShown({ panel, modsBesideChat });
  const router = useRouter();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Only the desktop launcher handles a paired phone's editing request.
  useLayoutEffect(() => subscribePhoneEdits(router), [router]);
  const allowControl = useStableCallback(
    (command: LauncherControl) =>
      !listing &&
      document.visibilityState === "visible" &&
      readPrimaryEnvironmentId() === command.environmentId &&
      (command.action === "workspaceNotes"
        ? !show
        : command.action === "open"
          ? home
          : show && active === command.appId),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Only the mounted launcher may receive Desktop commands.
  useLayoutEffect(
    () => subscribeLauncherControl(allowControl, activeWorkspaceNotes),
    [allowControl],
  );
  const restoreOpenTab = useStableCallback((id: string, blank: boolean) => {
    const tabs = editionTabs(id);
    if (!tabs.length) return;
    if (tabs.some((item) => item.app.id !== id)) {
      noteModChanges([{ appId: id, id: "source-edition", update: true }]);
      return;
    }
    void restoreEdition(id, blank);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Other windows can discard the same running edition.
  useEffect(() => {
    if (!hasSource) return;
    const restore = (event: Event) => restoreOpenTab((event as CustomEvent<string>).detail, true);
    const reopen = (event: Event) => restoreOpenTab((event as CustomEvent<string>).detail, false);
    const stop = subscribeTrialEnds((id) => restoreOpenTab(id, false));
    window.addEventListener("launcher-restore-blank", restore);
    window.addEventListener("launcher-trial-ended", reopen);
    window.addEventListener("launcher-edition-switched", reopen);
    return () => {
      stop();
      window.removeEventListener("launcher-restore-blank", restore);
      window.removeEventListener("launcher-trial-ended", reopen);
      window.removeEventListener("launcher-edition-switched", reopen);
    };
  }, [restoreOpenTab]);
  const reloadForAgent = useStableCallback((id: string, current: () => boolean) =>
    trackAppRestart(id, () => queueReload(id, undefined, current)),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Only the mounted launcher can reload the apps it shows.
  useEffect(() => handleAppReloads(reloadForAgent), [reloadForAgent]);
  return (
    <div
      data-launcher-surface=""
      className="relative flex size-full min-h-0 min-w-0 overflow-hidden has-[[data-code-agents]]:[&>[data-app-split-chat]]:hidden [--launcher-pane:clamp(300px,25vw,360px)]"
    >
      <ModNotifications />
      <LocalWebAskDialog />
      <LauncherChatPane
        right={modern}
        split={connecting || !!offer || (show && split)}
        hidden={!connecting && (installing ? !showSetupChat : show && chatHidden)}
      >
        {paneId ? <ConnectPane key={paneId} appId={paneId} /> : null}
        <div className={connecting ? "hidden" : "contents"}>
          {/* Direct Get stays on the Store index. A side chat there creates a
              scratch draft and navigates away while the download is starting. */}
          <LauncherSideChatContext value={!!offer || ((!!tab || !!opening) && split)}>
            <LauncherSetupContext
              value={
                home && !show
                  ? "store"
                  : show && (native || sourceChat || verified)
                    ? "customize"
                    : null
              }
            >
              <BlockedAppInPane value={warningApp}>{children}</BlockedAppInPane>
            </LauncherSetupContext>
          </LauncherSideChatContext>
        </div>
      </LauncherChatPane>

      <section
        className={cn(
          "relative flex min-h-0 min-w-0 flex-1 flex-col bg-background",
          !show && !preparing && "hidden",
        )}
        aria-label={gt`Editor`}
      >
        {(show || installing) && !workspaceApp ? (
          <LauncherTabs
            localAppActions={setLocalAppActions}
            reloadEdition={reloadEdition}
            preparing={
              installing
                ? {
                    app: installing,
                    dismiss: setup ? dismissSetupPage : () => dismiss(request?.signal),
                    reveal:
                      offer && !showSetupChat ? () => expandSetup(request?.signal) : undefined,
                  }
                : opening && "dismiss" in opening
                  ? opening
                  : undefined
            }
          />
        ) : null}
        {warningApp && tab && (
          <div data-app-warning="">
            <RevokedMods
              key={browserMailbox ? "mailcraft-browser" : tab.app.id}
              appId={warningApp}
              browserMailbox={browserMailbox}
              {...(warningApp === tab.app.id && {
                onRestored: (blank: boolean) => {
                  if (!browserMailbox) return void restoreEdition(warningApp, blank);
                  // A loaded browser mailbox can contain an unsent message.
                  if (blank && liveTab(warningApp) === tab)
                    setEditions((prev) => ({ ...prev, mailcraft: (prev.mailcraft ?? 0) + 1 }));
                },
              })}
            />
          </div>
        )}
        <div className="relative flex min-h-0 flex-1">
          {opening ? <AppLaunching id={opening.app.id} name={opening.app.name} /> : null}
          {listing && active && <ReviewMod id={active} workspace={listing} />}
          <div
            className={cn("relative min-h-0 min-w-0 flex-1 overflow-hidden", listing && "hidden")}
          >
            {modsApp ? (
              <div key={modsApp.id} data-style-tab={modsApp.id} className="absolute inset-0">
                {installing ? (
                  <EditorModStore
                    fullPane
                    preparing={installing}
                    retry={setup?.retry}
                    resume={setup?.resume}
                    failureMessage={setup?.failureMessage}
                  />
                ) : native ? (
                  <EditorModStore tab={native} />
                ) : null}
              </div>
            ) : null}
            {guests.map((guestTab) => {
              const {
                app,
                url,
                version,
                photo,
                pendingMods,
                buildDraft,
                buildThread,
                crossOriginIsolated,
                downloads,
              } = guestTab;
              const showingMods = embeddedMods?.app.id === app.id;
              // Electron draws a native app view above the DOM. Give the notice its own row
              // so the measured guest bounds start below the Reopen button.
              const inlineReopen = isAppTab(app.id) && !!pendingMods?.size && !drawer;
              return (
                <div
                  key={app.id}
                  data-style-tab={app.id}
                  style={{ colorScheme: appearance }}
                  className={cn(
                    "absolute inset-0 has-[[data-figcraft-tabs=unified]]:[--figcraft-top:0px]",
                    app.id === "code-server" && "flex [&>div.size-full]:min-w-0",
                    inlineReopen && active === app.id && "flex flex-col",
                    active !== app.id && "hidden",
                  )}
                >
                  {pendingMods?.size ? (
                    <ReviewedActivation
                      appId={app.id}
                      pending={pendingMods}
                      onReload={() => void reloadEdition(app.id, pendingMods)}
                      notice={inlineReopen ? "inline" : !drawer}
                    />
                  ) : null}
                  <div
                    inert={showingMods || undefined}
                    className={cn(
                      inlineReopen ? "relative min-h-0 flex-1" : "absolute inset-0",
                      app.id === "code-server" && "flex [&>div.size-full]:min-w-0",
                    )}
                  >
                    {isLocalApp(app) ? (
                      <LocalAppEditor
                        actionsHost={localAppActions}
                        buildDraft={buildDraft}
                        buildThread={buildThread}
                        app={app}
                        url={url}
                        crossOriginIsolated={crossOriginIsolated}
                        downloads={downloads}
                        visible={show && !listing && active === app.id}
                        chatVisible={active === app.id && isChatShown({ panel, modsBesideChat })}
                      />
                    ) : isNativeApp(app) ? (
                      app.id === "mailcraft" ? (
                        <MailCraftSurface
                          key={url + ":" + (editions.mailcraft ?? 0)}
                          browserUrl={url}
                          pending={pendingMods}
                          visible={show && !listing && active === app.id}
                        />
                      ) : app.id === "genoffice" ? (
                        <GenOfficeSurface />
                      ) : app.id === "appflowy" ? (
                        <AppFlowySurface visible={show && !listing && active === app.id} />
                      ) : app.id === "mailspring" ? (
                        <MailspringSurface visible={show && !listing && active === app.id} />
                      ) : (
                        <DBeaverSurface visible={show && !listing && active === app.id} />
                      )
                    ) : isAppTab(app.id) ? (
                      <>
                        {app.id === "code-server" ? (
                          <CodeServerActions
                            key={`code-actions-${codeEdition}`}
                            modern={modern}
                            actionsHost={localAppActions}
                            visible={
                              show && !listing && !pickerOpen && !showingMods && active === app.id
                            }
                            onReload={() => void reloadEdition(app.id)}
                          />
                        ) : null}
                        <AppTab
                          hosted={
                            app.id === "worldmonitor" || (app.id === "drawdb" && version === "web")
                          }
                          key={editions[app.id] ?? 0}
                          app={app}
                          visible={
                            show && !listing && !pickerOpen && !showingMods && active === app.id
                          }
                        />
                      </>
                    ) : app.id === "excalidraw" ? (
                      <ExcalidrawEditions
                        pending={pendingMods}
                        url={url}
                        edition={editions[app.id] ?? 0}
                        visible={
                          show && !listing && !pickerOpen && !showingMods && active === app.id
                        }
                      />
                    ) : app.id === "t3" ? (
                      <T3Editor
                        visible={show && !listing && !pickerOpen && active === app.id}
                        drawer={drawer}
                        appearance={
                          !library.installed.t3?.mods.includes("independent-theme")
                            ? appearance
                            : null
                        }
                      />
                    ) : (
                      <>
                        <EditorFrame
                          key={editions[app.id] ?? 0}
                          visible={
                            show && !listing && !pickerOpen && !showingMods && active === app.id
                          }
                          editorId={app.id}
                          pending={pendingMods}
                          photo={photo}
                          name={app.name}
                          url={url}
                          unified={
                            app.id === "figcraft" &&
                            !library.installed.figcraft?.mods.includes("original-tabs")
                          }
                          appearance={
                            canMatchTheme({ app, url, version })
                              ? editorMatchesTheme(app.id)
                                ? appearance
                                : null
                              : undefined
                          }
                        />
                      </>
                    )}
                  </div>
                  {showingMods ? (
                    <div className="absolute inset-0 z-10 bg-background">
                      <EditorModStore
                        fullPane
                        key={app.id}
                        tab={guestTab}
                        onGoToApp={toggleDrawer}
                      />
                    </div>
                  ) : null}
                  {!photo && (app.web || isSourceEditableEditor(app.id)) && hasSource ? (
                    isSourceEditableEditor(app.id) ? (
                      <EditorSourceMod
                        needsReopen={!!pendingMods?.size}
                        appId={app.id}
                        name={app.name}
                        version={version}
                        visible={show && active === app.id}
                        drawer={drawer}
                        pendingSwitch={
                          pendingSwitches[app.id]?.urlAtDecision === url
                            ? pendingSwitches[app.id]
                            : undefined
                        }
                        onEditionChange={() => void reloadEdition(app.id)}
                      />
                    ) : (
                      <EditorStyles
                        appId={app.id}
                        version={version}
                        visible={show && active === app.id && drawer}
                      />
                    )
                  ) : null}
                  {isNativeApp(app) ? <NativeSeparateWindow app={app} /> : null}
                </div>
              );
            })}
          </div>
          {show && pickerOpen ? (
            <div className="absolute inset-0 z-20 bg-background">
              <AppPanePicker
                onDismiss={() => setPickerOpen(false)}
                modsAction={
                  tab && !isNativeApp(tab.app) && canOpenTabMods(tab)
                    ? { name: tab.app.name, open: showModsDrawer }
                    : undefined
                }
              />
            </div>
          ) : null}
        </div>
      </section>
    </div>
  );
}
