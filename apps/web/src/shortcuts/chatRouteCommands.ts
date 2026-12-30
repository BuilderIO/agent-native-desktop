import { readNewThreadProjectRef } from "../lib/newThreadProject";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { setEditor } from "../components/launcher/library";
import { launchTab } from "../components/launcher/appThread";
import { editableAppProject, startFreshEditableChat } from "../lib/editableAppProject";
import { newSideChatOptions } from "../newSideChatOptions";
import { threadAppKeyForRoute } from "../appChatStore";
import { IS_AGENT_NATIVE } from "../branding";
import { AuthPreviewOperateScope } from "@t3tools/contracts/auth";
import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";

import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import type { AnyRouter } from "@tanstack/react-router";
import { reloadWorkspaceApp, selectedWorkspaceAppKey } from "@agent-native/shell";
import { msg, mSource, type M } from "gt-react";

import { stackedThreadToast, toastManager } from "~/components/ui/toast";
import { isPreviewAvailableFor } from "../browser/previewRuntime";
import { isCommandPaletteOpen, openCommandPalette } from "../commandPaletteBus";
import { dispatchCommandPalette } from "../commandPaletteStore";
import { useComposerDraftStore } from "../composerDraftStore";
import { dispatchPreviewAction, type PreviewAction } from "../components/preview/previewActionBus";
import { isAppModalPage } from "../components/sidebar/mainAppLocation";
import { createBrowserController, readAiBrowserSettings } from "../browser/browserController";
import { isBrowserSurfaceFocused, isPanelFindAvailable } from "../lib/previewFocus";
import {
  createNewThreadHandler,
  readLastUsedProjectKey,
  resolveDefaultProjectRef,
} from "../hooks/useHandleNewThread";
import { createScratchProjectActions } from "../hooks/useScratchProject";
import {
  NEW_CHAT_BESIDE_APP_ACTION,
  startNewChatFromContext,
  startNewThreadFromContext,
} from "../lib/chatThreadActions";
import {
  revealChatPaneForNewThread,
  revealPlainChat,
  toggleChatBesideApp,
} from "../lib/revealChatPane";
import { isRightPanelOpen, selectActiveRightPanel, useRightPanelStore } from "../rightPanelStore";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { getClientSettings } from "../hooks/useSettings";
import { selectProjectGroupingSettings } from "@t3tools/client-runtime/state/project-grouping";
import { readProjects, readThreadShell } from "../state/entities";
import { defaultProjectFallbackReadyAtom } from "../state/projects";
import { readPagePanelRef } from "../state/pagePanel";
import { environmentPresentations } from "../state/presentation";
import { primaryEnvironmentIdAtom } from "../state/primaryEnvironment";
import { readEnvironmentScope } from "../state/session";
import { selectThreadTerminalUiState, useTerminalUiStateStore } from "../terminalUiStateStore";
import { useThreadSelectionStore } from "../threadSelectionStore";
import { resolveThreadRouteTarget } from "../threadRoutes";
import { useUiStateStore } from "../uiStateStore";
import {
  type CommandHandler,
  type CommandHandlers,
  registerCommands,
  registerMenuAction,
} from "./dispatcher";

const CHAT_ROUTE_ID = "/_chat";

/**
 * New-thread and preview commands, live while a chat route is showing and no
 * modal page (Settings, Usage) covers it. Everything is read at event time, so
 * the scope is registered once instead of re-registering on every store change.
 */
