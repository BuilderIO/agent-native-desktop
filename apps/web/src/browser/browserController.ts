import { hideWorkspaceApp, selectedWorkspaceAppKey } from "@agent-native/shell";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { AnyRouter } from "@tanstack/react-router";
import { msg } from "gt-react";

import { addBrowserSurface } from "~/components/preview/addBrowserSurface";
import { stackedThreadToast, toastManager } from "~/components/ui/toast";
import { m } from "~/i18n/messages";
import { showAppChat } from "../appChatStore";
import { useComposerDraftStore } from "../composerDraftStore";
import type { NewThreadHandler } from "../hooks/useHandleNewThread";
import type { createScratchProjectActions } from "../hooks/useScratchProject";
import { selectThreadRightPanelState, useRightPanelStore } from "../rightPanelStore";
import { readThreadPreviewState } from "../previewStateStore";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { readThreadShell } from "../state/entities";
import { previewEnvironment } from "../state/preview";
import { primaryServerSettingsAtom } from "../state/server";
import { resolveThreadRouteTarget } from "../threadRoutes";
import { BROWSER_ORIGIN_APP, isBrowserOrigin } from "./browserOrigin";
import type { OpenPreviewMutation } from "./openFileInPreview";
import { isPreviewAvailableFor } from "./previewRuntime";

export function readAiBrowserSettings() {
  const settings = appAtomRegistry.get(primaryServerSettingsAtom);
  return {
    enabled: settings.aiBrowserEnabled,
    agentControl: settings.aiBrowserAgentControl,
    pageContext: settings.aiBrowserPageContext,
  };
}

type ScratchActions = ReturnType<typeof createScratchProjectActions>;

export interface BrowserControllerDeps {
  readonly router: AnyRouter;
  readonly scratch: Pick<ScratchActions, "scratchEnvironmentId" | "openScratchProject">;
  readonly handleNewThread: NewThreadHandler;
}

interface ShownThread {
  readonly threadRef: ScopedThreadRef;
  readonly originApp: string | null;
}

export function createBrowserController(deps: BrowserControllerDeps) {
  const { router, scratch, handleNewThread } = deps;

  /** The thread the route shows, including a draft that has not been sent yet. */
  const readShownThread = (): ShownThread | null => {
    const target = resolveThreadRouteTarget(router.state.matches.at(-1)?.params ?? {});
    if (target === null) return null;
    if (target.kind === "server") {
      return {
        threadRef: target.threadRef,
        originApp: readThreadShell(target.threadRef)?.originApp ?? null,
      };
    }
    const draft = useComposerDraftStore.getState().getDraftSession(target.draftId);
    if (!draft) return null;
    return {
      threadRef: draft.promotedTo ?? scopeThreadRef(draft.environmentId, draft.threadId),
      originApp: draft.originApp ?? null,
    };
  };

  const isShowingBrowser = () => isBrowserOrigin(readShownThread()?.originApp);

  const reportFailure = () =>
    toastManager.add(
      stackedThreadToast({ type: "error", title: m(msg("Could not open the browser")) }),
    );

  const openPreview: OpenPreviewMutation = (value) =>
    runAtomCommand(appAtomRegistry, previewEnvironment.open, value, {
      reportFailure: false,
      reportDefect: false,
    });

  /** Shows the browser full window, with a new tab when it has none. False after reporting why not. */
  const reveal = async (threadRef: ScopedThreadRef): Promise<boolean> => {
    const panel = useRightPanelStore.getState();
    const state = selectThreadRightPanelState(panel.byThreadKey, threadRef);
    const activeTabId = readThreadPreviewState(threadRef).activeTabId;
    if (activeTabId === null) {
      // A placeholder tab is dropped again until a session backs it, so the session comes first.
      const added = await addBrowserSurface({ threadRef, openPreview });
      if (added._tag === "Failure") {
        reportFailure();
        return false;
      }
    } else if (!state.isOpen || !state.surfaces.some((surface) => surface.kind === "preview")) {
      panel.openBrowser(threadRef, activeTabId);
    }
    useRightPanelStore.getState().setMaximized(threadRef, true);
    return true;
  };

  /** Opens the browser chat, creating it on first use. Resolves to its thread, or null after reporting why. */
  const open = async (): Promise<ScopedThreadRef | null> => {
    // An app pane left open would cover the browser and push its chat into the app's compact layout.
    hideWorkspaceApp();
    const environmentId = scratch.scratchEnvironmentId(null);
    if (environmentId === null || !isPreviewAvailableFor(environmentId)) {
      reportFailure();
      return null;
    }
    const shown = readShownThread();
    if (shown !== null && isBrowserOrigin(shown.originApp)) {
      return (await reveal(shown.threadRef)) ? shown.threadRef : null;
    }
    const project = await scratch.openScratchProject(
      environmentId,
      m(msg("Could not open the browser")),
    );
    if (project === null) return null;
    await showAppChat({
      router,
      projectRef: scopeProjectRef(project.environmentId, project.id),
      handleNewThread,
      appKey: BROWSER_ORIGIN_APP,
    });
    const opened = readShownThread();
    if (opened === null || !isBrowserOrigin(opened.originApp)) {
      reportFailure();
      return null;
    }
    return (await reveal(opened.threadRef)) ? opened.threadRef : null;
  };

  /** In the browser chat the shortcut flips between the full window browser and the chat beside it. */
  const toggle = async (): Promise<void> => {
    if (!readAiBrowserSettings().enabled) return;
    const shown = readShownThread();
    if (shown === null || !isBrowserOrigin(shown.originApp) || selectedWorkspaceAppKey() !== null) {
      await open();
      return;
    }
    const panel = useRightPanelStore.getState();
    const maximized =
      selectThreadRightPanelState(panel.byThreadKey, shown.threadRef).maximized === true;
    if (maximized) panel.setMaximized(shown.threadRef, false);
    else await reveal(shown.threadRef);
  };

  return { open, toggle, isShowingBrowser };
}

export type BrowserController = ReturnType<typeof createBrowserController>;