export function installChatRouteCommands(router: AnyRouter, m: M = mSource): () => void {
  const handleNewThread = createNewThreadHandler(router);
  const scratch = createScratchProjectActions({
    environments: () =>
      [...appAtomRegistry.get(environmentPresentations.presentationsAtom)].map(
        ([environmentId, presentation]) => ({ ...presentation, environmentId }),
      ),
    primaryEnvironmentId: () => appAtomRegistry.get(primaryEnvironmentIdAtom),
    registry: appAtomRegistry,
    handleNewThread,
  });

  const browser = createBrowserController({ router, scratch, handleNewThread });
  const readRouteTarget = () => resolveThreadRouteTarget(router.state.matches.at(-1)?.params ?? {});
  const readRouteThreadRef = () => {
    const target = readRouteTarget();
    return target?.kind === "server" ? target.threadRef : null;
  };
  const readRouteEnvironmentId = () => {
    const target = readRouteTarget();
    if (!target) return null;
    return target.kind === "server"
      ? target.threadRef.environmentId
      : (useComposerDraftStore.getState().getDraftSession(target.draftId)?.environmentId ?? null);
  };
  const readPreviewOpen = () => {
    const threadRef = readRouteThreadRef();
    // Store-only on purpose: the URL-aware arbitration lives in ChatView's
    // preview toggle, which the action bus reaches.
    return threadRef
      ? selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, threadRef) === "preview"
      : false;
  };
  const readThreadContext = () => {
    const lastUsedProjectKey = readLastUsedProjectKey();
    const target = readRouteTarget();
    const drafts = useComposerDraftStore.getState();
    const activeThread = target?.kind === "server" ? readThreadShell(target.threadRef) : null;
    const activeDraftThread = target
      ? target.kind === "server"
        ? drafts.getDraftThread(target.threadRef)
        : drafts.getDraftSession(target.draftId)
      : null;
    return {
      activeDraftThread,
      activeThread: activeThread ?? undefined,
      defaultProjectRef: resolveDefaultProjectRef(
        readProjects(),
        useUiStateStore.getState().projectOrder,
        lastUsedProjectKey,
        appAtomRegistry.get(defaultProjectFallbackReadyAtom(lastUsedProjectKey)),
        selectProjectGroupingSettings(getClientSettings()),
      ),
      handleNewThread: (ref: ScopedProjectRef, options?: Parameters<typeof handleNewThread>[1]) =>
        handleNewThread(readNewThreadProjectRef(ref), options),
    };
  };
  const canOperatePreview = (environmentId: EnvironmentId) =>
    readEnvironmentScope(environmentId, AuthPreviewOperateScope);

  const claim = (event: KeyboardEvent) => {
    event.preventDefault();
    event.stopPropagation();
  };

  const startNewLocal: CommandHandler = (event) => {
    claim(event);
    if (IS_AGENT_NATIVE) {
      if (!event.repeat) startNewChat(false);
      return;
    }
    // With no current or open project, such as when every project is archived, pick one.
    void startNewThreadFromContext(readThreadContext()).then((started) => {
      if (!started) openCommandPalette({ open: "new-thread-in" });
    });
  };

  // Cmd+N and the sidebar's New thread open the full-page new chat even with an app open; the chat
  // header's New chat keeps the app and starts its next chat beside it.
  const startNewChat = (besideApp: boolean) => {
    dispatchCommandPalette({ _tag: "SetOpen", open: false });
    const originApp = besideApp && !IS_AGENT_NATIVE ? selectedWorkspaceAppKey() : null;
    const startScratch = async () => {
      // Beside an app, the right pane keeps its tabs and the open app; only the chat is revealed.
      if (besideApp) revealChatPaneForNewThread();
      else if (!originApp) revealPlainChat();
      const environmentId = scratch.scratchEnvironmentId(null);
      if (environmentId !== null) {
        const target = besideApp ? readRouteTarget() : null;
        const fromKey = target ? threadAppKeyForRoute(target) : null;
        const sideChat = target ? newSideChatOptions(fromKey, environmentId) : {};
        const tab = fromKey ? launchTab(fromKey) : undefined;
        if (tab) {
          // An editable local app keeps its next chat in the app's own project, resolved once.
          const started = await startFreshEditableChat(environmentId, tab, async () => {
            const bound = await editableAppProject(environmentId, tab);
            if (!bound) return false;
            const { project, workspace } = bound;
            await handleNewThread(scopeProjectRef(project.environmentId, project.id), {
              fresh: true,
              originApp,
              ...sideChat,
            });
            if (workspace && tab.startsWith("editor:"))
              setEditor(tab.slice("editor:".length), true, { source: workspace });
            return true;
          });
          if (started !== false) return;
        }
        await scratch.startScratchThread(environmentId, { fresh: true, originApp, ...sideChat });
      } else if (IS_AGENT_NATIVE) {
        await router.navigate({ to: "/", search: { newThread: true } });
      }
    };
    if (IS_AGENT_NATIVE) void startScratch();
    else void startNewChatFromContext({ ...readThreadContext(), originApp }, startScratch);
  };

  const previewCommand =
    (action: PreviewAction): CommandHandler =>
    (event) => {
      claim(event);
      const environmentId = readRouteEnvironmentId();
      if (environmentId && canOperatePreview(environmentId)) dispatchPreviewAction(action);
    };

  const chatRouteShowing = () =>
    router.state.matches.some((match) => match.routeId === CHAT_ROUTE_ID) &&
    !router.state.matches.some((match) => isAppModalPage(match.pathname)) &&
    !isCommandPaletteOpen();
  // A key pressed inside an app page never reaches this window; desktop forwards it as a menu action.
  const unregisterAppChatMenuAction = registerMenuAction("workspaceApp.toggleChat", () => {
    if (chatRouteShowing()) toggleChatBesideApp();
  });

  // Launcher editor iframes live outside the chat route, so a visible one also counts as an app pane.
  const launcherFrameShowing = () =>
    Array.from(
      document.querySelectorAll<HTMLElement>("iframe[data-launcher-app-frame]:not([inert])"),
    ).some((frame) => frame.checkVisibility());
  const reloadAppPane = () =>
    (chatRouteShowing() || launcherFrameShowing()) && reloadWorkspaceApp();
  const unregisterAppReloadMenuAction = registerMenuAction("workspaceApp.reload", reloadAppPane);

  // The browser guest forwards its chord as a menu action, since keys in a page never reach this window.
  const browserAvailable = () => chatRouteShowing() && readAiBrowserSettings().enabled;
  const unregisterBrowserMenuAction = registerMenuAction("browser.open", () => {
    if (browserAvailable()) void browser.toggle();
  });

  const unregisterNewChatMenuAction = registerMenuAction("chat.new", () => startNewChat(false));
  const unregisterNewAppChatMenuAction = registerMenuAction(NEW_CHAT_BESIDE_APP_ACTION, () =>
    startNewChat(true),
  );
  const unregisterNewChat = registerCommands(
    {
      "chat.new": (event) => {
        claim(event);
        if (!event.repeat) startNewChat(false);
      },
    },
    {
      capture: true,
      when: () => router.state.matches.some((match) => match.routeId === CHAT_ROUTE_ID),
    },
  );

  const browserCommands: CommandHandlers = {
    "preview.refresh": previewCommand("refresh"),
    "preview.focusUrl": previewCommand("focus-url"),
    "preview.zoomIn": previewCommand("zoom-in"),
    "preview.zoomOut": previewCommand("zoom-out"),
    "preview.resetZoom": previewCommand("reset-zoom"),
  };

  const unregisterCommands = registerCommands(
    {
      ...browserCommands,
      "workspaceApp.toggleChat": (event) => {
        if (!toggleChatBesideApp()) return false;
        claim(event);
      },
      "workspaceApp.reload": (event) => {
        if (!reloadAppPane()) return false;
        claim(event);
      },
      "browser.open": (event) => {
        if (!browserAvailable()) return false;
        claim(event);
        if (!event.repeat) void browser.toggle();
      },
      "chat.newLocal": startNewLocal,
      "chat.newWithoutProject": (event) => {
        if (IS_AGENT_NATIVE) {
          claim(event);
          if (!event.repeat) startNewChat(false);
          return;
        }
        const { activeThread, activeDraftThread } = readThreadContext();
        const environmentId = scratch.scratchEnvironmentId(
          activeThread?.environmentId ?? activeDraftThread?.environmentId ?? null,
        );
        if (environmentId === null) return;
        claim(event);
        void scratch.startScratchThread(environmentId);
      },
      "preview.toggle": (event) => {
        claim(event);
        const threadRef = readRouteThreadRef();
        if (!threadRef || (!canOperatePreview(threadRef.environmentId) && !readPreviewOpen())) {
          return;
        }
        if (!isPreviewAvailableFor(threadRef.environmentId)) {
          toastManager.add(
            stackedThreadToast({
              type: "info",
              title: m(msg("Preview is desktop-only")),
              description: m(
                msg("Open Agent-Native in the desktop app to use the in-app preview."),
              ),
            }),
          );
          return;
        }
        dispatchPreviewAction("toggle-panel");
      },
      "preview.find": (event) => {
        claim(event);
        dispatchPreviewAction("find");
      },
    },
    {
      when: chatRouteShowing,
      available: (command) => {
        if (command in browserCommands) return isBrowserSurfaceFocused();
        if (command !== "preview.find") return true;
        if (!isPanelFindAvailable()) return false;
        const environmentId = readRouteEnvironmentId();
        return environmentId !== null && canOperatePreview(environmentId);
      },
      context: () => {
        const threadRef = readRouteThreadRef();
        return {
          terminalOpen: threadRef
            ? selectThreadTerminalUiState(
                useTerminalUiStateStore.getState().terminalUiStateByThreadKey,
                threadRef,
              ).terminalOpen
            : false,
          rightPanelOpen: isRightPanelOpen(
            threadRef ?? readPagePanelRef(router.state.location.pathname),
          ),
          previewOpen: readPreviewOpen(),
          draftThreadRoute: readRouteTarget()?.kind === "draft",
        };
      },
      onKeyDown: (event) => {
        if (event.key !== "Escape") return false;
        const selection = useThreadSelectionStore.getState();
        if (selection.selectedThreadKeys.size === 0) return false;
        event.preventDefault();
        selection.clearSelection();
      },
    },
  );
  return () => {
    unregisterCommands();
    unregisterNewChat();
    unregisterNewChatMenuAction();
    unregisterNewAppChatMenuAction();
    unregisterAppChatMenuAction();
    unregisterAppReloadMenuAction();
    unregisterBrowserMenuAction();
  };
}
