import type { AssistantCitationSourceAnchor } from "~/lib/assistantTextSelection";
import { AuthProvidersManageScope } from "@t3tools/contracts/auth";
import { type OrchestrationMessageContext } from "@t3tools/contracts/composerContext";
import { CircleStopIcon } from "lucide-react";
import { Button } from "./ui/button";
import { newSideChatOptions } from "../newSideChatOptions";
import { isInstallThread } from "./launcher/installSession";
import { PendingInstalls, isStoreTurn, useHasPendingInstalls } from "./launcher/InstallStatus";
import { ModChatStatus } from "./launcher/ModActivity";
import { IS_AGENT_NATIVE } from "../branding";
import { reportFirstPrompt } from "~/onboarding/firstPrompt";
import { trackDesktopEvent } from "../lib/analytics";
import { registerWorkspaceAppChatTarget, type WorkspaceAppChatRequest } from "@agent-native/shell";
import {
  shellAppKey,
  ChatAppReopenButton,
  useWorkspaceApp,
  useWorkspaceAppMode,
  workspaceAppHoldsKeyboard,
} from "@agent-native/shell";
import { markChatTabClosed, useAppLaunch, useThreadReopenApp } from "../appChatStore";
import { resolveOriginAppLabel } from "../lib/originAppLabel";
import { ModIdeaPilot } from "./chat/ModIdeaPilot";
import { PendingAppApprovals } from "./chat/PendingAppApprovals";
import { APP_BASE_NAME } from "~/branding";
import {
  composerRequiresModifier,
  composerShortcutEmpty,
} from "@t3tools/client-runtime/composer-shortcut-context";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { msg, useGT, useMessages, plural, part as gtPart } from "gt-react";
import { resolveThreadOrigin } from "@t3tools/client-runtime/thread-origin";
import { useThreadTitle } from "../state/threadTitles";
import { ChildThreadApprovals } from "./chat/ChildThreadApprovals";
import {
  draftRuntimeModeLimitsInstance,
  draftSupportedRuntimeModes,
} from "./chat/runtimeModeConfig";
import { workspaceAreaProps } from "../lib/workspaceFocus";
import { assistantTextLength, markTurnAssistantText } from "../lib/appRouteTrace";
import { sourceControlClients } from "@t3tools/client-runtime/source-control-clients";
import {
  ALWAYS_ON_DEFAULT_THREAD_ID,
  isAlwaysOnThreadId,
  alwaysOnBotDisplayName,
} from "@t3tools/shared/alwaysOnPolicy";
import { AssistantSuggestionChips } from "./alwaysOn/AssistantSuggestionChips";
import { resolveNewThreadModelSelection } from "@t3tools/shared/usageLimits";
import { queuedRunEditBlockedReason } from "@t3tools/client-runtime/queued-run-edit";
import { ScrollToEndButton, WorkspaceFileDropOverlay } from "./chat/TimelineOverlays";
import { usePasteToFocusComposer } from "./chat/usePasteToFocusComposer";
import { useFocusComposerOnThreadOpen } from "./chat/useFocusComposerOnThreadOpen";
import {
  announcedRun,
  isDetailBehindShell,
} from "@t3tools/client-runtime/state/thread-activity-announcement";
import {
  deriveAvailableRevertTurnCounts,
  presentThreadShellFromProjection,
} from "./ChatView.logic";
import { usePullRequestDraftThread } from "./chat/usePullRequestDraftThread";
import { usePullRequestLinking } from "../hooks/usePullRequestLinking";
import { environmentFileUploadLimit } from "./chat/composerAttachmentFiles";
import { useComposerSelection } from "./chat/useComposerSelection";
import { useComposerFocus } from "./chat/useComposerFocus";
import { useProjectCloneBanner } from "./chat/useProjectCloneBanner";
import { useAttachmentPreviewHandoff } from "./chat/useAttachmentPreviewHandoff";
import {
  applyOptimisticUserMessagesAction,
  createOptimisticBlobPreviews,
  emptyOptimisticUserMessages,
  reconcileOptimisticUserMessages,
} from "./chat/optimisticUserMessages";
import { useTimelineRewind } from "./chat/useTimelineRewind";
import { useThreadLifecycle } from "./chat/useThreadLifecycle";
import { useRightPanelActions } from "./chat/useRightPanelActions";
import { type TerminalLaunchContext, useChatTerminalActions } from "./chat/useChatTerminalActions";
import { useComposerSend } from "./chat/useComposerSend";
import { useComposerResume } from "./chat/useComposerResume";
import { ThreadFind, ThreadFindCanvas } from "./chat/ThreadFindProvider";
import { closeThreadFindIn, openThreadFind, useThreadFindOpen } from "./chat/threadFindStore";
import { THREAD_FIND_BAR_RESERVED_HEIGHT } from "./chat/ThreadFindBar";
import { useUsageLimitRecoveryBannerItem } from "./chat/UsageLimitRecoveryBanner";
import {
  isThreadEnvironmentLocked,
  resolveDraftHeroState,
  resolveRightPanelOpen,
  resolveThreadErrorBanner,
} from "./ChatView.logic";
import { useQueuedRunEdit } from "./chat/useQueuedRunEdit";
import { recallCheckoutIsRepo, rememberCheckoutIsRepo } from "./ChatView.logic";
import { useLogicalProjectEnvironments } from "../hooks/useLogicalProjectEnvironments";
import { useStableCallback } from "../hooks/useStableCallback";
import { useProjectScriptEditing } from "./chat/useProjectScriptEditing";
import {
  ThreadDetailsPanelHost,
  ThreadFilePreviewDialogHost,
  ThreadRightPanelSurfaceContent,
  ThreadWorkspaceMutationIdProvider,
} from "./chat/ThreadWorkspaceReaders";
import {
  filterNonRolledBackSubagentShells,
  hasAnyThreadSubagents,
  partitionProjectionSubagents,
} from "@t3tools/client-runtime/state/thread-subagents";
import {
  deriveProactiveSubagentsKey,
  hasActiveFamilySubagents,
} from "./chat/threadSubagentsPanel.logic";
import { subagentRequest } from "@t3tools/client-runtime/state/threads";
import { usePendingThreadRequests } from "./chat/usePendingThreadRequests";
import { createWorktreeWhileTyping } from "@t3tools/client-runtime/state/vcs";
import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import { resolveWorktreeRepositorySelection } from "@t3tools/client-runtime/state/thread-repositories";
import { visibleThreadPullRequests } from "@t3tools/shared/threadPullRequests";
import type { AssistantCitation } from "@t3tools/contracts/assistantCitations";
import {
  AuthOrchestrationOperateScope,
  AuthSourceControlWriteScope,
  AuthPreviewOperateScope,
  AuthTerminalOperateScope,
} from "@t3tools/contracts/auth";
import type { EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ChatFileAttachment } from "@t3tools/contracts/chatAttachment";
import type {
  ResponseContextRecord,
  ThreadContextRecord,
} from "@t3tools/contracts/composerContext";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { PreviewAnnotationPayload } from "@t3tools/contracts/ipc";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import {
  ORCHESTRATION_V2_SIGN_IN_REFUSED_FAILURE_CODE,
  missingWorkspacePath,
  WORKSPACE_MISSING_ERROR_CODE,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { ProviderInteractionMode, RuntimeMode } from "@t3tools/contracts/providerPolicy";
import type { UsageLimitSourceSnapshots } from "@t3tools/contracts/providerUsageLimits";
import type { ServerProvider } from "@t3tools/contracts/server";
import { resolveIdleCompaction } from "@t3tools/contracts/settings";
import { feedbackBannerItem } from "./chat/ComposerFeedback";
import { freshSessionBannerItem } from "./chat/ComposerFreshSession";
import { heldComposerSendBannerItem } from "./chat/ComposerHeldSendBanner";
import { armFreshSession, disarmFreshSession, useFreshSessionArmed } from "./chat/freshSessionArms";
import {
  cancelHeldComposerSend,
  countPreparingComposerImages,
  invalidatePendingSubmit,
  useComposerSendHeld,
} from "./chat/preparingComposerImages";
import { useUsageLimitsPanel } from "./chat/useUsageLimitsPanel";
import { useWorktreeSetup } from "./chat/useWorktreeSetup";
import {
  runStateSelector,
  selectCompactionRows,
  selectConversationRows,
  selectHasDeferredTurnWork,
  selectPendingBackgroundTasks,
  selectPendingHandoffSource,
  selectPendingRequests,
  selectRowCounts,
  selectStopRequestedRunIds,
  selectThreadStartCheckpointInFullHistory,
  selectThreadStartCheckpointInPagedHistory,
} from "./chat/threadSelections";
import { useChatShortcuts } from "./chat/useChatShortcuts";
import { threadCanStartHandoff } from "@t3tools/client-runtime/state/peerLinks";
import { canMoveThreadWorkspaceAtom } from "../state/threadWorkspace";
import { MissingWorkspaceWarning } from "./chat/ThreadWorkspaceDialog";
import { ChatBannerLane } from "./chat/ChatBannerLane";
import { useComputerUseBanners } from "./chat/useComputerUseBanners";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import {
  canResumeThread,
  deriveProviderExtensionStatuses,
  deriveReportedModelSelection,
  formatModelSelectionEffort,
  makeBackgroundWorkTurnItemsSelector,
  presentProviderStarting,
  pendingProviderStartup,
  shellPendingBackgroundTasks,
  limitRecoveryOwnsSnooze,
  threadLimitNoticeResetAt,
} from "@t3tools/client-runtime/state/thread-execution";
import {
  resolveWorkflowOpening,
  workflowOpeningParentThreadId,
} from "@t3tools/client-runtime/state/subagentRuntime";
import {
  getUserQueuedThreadRuns,
  hasPendingMergeBack,
  heldBuildRunId,
  threadCanSteer,
  threadSupportsProviderHandoff,
} from "@t3tools/client-runtime/state/thread-workflows";
import { canContinueConversation, resolvePendingHandoff } from "@t3tools/client-runtime/handoff";
import { HandoffRow, PendingMergeBackRow } from "./chat/V2LifecycleRow";
import {
  codexFeedbackMessage,
  isCompleteTurnItemRow,
  resolveThreadSyncPhase,
  shouldShowLoadEarlierControl,
  type CodexFeedbackSubmission,
  resolveLatestForkTarget,
} from "@t3tools/client-runtime/state/threads";
import {
  parseScopedThreadKey,
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import { formatModelSlugName, resolveSelectableModel } from "@t3tools/shared/model";
import { projectScriptCwd, resolveProjectScripts } from "@t3tools/shared/projectScripts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { backgroundWorkHoldsCompletion } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import {
  latestBuildRun,
  orchestrationV2WorktreePending,
} from "@t3tools/shared/orchestrationV2ThreadError";
import { resolveTerminalSessionLabel } from "@t3tools/shared/terminalLabelsCopy";
import { useAtomValue } from "@effect/atom-react";
import {
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type SetStateAction,
  use,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { lazy, Suspense } from "react";
import { useSideToolBridge } from "./launcher/sideTools";
import { resolveSourceTurnMessageId } from "./launcher/sourceTurn";
import { restoreThreadTab } from "./launcher/ThreadTabs";
import {
  editors,
  setAppPaneHidden,
  setPickerOpen,
  toggleEditorChat,
  takeSetupSend,
  useLibrary,
} from "./launcher/library";
import { ChatSidebarTabs } from "./launcher/ChatSidebarTabs";
import { SidebarBrand } from "./launcher/SidebarBrand";
import { appChatHeading, sidebarAppearance } from "./launcher/sidebarAppearance";
import {
  exploringWithoutAI,
  LauncherSideChatContext,
  setExploringWithoutAI,
  useLauncherChatStyle,
} from "../lib/appLauncher";
import { requestConnectAi } from "../lib/connectAi";
import { BackgroundThreadContext } from "./chat/backgroundThread";
import { useLocation, useNavigate } from "@tanstack/react-router";
import {
  assistantCitationFromLocation,
  selectAssistantCitationHref,
  selectAssistantCitationKey,
  useSideChatCitationReveal,
} from "../lib/assistantCitationNavigation";
import { useStore } from "zustand";
import { shallow } from "zustand/vanilla/shallow";
import { useShallow } from "zustand/react/shallow";
import {
  isAtomCommandInterrupted,
  mapAtomCommandResult,
  runAtomCommand,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { isElectron } from "../env";
import {
  adjacentChatTab,
  chatTabRoute,
  chatTabsFor,
  closeChatSidebarTab,
  useChatSidebarTabs,
} from "~/chatSidebarTabs";
import { showThreadTab, useLauncherThreads } from "~/launcherThreadTabs";
import { useActiveThreadRef } from "../hooks/useActiveThreadRef";
import { formatAssistantCitationForComposer } from "../composer-logic";
import {
  deriveTimelineEntriesFromVisibleTurnItems,
  derivePhase,
  deriveActiveWorkStartedAt,
  deriveCanInterruptRunningThread,
  findLatestTaskList,
  isLatestRunSettled,
  type TimelineEntry,
} from "../session-logic";
import { type LegendListRef } from "@legendapp/list/react";
import { useThreadChatGitStatus, useWorkspaceVisit } from "../hooks/useWorkspaceRevision";
import { DEFAULT_INTERACTION_MODE, type ChatMessage } from "../types";
import { isCommandPaletteOpen } from "../commandPaletteBus";
import { useTheme } from "../hooks/useTheme";
import { copyActiveReference } from "../lib/copyThreadReference";
import { subscribeSnapShotComposerFocus } from "../lib/desktopSnapShot";
import { useMediaQuery } from "../hooks/useMediaQuery";
import { SpeechCleanupContext } from "../speech/cleanupScope";
import { FileMetadataThreadProvider } from "../hooks/FileMetadataThreadProvider";
import { BROWSER_APP_SPLIT_MIN_WIDTH_MEDIA_QUERY } from "../rightPanelLayout";
import { useRightPanelSheetLayout } from "../hooks/useRightPanelSheetLayout";
import { PopoverCreateHandle } from "./ui/popover";
import {
  selectThreadPanelOpen,
  selectThreadRightPanelState,
  withoutConversationSurfaces,
  useRightPanelStore,
} from "../rightPanelStore";
import { isPreviewSupportedInRuntime } from "../previewStateStore";
import { isBrowserOrigin } from "../browser/browserOrigin";
import { ThreadPreviewMiniPlayerHost } from "./preview/ThreadPreviewMiniPlayerHost";
import { useThreadPreviewCanvasSource } from "./preview/threadPreviewMiniPlayerState";
import {
  createChatCanvasStore,
  resolveChatCanvasModel,
  selectCanvasMeasurements,
} from "./chat/canvasStore";
import { usePreviewSession } from "./preview/usePreviewSession";

import {
  previewMiniPlayerSourceKey,
  selectThreadPreviewMiniPlayer,
  usePreviewMiniPlayerStore,
} from "../previewMiniPlayerStore";
import { threadPullRequestPanelTarget } from "./pullRequest/pullRequestDetail.logic";
import { LinkPullRequestDialogHost } from "./pullRequest/LinkPullRequestDialog";
import { GuestPendingMessages } from "./chat/GuestShareControls";
import {
  ThreadHandoffFollower,
  threadHandoffSendBlockReason,
  useThreadHandoffBannerItem,
} from "./chat/ThreadHandoffBanner";
import { BranchToolbar, type BranchToolbarHandle } from "./BranchToolbar";
import { ComposerContextPermissions } from "./ComposerContextPermissions";
import { makeWorkspaceFileDropHandlers } from "./chat/workspaceFileDrop";
import { appViewContextFromDrop } from "../lib/appViewContext";
import { isEditableFocused } from "../lib/editableFocus";
import { backgroundVoiceInput, hasPresentedActiveVoiceInput } from "../speech/voiceInputSession";
import { DEFAULT_RESOLVED_KEYBINDINGS, isMacPlatform } from "@t3tools/shared/keybindings";
import { effectiveShortcutsForCommand, shortcutLabelForCommand } from "../keybindings";
import { cn } from "~/lib/utils";
import { COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS } from "~/workspaceTitlebar";
import { toastManager } from "./ui/toast";
import { projectScriptIdFromCommand } from "~/projectScripts";
import { newMessageId } from "~/lib/utils";
import { isInSideChatPane, type SideChatParentPanel } from "~/lib/sideChatPane";
import { useOwnerWindow } from "~/lib/ownerWindow";
import {
  lockSelectionDuringTimelineDrag,
  TIMELINE_SELECTION_DRAG_LOCK_CLASS,
} from "~/lib/timelineSelectionDragLock";
import { useThreadPopoutStore } from "~/threadPopoutStore";
import {
  isProviderInstancePickerReady,
  NO_PROVIDER_MODEL_SELECTION,
  providerInstanceEntriesFor,
  resolveProjectDefaultProviderModelSelection,
  shouldShowInstanceBadge,
} from "../providerInstances";
import {
  useClientSettings,
  useClientSettingsHydrated,
  useEnvironmentSettings,
} from "../hooks/useSettings";
import { useDeadlinePassed, useNowAfter, useNowAfterDeadlines } from "../hooks/useDeadline";
import { usePanelAnimationSettings, usePanelPresence } from "../panelAnimations";
import { useNewThreadHandler } from "../hooks/useHandleNewThread";
import { useWorktreeRepositoryChoices } from "../hooks/useWorktreeRepositoryChoices";
import { useRememberedWorktreeRepositories } from "../worktreeRepositoryChoiceStore";
import { useActiveCopyReferenceReader } from "../hooks/useActiveCopyReferenceTarget";
import { isPreviewFocused } from "../lib/previewFocus";
import { getTerminalFocusOwner } from "../lib/terminalFocus";
import {
  draftModelSelectionApplies,
  NEW_CHAT_BESIDE_APP_ACTION,
  threadHasStarted,
} from "../lib/chatThreadActions";
import { dispatchMenuAction } from "../shortcuts/dispatcher";
import { readNewThreadProjectRef } from "../lib/newThreadProject";
import {
  deriveLogicalProjectKeyFromSettings,
  selectProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";
import {
  isSameFileDropTarget,
  useSidebarPendingFileDropStore,
} from "../sidebarPendingFileDropStore";
import {
  composerDraftHasNonPromptContent,
  type ComposerFileAttachment,
  type ComposerImageAttachment,
  type DraftThreadEnvMode,
  composerDraftHasUserContent,
  composerTargetKey,
  useComposerDraftStore,
  DraftId,
} from "../composerDraftStore";
import { type TerminalContextDraft } from "../lib/terminalContext";
import { collectInlineContextIds } from "@t3tools/client-runtime/composer-editor/inline-context-references";
import { toggleWorkspaceAppChat, useWorkspaceAppEntries } from "@agent-native/shell";
import { AppPanePicker } from "./launcher/AppPanePicker";
import { useStorePreview } from "./launcher/useStorePreview";

import { selectThreadTerminalUiState, useTerminalUiStateStore } from "../terminalUiStateStore";
import { useKnownTerminalSessions, useThreadRunningTerminalIds } from "../state/terminalSessions";
import { useEnvironmentQuery, useEnvironmentQueryRefresh } from "../state/query";
import { filesystemEnvironment } from "../state/filesystem";
import { useEnvironmentScope } from "~/state/session";
import {
  primaryServerKeybindingsAtom,
  providersIgnoringCheckedAtAtom,
  serverEnvironment,
} from "../state/server";
import { holdBrowserTraceUploads } from "../state/browserTraceUpload";
import { hostEnvironmentIdAtom } from "../state/primaryEnvironment";
import { FORK_UNAVAILABLE } from "@t3tools/client-runtime/state/composer-dispatch";
import { environmentThreadDetails, threadEnvironment } from "../state/threads";
import {
  resolveProviderMentionSkillsForCwd,
  resolveProvidersForCwd,
} from "@t3tools/client-runtime/providerSkills";
import { vcsEnvironment } from "../state/vcs";
import {
  type EnvironmentPresentation,
  useEnvironmentLabel,
  useEnvironmentProvidersIgnoringCheckedAt,
  useEnvironments,
  usePrimaryEnvironment,
} from "../state/environments";
import {
  resolveThreadDetailRef,
  useEnvironmentSupportsServerBrowser,
  useProject,
  useThreadOutline,
  useThreadNodes,
  useThreadStructureValue,
  useQuietThreadProjection,
  useQuietThreadVisibleTurnItemsValue,
  useThreadUpdatedAt,
  useThreadLastVisitedAt,
  useQuietThreadVisibleTurnItems,
  useThreadError,
  useThreadStatus,
  useThreadHistory,
  useDescendantSubagentShells,
  useSubagentChildShellsComplete,
  useQuietThreadShell,
  useQuietThreadShellSelector,
  useReopenedRemoteTasks,
  useThreadCheckpointSummaries,
} from "../state/entities";
import { useEnvironmentShellHasSnapshot } from "../state/shell";
import { ChatComposer, type ChatComposerHandle } from "./chat/ChatComposer";
import { readPickedChatModel, registerChatPicker } from "./chat/pickedChatModel";
import {
  buildComposerPromptHistoryEntries,
  type ComposerPromptHistory,
} from "./chat/composerPromptHistory";
import { DraftHeroHeadline } from "./chat/DraftHeroHeadline";
import { ExpandedImageDialogHost, openExpandedImagePreview } from "./chat/ExpandedImageDialog";
import { pendingDraftWork } from "./chat/pendingDraftWork";
import {
  BranchRestoreConfirmHost,
  DeviceSetupDialogHost,
  openBranchRestoreConfirm,
  PullRequestThreadDialogHost,
  RevertConfirmHost,
} from "./chat/ChatOverlayHosts";
import type { AssistantCitationRequest } from "./chat/AssistantCitationSource";
import { useCitedHistory } from "./chat/citationProcedure";
import type {
  MessagesTimelineHistoryControls,
  TimelineTurnNavigation,
} from "./chat/MessagesTimeline";
import { ThreadTimeline } from "./chat/ThreadTimeline";
import { NativeChildWorkDialog } from "./chat/NativeChildWorkDialog";
import { ProviderSubagentBar } from "./chat/ProviderSubagentBar";
import { getTriggerDisplayModelName } from "./chat/providerIconUtils";
import { resolveScrollToEndClearance } from "./composerFooterLayout";
import { ChatHeader } from "./chat/ChatHeader";
import { useSideChat } from "./chat/useSideChat";
import { sideThreadComposer, sideThreadKindOf } from "@t3tools/client-runtime/side-thread";
import { useOpenSurfaceInMainView } from "../hooks/useOpenSurfaceInMainView";
import { useRemoteOpenState } from "~/remoteOpen";
import { shouldShowOpenInPicker } from "./chat/OpenInPicker.logic";
import { useOpenFavoriteEditorShortcut } from "./chat/OpenInPickerShortcut";
import {
  PanelLayoutControls,
  type PanelLayoutControlsProps,
  RightPanelMaximizeControl,
  ThreadPanelHeaderControl,
  WorkspaceTitlebarControls,
} from "./chat/PanelLayoutControls";
import type { ExpandedImagePreview } from "./chat/ExpandedImagePreview";
import { NoActiveThreadState } from "./NoActiveThreadState";
import {
  offersWorkspaceModes,
  resolveEffectiveEnvMode,
  resolveLocalCheckoutBranchMismatch,
  shouldShowComposerContextStrip,
  shouldShowEnvironmentIndicator,
} from "./BranchToolbar.logic";
import {
  getProviderStatusDismissalKey,
  shouldShowProviderStatusBanner,
  useProviderStatusBannerDismissed,
  welcomeSetupFor,
} from "./chat/ProviderStatusBanner";
import { useConnectAiBeforeSend } from "./chat/useConnectAiBeforeSend";
import {
  getThreadErrorBannerKey,
  isThreadErrorBannerDismissedForSession,
  shouldShowThreadErrorBanner,
} from "./chat/ThreadErrorBanner";
import { QueuedRunsControl, type QueuedRunsControlHandle } from "./chat/QueuedRunsControl";
import { useThreadLinkedPullRequest } from "./pullRequest/useThreadLinkedPullRequest";
import { useProactivePanels } from "../hooks/useProactivePanels";
import { useIncrementalTimelineEntries } from "../hooks/useIncrementalTimelineEntries";
import { useRightPanelSurfaceClose } from "../hooks/useRightPanelSurfaceClose";
import { registerChatTabController } from "./chat/chatTabControl";
import { ComposerBannerStack, type ComposerBannerStackItem } from "./chat/ComposerBannerStack";
import { modelFallbackBannerItem } from "./chat/ComposerUsageLimits";
import { ComposerSurface } from "./chat/ComposerSurface";
import { hasAvailableCompactionProvider } from "./chat/compaction.logic";
import {
  deriveLatestContextWindowSnapshot,
  hasDismissedResumeCompaction,
  keptProviderTurns,
  latestProviderTurnTokenUsage,
  resumeCompactionAvailableAtMs,
} from "@t3tools/client-runtime/state/context-window";
import { MOBILE_DRAFT_HEADLINE_VIEW_TRANSITION_NAME } from "./chat/draftHeroTransition";
import {
  buildLocalDraftThread,
  deriveCommittedServerUserMessageIds,
  deriveTimelineWorking,
  dismissBranchMismatchForSession,
  shouldRenderPreviewMiniPlayer,
  deriveLockedProvider,
  resolveFileAttachmentUrl,
  resolveComposerProviderSelection,
  resolveThreadMetadataUpdateForNextTurn,
  resolveSendEnvMode,
  startNewThreadForProject,
  shouldRefocusComposerOnWindowFocus,
  hasCompactableConversation,
} from "./ChatView.logic";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { useComposerHandleContext } from "../composerHandleContext";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { assetEnvironment } from "../state/assets";
import {
  readEnvironmentScope,
  readPreparedConnection,
  usePreparedConnection,
} from "../state/session";
import { useAtomCommand } from "../state/use-atom-command";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { useAtomQueryRunner } from "../state/use-atom-query-runner";
import { observeResize } from "~/lib/observeResize";
import { ThreadVisitWatermark } from "./chat/ThreadVisitWatermark";
import { ChatTerminalDrawers } from "./chat/ChatTerminalDrawers";
import { RightPanelTerminalReconciler } from "./PersistentThreadTerminals";
import { ChatRightPanel } from "./chat/ChatRightPanel";
import type { RightPanelTabsHandle } from "./RightPanelTabs";
import { pastedSecretReferenceFiles } from "@t3tools/client-runtime/secret-request";
import { useDraftEnvironmentRouting } from "./chat/useDraftEnvironmentRouting";
import { branchMismatchBannerItem, extensionStatusBannerItem } from "./chat/ThreadActivityBanners";
import { ThreadNow, ThreadSyncStatus } from "./chat/ThreadNow";
import { threadRuntimeIsActive, type ThreadStructure } from "@t3tools/client-runtime/state/shell";
import { resolveUnstartedThreadModelSelection } from "@t3tools/client-runtime/state/unstarted-thread-model";
import { useDelayedStatus } from "../hooks/useDelayedStatus";
import { useTimelineFollow } from "./chat/useTimelineFollow";
import { useCodexCliNotice } from "./chat/useCodexCliNotice";
import {
  type EnvironmentUnavailableState,
  useSystemComposerBanners,
} from "./chat/useSystemComposerBanners";
import { useDraftHeroLayoutTransition } from "./chat/useDraftHeroLayoutTransition";
import { useLocalDispatchState } from "./chat/useLocalDispatchState";
import { draftFanoutSelectionsAtom, draftSendState } from "./chat/chatViewSend";
import {
  isCompactCommandMessage,
  type LocalThreadErrorEntry,
  makeThreadErrorSetter,
} from "./ChatView.logic";

const EMPTY_PROVIDERS: ServerProvider[] = [];
const ACTIVE_RUN_STATUSES: ReadonlySet<string> = new Set([
  "preparing",
  "queued",
  "starting",
  "running",
  "waiting",
]);
const EMPTY_PROVIDER_MODELS: ServerProvider["models"] = [];
const EMPTY_USAGE_LIMIT_SOURCES: UsageLimitSourceSnapshots = [];
import {
  codexArtifactTemplatePromptToAppend,
  type CodexArtifactTemplate,
} from "@t3tools/shared/codexArtifactTemplates";

const EMPTY_FEEDBACK_SUBMISSIONS: ReadonlyArray<CodexFeedbackSubmission> = [];
const EMPTY_PROVIDER_SKILLS: ServerProvider["skills"] = [];
function selectBuildState(structure: ThreadStructure | null) {
  if (structure === null) return null;
  const run = latestBuildRun(structure);
  const held = structure.runs.some(
    (candidate) => candidate.status === "queued" && candidate.queueHeld,
  )
    ? heldBuildRunId(structure, run?.status)
    : undefined;
  return { run, held };
}

const hasVisibleRows = (rows: ThreadStructure["visibleTurnItems"]) => rows.length > 0;
const EMPTY_RUNS: ThreadStructure["runs"] = [];
const EMPTY_AUTO_UPDATE_ENVIRONMENTS: ReadonlyArray<EnvironmentPresentation> = [];
const EMPTY_COMPOSER_BANNER_ITEMS: ReadonlyArray<ComposerBannerStackItem> = [];
const EMPTY_THREAD_CONTEXTS: ReadonlyArray<ThreadContextRecord> = [];
const EMPTY_DEADLINES: ReadonlyArray<number> = [];

const EMPTY_PENDING_FILE_SURFACE_IDS: ReadonlySet<string> = new Set();

type ChatViewProps =
  | {
      environmentId: EnvironmentId;
      threadId: ThreadId;
      onDiffPanelOpen?: () => void;
      reserveTitleBarControlInset?: boolean;
      forceExpandedMobileComposer?: boolean;
      /** The window is shared with a docked app panel: dock the composer instead of the hero. */
      compactComposer?: boolean;
      /** A side chat in its parent's right panel; the parent keeps the keyboard and workspace UI. */
      embedded?: SideChatParentPanel;
      routeKind: "server";
      draftId?: never;
    }
  | {
      environmentId: EnvironmentId;
      threadId: ThreadId;
      onDiffPanelOpen?: () => void;
      reserveTitleBarControlInset?: boolean;
      forceExpandedMobileComposer?: boolean;
      /** The window is shared with a docked app panel: dock the composer instead of the hero. */
      compactComposer?: boolean;
      embedded?: never;
      routeKind: "draft";
      draftId: DraftId;
    };

const DismissedFallbackWindowSchema = Schema.NullOr(Schema.String);

const ignoreComposerFocus = () => {};

const startNewChatBesideApp = () => dispatchMenuAction(NEW_CHAT_BESIDE_APP_ACTION);

function createPromptHistoryReader(input: {
  readonly threadRef: ScopedThreadRef | null;
  readonly entries: ReadonlyArray<TimelineEntry>;
  readonly renderedRows: ReturnType<typeof selectConversationRows>;
}) {
  const { threadRef, entries, renderedRows } = input;
  return (): ComposerPromptHistory => {
    const history =
      threadRef && appAtomRegistry.get(environmentThreadDetails.historyAtom(threadRef));
    const rows =
      threadRef &&
      appAtomRegistry.get(
        environmentThreadDetails.quietVisibleTurnItemsValueAtom(threadRef, selectConversationRows),
      );
    // A completed page can reach the store before React commits its timeline entries.
    const currentEntries =
      rows === null || rows === renderedRows
        ? entries
        : deriveTimelineEntriesFromVisibleTurnItems({
            visibleTurnItems: rows,
            optimisticMessages: [],
            anchoredMessages: entries.flatMap((entry) =>
              entry.kind === "message" && entry.projectedItem === undefined ? [entry.message] : [],
            ),
          });
    // Recall stops at the newest gap until it has loaded the prompts inside it.
    const gap = history?.gaps?.at(-1);
    const cursor = gap?.cursor ?? (history?.hasMoreHistory ? history.historyCursor : null);
    return {
      entries: buildComposerPromptHistoryEntries(
        currentEntries.flatMap((entry) =>
          entry.kind === "message" &&
          (gap === undefined ||
            entry.projectedItem === undefined ||
            entry.projectedItem.item.ordinal >= gap.ordinal)
            ? [entry.message]
            : [],
        ),
      ),
      earlier:
        threadRef && cursor !== null
          ? {
              cursor,
              load: async () => {
                await runAtomCommand(
                  appAtomRegistry,
                  threadEnvironment.loadEarlierHistory,
                  {
                    environmentId: threadRef.environmentId,
                    input: {
                      threadId: threadRef.threadId,
                      ...(gap === undefined ? {} : { gapSeamItemId: gap.seamItemId }),
                    },
                  },
                  { reportFailure: false },
                );
              },
            }
          : null,
    };
  };
}

const selectShellWorktreePath = (shell: EnvironmentThreadShell | null) =>
  shell?.worktreePath ?? null;

export default function ChatView(props: ChatViewProps) {
  const gt = useGT();
  const messages = useMessages();
  const {
    environmentId,
    threadId,
    routeKind,
    onDiffPanelOpen,
    reserveTitleBarControlInset = true,
    forceExpandedMobileComposer = false,
    compactComposer: workspaceCompact = false,
    embedded: parentPanel,
  } = props;
  const embedded = parentPanel !== undefined;
  const launcherHeader = IS_AGENT_NATIVE && !embedded;
  const launcherChat = use(LauncherSideChatContext) && !embedded;
  // A library editor whose app pane is hidden leaves this chat as the only pane.
  const library = useLibrary();
  const editorTab = launcherChat
    ? library.tabs.find((tab) => tab.app.id === library.active)
    : undefined;
  const buildDraft = editorTab?.buildDraft;
  const editorPaneHidden = launcherChat && library.appPaneHidden;
  const compactComposer = workspaceCompact || (launcherChat && !editorPaneHidden);
  const view = useOwnerWindow();
  // A thread pop-out draws the whole workspace in its own window. It is pinned to its thread:
  // only the main window's chat follows the app's route and takes app-wide actions.
  const poppedOut = !embedded && view !== window;
  const panelHostWorktreePath = useQuietThreadShellSelector(
    parentPanel?.hostRef ?? null,
    selectShellWorktreePath,
  );
  const canOperateThread = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const canOperateTerminal = useEnvironmentScope(environmentId, AuthTerminalOperateScope);
  const canManageProviders = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const draftId = routeKind === "draft" ? props.draftId : null;
  const handleNewThread = useNewThreadHandler();
  const routeThreadRef = scopeThreadRef(environmentId, threadId);
  const routeThreadKey = scopedThreadKey(routeThreadRef);
  const currentRouteThreadKeyRef = useRef<string | null>(routeThreadKey);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publishes the committed route thread key to a ref that async handlers check before applying results
  useLayoutEffect(() => {
    currentRouteThreadKeyRef.current = routeThreadKey;
    return () => {
      currentRouteThreadKeyRef.current = null;
    };
  }, [routeThreadKey]);
  const updateThreadMetadata = useOrchestrationCommand(threadEnvironment.updateMetadata, {
    reportFailure: false,
  });
  const canWriteSourceControl = useEnvironmentScope(environmentId, AuthSourceControlWriteScope);
  const setThreadRuntimeMode = useOrchestrationCommand(threadEnvironment.setRuntimeMode, {
    reportFailure: false,
  });
  const setThreadInteractionMode = useOrchestrationCommand(threadEnvironment.setInteractionMode, {
    reportFailure: false,
  });
  const startThreadTurn = useOrchestrationCommand(threadEnvironment.startTurn, {
    reportFailure: false,
  });
  const createAttachmentAssetUrl = useAtomQueryRunner(assetEnvironment.createUrl, {
    reportFailure: false,
    refresh: true,
  });
  const interruptThreadTurn = useOrchestrationCommand(threadEnvironment.interruptTurn, {
    reportFailure: false,
  });
  const loadEarlierThreadHistory = useAtomCommand(threadEnvironment.loadEarlierHistory, {
    label: "load earlier thread history",
    reportFailure: false,
  });
  const { environments } = useEnvironments();
  const providersByEnvironment = useEnvironmentProvidersIgnoringCheckedAt();
  const primaryEnvironment = usePrimaryEnvironment();
  const environmentById = new Map(
    environments.map((environment) => [environment.environmentId, environment]),
  );
  const baseComposerDraftTarget: ScopedThreadRef | DraftId =
    routeKind === "server" ? routeThreadRef : props.draftId;
  const draftThread = useComposerDraftStore((store) =>
    routeKind === "server"
      ? store.getDraftSessionByRef(routeThreadRef)
      : draftId
        ? store.getDraftSession(draftId)
        : null,
  );
  const serverThreadShell = useQuietThreadShell(routeThreadRef);
  const routeThreadDetailRef = resolveThreadDetailRef(routeThreadRef, {
    shellExists: serverThreadShell !== null,
    waitForShell: draftThread !== null,
  });
  const serverThreadProjection = useThreadOutline(routeThreadDetailRef);
  const serverProjection = serverThreadProjection?.projection ?? null;
  // Only the shell-less fallback needs these; with a shell, the shell carries them.
  const fallbackDetailRef = serverThreadShell === null ? routeThreadDetailRef : null;
  const fallbackUpdatedAt = useThreadUpdatedAt(fallbackDetailRef);
  const fallbackLastVisitedAt = useThreadLastVisitedAt(fallbackDetailRef);
  const hasServerThread =
    serverThreadShell !== null || (serverProjection !== null && fallbackUpdatedAt !== null);
  const activityProviders = useAtomValue(providersIgnoringCheckedAtAtom(environmentId));
  const serverRunState = useThreadStructureValue(
    routeThreadDetailRef,
    runStateSelector(hasServerThread ? activityProviders : undefined),
  );
  const fallbackRowCounts = useThreadStructureValue(fallbackDetailRef, selectRowCounts);
  const serverThread =
    serverThreadShell !== null ||
    serverProjection === null ||
    fallbackUpdatedAt === null ||
    serverRunState === null ||
    fallbackRowCounts === null
      ? serverThreadShell
      : presentThreadShellFromProjection(environmentId, threadId, serverProjection, {
          updatedAt: fallbackUpdatedAt,
          lastVisitedAt: fallbackLastVisitedAt,
          latestRun: serverRunState.latestRun,
          runtime: serverRunState.runtime,
          ...fallbackRowCounts,
        });
  const serverPendingRequests = useThreadStructureValue(
    routeThreadDetailRef,
    selectPendingRequests,
  );
  const promptRef = useRef("");
  const localComposerRef = useRef<ChatComposerHandle | null>(null);
  const composerRef = useComposerHandleContext() ?? localComposerRef;
  const queuedRunEdit = useQueuedRunEdit({
    environmentId,
    routeThreadRef,
    currentRouteThreadKeyRef,
    threadDraftTarget: baseComposerDraftTarget,
    activeThreadId: serverThread !== null || draftThread !== null ? threadId : null,
    serverProjection,
    openQuestionCount: serverPendingRequests?.userInputs.length ?? 0,
    promptRef,
    composerRef,
  });
  const composerDraftTarget = queuedRunEdit.draftTarget;
  const reportedModelSelection = serverProjection
    ? deriveReportedModelSelection(serverProjection)
    : null;
  const threadStatus = useThreadStatus(routeThreadDetailRef);
  const threadSyncError = useThreadError(routeThreadDetailRef);
  const threadSyncPhase = resolveThreadSyncPhase({
    detailExists: serverProjection !== null,
    shellExists: serverThread !== null,
    status: threadStatus,
    hasError: threadSyncError !== null,
  });
  const syncingPrimaryThread =
    environmentId === primaryEnvironment?.environmentId &&
    threadSyncError === null &&
    (threadSyncPhase === "loading" || threadSyncPhase === "syncing");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep telemetry off the link while this view catches up.
  useEffect(
    () => (syncingPrimaryThread ? holdBrowserTraceUploads() : undefined),
    [syncingPrimaryThread],
  );
  const threadLoadError =
    threadSyncPhase === "failed" && serverProjection === null ? threadSyncError : null;
  // After a failed load the detail is still missing, and a send would treat the thread as empty.
  const threadDetailLoading = threadSyncPhase === "loading" || threadLoadError !== null;
  // Held back briefly, so a quick sync does not flash a status line at the end of the timeline.
  const delayedThreadSyncPhase = useDelayedStatus(routeThreadKey, threadSyncPhase);
  const activeProviderThread = serverProjection?.providerThreads.find(
    (thread) => thread.id === serverProjection.thread.activeProviderThreadId,
  );
  const activeThreadLiveTokenUsage = latestProviderTurnTokenUsage(
    serverProjection ? keptProviderTurns(serverProjection) : [],
    serverProjection,
    activeProviderThread,
  );
  const serverConversationRows = useQuietThreadVisibleTurnItemsValue(
    routeThreadDetailRef,
    selectConversationRows,
  );
  const serverCompactionRows = useQuietThreadVisibleTurnItemsValue(
    routeThreadDetailRef,
    selectCompactionRows,
  );
  const serverThreadHistory = useThreadHistory(routeThreadDetailRef);
  const loadOldestTimelineHistory = (signal: AbortSignal) => {
    if (routeThreadDetailRef === null) return;
    return loadEarlierThreadHistory(
      {
        environmentId: routeThreadDetailRef.environmentId,
        input: { threadId: routeThreadDetailRef.threadId, throughStart: true },
      },
      { signal },
    );
  };
  const hasDeferredTurnWork = useQuietThreadVisibleTurnItemsValue(
    routeThreadDetailRef,
    selectHasDeferredTurnWork,
  );
  const threadHistoryControls = (() => {
    const historyGaps = serverThreadHistory.gaps ?? [];
    if (
      routeThreadDetailRef === null ||
      (!shouldShowLoadEarlierControl(serverThreadHistory) &&
        historyGaps.length === 0 &&
        !hasDeferredTurnWork)
    ) {
      return undefined;
    }
    return {
      hasMoreHistory: serverThreadHistory.hasMoreHistory,
      loading: serverThreadHistory.loading,
      error: serverThreadHistory.error,
      gaps: historyGaps,
      onLoadEarlier: (throughEntryId, runId) => {
        void loadEarlierThreadHistory({
          environmentId: routeThreadDetailRef.environmentId,
          input: {
            threadId: routeThreadDetailRef.threadId,
            // This timeline draws gaps, so a target far back loads as the page around it.
            ...(throughEntryId === undefined ? {} : { throughEntryId, detach: true }),
            ...(runId === undefined ? {} : { runId }),
          },
        });
      },
      onLoadGap: (gapSeamItemId) =>
        loadEarlierThreadHistory({
          environmentId: routeThreadDetailRef.environmentId,
          input: { threadId: routeThreadDetailRef.threadId, gapSeamItemId },
        }),
    };
  })() as MessagesTimelineHistoryControls | undefined;
  const committedServerMessageIds = deriveCommittedServerUserMessageIds(serverConversationRows);
  // Queued messages have no turn item until starting, so cancellation must retire their optimistic rows
  // separately.
  const serverAcknowledgedUserMessageIds = (() => {
    const ids = new Set(committedServerMessageIds);
    for (const message of serverProjection?.messages ?? []) {
      if (message.role === "user") ids.add(message.id);
    }
    return ids;
  })();
  const settings = useEnvironmentSettings(environmentId);
  const clientSettingsHydrated = useClientSettingsHydrated();
  const timestampFormat = settings.timestampFormat;
  const navigate = useNavigate();
  // Selects a quote link's location only: any other navigation would render the outgoing
  // thread once more before the route's params change.
  const routeCitationHref = useLocation({ select: selectAssistantCitationHref });
  const routeCitationKey = useLocation({ select: selectAssistantCitationKey });
  // A pop-out's quote is its own: the URL belongs to the main window.
  const popoutCitation = useThreadPopoutStore((state) =>
    poppedOut ? state.citations[routeThreadKey] : undefined,
  );
  const routeCitation =
    routeCitationHref === null ? null : assistantCitationFromLocation(routeCitationHref);
  const locationCitation = poppedOut ? (popoutCitation?.citation ?? null) : routeCitation;
  const citationActivation = poppedOut
    ? (popoutCitation?.activation ?? "")
    : (routeCitationKey ?? routeCitationHref ?? "");
  const citationRequest = (
    locationCitation &&
    locationCitation.environmentId === environmentId &&
    locationCitation.threadId === threadId
      ? { citation: locationCitation, key: citationActivation }
      : null
  ) as AssistantCitationRequest | null;
  useSideChatCitationReveal(
    embedded || poppedOut ? null : routeThreadRef,
    locationCitation,
    citationActivation,
  );
  const citationHistory = useCitedHistory(citationRequest);
  const { resolvedTheme, theme: chatTheme, themeHalves } = useTheme();
  const composerRuntimeMode = useComposerDraftStore(
    (store) => store.getComposerDraft(composerDraftTarget)?.runtimeMode ?? null,
  );
  const composerActiveProvider = useComposerDraftStore(
    (store) => store.getComposerDraft(composerDraftTarget)?.activeProvider ?? null,
  );
  const composerModelSelectionExplicit = useComposerDraftStore(
    (store) => store.getComposerDraft(composerDraftTarget)?.modelSelectionExplicit === true,
  );
  const composerSelectedModelSelection = useComposerDraftStore((store) => {
    const draft = store.getComposerDraft(composerDraftTarget);
    return draft?.activeProvider
      ? (draft.modelSelectionByProvider[draft.activeProvider] ?? null)
      : null;
  });
  const setComposerDraftPrompt = useComposerDraftStore((store) => store.setPrompt);
  const setDraftThreadContext = useComposerDraftStore((store) => store.setDraftThreadContext);
  const composerImagesRef = useRef<ComposerImageAttachment[]>([]);
  const composerFilesRef = useRef<ComposerFileAttachment[]>([]);
  const composerTerminalContextsRef = useRef<TerminalContextDraft[]>([]);
  const branchToolbarRef = useRef<BranchToolbarHandle>(null);
  const citeAssistantText = (
    citation: AssistantCitation,
    sourceAnchor?: AssistantCitationSourceAnchor,
  ) => {
    const inserted = composerRef.current?.citeAssistantText(citation, sourceAnchor) ?? false;
    if (!inserted) {
      toastManager.add({
        type: "warning",
        title: gt`The composer is not ready`,
        description: gt`Try citing the selection after the connection or pending input is resolved.`,
      });
    }
    return inserted;
  };
  const citeAssistantTextStable = useStableCallback(citeAssistantText);
  const replyToResponseStable = useStableCallback((response: ResponseContextRecord) => {
    const accepted = composerRef.current?.replyToResponse(response) ?? false;
    if (!accepted) {
      toastManager.add({
        type: "warning",
        title: gt`The composer is not ready`,
        description: gt`Try replying after the connection or pending input is resolved.`,
      });
    }
    return accepted;
  });
  const [isWorkspaceFileDragActive, setIsWorkspaceFileDragActive] = useState(false);
  const [optimisticBlobPreviews] = useState(createOptimisticBlobPreviews);
  const [heldOptimisticUserMessages, setHeldOptimisticUserMessages] = useState(() =>
    emptyOptimisticUserMessages(threadId),
  );
  // Acknowledged messages leave the timeline in the same render the server's copy enters it.
  const optimisticState = reconcileOptimisticUserMessages(
    heldOptimisticUserMessages,
    threadId,
    serverAcknowledgedUserMessageIds,
  );
  if (optimisticState !== heldOptimisticUserMessages) {
    // Idempotent, and a discarded render only delays revocation to the thread's end.
    optimisticBlobPreviews.handOff(optimisticState);
    setHeldOptimisticUserMessages(optimisticState);
  }
  const optimisticUserMessages = optimisticState.messages;
  const setOptimisticUserMessages = (action: SetStateAction<ChatMessage[]>) =>
    setHeldOptimisticUserMessages((state) =>
      applyOptimisticUserMessagesAction(state, threadId, action),
    );
  // Draft ids survive promotion and expire on navigation, keeping the pending resend scoped correctly.
  const [workLocallyResendDraftId, setWorkLocallyResendDraftId] = useState<DraftId | null>(null);
  const [feedbackSubmissionsByThreadKey, setFeedbackSubmissionsByThreadKey] = useState<
    Record<string, ReadonlyArray<CodexFeedbackSubmission>>
  >({});
  const feedbackSubmissions =
    feedbackSubmissionsByThreadKey[routeThreadKey] ?? EMPTY_FEEDBACK_SUBMISSIONS;
  const feedbackUploading = feedbackSubmissions.some(
    (submission) => submission.status === "uploading",
  );
  const [localDraftErrorsByDraftId, setLocalDraftErrorsByDraftId] = useState<
    Record<string, LocalThreadErrorEntry>
  >({});
  const [localServerErrorsByThreadKey, setLocalServerErrorsByThreadKey] = useState<
    Record<string, LocalThreadErrorEntry>
  >({});
  const isRevertingCheckpoint = useComposerDraftStore((store) =>
    store.rewindingThreadKeys.has(routeThreadKey),
  );

  const workspaceFileDragRouteKey = `${routeThreadKey}:${draftId ?? ""}`;
  const [workspaceFileDragRoute, setWorkspaceFileDragRoute] = useState(workspaceFileDragRouteKey);
  if (workspaceFileDragRoute !== workspaceFileDragRouteKey) {
    setWorkspaceFileDragRoute(workspaceFileDragRouteKey);
    setIsWorkspaceFileDragActive(false);
  }

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- window dragend listener that clears the workspace file drag state
  useEffect(() => {
    if (!isWorkspaceFileDragActive) return;
    const clearWorkspaceFileDrag = () => setIsWorkspaceFileDragActive(false);
    view.addEventListener("dragend", clearWorkspaceFileDrag);
    return () => view.removeEventListener("dragend", clearWorkspaceFileDrag);
  }, [isWorkspaceFileDragActive, view]);
  const prefersPlanSidebarSheet = useRightPanelSheetLayout();
  const browserSplitFits = useMediaQuery(BROWSER_APP_SPLIT_MIN_WIDTH_MEDIA_QUERY);
  const isMobileViewport = useMediaQuery("max-sm");
  // Focusing the composer without a tap raises the on-screen keyboard on touch devices.
  const isCoarsePointer = useMediaQuery({ pointer: "coarse" });
  const [workspaceLayoutElement, setWorkspaceLayoutElement] = useState<HTMLDivElement | null>(null);
  const threadPanelPopoverAnchorRef = useRef<HTMLElement | null>(null);
  const [terminalUiLaunchContext, setTerminalUiLaunchContext] =
    useState<TerminalLaunchContext | null>(null);
  // Overrides chosen before a server thread's first turn; they belong to that thread only.
  const [pendingServerThreadEnvModeEntry, setPendingServerThreadEnvModeEntry] = useState<{
    readonly threadId: ThreadId;
    readonly mode: DraftThreadEnvMode;
  } | null>(null);
  const [pendingServerThreadBranchEntry, setPendingServerThreadBranchEntry] = useState<{
    readonly threadId: ThreadId;
    readonly branch: string | null;
  } | null>(null);
  const [
    pendingServerThreadStartFromOriginByThreadId,
    setPendingServerThreadStartFromOriginByThreadId,
  ] = useState<Record<string, boolean>>({});
  const legendListRef = useRef<LegendListRef | null>(null);
  const conversationArea = workspaceAreaProps("conversation", 1, gt`Conversation`);
  const [composerOverlayElement, setComposerOverlayElement] = useState<HTMLDivElement | null>(null);
  const [composerTimelineInset, setComposerTimelineInset] = useState(0);
  const composerTimelineInsetRef = useRef(0);
  const [composerReservedHeight, setComposerReservedHeight] = useState(0);
  const composerReservedHeightRef = useRef(0);
  const composerExpandedHeightRef = useRef(0);
  const [scrollToEndClearance, setScrollToEndClearance] = useState(0);
  const fanoutSelectionsAtom = draftFanoutSelectionsAtom(routeThreadKey);
  const { sendInFlight: sendInFlightRef } = draftSendState(routeThreadKey);
  const multipleModelSelections = useAtomValue(fanoutSelectionsAtom);
  const setMultipleModelSelections = (
    selections: SetStateAction<ReadonlyArray<ModelSelection> | null>,
  ) => {
    appAtomRegistry.update(fanoutSelectionsAtom, (current) =>
      typeof selections === "function" ? selections(current) : selections,
    );
    useComposerDraftStore.getState().setFanoutRecovery(composerDraftTarget, null);
  };
  const setMultipleModelSelectionsStable = useStableCallback(setMultipleModelSelections);
  const feedbackUploadsInFlightRef = useRef(new Set<string>());

  const terminalUiState = useTerminalUiStateStore((state) =>
    selectThreadTerminalUiState(state.terminalUiStateByThreadKey, routeThreadRef),
  );

  const fallbackDraftProjectRef = draftThread
    ? scopeProjectRef(draftThread.environmentId, draftThread.projectId)
    : null;
  const fallbackDraftProject = useProject(fallbackDraftProjectRef);
  const localDraftError = serverThread
    ? null
    : ((draftId ? localDraftErrorsByDraftId[draftId]?.message : null) ?? null);
  const localServerError = localServerErrorsByThreadKey[routeThreadKey]?.message ?? null;
  const promotedDraftError =
    serverThread && draftId ? localDraftErrorsByDraftId[draftId] : undefined;
  if (promotedDraftError !== undefined && draftId) {
    const remainingDraftErrors = { ...localDraftErrorsByDraftId };
    delete remainingDraftErrors[draftId];
    setLocalDraftErrorsByDraftId(remainingDraftErrors);
    const currentEntry = localServerErrorsByThreadKey[routeThreadKey];
    if (
      currentEntry === undefined ||
      (currentEntry.at <= promotedDraftError.at &&
        currentEntry.message !== promotedDraftError.message)
    ) {
      setLocalServerErrorsByThreadKey({
        ...localServerErrorsByThreadKey,
        [routeThreadKey]: promotedDraftError,
      });
    }
  }
  const draftDefaultModelSelection = draftThread
    ? resolveProjectSettings(
        settings,
        fallbackDraftProject?.id ?? null,
        fallbackDraftProject ?? undefined,
      ).settings.defaultModelSelection
    : null;
  const draftProviders = draftThread
    ? (providersByEnvironment.get(draftThread.environmentId) ?? EMPTY_PROVIDERS)
    : EMPTY_PROVIDERS;
  const draftResolvedDefaultSelection = draftThread
    ? (draftDefaultModelSelection ??
      resolveProjectDefaultProviderModelSelection(draftProviders, settings, draftThread.projectId))
    : null;
  const draftFallbackResetDeadlines = (() => {
    if (!draftThread || !draftResolvedDefaultSelection || !settings.fallbackModelSelection) {
      return EMPTY_DEADLINES;
    }
    const deadlines: number[] = [];
    for (const instanceId of [
      draftResolvedDefaultSelection.instanceId,
      settings.fallbackModelSelection.instanceId,
    ]) {
      const provider = draftProviders.find((entry) => entry.instanceId === instanceId);
      for (const window of provider?.usageLimits?.windows ?? []) {
        if ((window.usedPercent ?? 0) < 100 || !window.resetsAt) continue;
        const resetsAtMs = Date.parse(window.resetsAt);
        if (Number.isFinite(resetsAtMs)) deadlines.push(resetsAtMs);
      }
    }
    return deadlines;
  })();
  const draftModelNowMs = useNowAfterDeadlines(draftFallbackResetDeadlines);
  const draftModelResolution = draftThread
    ? resolveNewThreadModelSelection({
        defaultSelection: draftResolvedDefaultSelection,
        fallbackSelection: settings.fallbackModelSelection,
        providers: draftProviders,
        settings,
        projectId: draftThread.projectId,
        now: draftModelNowMs,
      })
    : null;
  const draftFallback = draftModelResolution?.fallback ? draftModelResolution : null;
  const localDraftThread = draftThread
    ? buildLocalDraftThread(
        threadId,
        draftThread,
        (draftFallback ? draftFallback.selection : draftDefaultModelSelection) ??
          NO_PROVIDER_MODEL_SELECTION,
        messages,
      )
    : undefined;
  const isServerThread = serverThread !== null;
  const serverThreadProviders = serverThread
    ? (providersByEnvironment.get(serverThread.environmentId) ?? [])
    : [];
  const serverThreadModelSelection = serverThread
    ? resolveUnstartedThreadModelSelection(serverThread, serverThreadProviders, () =>
        resolveProjectDefaultProviderModelSelection(
          serverThreadProviders.filter((provider) => provider.installed),
          settings,
          serverThread.projectId,
        ),
      )
    : null;
  const activeThread =
    serverThread && serverThreadModelSelection
      ? serverThreadModelSelection === serverThread.modelSelection
        ? serverThread
        : { ...serverThread, modelSelection: serverThreadModelSelection }
      : localDraftThread;
  const serverLatestRun = serverRunState?.latestRun ?? null;
  const serverActivityRun = serverRunState?.activityRun ?? null;
  const serverRuntime = serverRunState?.runtime ?? null;
  const runlessWorkStartedAt = serverRunState?.runlessWorkStartedAt ?? null;
  const providerSubagentStatus = serverRunState?.providerSubagentStatus ?? null;
  const sideThreadKind = serverThread === null ? null : sideThreadKindOf(serverThread.source);
  const isProviderSubagent =
    sideThreadKind !== null && sideThreadComposer(sideThreadKind) === "read-only";
  const supportsProviderSwitchingViaHandoff = threadSupportsProviderHandoff(serverProjection);
  const activeLatestRun = isServerThread ? serverLatestRun : (activeThread?.latestRun ?? null);
  const activeActivityRun = isServerThread ? serverActivityRun : (activeThread?.latestRun ?? null);
  const activeRuntime = isServerThread ? serverRuntime : (activeThread?.runtime ?? null);
  const hasHeldQueuedRuns =
    isServerThread &&
    serverProjection?.runs.some((run) => run.status === "queued" && run.queueHeld === true) ===
      true;
  const resumableRunId = isServerThread ? (serverRunState?.resumableRunId ?? null) : null;
  const canResume =
    serverProjection !== null &&
    canResumeThread(serverProjection, resumableRunId, hasHeldQueuedRuns);
  // Workflow threads open with a script; their replacement plan lives on the parent's coordinator row.
  const workflowOpeningParentId =
    serverProjection === null
      ? null
      : workflowOpeningParentThreadId({
          thread: serverProjection.thread,
          messages: serverProjection.messages,
        });
  const workflowOpeningParentProjection = useThreadOutline(
    workflowOpeningParentId === null
      ? null
      : scopeThreadRef(environmentId, workflowOpeningParentId),
  );
  const workflowOpening =
    serverProjection === null || workflowOpeningParentId === null
      ? null
      : resolveWorkflowOpening(
          {
            thread: serverProjection.thread,
            messages: serverProjection.messages,
            parentSubagents: workflowOpeningParentProjection?.projection.subagents ?? null,
          },
          messages,
        );
  const delegatedFrom = activeThread?.delegatedFrom ?? null;
  const origin = activeThread
    ? resolveThreadOrigin(
        {
          lineage: activeThread.lineage,
          forkedFrom: activeThread.forkedFrom,
          delegatedFrom,
          workflowRun: activeThread.workflowRun,
          launchedFrom: serverProjection?.thread.launchedFrom ?? null,
        },
        environmentId,
      )
    : null;
  const originRef = origin === null || origin.kind === "workflow" ? null : origin.ref;
  const originTitle = useThreadTitle(originRef, environmentId);
  // Named beside the thread when it is on another machine.
  const originEnvironmentId =
    delegatedFrom?.environmentId ??
    (originRef !== null && originRef.environmentId !== environmentId
      ? originRef.environmentId
      : null);
  const originEnvironmentLabel = useEnvironmentLabel(originEnvironmentId);
  const { threadError, sessionDismissal: threadErrorSessionDismissal } = resolveThreadErrorBanner({
    isServerThread,
    localServerError,
    localDraftError,
    runtimeError: serverRuntime?.lastError ?? null,
    runtimeErrorSource: serverRuntime?.lastErrorSource ?? null,
  });
  const threadErrorBannerKey =
    threadErrorSessionDismissal === null
      ? null
      : getThreadErrorBannerKey(
          routeThreadKey,
          threadErrorSessionDismissal.error,
          threadErrorSessionDismissal.source,
        );
  const visibleThreadError = shouldShowThreadErrorBanner(
    routeThreadKey,
    threadError,
    isThreadErrorBannerDismissedForSession(threadErrorBannerKey),
  )
    ? threadError
    : null;
  const [, setThreadErrorBannerDismissTick] = useState(0);
  const threadErrorIsServerRuntimeError =
    localServerError === null && visibleThreadError === serverRuntime?.lastError;
  const defaultRuntimeMode = resolveProjectSettings(settings, activeThread?.projectId ?? null)
    .settings.defaultRuntimeMode;
  const runtimeMode =
    composerRuntimeMode ??
    (isServerThread ? activeThread?.runtimeMode : undefined) ??
    defaultRuntimeMode;
  const isLocalDraftThread = !isServerThread && localDraftThread !== undefined;
  const canCheckoutPullRequestIntoThread = canWriteSourceControl && isLocalDraftThread;
  const activeThreadId = activeThread?.id ?? null;
  // Turn items can lag projection hydration; keep the environment locked through that gap.
  const activeMessageCount = isServerThread
    ? Math.max(committedServerMessageIds.size, serverProjection?.messages.length ?? 0)
    : 0;
  const runningTerminalIds = useThreadRunningTerminalIds({
    environmentId: activeThread?.environmentId ?? null,
    threadId: activeThreadId,
  });
  const activeThreadKnownSessionsRaw = useKnownTerminalSessions({
    environmentId: activeThread?.environmentId ?? null,
    threadId: activeThreadId,
  });
  const activeThreadKnownSessions = (() => {
    if (activeThreadId === null || activeThreadKnownSessionsRaw === null) {
      return [];
    }
    return activeThreadKnownSessionsRaw.filter(
      (session) => session.target.threadId === activeThreadId,
    );
  })();
  const activeServerOrderedTerminalIds = activeThreadKnownSessions.map(
    (session) => session.target.terminalId,
  );
  const activeTerminalLabelsById = (() => {
    const labels = new Map<string, string>();
    for (const session of activeThreadKnownSessions) {
      labels.set(
        session.target.terminalId,
        resolveTerminalSessionLabel(session.target.terminalId, session.state.summary, messages),
      );
    }
    return labels;
  })();
  const activeThreadRef = useActiveThreadRef(activeThread);
  const activeThreadKey = activeThreadRef ? scopedThreadKey(activeThreadRef) : null;
  const workspaceAppEntryList = useWorkspaceAppEntries();
  const shellAppEntries =
    launcherHeader || (isElectron && isPreviewSupportedInRuntime()) ? workspaceAppEntryList : [];

  const activeEnvironmentServerBrowser = useEnvironmentSupportsServerBrowser(
    activeThreadRef?.environmentId ?? null,
  );
  const browserAvailable = isPreviewSupportedInRuntime() || activeEnvironmentServerBrowser;
  const activeThreadShell = serverThread;
  const limitRecoveryRun =
    serverRuntime?.status === "failed" && serverRuntime.lastErrorClass === "usage_limit"
      ? (activeThreadShell?.latestRun ?? null)
      : null;
  const snoozedUntilMs = activeThreadShell?.snoozedUntil
    ? Date.parse(activeThreadShell.snoozedUntil)
    : null;
  const limitRecoveryNowMs = useNowAfter(snoozedUntilMs);
  const limitRecoveryResetAt =
    limitRecoveryRun === null || activeThreadShell === null
      ? null
      : threadLimitNoticeResetAt(activeThreadShell, limitRecoveryNowMs);
  // The recovery banner offers Wake now for a snooze it set.
  const limitRecoveryHoldsSnooze = limitRecoveryOwnsSnooze({
    runId: limitRecoveryRun?.runId,
    resetAt: limitRecoveryResetAt,
    recovery: activeThreadShell?.limitRecovery,
    snoozedUntil: activeThreadShell?.snoozedUntil,
  });
  const installRuns =
    !embedded && environmentId === primaryEnvironment?.environmentId
      ? serverProjection?.messages.filter(isStoreTurn).map((message) => message.runId!)
      : undefined;
  const installTurn =
    !limitRecoveryRun &&
    (serverLatestRun
      ? installRuns?.includes(serverLatestRun.runId)
      : !embedded && isInstallThread(routeThreadRef));
  const timelineThreadError =
    (limitRecoveryRun !== null || installTurn) && visibleThreadError === serverRuntime?.lastError
      ? null
      : visibleThreadError;

  const [timelineAnchor, setTimelineAnchor] = useState<{
    readonly threadKey: string | null;
    readonly messageId: MessageId | null;
  }>({ threadKey: activeThreadKey, messageId: null });
  if (timelineAnchor.threadKey !== activeThreadKey) {
    setTimelineAnchor({ threadKey: activeThreadKey, messageId: null });
  }
  const timelineAnchorMessageId = timelineAnchor.messageId;
  // LegendList never recomputes anchored end-space geometry, leaving phantom scroll range after content fits.
  const anchorRunSettled = (() => {
    if (timelineAnchorMessageId === null) return false;
    const anchorRun = serverProjection?.runs.find(
      (run) => run.userMessageId === timelineAnchorMessageId,
    );
    if (anchorRun === undefined) return false;
    return (
      anchorRun.status !== "preparing" &&
      anchorRun.status !== "queued" &&
      anchorRun.status !== "starting" &&
      anchorRun.status !== "running" &&
      anchorRun.status !== "waiting"
    );
  })();
  if (anchorRunSettled) {
    setTimelineAnchor({ threadKey: activeThreadKey, messageId: null });
  }
  const storedRightPanelState = useRightPanelStore((state) =>
    selectThreadRightPanelState(state.byThreadKey, activeThreadRef),
  );
  // The browser app keeps its panel beside its chat wherever the two fit, instead of a sheet over it.
  const browserApp = isBrowserOrigin(activeThread?.originApp);
  const rightPanelState = poppedOut
    ? withoutConversationSurfaces(storedRightPanelState)
    : storedRightPanelState;
  const shouldUsePlanSidebarSheet =
    prefersPlanSidebarSheet &&
    rightPanelState.maximized !== true &&
    !(browserApp && browserSplitFits);
  const activeRightPanelSurface = rightPanelState.isOpen
    ? (rightPanelState.surfaces.find((surface) => surface.id === rightPanelState.activeSurfaceId) ??
      null)
    : null;
  const diffOpen = activeRightPanelSurface?.kind === "diff";
  const activePreviewMiniPlayer = usePreviewMiniPlayerStore((state) =>
    selectThreadPreviewMiniPlayer(state.byThreadKey, activeThreadRef),
  );
  const panelTerminalIds = new Set(
    rightPanelState.surfaces.flatMap((surface) =>
      surface.kind === "terminal" ? surface.terminalIds : [],
    ),
  );
  const canReuseTerminal = activeThreadKnownSessionsRaw !== null;
  const previewPanelOpen = activeRightPanelSurface?.kind === "preview" && browserAvailable;
  const rightPanelOpen = resolveRightPanelOpen({
    chatBesideApp: compactComposer,
    requestedOpen: rightPanelState.isOpen && (!launcherHeader || !!activeRightPanelSurface),
  });
  const { active: panelAnimationsActive, durationMs: panelAnimationDurationMs } =
    usePanelAnimationSettings();
  // `usePanelPresence` keeps the last open value and compares it by identity, so it takes the
  // store's own object. An object built in this render is new each time, and renders forever.
  const rightPanelPresence = usePanelPresence(
    rightPanelOpen && activeThreadRef !== null,
    storedRightPanelState,
    panelAnimationsActive,
    activeThreadKey,
    panelAnimationDurationMs,
  );
  const rightPanelPresent = rightPanelPresence.present;
  const rightPanelControlsInPanel =
    shouldUsePlanSidebarSheet && rightPanelPresent && rightPanelOpen;
  const rightPanelControlsAtRoot = rightPanelPresent && !shouldUsePlanSidebarSheet;
  // What the panel draws, which outlives `rightPanelState` while the panel animates closed.
  const renderedRightPanelState =
    rightPanelPresence.value !== null && poppedOut
      ? withoutConversationSurfaces(rightPanelPresence.value)
      : rightPanelPresence.value;
  const renderedRightPanelSurfaces = renderedRightPanelState?.surfaces ?? [];
  const renderedRightPanelSurface =
    renderedRightPanelSurfaces.find(
      (surface) => surface.id === renderedRightPanelState?.activeSurfaceId,
    ) ?? null;
  const previewMiniPlayerVisible = shouldRenderPreviewMiniPlayer(
    activePreviewMiniPlayer?.source ?? null,
    renderedRightPanelSurface,
  );
  const canMaximizeRightPanel = rightPanelOpen;
  // An embedded side chat has no panel; a stale maximized flag would hide its own column.
  const rightPanelMaximized =
    !embedded && canMaximizeRightPanel && rightPanelState.maximized === true;
  const inlineRightPanelOwnsTitleBar = rightPanelOpen && !shouldUsePlanSidebarSheet;
  // The browser app's chat sits beside the browser like an app's sidebar chat: no new-thread hero.
  const browserChatBeside = browserApp && rightPanelOpen && !rightPanelMaximized;
  const [threadPanelPopoverHandle] = useState(PopoverCreateHandle);
  const [chatCanvasStore] = useState(createChatCanvasStore);

  const latestRunSettled = isLatestRunSettled(activeLatestRun, activeRuntime);
  const sourceRun =
    launcherChat && environmentId === primaryEnvironment?.environmentId && activeLatestRun
      ? serverProjection?.runs.findLast((run) => run.id === activeLatestRun.runId)
      : undefined;
  const sourceProjection = useQuietThreadProjection(
    sourceRun && runtimeMode === "auto" ? routeThreadDetailRef : null,
  )?.projection;
  const sourceRunMessageIds = sourceRun
    ? [
        sourceRun.userMessageId,
        ...(serverProjection?.messages
          .filter(
            (message) =>
              message.runId === sourceRun.id &&
              message.role === "user" &&
              message.id !== sourceRun.userMessageId,
          )
          .map((message) => message.id) ?? []),
      ]
    : undefined;
  const [sourceTarget, setSourceTarget] = useState<HTMLDivElement | null>(null);
  const sourceMessage =
    sourceRun && sourceRunMessageIds && library.active
      ? {
          messageId: resolveSourceTurnMessageId(
            sourceRunMessageIds,
            sourceRun.userMessageId,
            library.active,
            library.sourceChat ? library.styleWorkspace : null,
          ),
          attach: setSourceTarget,
        }
      : null;
  const activeThreadEnvironmentId = activeThread?.environmentId;
  const activeThreadProjectId = activeThread?.projectId;
  const activeProjectRef =
    activeThreadEnvironmentId !== undefined && activeThreadProjectId !== undefined
      ? scopeProjectRef(activeThreadEnvironmentId, activeThreadProjectId)
      : null;
  const activeProject = useProject(activeProjectRef);
  const canMoveWorkspace = useAtomValue(canMoveThreadWorkspaceAtom(environmentId));
  const workspacePath = activeThread?.worktreePath ?? activeProject?.workspaceRoot;
  const missingPath = missingWorkspacePath(serverRuntime?.lastError);
  const workspaceError =
    missingPath !== undefined || serverRuntime?.lastErrorCode === WORKSPACE_MISSING_ERROR_CODE;
  const workspaceRecovery = useEnvironmentQuery(
    isServerThread && workspacePath !== undefined && missingPath === workspacePath
      ? filesystemEnvironment.workspaceRecovery({
          environmentId,
          input: {
            path: workspacePath,
            failureKey: serverRuntime?.lastErrorSource ?? activeLatestRun?.runId ?? routeThreadKey,
          },
        })
      : null,
  );
  const missingWorkspace =
    isServerThread &&
    workspacePath !== undefined &&
    missingPath === workspacePath &&
    // A failed check, such as on a connection without filesystem read, must not block sending.
    workspaceRecovery.error === null &&
    workspaceRecovery.data?.entries[0]?.kind !== "directory"
      ? {
          path: workspacePath,
          canLeaveProject: activeThreadShell?.lineage.sideChat !== true,
          changeProject: !activeThread?.worktreePath && activeProject?.isScratch !== true,
          canMove:
            canMoveWorkspace &&
            canOperateThread &&
            activeThreadShell?.archivedAt === null &&
            activeThreadShell.lineage.relationshipToParent !== "subagent" &&
            threadCanStartHandoff(activeThreadShell.handoff),
        }
      : null;
  const activeProjectSettings = resolveProjectSettings(
    settings,
    activeProject?.id ?? null,
    activeProject ?? undefined,
  );
  const activeProjectScripts = activeProject ? resolveProjectScripts(settings, activeProject) : [];
  const { projectCloneBannerItem, projectCloneSendBlockReason } =
    useProjectCloneBanner(activeProjectRef);
  const activeProjectDefaultModelSelection =
    !isServerThread && draftFallback
      ? draftFallback.selection
      : activeProjectSettings.settings.defaultModelSelection;
  const appTabs = useLauncherThreads((threads) =>
    activeThreadKey ? threads.get(activeThreadKey) : undefined,
  );
  const groupedChatTabs = useChatSidebarTabs((state) => chatTabsFor(state.groups, activeThreadKey));
  const chatTabs =
    groupedChatTabs.length > 0 ? groupedChatTabs : activeThreadKey ? [activeThreadKey] : [];
  const selectChatTab = (key: string) => {
    const ref = parseScopedThreadKey(key);
    if (ref) return navigate(chatTabRoute(ref));
  };
  const closeChatTab = async (key: string) => {
    const next = adjacentChatTab(key);
    if (!next) return;
    if (key === activeThreadKey) await selectChatTab(next);
    closeChatSidebarTab(key);
    markChatTabClosed(key);
  };
  const handleNewThreadInActiveProject = () => {
    if (launcherChat || launcherHeader) {
      if (!activeProjectRef) return startNewChatBesideApp();
      void handleNewThread(activeProjectRef, {
        fresh: true,
        ...newSideChatOptions(activeThreadKey, activeProjectRef.environmentId),
        ...(launcherChat ? { localSource: true, envMode: "local", startFromOrigin: false } : {}),
      });
      return;
    }
    if (IS_AGENT_NATIVE) {
      dispatchMenuAction("chat.new");
      return;
    }
    startNewThreadForProject(
      activeProjectRef && readNewThreadProjectRef(activeProjectRef),
      handleNewThread,
    );
  };
  const handleNewThreadInActiveProjectStable = useStableCallback(handleNewThreadInActiveProject);
  const projectGroupingSettings = selectProjectGroupingSettings(settings);
  const activeDraftLogicalProjectKey =
    !isServerThread && activeProject
      ? deriveLogicalProjectKeyFromSettings(activeProject, projectGroupingSettings)
      : undefined;
  const handleOpenDraftProjectSettings = () => {
    if (!activeDraftLogicalProjectKey) return;
    void navigate({
      to: "/projects/$projectKey",
      params: { projectKey: activeDraftLogicalProjectKey },
    });
  };
  const handleOpenDraftProjectSettingsStable = useStableCallback(handleOpenDraftProjectSettings);
  const activeEnvironmentBootstrapComplete = useEnvironmentShellHasSnapshot(
    activeThread?.environmentId ?? null,
  );
  const activeProjectKey = activeProject
    ? `${activeProject.environmentId}:${activeProject.workspaceRoot}`
    : null;
  const [pendingFileSurfaceIdsByProject, setPendingFileSurfaceIdsByProject] = useState<
    ReadonlyMap<string, ReadonlySet<string>>
  >(() => new Map());
  const pendingFileSurfaceIds = activeProjectKey
    ? (pendingFileSurfaceIdsByProject.get(activeProjectKey) ?? EMPTY_PENDING_FILE_SURFACE_IDS)
    : EMPTY_PENDING_FILE_SURFACE_IDS;
  const handleFilePendingChange = (relativePath: string, pending: boolean) => {
    if (!activeProjectKey) return;
    setPendingFileSurfaceIdsByProject((currentByProject) => {
      const current = currentByProject.get(activeProjectKey) ?? EMPTY_PENDING_FILE_SURFACE_IDS;
      const surfaceId = `file:${relativePath}`;
      if (current.has(surfaceId) === pending) return currentByProject;
      const next = new Set(current);
      if (pending) next.add(surfaceId);
      else next.delete(surfaceId);
      const nextByProject = new Map(currentByProject);
      if (next.size === 0) nextByProject.delete(activeProjectKey);
      else nextByProject.set(activeProjectKey, next);
      return nextByProject;
    });
  };
  const handleFilePendingChangeStable = useStableCallback(handleFilePendingChange);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drops file surfaces from the right panel store once bootstrap shows the thread has no workspace
  useEffect(() => {
    if (!activeThreadRef || !activeEnvironmentBootstrapComplete) return;
    useRightPanelStore.getState().reconcileFileSurfaces(activeThreadRef, activeProject !== null);
  }, [activeEnvironmentBootstrapComplete, activeProject, activeThreadRef]);

  const activeEnvironment =
    activeThread == null ? null : (environmentById.get(activeThread.environmentId) ?? null);
  const activeEnvironmentUnavailable =
    activeEnvironment !== null && activeEnvironment.connection.phase !== "connected";
  const activeEnvironmentUnavailableLabel = activeEnvironment?.label ?? null;
  const activeEnvironmentUnavailableState = (() => {
    if (!activeEnvironmentUnavailable || !activeEnvironmentUnavailableLabel || !activeEnvironment) {
      return null;
    }

    return {
      environmentId: activeEnvironment.environmentId,
      label: activeEnvironmentUnavailableLabel,
      connection: activeEnvironment.connection,
    };
  })() as EnvironmentUnavailableState | null;
  const activeProjectIsScratch =
    activeProject !== null &&
    isScratchProject(
      activeProject,
      environmentById.get(activeProject.environmentId)?.serverConfig?.scratchWorkspaceRoot ?? null,
    );
  const logicalProjectEnvironments = useLogicalProjectEnvironments(
    activeProject,
    activeProjectIsScratch && draftId !== null,
  );
  const hasMultipleEnvironments = logicalProjectEnvironments.length > 1;
  const canAutoBalanceEnvironments = hasMultipleEnvironments && !activeProjectIsScratch;
  const activeEnvironmentOption =
    logicalProjectEnvironments.find(
      (environment) => environment.environmentId === activeThread?.environmentId,
    ) ?? null;
  const showComposerEnvironmentIndicator = shouldShowEnvironmentIndicator({
    activeEnvironment: activeEnvironmentOption,
    canPickEnvironment: hasMultipleEnvironments,
  });

  const pullRequestLinking = usePullRequestLinking(environmentId);
  // Best effort: the thread already exists, so a failed link is only logged.
  const linkCheckoutPullRequest = useStableCallback((threadRef: ScopedThreadRef, url: string) => {
    pullRequestLinking.changeLink(threadRef, url, true).catch((error: unknown) => {
      console.warn("Failed to link the checked-out pull request to its thread.", error);
    });
  });
  const { handlePreparedPullRequestThreadStable, openPullRequestDialogStable } =
    usePullRequestDraftThread({
      routeKind,
      draftId,
      settings,
      projectGroupingSettings,
      activeProject,
      activeThreadKey,
      isServerThread,
      canCheckoutPullRequestIntoThread,
    });
  const serverConfig = activeThread
    ? (activeEnvironment?.serverConfig ?? null)
    : (primaryEnvironment?.serverConfig ?? null);
  const providerEnvironmentId = (activeThread ? activeEnvironment : primaryEnvironment)
    ?.environmentId;
  const gitCwd = activeProject
    ? projectScriptCwd({
        project: { cwd: activeProject.workspaceRoot },
        worktreePath: activeThread?.worktreePath ?? null,
      })
    : null;
  const providerStatuses = resolveProvidersForCwd(
    (providerEnvironmentId === undefined
      ? undefined
      : providersByEnvironment.get(providerEnvironmentId)) ?? EMPTY_PROVIDERS,
    gitCwd,
  );
  const composerModelSelectionApplies = draftModelSelectionApplies(
    { modelSelectionExplicit: composerModelSelectionExplicit },
    threadHasStarted(activeThread),
  );
  const selectedProviderByThreadId = composerModelSelectionApplies ? composerActiveProvider : null;
  // A handoff can start in the detail projection before the shell catches up.
  const composerThreadModelSelection =
    serverProjection &&
    serverProjection.thread.modelSelection.instanceId !== activeThread?.modelSelection.instanceId &&
    serverLatestRun?.requestedAt &&
    serverLatestRun.requestedAt > (activeThread?.latestRun?.requestedAt ?? "")
      ? serverProjection.thread.modelSelection
      : activeThread?.modelSelection;
  const threadProvider =
    composerThreadModelSelection?.instanceId ??
    activeProjectDefaultModelSelection?.instanceId ??
    null;
  const lockedProvider = deriveLockedProvider({
    thread: activeThread,
    selectedProvider: selectedProviderByThreadId,
    threadProvider,
    providers: providerStatuses,
  });
  const modelPickerLockedProvider = supportsProviderSwitchingViaHandoff ? null : lockedProvider;
  const pullRequestsCapabilityKnown = serverConfig !== null;
  const supportsPullRequests = serverConfig !== null;
  const attachmentEnvironmentConfig = environmentById.get(environmentId)?.serverConfig ?? null;
  const attachmentUploadsCapabilityKnown = attachmentEnvironmentConfig !== null;
  const supportsQuestionAttachments = attachmentEnvironmentConfig !== null;
  const supportsAttachmentUploads = attachmentEnvironmentConfig !== null;
  const { maxFileAttachmentBytes, indirectRoute } = environmentFileUploadLimit(
    attachmentEnvironmentConfig,
    Option.getOrNull(usePreparedConnection(environmentId)),
  );
  const hasSecuredKeys = useComposerDraftStore(
    (store) =>
      draftId !== null &&
      pastedSecretReferenceFiles(store.getComposerDraft(draftId)?.prompt ?? "").length > 0,
  );
  const workspaceLocked =
    Boolean(activeThread) &&
    isThreadEnvironmentLocked({
      messageCount: activeMessageCount,
      hasRuntime: activeRuntime !== null,
      activeProviderThreadId: serverThread?.activeProviderThreadId ?? null,
    });
  const machineLocked = workspaceLocked || hasSecuredKeys;
  // onEnvironmentChange only retargets an unsent draft. machineLocked alone does not
  // rule out a started thread: one whose machine is offline never loads its
  // messages, so it would otherwise be offered a machine picker that does nothing.
  const canChangeEnvironment =
    hasMultipleEnvironments && !machineLocked && draftId !== null && !draftThread?.promotedTo;

  const loadBalancingSettings = useClientSettings((settings) => ({
    loadBalancingEnabled: settings.loadBalancingEnabled,
    loadBalancingWeights: settings.loadBalancingWeights,
  }));
  const canAutoBalanceDraft = Boolean(
    draftId &&
    !machineLocked &&
    canAutoBalanceEnvironments &&
    loadBalancingSettings.loadBalancingEnabled,
  );
  const composerHasAttachments = useComposerDraftStore((store) => {
    if (!canAutoBalanceDraft) return false;
    const draft = store.getComposerDraft(composerDraftTarget);
    return (draft?.images.length ?? 0) > 0 || (draft?.files.length ?? 0) > 0;
  });
  const automaticEnvironment = Boolean(
    clientSettingsHydrated &&
    canAutoBalanceDraft &&
    draftThread?.environmentSelection !== "manual" &&
    (!composerHasAttachments || Boolean(draftThread?.loadBalancedEnvironmentId)) &&
    (!draftThread?.branch || draftThread.environmentSelection === "auto") &&
    !draftThread?.worktreePath,
  );
  const referencedThreadContexts = useComposerDraftStore(
    useShallow((store) => {
      if (!automaticEnvironment) return EMPTY_THREAD_CONTEXTS;
      const draft = store.getComposerDraft(composerDraftTarget);
      if (!draft?.threadContexts.length) return EMPTY_THREAD_CONTEXTS;
      // Linked prompts can replace text without pruning stored context records.
      const referenced = new Set(collectInlineContextIds(draft.prompt));
      return draft.threadContexts.filter((record) => referenced.has(record.contextId));
    }),
  );
  const autoUpdateEnvironments = automaticEnvironment
    ? logicalProjectEnvironments.flatMap(({ environmentId }) => {
        const environment = environmentById.get(environmentId);
        return environment ? [environment] : [];
      })
    : EMPTY_AUTO_UPDATE_ENVIRONMENTS;
  const systemComposerBannerItems = useSystemComposerBanners({
    activeEnvironment,
    activeEnvironmentUnavailable,
    activeEnvironmentUnavailableState,
    activeThreadEnvironmentId: activeThread?.environmentId ?? null,
    serverConfig,
    hasMultipleRegisteredEnvironments: environments.length > 1,
    automaticEnvironment,
    autoUpdateEnvironments,
  });
  const launch = useAppLaunch(activeThreadKey ?? "");
  // Closing the last editor tab leaves its unsent chat with the same placeholder model.
  const initialChatWithoutProvider =
    !embedded &&
    (launcherChat ||
      workspaceCompact ||
      !!activeThread?.originApp ||
      !!launch ||
      exploringWithoutAI()) &&
    environmentId === primaryEnvironment?.environmentId &&
    !threadHasStarted(activeThread) &&
    !composerModelSelectionExplicit &&
    multipleModelSelections === null;
  const allProviderEntries = providerInstanceEntriesFor(
    providerStatuses,
    settings,
    activeProject?.id ?? null,
  );
  const checking = allProviderEntries.some(
    (entry) => entry.enabled && entry.snapshot.awaitingFirstCheck,
  );
  const checkTimedOut = useDelayedStatus(environmentId ?? "", checking ? true : null, 15_000);
  const connected = allProviderEntries.filter(
    (entry) =>
      entry.enabled &&
      entry.installed &&
      (entry.snapshot.auth.status === "authenticated" ||
        (entry.snapshot.auth.status === "unknown" &&
          entry.models.length > 0 &&
          isProviderInstancePickerReady(entry))),
  );
  const providerInstanceEntries = initialChatWithoutProvider
    ? connected.filter(isProviderInstancePickerReady)
    : allProviderEntries;
  const composerProviders = initialChatWithoutProvider
    ? providerInstanceEntries.map((entry) => entry.snapshot)
    : providerStatuses;
  const activeThreadModelInstanceId = activeThread?.modelSelection.instanceId;
  const { selectedProviderEntry, requestedDriverKind } = resolveComposerProviderSelection({
    entries: providerInstanceEntries,
    candidateInstanceIds: [
      selectedProviderByThreadId,
      activeRuntime?.providerInstanceId,
      activeThreadModelInstanceId,
      activeProjectDefaultModelSelection?.instanceId,
    ],
    seededInstanceId: composerModelSelectionExplicit
      ? null
      : (selectedProviderByThreadId ?? (isLocalDraftThread ? activeThreadModelInstanceId : null)),
    lockedProvider,
    lockedInstanceId: activeRuntime?.providerInstanceId ?? activeThreadModelInstanceId,
  });
  const selectedProvider = selectedProviderEntry?.driverKind ?? requestedDriverKind;
  const activeProviderInstanceId = selectedProviderEntry?.instanceId ?? null;
  const activeProviderStatus = selectedProviderEntry?.snapshot ?? null;
  const stylePreference = useLauncherChatStyle();
  const activeUsageModel =
    [
      composerModelSelectionApplies ? composerSelectedModelSelection : null,
      activeThread?.modelSelection,
    ].find((selection) => selection?.instanceId === activeProviderInstanceId)?.model ?? null;
  const brandedHeader = launcherChat || (launcherHeader && workspaceCompact);
  const { appearance, showAcp, override } = sidebarAppearance(
    brandedHeader || (!embedded && IS_AGENT_NATIVE && chatTheme === "agent-native" && !themeHalves)
      ? stylePreference
      : "native",
    selectedProvider,
    selectedProviderEntry?.acpRegistryAgentId,
    activeUsageModel ??
      (activeProjectDefaultModelSelection?.instanceId === activeProviderInstanceId
        ? activeProjectDefaultModelSelection.model
        : null),
  );
  const conversationProviderStatus =
    providerStatuses.find((status) => status.instanceId === activeRuntime?.providerInstanceId) ??
    activeProviderStatus;
  const supportsConversationRollback =
    canOperateThread &&
    conversationProviderStatus !== null &&
    conversationProviderStatus.supportsConversationRollback !== false;
  const phase = derivePhase(activeRuntime);
  const serverThreadId = serverThread?.id;
  const serverThreadEnvironmentId = serverThread?.environmentId;
  const setThreadError = makeThreadErrorSetter({
    routeThreadRef,
    routeThreadKey,
    draftId,
    serverThreadRef:
      serverThreadId !== undefined && serverThreadEnvironmentId !== undefined
        ? { threadId: serverThreadId, environmentId: serverThreadEnvironmentId }
        : null,
    setLocalServerErrorsByThreadKey,
    setLocalDraftErrorsByDraftId,
  });
  const {
    pendingApprovals,
    pendingUserInputs,
    activePendingApproval,
    activePendingUserInput,
    activePendingIsResponding,
    respondingRequestIds,
    onRespondToApproval: onRespondToApprovalStable,
    onDismissUserInput: onDismissUserInputStable,
    onSelectActivePendingUserInputOption: onSelectActivePendingUserInputOptionStable,
    onChangeActivePendingUserInputCustomAnswer,
    onAdvanceActivePendingUserInput,
    onAdvanceActivePendingUserInputStable,
    onSubmitActivePendingUserInputAnswer,
    onPreviousActivePendingUserInputQuestion: onPreviousActivePendingUserInputQuestionStable,
  } = usePendingThreadRequests({
    environmentId,
    activeThreadId,
    serverProjection,
    pendingRequests: serverPendingRequests,
    supportsQuestionAttachments,
    composerDraftTarget,
    setComposerDraftPrompt,
    promptRef,
    composerRef,
    setThreadError,
  });
  const [heldApprovalRequestIds, setHeldApprovalRequestIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const onHeldRequestIdsChange = useStableCallback((requestIds: ReadonlySet<string>) => {
    setHeldApprovalRequestIds((current) => (shallow(current, requestIds) ? current : requestIds));
  });
  // Answering an approval or question on any client resumes quota spending, so include it in the key.
  const usageLimitsKey =
    activeProviderInstanceId === null || (isServerThread && activeThread === undefined)
      ? null
      : [
          routeThreadKey,
          activeProviderInstanceId,
          activeThread?.latestRun?.runId ?? "",
          activePendingApproval?.requestId ?? activePendingUserInput?.requestId ?? "",
        ].join(":");
  const {
    banner: usageLimitsBanner,
    offered: providerOffersUsageLimits,
    open: openUsageLimits,
    clearFor: clearUsageLimitsFor,
  } = useUsageLimitsPanel({
    environmentId,
    providerEnvironmentId,
    threadKey: routeThreadKey,
    panelKey: usageLimitsKey,
    providerInstanceId: activeProviderInstanceId,
    model: activeUsageModel,
    providerDriver: activeProviderStatus?.driver ?? null,
    providers: providerStatuses,
    sources: serverConfig?.usageLimitSources ?? EMPTY_USAGE_LIMIT_SOURCES,
  });
  // Updating a queued message saves `/usage-limits` as its text.
  const usageLimitsOffered = providerOffersUsageLimits && !queuedRunEdit.isEditing;
  const {
    beginLocalDispatch,
    resetLocalDispatch,
    localDispatchStartedAt,
    isPreparingWorktree: isLocallyPreparingWorktree,
    isSendBusy,
    localDispatchProviderInstanceId,
    backgroundSubmissionPending,
  } = useLocalDispatchState({
    environmentId,
    threadKey: routeThreadKey,
    activeThread,
    activeLatestRun,
    latestUserMessageId:
      serverProjection?.messages.findLast((message) => message.role === "user")?.id ?? null,
    phase,
    activePendingApproval: activePendingApproval?.requestId ?? null,
    activePendingUserInput: activePendingUserInput?.requestId ?? null,
    threadError,
  });
  const optimisticCompactionMessage = optimisticUserMessages.at(-1);
  const latestServerUserItem = serverConversationRows.findLast(
    (row) => row.item.type === "user_message",
  )?.item;
  const compactRequestIsActive =
    (isSendBusy &&
      optimisticCompactionMessage !== undefined &&
      isCompactCommandMessage(optimisticCompactionMessage)) ||
    (latestServerUserItem?.type === "user_message" &&
      latestServerUserItem.text.trim().toLowerCase() === "/compact" &&
      latestServerUserItem.attachments.length === 0 &&
      latestServerUserItem.runId === activeActivityRun?.runId &&
      !isLatestRunSettled(activeActivityRun, activeRuntime));
  const compactionSettled = serverCompactionRows.some(
    ({ item }) =>
      item.type === "compaction" &&
      item.runId === activeActivityRun?.runId &&
      (item.status === "completed" ||
        item.status === "failed" ||
        item.status === "interrupted" ||
        item.status === "cancelled"),
  );
  const compactionRunning = serverCompactionRows.some(
    ({ item }) =>
      item.type === "compaction" &&
      item.runId !== null &&
      item.runId === activeRuntime?.activeRunId &&
      item.status === "running",
  );
  const compactCommandIsActive = compactRequestIsActive && !compactionSettled;
  const isCompacting =
    (isSendBusy || phase === "connecting" || phase === "running") &&
    (compactionRunning || compactCommandIsActive);
  const steerInput = {
    compactCommandIsActive,
    compactionRunning,
    activeRunId: activeRuntime?.activeRunId,
  };
  // Stop is read from the rows only for a run that could otherwise be steered.
  const steerableUnlessStopped =
    steerInput.activeRunId != null &&
    threadCanSteer(serverProjection, { ...steerInput, stopRequested: false });
  const stopRequestedRunIds = useThreadStructureValue(
    steerableUnlessStopped ? routeThreadDetailRef : null,
    selectStopRequestedRunIds,
  );
  const canSteer = threadCanSteer(serverProjection, {
    ...steerInput,
    stopRequested:
      steerInput.activeRunId != null && stopRequestedRunIds.includes(steerInput.activeRunId),
  });
  const isWorking = deriveTimelineWorking({
    phase,
    isSendBusy,
    isCompacting,
    runlessWorkStartedAt,
  });
  // Of the rows, the snapshot reads only the latest completed compaction.
  const activeContextWindow = deriveLatestContextWindowSnapshot(
    serverCompactionRows,
    activeThreadLiveTokenUsage,
    activeProviderThread,
  );
  const shellBackgroundTasks = shellPendingBackgroundTasks(serverThreadShell);
  const projectedBackgroundTasks = useThreadStructureValue(
    shellBackgroundTasks === null ? routeThreadDetailRef : null,
    selectPendingBackgroundTasks,
  );
  const pendingBackgroundTasks = shellBackgroundTasks ?? projectedBackgroundTasks;
  const backgroundWorkTurnItems = useThreadStructureValue(
    pendingBackgroundTasks.length > 0 ? routeThreadDetailRef : null,
    makeBackgroundWorkTurnItemsSelector(pendingBackgroundTasks),
  );
  const activeWorkStartedAt =
    deriveActiveWorkStartedAt(activeActivityRun, activeRuntime, localDispatchStartedAt) ??
    runlessWorkStartedAt;
  // Until the server has the run, a send shows the provider it is starting, not the thinking brain.
  const dispatchedProviderEntry =
    providerInstanceEntries.find((entry) => entry.instanceId === localDispatchProviderInstanceId) ??
    selectedProviderEntry;
  const dispatchedProviderStartup =
    dispatchedProviderEntry === undefined
      ? null
      : pendingProviderStartup(serverProjection, dispatchedProviderEntry.instanceId);
  const providerStartingRun =
    activeActivityRun?.providerStartingLabelMsg !== undefined
      ? activeActivityRun
      : isSendBusy &&
          dispatchedProviderEntry !== undefined &&
          dispatchedProviderStartup !== null &&
          (activeActivityRun === null || !ACTIVE_RUN_STATUSES.has(activeActivityRun.status))
        ? presentProviderStarting({
            instanceId: dispatchedProviderEntry.instanceId,
            driver: dispatchedProviderEntry.driverKind,
            displayName: dispatchedProviderEntry.snapshot.displayName,
            phase: dispatchedProviderStartup.phase,
          })
        : null;
  const activeRunPreparing = activeActivityRun?.status === "preparing";
  const sendQueuesBehindSetup =
    isServerThread && (activeRunPreparing || activeActivityRun?.status === "starting");
  const [setupQueueSendThreadKey, setSetupQueueSendThreadKey] = useState<string | null>(null);
  const downloadFileAttachment = async (attachment: ChatFileAttachment) => {
    const connection = readPreparedConnection(environmentId);
    if (!connection) {
      toastManager.add({ type: "error", title: gt`The environment is not connected.` });
      return;
    }

    try {
      const url = await resolveFileAttachmentUrl({
        attachment,
        environmentId,
        httpBaseUrl: connection.httpBaseUrl,
        createAssetUrl: createAttachmentAssetUrl,
      });
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = attachment.name;
      anchor.click();
    } catch (error) {
      toastManager.add({
        type: "error",
        title: gt`Could not download ${{ name: attachment.name }}`,
        description: thrownErrorMessage(error, messages) ?? gt`The attachment is unavailable.`,
      });
    }
  };
  const downloadFileAttachmentStable = useStableCallback(downloadFileAttachment);
  const openFileAttachment = (attachment: ChatFileAttachment) => {
    if (activeThreadRef) {
      useRightPanelStore.getState().openAttachment(activeThreadRef, attachment);
      return;
    }
  };
  const openFileAttachmentStable = useStableCallback(openFileAttachment);
  const { timelineAttachmentUrlById } = useAttachmentPreviewHandoff({
    environmentId,
    threadId,
    serverVisibleTurnItems: serverConversationRows,
    handoff: optimisticState.handoff,
    blobPreviews: optimisticBlobPreviews,
    setOptimisticUserMessages: setHeldOptimisticUserMessages,
  });
  const anchoredTimelineMessages = feedbackSubmissions.flatMap((submission) =>
    submission.status === "interrupted"
      ? []
      : [
          { ...codexFeedbackMessage(submission, "user", messages), runId: null },
          { ...codexFeedbackMessage(submission, "assistant", messages), runId: null },
        ],
  );
  const needsChatViewWorkEntries =
    timelineAnchorMessageId !== null || anchoredTimelineMessages.length > 0;
  // ThreadTimeline derives the full work log. ChatView reads work rows, which every tool call
  // replaces, only for scroll anchoring and feedback placement; otherwise it keeps user messages
  // and question cards (for answer folding).
  const workRowsRef = needsChatViewWorkEntries ? routeThreadDetailRef : null;
  const serverWorkRows = useQuietThreadVisibleTurnItems(workRowsRef);
  const serverWorkNodes = useThreadNodes(workRowsRef);
  const timelineEntriesInput = {
    optimisticMessages: optimisticUserMessages,
    anchoredMessages: anchoredTimelineMessages,
    attachmentUrlById: timelineAttachmentUrlById,
    ...(serverProjection === null
      ? {}
      : { attempts: serverProjection.attempts, plans: serverProjection.plans }),
  };
  const serverTimelineRows = needsChatViewWorkEntries
    ? serverWorkRows.filter(isCompleteTurnItemRow)
    : serverConversationRows;
  const serverTimelineEntries = useIncrementalTimelineEntries(activeThreadKey, {
    ...timelineEntriesInput,
    ...(serverProjection === null ? {} : { nodes: serverWorkNodes }),
    visibleTurnItems: serverTimelineRows,
  });
  const draftTimelineEntries = optimisticUserMessages.map(
    (message) =>
      ({
        id: message.id,
        kind: "message",
        createdAt: message.createdAt,
        message,
      }) as const,
  );
  const timelineEntries = isServerThread ? serverTimelineEntries : draftTimelineEntries;
  const readPromptHistory = createPromptHistoryReader({
    threadRef: isServerThread ? routeThreadDetailRef : null,
    entries: timelineEntries,
    renderedRows: serverConversationRows,
  });
  const timelineMessages = timelineEntries.flatMap((entry) =>
    entry.kind === "message" ? [entry.message] : [],
  );
  const hasStreamedTimelineRows = useQuietThreadVisibleTurnItemsValue(
    isServerThread ? routeThreadDetailRef : null,
    hasVisibleRows,
  );
  const timelineEmpty = timelineEntries.length === 0 && !hasStreamedTimelineRows;
  const isAlwaysOnThread = activeThread !== undefined && isAlwaysOnThreadId(activeThread.id);
  const assistantChars = assistantTextLength(timelineMessages);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reports the first streamed assistant text of a send to the client trace, which lives outside React
  useEffect(() => {
    markTurnAssistantText(routeThreadKey, assistantChars);
  }, [assistantChars, routeThreadKey]);
  const displayedTimelineKey = activeThreadKey ?? routeThreadKey;
  const displayedThreadRef = parseScopedThreadKey(displayedTimelineKey);
  const {
    worktreeSetup,
    isPreparingWorktree,
    blocksSend: worktreeSetupBlocksSend,
    retryableRunIds: retryableWorkspacePreparationRunIds,
    begin: beginWorktreeSetup,
    cancel: cancelWorktreeSetup,
    retryPreparation: onRetryWorkspacePreparationStable,
    openSetupTerminal: onOpenWorktreeSetupTerminal,
  } = useWorktreeSetup({
    routeThreadRef,
    ownerKey: draftId ?? routeThreadKey,
    activeThread,
    threadRef: activeThreadRef,
    threadDetailRef: routeThreadDetailRef,
    runs: serverProjection?.runs ?? EMPTY_RUNS,
    activityRun: activeActivityRun,
    localPreparing: isLocallyPreparingWorktree,
    sendQueuesBehindSetup,
    // Include optimistic sends to retire the row before the server echo.
    userMessages: timelineMessages.filter((message) => message.role === "user"),
  });
  const onCancelWorktreeSetupStable = useStableCallback(() => void cancelWorktreeSetup());
  const [dockedDraftHeroThreadKey, setDockedDraftHeroThreadKey] = useState<string | null>(null);
  const [draftGitControlsThreadKey, setDraftGitControlsThreadKey] = useState<string | null>(null);
  const draftHeroDockRequested =
    activeThreadKey !== null && dockedDraftHeroThreadKey === activeThreadKey;
  const buildHero = buildDraft === draftId && timelineEmpty && !isWorking;
  const isDraftHeroState =
    !buildDraft &&
    resolveDraftHeroState({
      isLocalDraftThread,
      hasTimelineEntries: !timelineEmpty,
      isWorking,
      draftHeroDockRequested,
      backgroundSubmissionPending,
      hasWorktreeSetupCard: worktreeSetup !== null,
      appPanelCompact: compactComposer || browserChatBeside,
    });
  const {
    transitionGroupRef: draftHeroTransitionGroupRef,
    composerAnchorRef: draftHeroComposerAnchorRef,
    captureComposerRect: captureDraftHeroComposerRect,
  } = useDraftHeroLayoutTransition(
    isDraftHeroState,
    panelAnimationsActive,
    panelAnimationDurationMs,
  );
  const turnDiffSummaries = useThreadCheckpointSummaries(routeThreadDetailRef);
  // The revert dialog reads only checkpoints, which keep their identity through tool updates.
  const checkpoints = serverProjection?.checkpoints;
  const checkpointScopes = serverProjection?.checkpointScopes;
  const availableRevertTurnCounts = deriveAvailableRevertTurnCounts(serverProjection);
  const threadStartCheckpointAvailable = useThreadStructureValue(
    routeThreadDetailRef,
    serverThreadHistory.hasMoreHistory
      ? selectThreadStartCheckpointInPagedHistory
      : selectThreadStartCheckpointInFullHistory,
  );

  const gitStatusCwd = activeThread?.worktreePath ?? gitCwd;
  const gitStatusAtom =
    gitStatusCwd === null
      ? null
      : vcsEnvironment.status({
          environmentId,
          input: { cwd: gitStatusCwd },
        });
  // The mutation id changes with each finished tool; its readers subscribe to it themselves.
  const workspaceVisit = useWorkspaceVisit({
    threadKey: activeThreadKey,
    detailRef: routeThreadDetailRef,
    // A running thread can change the workspace after this visit's reads began.
    unloaded:
      routeThreadDetailRef !== null &&
      threadStatus !== "live" &&
      threadStatus !== "deleted" &&
      !threadRuntimeIsActive(serverThreadShell?.runtime),
  });
  const threadWorkspace = { detailRef: routeThreadDetailRef, visit: workspaceVisit };
  const gitStatusQuery = {
    data: useThreadChatGitStatus(environmentId, gitStatusCwd, threadWorkspace),
    refresh: useEnvironmentQueryRefresh(gitStatusAtom).refresh,
  };
  // A checkout, reset or pull changes files without a workspace mutation, so Files also keys on
  // Git's HEAD commit, or on its branch from a server that does not send the commit.
  const filesHead = gitStatusQuery.data?.headSha ?? gitStatusQuery.data?.refName ?? null;
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const backgroundThread = use(BackgroundThreadContext);
  const ownerDocument = view.document;
  const scriptKeybindings =
    environmentById.get(environmentId)?.serverConfig?.keybindings ?? DEFAULT_RESOLVED_KEYBINDINGS;
  const openInEnvironmentId = activeThread?.environmentId ?? environmentId;
  const availableEditors =
    environmentById.get(openInEnvironmentId)?.serverConfig?.availableEditors ?? [];
  const hostEnvironmentId = useAtomValue(hostEnvironmentIdAtom);
  const remoteOpenState = useRemoteOpenState(openInEnvironmentId);
  const showOpenInPicker = shouldShowOpenInPicker({
    activeProjectName: activeProject?.title,
    activeThreadEnvironmentId: openInEnvironmentId,
    primaryEnvironmentId: primaryEnvironment?.environmentId ?? null,
    hostEnvironmentId,
    remoteOpenMode: remoteOpenState.mode,
  });
  useOpenFavoriteEditorShortcut({
    enabled: showOpenInPicker && !backgroundThread,
    environmentId: openInEnvironmentId,
    keybindings,
    availableEditors,
    openInCwd: gitCwd,
  });
  const manualCompactionProviderAvailable = hasAvailableCompactionProvider({
    providers: providerInstanceEntries,
    driverKind: selectedProvider,
    instanceId: activeProviderInstanceId,
    lockedInstanceId: lockedProvider
      ? (activeRuntime?.providerInstanceId ?? activeThread?.modelSelection.instanceId ?? null)
      : null,
  });
  const [resumeCompactionPermanentlyDismissed, setResumeCompactionPermanentlyDismissed] =
    useLocalStorage(
      `t3code:resume-compaction-dismissed:${environmentId}:${activeProviderInstanceId ?? "claudeAgent"}`,
      false,
      Schema.Boolean,
    );
  const nativeResumeCompactionDismissed = hasDismissedResumeCompaction(
    (serverProjection?.runtimeRequests ?? [])
      .filter((request) => request.kind === "user_input" && request.status === "resolved")
      .map((request) => ({
        kind: "user-input.resolved",
        payload: { answers: request.answers },
      })),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- persists the server-reported resume compaction dismissal to localStorage
  useEffect(() => {
    if (nativeResumeCompactionDismissed && !resumeCompactionPermanentlyDismissed) {
      setResumeCompactionPermanentlyDismissed(true);
    }
  }, [
    nativeResumeCompactionDismissed,
    resumeCompactionPermanentlyDismissed,
    setResumeCompactionPermanentlyDismissed,
  ]);
  const [dismissedFallbackWindow, setDismissedFallbackWindow] = useLocalStorage(
    `t3code:fallback-notice-dismissed:${environmentId}`,
    null,
    DismissedFallbackWindowSchema,
  );
  const providerStatusDismissalKey = getProviderStatusDismissalKey(
    providerEnvironmentId,
    activeProviderStatus,
  );
  const providerStatusDismissed = useProviderStatusBannerDismissed(providerStatusDismissalKey);
  const visibleProviderStatus =
    !installTurn && shouldShowProviderStatusBanner(activeProviderStatus, providerStatusDismissed)
      ? activeProviderStatus
      : null;
  const hasTimelineTopBanner = Boolean(timelineThreadError) || visibleProviderStatus !== null;
  const activeProjectCwd = activeProject?.workspaceRoot ?? null;
  const activeThreadWorktreePath = activeThread?.worktreePath ?? null;
  const activeWorkspaceRoot = activeThreadWorktreePath ?? activeProjectCwd ?? undefined;
  const activeTerminalLaunchContext =
    terminalUiLaunchContext?.threadId === activeThreadId ? terminalUiLaunchContext : null;
  const liveIsGitRepo = gitStatusQuery.data?.isRepo;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- records live git repo status in the session cache read while the status query is unavailable
  useEffect(() => {
    if (gitStatusCwd !== null && liveIsGitRepo !== undefined) {
      rememberCheckoutIsRepo(environmentId, gitStatusCwd, liveIsGitRepo);
    }
  }, [environmentId, gitStatusCwd, liveIsGitRepo]);
  const knownIsGitRepo = liveIsGitRepo ?? recallCheckoutIsRepo(environmentId, gitStatusCwd);
  const isGitRepo = knownIsGitRepo ?? true;
  // A plain folder holding tracked repositories has turn diffs without being a Git repository.
  const diffAvailable =
    isGitRepo ||
    (activeProject?.trackedFolders?.length ?? 0) > 0 ||
    turnDiffSummaries.some((summary) => summary.repositories !== undefined);
  // Provider-native subagents cannot take messages; approvals and questions go to the top-level parent.
  const showProviderSubagentBar = isProviderSubagent;
  const composerMounted = !showProviderSubagentBar;
  const providerSubagentModels = selectedProviderEntry?.models ?? EMPTY_PROVIDER_MODELS;
  // Providers can report dated model ids or aliases.
  const providerSubagentModelSlug = selectedProviderEntry
    ? resolveSelectableModel(
        selectedProviderEntry.driverKind,
        activeThread?.modelSelection.model,
        providerSubagentModels,
      )
    : null;
  const providerSubagentCatalogModel = providerSubagentModels.find(
    (model) => model.slug === providerSubagentModelSlug,
  );
  const providerSubagentModelLabel = providerSubagentCatalogModel
    ? getTriggerDisplayModelName(providerSubagentCatalogModel, selectedProviderEntry?.driverKind)
    : formatModelSlugName(activeThread?.modelSelection.model ?? "");
  const providerSubagentEffortLabel =
    activeThread === undefined
      ? null
      : formatModelSelectionEffort(
          activeThread.modelSelection,
          providerSubagentModels,
          reportedModelSelection,
        );
  const terminalShortcutLabelOptions = {
    context: {
      terminalFocus: true,
      terminalOpen: Boolean(terminalUiState.terminalOpen),
    },
  };
  const toggleTerminalShortcutLabel = shortcutLabelForCommand(
    keybindings,
    "terminal.toggle",
    terminalShortcutLabelOptions,
  );
  const splitTerminalShortcutLabel = shortcutLabelForCommand(
    keybindings,
    "terminal.split",
    terminalShortcutLabelOptions,
  );
  const splitTerminalVerticalShortcutLabel = shortcutLabelForCommand(
    keybindings,
    "terminal.splitVertical",
    terminalShortcutLabelOptions,
  );
  const newTerminalShortcutLabel = shortcutLabelForCommand(
    keybindings,
    "terminal.new",
    terminalShortcutLabelOptions,
  );
  const closeTerminalShortcutLabel = shortcutLabelForCommand(
    keybindings,
    "terminal.close",
    terminalShortcutLabelOptions,
  );

  const {
    needsLoadBalancing,
    loadBalancing,
    refreshBeforeSend,
    onAutoEnvironmentStable,
    autoEnvironmentLabel,
    isEnvironmentChanging,
    readPendingEnvironmentChange,
    onEnvironmentChangeStable,
  } = useDraftEnvironmentRouting({
    draftId,
    draftThread,
    envLocked: machineLocked,
    automaticEnvironment,
    logicalProjectEnvironments,
    environmentById,
    providersByEnvironment,
    loadBalancingSettings,
    referencedThreadContexts,
    activeProviderInstanceId,
    selectedProvider,
    composerHasAttachments,
    activeProjectKey,
    activeProjectIsScratch,
    projectGroupingSettings,
    sendInFlightRef,
  });

  const { focusComposer: focusComposerStable, scheduleComposerFocus: scheduleComposerFocusStable } =
    useComposerFocus(composerRef);
  const canInterruptRunningThread =
    canOperateThread && deriveCanInterruptRunningThread(activeThread !== undefined, activeRuntime);
  const onInterrupt = async () => {
    if (
      !activeThread ||
      !readEnvironmentScope(activeThread.environmentId, AuthOrchestrationOperateScope)
    )
      return;
    const result = await interruptThreadTurn({
      environmentId,
      input: { threadId: activeThread.id },
    });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      setThreadError(
        activeThread.id,
        thrownErrorMessage(error, messages) ?? gt`Failed to interrupt the current turn.`,
      );
    }
  };
  const onInterruptStable = useStableCallback(onInterrupt);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- window listener for the desktop snapshot event that focuses the composer
  useEffect(
    () => (embedded || poppedOut ? undefined : subscribeSnapShotComposerFocus(focusComposerStable)),
    [embedded, poppedOut, focusComposerStable],
  );
  const insertArtifactTemplate = (template: CodexArtifactTemplate) => {
    const composer = composerRef.current;
    if (!composer) return;

    const currentDraft = composer.getSendContext().prompt;
    const prompt = codexArtifactTemplatePromptToAppend(currentDraft, template);
    if (prompt !== null && !composer.insertTextAtEnd(prompt, { ensureLeadingBoundary: true })) {
      toastManager.add({
        type: "error",
        title: gt`Unable to add to chat`,
        description: gt`The composer is busy; try again once it is ready.`,
      });
      return;
    }
    scheduleComposerFocusStable();
  };
  const insertArtifactTemplateStable = useStableCallback(insertArtifactTemplate);
  const sendAppMessage = async (
    text: string,
    target?: ScopedThreadRef,
    context?: OrchestrationMessageContext,
  ) => {
    if (!isServerThread || activeThreadId === null) {
      if (target === undefined) throw new Error(gt`Messages from apps need a started thread.`);
    }
    const result = await startThreadTurn({
      environmentId: target?.environmentId ?? environmentId,
      input: {
        threadId: target?.threadId ?? activeThreadId!,
        message: {
          messageId: newMessageId(),
          role: "user",
          text,
          attachments: [],
          ...(context === undefined ? {} : { context }),
        },
        runtimeMode,
        interactionMode: DEFAULT_INTERACTION_MODE,
        dispatchMode: "queue",
      },
    });
    if (result._tag === "Failure") {
      const error = squashAtomCommandFailure(result);
      throw error instanceof Error ? error : new Error(gt`Could not send the app's message.`);
    }
  };
  const sendAppMessageStable = useStableCallback(sendAppMessage);
  const queuedRunsControlRef = useRef<QueuedRunsControlHandle>(null);
  const steerNextQueuedMessage = (repeat = false) =>
    routeKind !== "draft" && queuedRunsControlRef.current?.steerNext(repeat) === true;
  const steerNextQueuedMessageStable = useStableCallback(steerNextQueuedMessage);

  const {
    activatePanelTerminalStable,
    addTerminalContextToDraftStable,
    addTerminalSurfaceStable,
    closePanelTerminalStable,
    lastInvokedScriptByProjectId,
    runProjectScriptStable,
    runShellCommandStable,
    setTerminalOpenStable,
    splitPanelTerminalStable,
    splitPanelTerminalVerticalStable,
    toggleTerminalVisibilityStable,
    shortcuts: terminalShortcuts,
  } = useChatTerminalActions({
    environmentId,
    composerRef,
    terminalUiState,
    activeThread,
    activeThreadId,
    activeThreadRef,
    activeProject,
    activeRightPanelSurface,
    runningTerminalIds,
    activeServerOrderedTerminalIds,
    activeTerminalLabelsById,
    panelTerminalIds,
    canReuseTerminal,
    gitCwd,
    setTerminalUiLaunchContext,
    setThreadError,
  });
  const {
    saveProjectScript: saveProjectScriptStable,
    updateProjectScript: updateProjectScriptStable,
    deleteProjectScript: deleteProjectScriptStable,
  } = useProjectScriptEditing({
    environmentId,
    project: activeProject,
    settings,
  });
  const canOperatePreview = useEnvironmentScope(
    activeThreadRef?.environmentId ?? null,
    AuthPreviewOperateScope,
  );
  const shownPreviewMiniPlayer =
    activeThreadRef &&
    activePreviewMiniPlayer &&
    previewMiniPlayerVisible &&
    (activePreviewMiniPlayer.source.kind === "device" || canOperatePreview)
      ? activePreviewMiniPlayer
      : null;
  const canvasPreview = useThreadPreviewCanvasSource(activeThreadRef, shownPreviewMiniPlayer);
  const detailsCardThread = embedded || isElectron || launcherHeader ? null : activeThreadRef;
  const threadPanelInlineOpen = useRightPanelStore((state) =>
    selectThreadPanelOpen(state.threadPanelVisibilityByThreadKey, detailsCardThread, "inline"),
  );
  // Selects only the mode, so canvas resizes rerender the chat view only when the
  // card switches presentation.
  const threadPanelPresentation = useStore(
    chatCanvasStore,
    (state) =>
      resolveChatCanvasModel({
        measurements: selectCanvasMeasurements(state, rightPanelOpen),
        detailsCardMeasurement: state.detailsCardMeasurement,
        threadRef: detailsCardThread,
        preview: canvasPreview,
        detailsCardInlineOpen: threadPanelInlineOpen,
      }).detailsCardMode,
  );
  const threadPanelOpen = useRightPanelStore((state) =>
    selectThreadPanelOpen(
      state.threadPanelVisibilityByThreadKey,
      activeThreadRef,
      threadPanelPresentation,
    ),
  );
  const supportsThreadPullRequests = serverConfig !== null;
  const visiblePullRequests = visibleThreadPullRequests(
    (activeThreadShell ?? activeThread)?.pullRequests ?? [],
  );
  const visiblePullRequestCount = visiblePullRequests.length;
  const pullRequestsSurfaceAvailable =
    isServerThread && supportsThreadPullRequests && visiblePullRequestCount > 0;
  const linkedItemsSurfaceAvailable =
    pullRequestsSurfaceAvailable ||
    (isServerThread && (activeThreadShell?.issues?.length ?? 0) > 0);
  const { eligible: projectedSubagents, rolledBackOnlyChildThreadIds } =
    partitionProjectionSubagents(serverProjection);
  const pendingSubagentTasks = (activeThreadShell?.pendingBackgroundTasks ?? []).flatMap((task) =>
    task.kind === "subagent" ? [task] : [],
  );
  const subagentsOwnerRef = isServerThread && !embedded ? activeThreadRef : null;
  const rawChildSubagentShells = useDescendantSubagentShells(subagentsOwnerRef);
  const subagentChildShellsComplete = useSubagentChildShellsComplete(subagentsOwnerRef);
  const childSubagentShells = filterNonRolledBackSubagentShells(
    rawChildSubagentShells,
    rolledBackOnlyChildThreadIds,
  );
  const reopenedRemoteTasks = useReopenedRemoteTasks(subagentsOwnerRef);
  const hasActiveSubagents = hasActiveFamilySubagents({
    projectedSubagents,
    pendingSubagentTasks,
    runningSubagentCount: activeThreadShell?.runningSubagentCount ?? 0,
    childSubagentShells,
    reopenedRemoteTaskIds: reopenedRemoteTasks,
  });
  const subagentsSurfaceAvailable =
    isServerThread &&
    activeThreadId !== null &&
    (pendingSubagentTasks.length > 0 ||
      (activeThreadShell?.runningSubagentCount ?? 0) > 0 ||
      hasAnyThreadSubagents({
        currentThreadId: activeThreadId,
        projection: serverProjection,
        shells: childSubagentShells,
        childShellsComplete: subagentChildShellsComplete,
      }));
  // Built only from hook outputs that keep their identity, so the compiler reuses the map and
  // timeline rows skip a render each time this view does.
  let subagentRequests: ReadonlyMap<ThreadId, "approval" | "user_input"> | undefined;
  if (rawChildSubagentShells.length > 0) {
    const runs = serverProjection?.runs;
    const subagents = serverProjection?.subagents;
    const rolledBack = partitionProjectionSubagents(
      runs && subagents ? { runs, subagents } : null,
    ).rolledBackOnlyChildThreadIds;
    const next = new Map<ThreadId, "approval" | "user_input">();
    for (const shell of filterNonRolledBackSubagentShells(rawChildSubagentShells, rolledBack)) {
      const request = subagentRequest(shell);
      if (request) next.set(shell.id, request);
    }
    if (next.size > 0) subagentRequests = next;
  }
  const subagentsTabStatus = [...(subagentRequests?.values() ?? [])].includes("approval")
    ? ("approval" as const)
    : subagentRequests !== undefined
      ? ("user_input" as const)
      : hasActiveSubagents
        ? ("running" as const)
        : null;
  const proactiveSubagents =
    isServerThread && !embedded
      ? deriveProactiveSubagentsKey({
          subagents: projectedSubagents,
          childSubagentShells,
          reopenedRemoteTaskIds: reopenedRemoteTasks,
        })
      : { key: null, activeKey: null };
  // The thread's own change request, placed against the project it belongs to. Without a
  // project there is nothing to resolve it against, so the caller falls back to the browser.
  const activeProjectRepository = sourceControlClients.repositorySelector(
    activeProject?.repositoryIdentity,
  );
  const {
    linked: linkedThreadPullRequest,
    linkedKey: linkedThreadPullRequestKey,
    hasDetail: hasLinkedPullRequestDetail,
  } = useThreadLinkedPullRequest({
    serverThreadRef: isServerThread ? activeThreadRef : null,
    environmentId: activeThreadRef?.environmentId ?? null,
    persisted: isServerThread
      ? (activeThreadShell?.linkedPullRequest ?? activeThread?.linkedPullRequest ?? null)
      : (activeThread?.linkedPullRequest ?? null),
    projectId: activeProject?.id ?? null,
    projectRepository: activeProjectRepository,
    threadBranch: activeThread?.branch ?? null,
    gitStatus: gitStatusQuery.data ?? null,
  });
  const proactivePullRequestsKey = pullRequestsSurfaceAvailable
    ? JSON.stringify(
        visiblePullRequests.map((link) => [link.host, link.repository, link.number]).sort(),
      )
    : linkedThreadPullRequestKey;
  const activeRunningTurnId = activeRuntime?.activeRunId ?? null;
  useProactivePanels({
    threadRef: isServerThread && !embedded ? activeThreadRef : null,
    enabled: settings.proactivePanelsEnabled && !shouldUsePlanSidebarSheet && !embedded,
    poppedOut,
    settingsHydrated: clientSettingsHydrated,
    threadDetailLoading,
    runningTurnId: activeRunningTurnId,
    latestRun: activeLatestRun,
    latestRunSettled,
    turnDiffSummaries,
    isGitRepo: gitStatusQuery.data?.isRepo,
    linkedPullRequest: linkedThreadPullRequest,
    hasLinkedPullRequestDetail,
    pullRequestsKey: proactivePullRequestsKey,
    pullRequestsCapabilityKnown,
    supportsPullRequests,
    pullRequestsSurfaceAvailable,
    visiblePullRequestCount,
    subagentsKey: proactiveSubagents.key,
    activeSubagentsKey: proactiveSubagents.activeKey,
    hasActiveSubagents,
    onDiffPanelOpen,
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- consumes a pending maximize request from the right panel store once the panel can maximize
  useEffect(() => {
    if (!canMaximizeRightPanel) return;
    if (useRightPanelStore.getState().consumeMaximizeRequest(routeThreadRef)) {
      useRightPanelStore.getState().setMaximized(routeThreadRef, true);
    }
  }, [canMaximizeRightPanel, routeThreadRef]);
  const {
    closeSurface: closeRightPanelSurface,
    closeSelectedSurfaces: closeSelectedRightPanelSurfaces,
    closeOtherSurfaces: closeOtherRightPanelSurfacesStable,
    closeSurfacesToRight: closeRightPanelSurfacesToRightStable,
    closeAllSurfaces: closeAllRightPanelSurfacesStable,
  } = useRightPanelSurfaceClose({
    threadRef: activeThreadRef,
    terminalLabelsById: activeTerminalLabelsById,
  });
  const closeRightPanelSurfaceStable = closeRightPanelSurface;
  const persistThreadSettingsForNextTurn = async (input: {
    threadId: ThreadId;
    createdAt: string;
    branch?: string;
    runtimeMode: RuntimeMode;
    interactionMode: ProviderInteractionMode;
  }): Promise<AtomCommandResult<void, unknown>> => {
    if (!serverThread) {
      return AsyncResult.success(undefined);
    }

    let result: AtomCommandResult<void, unknown> = AsyncResult.success(undefined);
    const metadataUpdate = resolveThreadMetadataUpdateForNextTurn({
      currentModelSelection: serverThread.modelSelection,
      currentBranch: serverThread.branch,
      ...(input.branch ? { nextBranch: input.branch } : {}),
    });
    if (metadataUpdate) {
      result = mapAtomCommandResult(
        await updateThreadMetadata({
          environmentId,
          input: {
            threadId: input.threadId,
            ...metadataUpdate,
          },
        }),
        () => undefined,
      );
      if (result._tag === "Failure") {
        return result;
      }
    }

    if (input.runtimeMode !== serverThread.runtimeMode) {
      result = mapAtomCommandResult(
        await setThreadRuntimeMode({
          environmentId,
          input: {
            threadId: input.threadId,
            runtimeMode: input.runtimeMode,
            createdAt: input.createdAt,
          },
        }),
        () => undefined,
      );
      if (result._tag === "Failure") {
        return result;
      }
    }

    if (input.interactionMode !== serverThread.interactionMode) {
      result = mapAtomCommandResult(
        await setThreadInteractionMode({
          environmentId,
          input: {
            threadId: input.threadId,
            interactionMode: input.interactionMode,
            createdAt: input.createdAt,
          },
        }),
        () => undefined,
      );
    }
    return result;
  };

  const {
    showScrollToBottom,
    timelineLiveFollowEnabled,
    onComposerPageScrollKeyDownStable,
    onComposerPageScrollKeyUpStable,
    onComposerPageScrollReleaseStable,
    scrollToEnd,
    onTimelineAnchorReadyStable,
    onTimelineAnchorSizeChangedStable,
    onTimelineFooterGrowStable,
    onIsAtEndChangeStable,
    anchorNewTurn,
    attachTimelineViewport,
    attachComposerOverlay: attachFollowComposerOverlay,
  } = useTimelineFollow({
    legendListRef,
    loadOldestHistory: serverThreadHistory.hasMoreHistory ? loadOldestTimelineHistory : undefined,
    composerTimelineInset,
    routeThreadKey,
    activeThreadKey,
    isServerThread,
    detailLoaded: serverProjection !== null,
    conversationRows: serverConversationRows,
    workRows: serverWorkRows,
    threadStatus,
    activeActivityRun,
    activeRunningTurnId,
    timelineEntries,
    timelineAnchorMessageId,
    setTimelineAnchor,
  });

  const workspaceApp = useWorkspaceApp();
  const workspaceAppMode = useWorkspaceAppMode();
  // A cold restore can select a different tab or leave the app pane closed.
  // The original launch still owns the empty thread's provisional title.
  const launchedName =
    launch &&
    ("workspace" in launch
      ? launch.workspace.displayName
      : editors.find((editor) => editor.id === launch.editor)?.name);
  const appChatName =
    launchedName ??
    resolveOriginAppLabel(workspaceAppEntryList, activeThread?.originApp)?.displayName ??
    (brandedHeader ? (appTabs?.name ?? workspaceApp?.displayName) : undefined);
  const reopenAppKey = useThreadReopenApp(activeThreadKey, activeThread?.originApp);
  useFocusComposerOnThreadOpen(
    activeThreadRef,
    workspaceLayoutElement,
    !embedded && !(workspaceApp && workspaceAppMode === "fullPage"),
    terminalUiState.terminalOpen,
    isCoarsePointer ? ignoreComposerFocus : focusComposerStable,
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- window focus listener that refocuses the composer after the window regains focus on a fine pointer
  useEffect(() => {
    if (
      embedded ||
      !activeThread?.id ||
      terminalUiState.terminalOpen ||
      isMobileViewport ||
      isCoarsePointer
    ) {
      return;
    }
    let frame: number | null = null;
    const doc = view.document;
    let focusedOnBlur = doc.activeElement;
    const onWindowBlur = () => {
      focusedOnBlur = doc.activeElement;
    };
    const onWindowFocus = () => {
      if (frame !== null) window.cancelAnimationFrame(frame);
      // Wait an extra frame after window focus so the composer treats focus as an expansion request.
      frame = window.requestAnimationFrame(() => {
        frame = window.requestAnimationFrame(() => {
          frame = null;
          if (doc.fullscreenElement) return;
          if (doc.querySelector("[data-mcp-app-fullscreen]") !== null) return;
          // An open app owns the keyboard on window return unless the composer already had it.
          if (workspaceAppHoldsKeyboard()) return;
          // Tab in from the browser toolbar focuses a new control; switching windows back
          // restores the old one, which still yields to the composer.
          const active = doc.activeElement;
          if (active !== focusedOnBlur && active?.matches(":focus-visible")) return;
          if (
            !isInSideChatPane(doc.activeElement) &&
            shouldRefocusComposerOnWindowFocus(doc.activeElement, doc.getSelection())
          ) {
            focusComposerStable();
          }
        });
      });
    };
    view.addEventListener("blur", onWindowBlur);
    view.addEventListener("focus", onWindowFocus);
    return () => {
      view.removeEventListener("blur", onWindowBlur);
      view.removeEventListener("focus", onWindowFocus);
      if (frame !== null) window.cancelAnimationFrame(frame);
    };
  }, [
    activeThread?.id,
    embedded,
    focusComposerStable,
    isCoarsePointer,
    isMobileViewport,
    terminalUiState.terminalOpen,
    view,
  ]);

  const activeWorktreePath = activeThread?.worktreePath ?? null;
  const derivedEnvMode: DraftThreadEnvMode = resolveEffectiveEnvMode({
    activeWorktreePath,
    hasServerThread: isServerThread,
    draftThreadEnvMode: isLocalDraftThread ? draftThread?.envMode : undefined,
    preparingWorktree: isPreparingWorktree,
  });
  const canOverrideServerThreadEnvMode = Boolean(
    isServerThread &&
    activeThread &&
    activeMessageCount === 0 &&
    activeThread.worktreePath === null &&
    !workspaceLocked,
  );
  if (
    !canOverrideServerThreadEnvMode &&
    (pendingServerThreadEnvModeEntry !== null || pendingServerThreadBranchEntry !== null)
  ) {
    setPendingServerThreadEnvModeEntry(null);
    setPendingServerThreadBranchEntry(null);
  }
  const pendingServerThreadEnvMode =
    pendingServerThreadEnvModeEntry !== null &&
    pendingServerThreadEnvModeEntry.threadId === activeThread?.id
      ? pendingServerThreadEnvModeEntry.mode
      : null;
  const pendingServerThreadBranchEntryForThread =
    pendingServerThreadBranchEntry?.threadId === activeThread?.id
      ? pendingServerThreadBranchEntry
      : null;
  // Read here so the compiler caches the setter on the id alone: activeThreadId sits behind hook calls and the
  // thread object changes with every update, either of which rebuilds the details panel and overlay hosts.
  // The closure, not a stable wrapper: a checkout resolving after a thread switch must write its own thread.
  const pendingBranchThreadId = activeThread?.id ?? null;
  const setPendingServerThreadBranch = (branch: string | null) => {
    if (pendingBranchThreadId !== null) {
      setPendingServerThreadBranchEntry({ threadId: pendingBranchThreadId, branch });
    }
  };
  const envMode: DraftThreadEnvMode = canOverrideServerThreadEnvMode
    ? (pendingServerThreadEnvMode ?? draftThread?.envMode ?? derivedEnvMode)
    : derivedEnvMode;
  const activeThreadBranch =
    canOverrideServerThreadEnvMode && pendingServerThreadBranchEntryForThread !== null
      ? pendingServerThreadBranchEntryForThread.branch
      : (activeThread?.branch ?? null);
  const startFromOrigin = isLocalDraftThread
    ? (draftThread?.startFromOrigin ?? false)
    : canOverrideServerThreadEnvMode
      ? (pendingServerThreadStartFromOriginByThreadId[activeThread?.id ?? ""] ??
        activeProjectSettings.settings.newWorktreesStartFromOrigin)
      : false;
  const worktreeRepositoryChoices = useWorktreeRepositoryChoices(activeProject, {
    revalidateOnReturn: isLocalDraftThread || canOverrideServerThreadEnvMode,
  });
  const workspaceModesOffered = offersWorkspaceModes({
    isScratchProject: activeProjectIsScratch,
    isGitRepo,
    tracksGitRepositories: worktreeRepositoryChoices.tracksGitRepositories,
  });
  const showComposerContextStrip =
    !embedded &&
    shouldShowComposerContextStrip({
      isDraftHeroState,
      persistInActiveThreads: settings.persistComposerContextStrip,
      hasActiveProject: activeProject !== null && !showProviderSubagentBar,
      workspaceModesOffered,
      showEnvironmentIndicator: showComposerEnvironmentIndicator,
    });
  const rememberedWorktreeRepositories = useRememberedWorktreeRepositories(activeProject ?? null);
  const sendEnvMode = resolveSendEnvMode({
    requestedEnvMode: envMode,
    isGitRepo,
    tracksGitRepositories: worktreeRepositoryChoices.tracksGitRepositories,
  });
  const prepareWorktreeOnEdit = useStableCallback(() => {
    if (!isLocalDraftThread || sendEnvMode !== "worktree" || activeWorktreePath) return;
    createWorktreeWhileTyping(
      appAtomRegistry,
      vcsEnvironment,
      serverConfig,
      activeProject,
      activeThreadBranch,
      startFromOrigin,
    );
  });
  // Only a new thread's draft holds a choice; anything else leaves it to the server's default.
  const worktreeRepositories = resolveWorktreeRepositorySelection({
    choices: worktreeRepositoryChoices.choices,
    chosen: isLocalDraftThread
      ? (draftThread?.worktreeRepositories ?? rememberedWorktreeRepositories)
      : undefined,
  }).strategyRepositories;
  const localCheckoutBranchMismatch = isServerThread
    ? resolveLocalCheckoutBranchMismatch({
        effectiveEnvMode: envMode,
        activeWorktreePath,
        activeThreadBranch,
        currentGitBranch: gitStatusQuery.data?.refName ?? null,
      })
    : null;
  const publishComposerOverlayHeight = (height: number) => {
    const nextHeight = Math.ceil(height);
    if (nextHeight <= 0) return;
    if (composerTimelineInsetRef.current !== nextHeight) {
      composerTimelineInsetRef.current = nextHeight;
      setComposerTimelineInset(nextHeight);
    }
    // Reserve the expanded composer height for the terminal drawer and empty placeholder.
    // Keep it while the mobile strip collapses, but allow growth from approvals or tasks.
    // A hero overlay fills the pane, so reserve only its stack.
    const stack = composerOverlayElement?.querySelector<HTMLElement>(
      '[data-chat-composer-stack="true"]',
    );
    const expandedComposerHeight =
      isDraftHeroState && stack ? Math.ceil(stack.getBoundingClientRect().height) : nextHeight;
    const mobileCollapsed = Boolean(
      stack?.querySelector('[data-chat-composer-mobile-collapsed="true"]'),
    );
    if (!mobileCollapsed) composerExpandedHeightRef.current = expandedComposerHeight;
    const reservedHeight = Math.max(composerExpandedHeightRef.current, expandedComposerHeight);
    if (composerReservedHeightRef.current !== reservedHeight) {
      composerReservedHeightRef.current = reservedHeight;
      setComposerReservedHeight(reservedHeight);
    }
    const mainSurface = composerOverlayElement?.querySelector<HTMLElement>(
      '[data-chat-composer-main-surface="true"]',
    );
    const button =
      composerOverlayElement?.parentElement?.querySelector<HTMLElement>("[data-scroll-to-end]");
    const clearance =
      composerOverlayElement && mainSurface && button
        ? resolveScrollToEndClearance({
            overlayHeight: nextHeight,
            mainSurfaceTop: mainSurface.getBoundingClientRect().top,
            button: button.getBoundingClientRect(),
            attachments: Array.from(
              composerOverlayElement.querySelectorAll<HTMLElement>(
                '[data-composer-banner-surface="attached"]',
              ),
              (element) => element.getBoundingClientRect(),
            ),
          })
        : nextHeight;
    setScrollToEndClearance(clearance);
  };
  const publishComposerOverlayHeightStable = useStableCallback(publishComposerOverlayHeight);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures the composer overlay element before paint for a new thread or composer mount
  useLayoutEffect(() => {
    if (!composerOverlayElement) return;
    composerTimelineInsetRef.current = 0;
    composerReservedHeightRef.current = 0;
    composerExpandedHeightRef.current = 0;
    publishComposerOverlayHeightStable(composerOverlayElement.getBoundingClientRect().height);
  }, [
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- A thread switch or a composer mount/unmount must re-measure the overlay for the new timeline.
    activeThreadKey,
    composerMounted,
    composerOverlayElement,
    publishComposerOverlayHeightStable,
  ]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- observes the composer overlay element's size before paint and publishes its height
  useLayoutEffect(() => {
    if (!composerOverlayElement) return;

    const updateHeight = () => {
      publishComposerOverlayHeightStable(composerOverlayElement.getBoundingClientRect().height);
    };

    updateHeight();
    // The hero overlay fills the pane, so the composer's own growth only shows on its stack.
    const stack = isDraftHeroState
      ? composerOverlayElement.querySelector<HTMLElement>('[data-chat-composer-stack="true"]')
      : null;
    return observeResize(
      stack ? [composerOverlayElement, stack] : composerOverlayElement,
      updateHeight,
    );
  }, [
    composerOverlayElement,
    isDraftHeroState,
    publishComposerOverlayHeightStable,
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- The scroll-to-bottom button changes the overlay's height without resizing the observed node first.
    showScrollToBottom,
  ]);
  const readActiveThreadReferenceCopyTarget = useActiveCopyReferenceReader({
    panelRef: embedded ? null : activeThreadRef,
    workspaceRoot: gitCwd ?? activeProjectCwd ?? null,
    thread:
      activeThreadRef === null || !isServerThread
        ? null
        : {
            threadRef: activeThreadRef,
            title: activeThread?.title ?? "",
            pullRequests: activeThread?.pullRequests,
            linkedPullRequestUrl: linkedThreadPullRequest?.url ?? null,
          },
  });
  const copyActiveThreadReference = () => {
    const target = readActiveThreadReferenceCopyTarget();
    if (target === null) return;
    void copyActiveReference(target, { notifySuccess: true });
  };
  const copyActiveThreadReferenceStable = useStableCallback(copyActiveThreadReference);
  const pullRequestPanelTarget = activeThread
    ? threadPullRequestPanelTarget({
        projectId: activeThread.projectId,
        pullRequests: visiblePullRequests,
        linkedPullRequest: linkedThreadPullRequest,
        branchPullRequest: activeThreadShell?.branchPullRequest ?? activeThread.branchPullRequest,
      })
    : null;
  const {
    activateRightPanelSurfaceStable,
    addDeviceSurfaceStable,
    addDiffSurfaceStable,
    addFilesSurfaceStable,
    addPullRequestSurfaceStable,
    addPullRequestsSurfaceStable,
    addSubagentsSurfaceStable,
    closePreviewPanelStable,
    copyRightPanelFilePathStable,
    createBrowserSurface,
    createBrowserSurfaceStable,
    duplicateBrowserSurfaceStable,
    keepFileSurfaceStable,
    moveRightPanelSurfacesStable,
    onOpenToolDiffStable,
    openChangesFromThreadPanelStable,
    openFileSurfaceStable,
    toggleRightPanelMaximizedStable,
    toggleRightPanelStable,
    toggleThreadPanelStable,
    shortcuts: rightPanelShortcuts,
  } = useRightPanelActions({
    activeThreadRef,
    activeProject,
    activeRightPanelSurface,
    serverSettings: serverConfig?.settings ?? null,
    pullRequestPanelTarget,
    threadPanelPresentation,
    isServerThread,
    embedded,
    diffAvailable,
    browserAvailable,
    canOperatePreview,
    diffOpen,
    previewPanelOpen,
    rightPanelOpen,
    chatBesideApp: compactComposer,
    canMaximizeRightPanel,
    rightPanelMaximized,
    supportsPullRequests,
    pullRequestsSurfaceAvailable: linkedItemsSurfaceAvailable,
    subagentsSurfaceAvailable,
    gitCwd,
    activeProjectCwd,
    onDiffPanelOpen,
  });
  const pullRequestSurfaceAvailable = supportsPullRequests && pullRequestPanelTarget !== null;
  const {
    acknowledgeActiveThreadWoke,
    activeBranchMismatchKey,
    attentionNow,
    workNow,
    childInputNow,
    goalNow,
    handleSwitchCheckoutToThread,
    handleSwitchCheckoutToThreadStable,
    isRestoringThreadBranch,
    onOpenRelatedThreadStable,
    sendStandaloneCommand,
    setBranchMismatchDismissTick,
    showBranchMismatchBanner,
    threadStatusLine,
    shortcuts: threadLifecycleShortcuts,
  } = useThreadLifecycle({
    environmentId,
    routeThreadKey,
    currentRouteThreadKeyRef,
    canOperateThread,
    clientSettingsHydrated,
    activeThread,
    activeThreadId,
    activeThreadRef,
    threadDetailRef: routeThreadDetailRef,
    activeThreadKey,
    activeThreadShell,
    threadDriver: lockedProvider,
    activeLatestRun,
    limitRecoveryHoldsSnooze,
    activeProjectCwd,
    serverConfig,
    runtimeMode,
    isWorking,
    // A waiting run is checkpoint drain; Stop there reaches its background work.
    runIsLive: (isWorking && activeRuntime?.status !== "waiting") || phase === "connecting",
    pendingBackgroundTasks,
    turnItems: backgroundWorkTurnItems,
    activePendingApproval,
    activePendingUserInput,
    localCheckoutBranchMismatch,
    gitStatusQuery,
    composerRef,
    composerDraftTarget,
    sendInFlightRef,
    setOptimisticUserMessages,
    setThreadError,
    clearUsageLimitsFor,
    beginLocalDispatch,
    resetLocalDispatch,
    scrollToEnd,
    persistThreadSettingsForNextTurn,
  });
  const originLink = (() => {
    if (origin === null) return null;
    if (origin.kind === "workflow") {
      const { environmentId: env, runId: run, workflow, step } = origin.run;
      const title = `${workflow} · ${step}`;
      return {
        kind: origin.kind,
        title,
        description: gt`Open workflow run: ${{ title }}`,
        open: (): void => void navigate({ to: "/workflows", search: { env, run } }),
      };
    }
    const { ref } = origin;
    const isSource = origin.kind === "fork" || origin.kind === "launched";
    const title =
      originTitle || origin.title?.trim() || (isSource ? gt`Source thread` : gt`Parent thread`);
    // Embedded, the parent is the view around it.
    const showsOrigin =
      (embedded && origin.kind === "side-chat") ||
      (parentPanel !== undefined && scopedThreadKey(parentPanel.hostRef) === scopedThreadKey(ref));
    return {
      kind: origin.kind,
      title,
      description:
        origin.kind === "fork"
          ? gt`Forked from ${{ title }}`
          : origin.kind === "launched"
            ? gt`Started by ${{ title }}`
            : gt`Open parent thread: ${{ title }}`,
      ...(originEnvironmentId !== null
        ? { environmentLabel: originEnvironmentLabel ?? activeThread?.linkOrigin?.label ?? "" }
        : {}),
      ...(showsOrigin
        ? {}
        : {
            open: (): void => void onOpenRelatedThreadStable(ref.threadId, ref.environmentId),
          }),
    };
  })();
  const openOriginStable = useStableCallback(() => originLink?.open?.());
  // A fork names its source where it branched off, and a launch in its first message.
  const timelineOriginLink =
    originLink === null || originLink.kind === "fork" || originLink.kind === "launched"
      ? null
      : {
          title: originLink.title,
          sideChat: originLink.kind === "side-chat",
          ...("environmentLabel" in originLink
            ? { environmentLabel: originLink.environmentLabel }
            : {}),
          ...(originLink.kind === "workflow"
            ? { relation: { label: gt`Step of the workflow run`, actionLabel: gt`Open run` } }
            : {}),
          ...(originLink.open === undefined ? {} : { open: openOriginStable }),
        };
  const activeThreadHasCompactableConversation = hasCompactableConversation({
    visibleTurnItems: serverConversationRows,
    hasMoreHistory: serverThreadHistory.hasMoreHistory,
    latestUserMessageAt: serverThread?.latestUserMessageAt ?? null,
  });
  const freshSessionAvailable =
    activeMessageCount > 0 && serverConfig?.environment.capabilities.freshContext === true;
  const freshSessionArmed = useFreshSessionArmed(routeThreadKey);
  const freshSessionPending = freshSessionAvailable && freshSessionArmed;
  const pendingHandoffSelection =
    (composerModelSelectionApplies ? composerSelectedModelSelection : null) ??
    composerThreadModelSelection;
  const pendingHandoffSelectionUsable = providerInstanceEntries.some(
    (entry) =>
      entry.instanceId === pendingHandoffSelection?.instanceId &&
      entry.enabled &&
      entry.isAvailable,
  );
  // The active provider thread stays the previous provider's until the new one's run starts, which
  // is after the pending handoff is committed.
  const contextWindowIsSelectedProviders =
    activeProviderThread === undefined ||
    !pendingHandoffSelectionUsable ||
    pendingHandoffSelection == null ||
    canContinueConversation(
      activeProviderThread.providerInstanceId,
      pendingHandoffSelection.instanceId,
      providerStatuses,
    );
  const pendingHandoff = usePendingHandoffRow(
    environmentId,
    providerEnvironmentId,
    gitCwd,
    useThreadStructureValue(routeThreadDetailRef, selectPendingHandoffSource),
    pendingHandoffSelectionUsable ? pendingHandoffSelection : null,
    freshSessionPending,
  );
  // A send in flight is already taking the merged context along.
  const mergeBackPending =
    !isSendBusy &&
    hasPendingMergeBack(serverProjection?.thread.id, serverProjection?.contextTransfers);
  const compactThreadUnavailable =
    !canOperateThread ||
    !activeThread ||
    !activeThreadHasCompactableConversation ||
    !activeProject ||
    !isServerThread ||
    !manualCompactionProviderAvailable ||
    isRevertingCheckpoint ||
    threadDetailLoading ||
    isPreparingWorktree ||
    activeEnvironmentUnavailable ||
    feedbackUploading ||
    pendingApprovals.length > 0 ||
    pendingUserInputs.length > 0;
  // A typed /compact queues behind a running turn, so only the immediate compaction waits for idle.
  const compactDisabled = compactThreadUnavailable || isWorking || missingWorkspace !== null;
  // The context window is the current conversation's, so neither a handoff destination nor
  // the fresh session armed by /clear inherits it.
  const resumeCompactionDeadlineMs =
    activeContextWindow &&
    pendingHandoff === null &&
    !freshSessionPending &&
    resolveIdleCompaction(
      settings,
      activeProviderInstanceId ?? ProviderInstanceId.make("claudeAgent"),
    ) !== "off" &&
    !resumeCompactionPermanentlyDismissed &&
    !nativeResumeCompactionDismissed &&
    !compactDisabled &&
    !hasHeldQueuedRuns &&
    multipleModelSelections === null
      ? resumeCompactionAvailableAtMs({
          provider: selectedProvider,
          usedTokens: activeContextWindow.usedTokens,
          updatedAt: activeContextWindow.updatedAt,
          promptCacheTtlMs: activeThreadLiveTokenUsage?.promptCacheTtlMs,
        })
      : null;
  const resumeCompactionAvailable = useDeadlinePassed(resumeCompactionDeadlineMs);
  const resumeCompactionTokens =
    activeContextWindow && resumeCompactionAvailable ? activeContextWindow.usedTokens : null;
  const [fullHistoryThreadKeys, setFullHistoryThreadKeys] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const keepFullHistory = fullHistoryThreadKeys.has(routeThreadKey);
  const setKeepFullHistory = (threadKey: string, keep: boolean) => {
    setFullHistoryThreadKeys((current) => {
      if (current.has(threadKey) === keep) return current;
      const next = new Set(current);
      if (keep) next.add(threadKey);
      else next.delete(threadKey);
      return next;
    });
  };
  // While a question, approval or queued edit owns the composer, its text belongs to that, not the next send.
  const canRunThreadCommand =
    activePendingApproval === null && pendingUserInputs.length === 0 && !queuedRunEdit.isEditing;
  const freshSessionCommandAvailable = freshSessionAvailable && canRunThreadCommand;
  const composerDraftTargetKey = composerTargetKey(composerDraftTarget);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Register the mounted picker for commands outside this view.
  useLayoutEffect(
    () => registerChatPicker(composerDraftTargetKey, composerRef),
    [composerDraftTargetKey, composerRef],
  );
  const composerSendHeld = useComposerSendHeld(composerDraftTargetKey);
  const cancelHeldSendStable = useStableCallback(() => {
    cancelHeldComposerSend(composerDraftTargetKey);
    focusComposerStable();
  });
  const toggleKeepFullHistory = () => {
    cancelHeldComposerSend(composerDraftTargetKey);
    setKeepFullHistory(routeThreadKey, !keepFullHistory);
  };
  const toggleKeepFullHistoryStable = useStableCallback(toggleKeepFullHistory);
  const armFreshSessionStable = useStableCallback(() => armFreshSession(routeThreadKey));
  const handleRestoreThreadBranch = () => {
    if (!canWriteSourceControl) return;
    if (gitStatusQuery.data?.hasWorkingTreeChanges) {
      if (activeThreadKey !== null) openBranchRestoreConfirm(activeThreadKey);
      return;
    }
    void handleSwitchCheckoutToThread();
  };
  const handleRestoreThreadBranchStable = useStableCallback(handleRestoreThreadBranch);
  const feedbackBannerItems = feedbackSubmissions.flatMap((submission) => {
    const item = feedbackBannerItem(
      submission,
      () => {
        setFeedbackSubmissionsByThreadKey((current) => ({
          ...current,
          [routeThreadKey]: (current[routeThreadKey] ?? []).filter(
            (entry) => entry.id !== submission.id,
          ),
        }));
      },
      messages,
    );
    return item ? [item] : [];
  });
  const limitRecoveryBanner = useUsageLimitRecoveryBannerItem(
    limitRecoveryRun !== null && activeThreadShell !== null
      ? {
          runId: limitRecoveryRun.runId,
          errorCode: serverRuntime?.lastErrorCode ?? null,
          resetAt: limitRecoveryResetAt,
          isRetry: limitRecoveryResetAt !== (activeThreadShell.runtime?.usageLimitResetAt ?? null),
          stoppedAt:
            limitRecoveryRun.completedAt ??
            limitRecoveryRun.requestedAt ??
            activeThreadShell.updatedAt,
          settled: activeThreadShell.settledOverride === "settled",
          requestPending: pendingApprovals.length > 0 || pendingUserInputs.length > 0,
          recovery: activeThreadShell.limitRecovery ?? null,
          snoozedUntil: activeThreadShell.snoozedUntil,
          timestampFormat,
          onChange: async (limitRecovery) => {
            const result = await updateThreadMetadata({
              environmentId,
              input: { threadId: activeThreadShell.id, limitRecovery },
            });
            if (result._tag === "Failure") throw squashAtomCommandFailure(result);
          },
        }
      : null,
    messages,
  );
  const computerUseBanners = useComputerUseBanners({
    environmentId,
    threadId,
    threadKey: routeThreadKey,
    draftTarget: composerDraftTarget,
    lastUserMessageText:
      serverProjection?.messages.findLast((message) => message.role === "user")?.text ?? null,
    enabled: isServerThread,
    besideEmbeddedApp: launcherChat || (workspaceAppMode === "panel" && Boolean(workspaceApp)),
  });
  const threadHandoffBannerItem = useThreadHandoffBannerItem(activeThreadShell);
  const codexCliNotice = useCodexCliNotice({
    environmentId,
    provider: activeProviderStatus,
    config: serverConfig,
    onOpenProviderSetup: (instanceId) =>
      void navigate({ to: "/settings/providers", search: { environmentId, instanceId } }),
  });
  const composerBannerItems = (() => {
    const handoffItems = threadHandoffBannerItem === null ? [] : [threadHandoffBannerItem];
    const fallbackSelection = draftFallback?.selection;
    const defaultSelection =
      draftDefaultModelSelection ??
      resolveProjectDefaultProviderModelSelection(
        providerStatuses,
        settings,
        draftThread?.projectId ?? null,
      );
    const fallback =
      !isServerThread &&
      multipleModelSelections === null &&
      !composerModelSelectionExplicit &&
      draftFallback?.fallback &&
      (!composerSelectedModelSelection ||
        (composerSelectedModelSelection.instanceId === fallbackSelection?.instanceId &&
          composerSelectedModelSelection.model === fallbackSelection?.model))
        ? draftFallback.fallback
        : null;
    const fallbackWindow = fallback
      ? `${fallback.provider.instanceId}:${fallback.resetsAt ?? ""}`
      : null;
    const fallbackItems: ComposerBannerStackItem[] =
      fallback &&
      fallbackSelection &&
      defaultSelection &&
      fallbackWindow !== dismissedFallbackWindow
        ? [
            modelFallbackBannerItem(
              {
                fallbackModelName:
                  providerStatuses
                    .find((provider) => provider.instanceId === fallbackSelection.instanceId)
                    ?.models.find((model) => model.slug === fallbackSelection.model)?.name ??
                  fallbackSelection.model,
                defaultProviderName: fallback.provider.displayName ?? fallback.provider.driver,
                defaultModelName:
                  fallback.provider.models.find((model) => model.slug === defaultSelection.model)
                    ?.name ?? defaultSelection.model,
                resetsAt: fallback.resetsAt,
                timestampFormat,
                onUseDefault: () =>
                  onProviderModelSelectStable(defaultSelection.instanceId, defaultSelection.model),
                onDismiss: () => setDismissedFallbackWindow(fallbackWindow),
              },
              messages,
            ),
          ]
        : [];
    const limitRecoveryItems = limitRecoveryBanner === null ? [] : [limitRecoveryBanner];
    const codexCliItems =
      codexCliNotice === null || limitRecoveryBanner !== null || activePendingApproval !== null
        ? []
        : [codexCliNotice];
    const extensionStatusBanner = extensionStatusBannerItem(
      deriveProviderExtensionStatuses(serverProjection),
    );
    const extensionStatusItems = extensionStatusBanner === null ? [] : [extensionStatusBanner];
    const usageLimitsItems = usageLimitsBanner === null ? [] : [usageLimitsBanner];
    const projectCloneItems = projectCloneBannerItem === null ? [] : [projectCloneBannerItem];
    // An approval's feedback goes to that approval; the armed session waits for the next message.
    const freshSessionItems =
      freshSessionPending && activePendingApproval === null
        ? [freshSessionBannerItem(() => disarmFreshSession(routeThreadKey), messages)]
        : [];
    const heldSendItems = composerSendHeld
      ? [
          heldComposerSendBannerItem(
            { draftTarget: composerDraftTarget, onCancel: cancelHeldSendStable },
            messages,
          ),
        ]
      : [];
    if (!localCheckoutBranchMismatch || !showBranchMismatchBanner || !activeBranchMismatchKey) {
      return [
        ...codexCliItems,
        ...feedbackBannerItems,
        ...fallbackItems,
        ...limitRecoveryItems,
        ...extensionStatusItems,
        ...usageLimitsItems,
        ...projectCloneItems,
        ...freshSessionItems,
        ...heldSendItems,
        ...systemComposerBannerItems,
        ...computerUseBanners.items,
        ...handoffItems,
      ];
    }
    return [
      ...codexCliItems,
      ...feedbackBannerItems,
      ...fallbackItems,
      ...limitRecoveryItems,
      ...extensionStatusItems,
      ...usageLimitsItems,
      ...projectCloneItems,
      ...freshSessionItems,
      ...heldSendItems,
      ...systemComposerBannerItems,
      ...computerUseBanners.items,
      ...handoffItems,
      branchMismatchBannerItem(
        {
          mismatchKey: activeBranchMismatchKey,
          mismatch: localCheckoutBranchMismatch,
          restoreDisabled: !canWriteSourceControl || isRestoringThreadBranch,
          restoring: isRestoringThreadBranch,
          onRestore: handleRestoreThreadBranchStable,
          onDismiss: () => {
            dismissBranchMismatchForSession(activeBranchMismatchKey);
            setBranchMismatchDismissTick((tick) => tick + 1);
          },
        },
        messages,
      ),
    ];
  })() as ComposerBannerStackItem[];
  const { installedApps, showStorePreview } = useStorePreview(
    launcherHeader && !launcherChat && isDraftHeroState && composerBannerItems.length === 0,
  );

  if (
    terminalUiLaunchContext !== null &&
    (terminalUiLaunchContext.threadId !== activeThreadId ||
      !terminalUiState.terminalOpen ||
      (activeProjectCwd !== null &&
        projectScriptCwd({
          project: { cwd: activeProjectCwd },
          worktreePath: activeThreadWorktreePath,
        }) === terminalUiLaunchContext.cwd &&
        (activeThreadWorktreePath ?? null) === terminalUiLaunchContext.worktreePath))
  ) {
    setTerminalUiLaunchContext(null);
  }

  const getShortcutContext = (target?: EventTarget | null) => {
    // Each window has its own focus: a thread pop-out's terminal and panel are in its window.
    const activeElement = ownerDocument.activeElement;
    const eventTarget = target === undefined ? activeElement : target;
    return {
      terminalFocus: getTerminalFocusOwner(ownerDocument) !== null,
      terminalOpen: Boolean(terminalUiState.terminalOpen),
      previewFocus: isPreviewFocused(ownerDocument),
      previewOpen: previewPanelOpen,
      rightPanelOpen,
      editableFocus: isEditableFocused(eventTarget),
      modelPickerOpen: composerRef.current?.isModelPickerOpen() ?? false,
      composerFocus:
        activeElement?.getAttribute("data-testid") === "composer-editor" &&
        isInSideChatPane(activeElement) === embedded,
      draftThreadRoute: routeKind === "draft",
      turnRunning: phase === "running" || phase === "connecting",
      composerEmpty: composerShortcutEmpty({
        editingQueuedMessage: queuedRunEdit.isEditing,
        pendingQuestion: pendingUserInputs.length > 0,
        hasNonPromptContent: composerDraftHasNonPromptContent(
          useComposerDraftStore.getState().getComposerDraft(composerDraftTarget),
        ),
        preparingImages: countPreparingComposerImages(composerDraftTargetKey) > 0,
        pendingDraftWork: pendingDraftWork.has(composerDraftTargetKey),
        dictating: composerRef.current?.isVoiceInputActive() ?? false,
        prompt: promptRef.current,
      }),
      composerRequiresModifier: composerRequiresModifier(settings.sendShortcut, promptRef.current),
      isWeb: !isElectron,
      isDesktop: isElectron,
    };
  };
  const getShortcutContextStable = useStableCallback(getShortcutContext);
  const retainedSkillMentions = useAtomValue(serverEnvironment.skillMentionsAtom(environmentId));
  const timelineSkills = activeProviderStatus
    ? resolveProviderMentionSkillsForCwd(activeProviderStatus, gitCwd, retainedSkillMentions)
    : EMPTY_PROVIDER_SKILLS;
  const threadFindEnabled = isServerThread && serverConfig?.threadFind === true;
  const isThreadFindActive = useThreadFindOpen(activeThreadRef, threadFindEnabled);
  const openThreadFindStable = useStableCallback((threadRef: ScopedThreadRef) => {
    if (threadFindEnabled && scopedThreadKey(threadRef) === activeThreadKey) {
      openThreadFind(activeThreadKey);
    }
  });

  const openAppPane = useStableCallback(() => {
    if (editorPaneHidden) return setAppPaneHidden(false);
    const hidden = appTabs?.hiddenTab;
    if (activeThreadKey && hidden && appTabs.tabs.includes(hidden)) {
      showThreadTab(activeThreadKey, hidden, true);
      restoreThreadTab(activeThreadKey, hidden, true);
    } else setPickerOpen(true);
  });
  const toggleChatPanel =
    launcherHeader && !compactComposer && !rightPanelOpen ? openAppPane : toggleRightPanelStable;
  const rightPanelTabsRef = useRef<RightPanelTabsHandle>(null);
  const turnNavigationRef = useRef<TimelineTurnNavigation>(null);
  const closeActiveRightPanelSurfaceStable = useStableCallback(() => {
    if (rightPanelTabsRef.current?.closeSelectedTabs()) return;
    if (activeRightPanelSurface) closeRightPanelSurface(activeRightPanelSurface);
  });

  const findStepRef = useChatShortcuts({
    enabled: activeThreadId !== null && !backgroundThread,
    embedded,
    composerElement: composerOverlayElement,
    keybindings,
    scriptKeybindings,
    getShortcutContext,
    threadFindActive: isThreadFindActive,
    threadFindKey: threadFindEnabled ? activeThreadKey : null,
    composerRef,
    branchToolbarRef,
    closeThreadFind: () => {
      if (activeThreadKey !== null) closeThreadFindIn(activeThreadKey);
      focusComposerStable();
    },
    commands: {
      ...terminalShortcuts,
      ...rightPanelShortcuts,
      "rightPanel.toggle": () => toggleChatPanel(),
      ...threadLifecycleShortcuts,
      "rightPanel.close": ({ event }) => {
        if (!activeRightPanelSurface) return false;
        if (!event.repeat) closeActiveRightPanelSurfaceStable();
      },
      "thread.copyReference": ({ event }) => {
        if (!event.repeat) copyActiveThreadReference();
      },
      "thread.previousTurn": ({ event }) =>
        !event.isComposing &&
        event.keyCode !== 229 &&
        turnNavigationRef.current?.step("previous") === true,
      "thread.nextTurn": ({ event }) =>
        !event.isComposing &&
        event.keyCode !== 229 &&
        turnNavigationRef.current?.step("next") === true,
      "chat.find": () => {
        if (!isServerThread || serverConfig?.threadFind !== true || activeThreadKey === null)
          return false;
        openThreadFind(activeThreadKey);
      },
      "composer.cycleHost": ({ event }) => {
        if (!canChangeEnvironment) return false;
        if (event.repeat) return;
        const currentId = readPendingEnvironmentChange()?.environmentId ?? environmentId;
        const index = logicalProjectEnvironments.findIndex(
          (env) => env.environmentId === currentId,
        );
        const next = logicalProjectEnvironments[(index + 1) % logicalProjectEnvironments.length];
        if (next) onEnvironmentChangeStable(next.environmentId);
      },
      "thread.steerQueuedMessage": ({ event }) => {
        if (event.isComposing || event.keyCode === 229) return false;
        // Leave Ctrl+Enter to dictation submission on non-Mac platforms.
        if (
          (composerRef.current?.isVoiceInputActive() || hasPresentedActiveVoiceInput()) &&
          event.key === "Enter" &&
          event.ctrlKey &&
          !event.metaKey &&
          !event.shiftKey &&
          !event.altKey &&
          !isMacPlatform(navigator.platform)
        ) {
          return false;
        }
        return steerNextQueuedMessage(event.repeat);
      },
      "thread.editQueuedMessage": ({ event }) =>
        routeKind !== "draft" &&
        composerRef.current?.isCaretAtStart() === true &&
        queuedRunsControlRef.current?.editLatest(event.repeat) === true,
      "thread.stop": ({ event }) => {
        if (!canInterruptRunningThread) return false;
        // Leave Escape to dictation while it runs.
        if (
          event.key === "Escape" &&
          (composerRef.current?.isVoiceInputActive() ||
            hasPresentedActiveVoiceInput() ||
            backgroundVoiceInput())
        ) {
          return false;
        }
        if (!event.repeat && composerRef.current?.requestStop() !== true) void onInterruptStable();
      },
    },
    fallback: (command) => {
      const scriptId = projectScriptIdFromCommand(command);
      if (!scriptId || !activeProject || !canOperateTerminal) return undefined;
      const script = activeProjectScripts.find((entry) => entry.id === scriptId);
      return script ? () => void runProjectScriptStable(script) : undefined;
    },
  });

  // A focused desktop browser page forwards these chords as menu actions. The page is in the
  // main window, so they are the main chat's.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to desktop bridge menu actions that toggle or close the right panel
  useEffect(() => {
    if (embedded || backgroundThread || poppedOut) return;
    return window.desktopBridge?.onMenuAction((action) => {
      if (action === "rightPanel.toggle") toggleChatPanel();
      else if (action === "rightPanel.toggleMaximized") toggleRightPanelMaximizedStable();
      else if (action === "rightPanel.close") closeActiveRightPanelSurfaceStable();
      else if (action === "thread.copyReference" && !isCommandPaletteOpen()) {
        copyActiveThreadReferenceStable();
      }
    });
  }, [
    embedded,
    backgroundThread,
    poppedOut,
    toggleChatPanel,
    toggleRightPanelMaximizedStable,
    closeActiveRightPanelSurfaceStable,
    copyActiveThreadReferenceStable,
  ]);

  usePasteToFocusComposer(embedded ? null : activeThreadId, composerRef);
  // A delegated task is a remote thread's subagent.
  const isSubagentThread =
    activeThread?.lineage.relationshipToParent === "subagent" || delegatedFrom !== null;
  // Side chats do not nest or start from subagents, and older servers would fork a listed thread.
  const sideChatsOffered =
    !embedded &&
    // A pop-out shows one conversation.
    !poppedOut &&
    canOperateThread &&
    activeThread?.lineage.sideChat !== true &&
    !isSubagentThread &&
    serverConfig?.environment.capabilities.sideChats === true;
  const sideChat = useSideChat({
    threadRef: sideChatsOffered && isServerThread ? activeThreadRef : null,
    readSettings: () => ({
      runtimeMode,
      modelSelection: composerRef.current?.getSendContext().selectedModelSelection,
    }),
    onError: (message) => {
      if (activeThread) setThreadError(activeThread.id, message);
    },
  });
  // An embedded thread's commands run in its host's terminal, which is the host's checkout.
  const runsOutsideHostCheckout =
    embedded && (activeThread?.worktreePath ?? null) !== panelHostWorktreePath;
  // A maximized panel covers the terminal drawer the command runs in.
  const runSideChatShellCommandStable = useStableCallback((command: string) => {
    if (activeThreadRef) useRightPanelStore.getState().setMaximized(activeThreadRef, false);
    runShellCommandStable(command);
  });
  // Main-thread surfaces show this reason; `/side` sent anyway gets it as a toast.
  const sideChatDisabledReason =
    activeThread?.lineage.sideChat === true
      ? gt`Side chats cannot start side chats.`
      : isSubagentThread
        ? gt`Subagent threads cannot start side chats.`
        : serverConfig === null
          ? gt`Side chats are not ready yet. Try again in a moment.`
          : serverConfig.environment.capabilities.sideChats !== true
            ? gt`Update this environment's ${{ appName: APP_BASE_NAME }} server to use side chats.`
            : poppedOut
              ? gt`Return to the main window to start a side chat.`
              : sideChatsOffered && !isServerThread
                ? gt`Side chats start after the first message.`
                : sideChat.available &&
                    orchestrationV2WorktreePending(
                      activeThread?.worktreePath ?? null,
                      serverProjection?.runs ?? [],
                    )
                  ? gt`Available once the thread's worktree is set up.`
                  : null;
  const openSideChatStable = useStableCallback(() => void sideChat.open());
  // Agent tab requests run the same actions as the tab strip. These read the latest availability.
  const agentOpenBrowserStable = useStableCallback((): boolean => {
    if (!canOperatePreview || compactComposer) return false;
    createBrowserSurfaceStable();
    return true;
  });
  const agentOpenSideChatStable = useStableCallback(async (): Promise<boolean> => {
    if (!sideChatsOffered || !isServerThread) return false;
    await sideChat.open();
    return true;
  });
  const agentEnvironmentId = activeThreadRef?.environmentId;
  const agentThreadId = activeThreadRef?.threadId;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publishes this chat's own tab actions for agent tab requests
  useEffect(() => {
    if (!agentEnvironmentId || !agentThreadId) return undefined;
    return registerChatTabController({
      threadRef: { environmentId: agentEnvironmentId, threadId: agentThreadId },
      activate: activateRightPanelSurfaceStable,
      close: closeRightPanelSurface,
      openBrowser: agentOpenBrowserStable,
      openSideChat: agentOpenSideChatStable,
    });
  }, [
    agentEnvironmentId,
    agentThreadId,
    activateRightPanelSurfaceStable,
    closeRightPanelSurface,
    agentOpenBrowserStable,
    agentOpenSideChatStable,
  ]);
  useSideToolBridge({
    enabled: !embedded,
    offered: {
      browser: canOperatePreview && browserAvailable,
      terminal: activeProject !== null && canOperateTerminal,
      device: activeThreadRef !== null,
    },
    ready: !compactComposer,
    open: {
      browser: () => createBrowserSurface(),
      terminal: addTerminalSurfaceStable,
      device: addDeviceSurfaceStable,
    },
  });
  const askInSideChatStable = useStableCallback((citation: AssistantCitation) =>
    sideChat.openDraft(formatAssistantCitationForComposer(citation)),
  );
  const openSurfaceInMainView = useOpenSurfaceInMainView(activeThreadRef);
  const sendSideChatStable = useStableCallback(sideChat.open);
  const { onConfirmRevertStable, onForkFromRunStable, onRevertTimelineTurnStable } =
    useTimelineRewind({
      environmentId,
      routeThreadRef,
      routeThreadKey,
      currentRouteThreadKeyRef,
      serverProjection,
      activeThread,
      timelineMessages,
      phase,
      isSendBusy,
      isRevertingCheckpoint,
      supportsConversationRollback,
      activeEnvironmentUnavailable,
      activeEnvironmentUnavailableLabel,
      promptRef,
      composerRef,
      composerDraftTarget,
      setThreadError,
    });
  const canForkInView = !embedded || sideThreadKind === "side-chat";
  const forkEnabled = Boolean(
    activeThread &&
    canRunThreadCommand &&
    canOperateThread &&
    canForkInView &&
    !activeEnvironmentUnavailable,
  );
  const forkTargetAtom = environmentThreadDetails.latestForkTargetAtom(
    forkEnabled ? routeThreadDetailRef : null,
  );
  const canStillFork = useStableCallback(
    (draftKey: string) => forkEnabled && composerDraftTargetKey === draftKey,
  );
  const forkTarget = useAtomValue(forkTargetAtom);
  const forkLatest = useStableCallback(async (consumeCommand: () => boolean) => {
    const target = await resolveLatestForkTarget(
      appAtomRegistry,
      forkTargetAtom,
      threadEnvironment.loadEarlierHistory,
    );
    if (currentRouteThreadKeyRef.current !== routeThreadKey) return;
    if (!target || !canStillFork(composerDraftTargetKey))
      toastManager.add({ type: "info", title: messages(FORK_UNAVAILABLE) });
    else if (consumeCommand()) await onForkFromRunStable(target);
  });
  const onForkLatest = forkTarget ? forkLatest : undefined;
  const onCompactContext = () => {
    if (compactDisabled) return;
    void sendStandaloneCommand("/compact", gt`Failed to compact context.`);
  };

  const {
    getModelDisabledReason,
    handleRuntimeModeChangeStable,
    onEnvModeChangeStable,
    onProviderModelSelectStable,
    onStartFromOriginChange,
    openProviderSetupStable,
  } = useComposerSelection({
    environmentId,
    composerDraftTarget,
    draftThread,
    activeThread,
    activeRuntime,
    activeProjectSettings,
    settings,
    providerStatuses,
    lockedProvider,
    supportsProviderSwitchingViaHandoff,
    multipleModelSelections,
    runtimeMode,
    isLocalDraftThread,
    canOverrideServerThreadEnvMode,
    setPendingServerThreadEnvModeEntry,
    setPendingServerThreadStartFromOriginByThreadId,
    scheduleComposerFocus: scheduleComposerFocusStable,
  });
  const connectAiAppId = launcherChat ? (library.active ?? undefined) : undefined;
  const applyConnectedAi = (selection: ModelSelection | null) => {
    setExploringWithoutAI(false);
    if (selection) onProviderModelSelectStable(selection.instanceId, selection.model);
  };
  const connectAi = useStableCallback(() =>
    requestConnectAi({
      environmentId,
      appId: connectAiAppId,
      onConnected: (_plan, selection) => {
        if (currentRouteThreadKeyRef.current !== routeThreadKey) return;
        applyConnectedAi(selection);
      },
    }),
  );
  // Sending to a provider that is not installed or signed in only starts a run that fails.
  const buildNeedsConnection =
    serverConfig !== null &&
    (!checking || checkTimedOut === true) &&
    editorTab?.buildThread === routeThreadKey &&
    (!selectedProviderEntry ||
      !selectedProviderEntry.enabled ||
      !selectedProviderEntry.installed ||
      activeProviderStatus?.auth.status === "unauthenticated");
  const providerRequiresSetup =
    buildNeedsConnection ||
    (phase !== "running" &&
      multipleModelSelections === null &&
      (activeProviderStatus === null
        ? serverConfig !== null &&
          lockedProvider === null &&
          connected.length === 0 &&
          (!checking || checkTimedOut === true)
        : welcomeSetupFor(activeProviderStatus) !== null));
  const providerNeedsSetup = canManageProviders && providerRequiresSetup;
  const connectAiBeforeSend = useConnectAiBeforeSend({
    environmentId,
    appId: connectAiAppId,
    instanceId: activeProviderInstanceId,
    needsSetup: providerNeedsSetup,
    isCurrentThread: () => currentRouteThreadKeyRef.current === routeThreadKey,
    onConnected: applyConnectedAi,
  });
  const refused =
    resumableRunId !== null &&
    serverRuntime?.lastErrorCode === ORCHESTRATION_V2_SIGN_IN_REFUSED_FAILURE_CODE;
  const reconnectPlan =
    activeProviderStatus?.driver === "codex"
      ? "chatgpt"
      : activeProviderStatus?.driver === "claudeAgent"
        ? "claude"
        : null;
  const reconnect =
    refused &&
    canManageProviders &&
    reconnectPlan &&
    activeProviderStatus?.setup?.canAuthenticate &&
    serverProjection?.runs.some(
      (run) =>
        run.id === resumableRunId && run.providerInstanceId === activeProviderStatus.instanceId,
    )
      ? ({ plan: reconnectPlan, instanceId: activeProviderStatus.instanceId } as const)
      : undefined;
  const transportRetry =
    resumableRunId !== null &&
    serverRuntime?.lastErrorClass === "transport_error" &&
    serverRuntime.status === "failed";
  const resumeAvailable =
    canResume &&
    (refused ? !!reconnect : !transportRetry || !providerRequiresSetup) &&
    missingWorkspace === null;
  const buildState = useThreadStructureValue(
    editorTab?.buildThread === routeThreadKey && !isWorking ? routeThreadDetailRef : null,
    selectBuildState,
  );
  const buildRun = buildState?.run;
  const heldBuildRun = buildState?.held;
  const stoppedBuild =
    editorTab &&
    buildState &&
    (heldBuildRun ||
      buildRun?.status === "interrupted" ||
      buildRun?.status === "cancelled" ||
      buildRun?.status === "failed")
      ? editorTab.app
      : null;
  const { onResume, isResuming } = useComposerResume({
    environmentId,
    routeThreadKey,
    currentRouteThreadKeyRef,
    activeThread,
    resumableRunId: stoppedBuild && buildRun?.id !== resumableRunId ? null : resumableRunId,
    transportRetry,
    reconnect,
    canResume: resumeAvailable && canOperateThread,
    build: stoppedBuild
      ? {
          expectedRun: buildRun?.id ?? null,
          held: heldBuildRun,
          connect: providerNeedsSetup && !reconnect ? connectAiBeforeSend : undefined,
        }
      : undefined,
    isSendBusy,
    isRevertingCheckpoint,
    threadDetailLoading,
    activeEnvironmentUnavailable,
    runtimeMode,
    localCheckoutBranchMismatch,
    composerRef,
    persistThreadSettingsForNextTurn,
    clearUsageLimitsFor,
    scrollToEnd,
    setThreadError,
  });
  const { onSend: onSendUntracked, captureDetachedSend } = useComposerSend({
    launcherChat,
    appChatName,
    environmentId,
    workspaceMissing: missingWorkspace !== null,
    routeThreadKey,
    currentRouteThreadKeyRef,
    draftId,
    draftThread,
    activeThread,
    activeThreadKey,
    activeThreadBranch,
    activeProject,
    activeProjectIsScratch,
    activeProjectDefaultModelSelection,
    activeMessageCount,
    readTimelineMessages: () => timelineMessages,
    isServerThread,
    isLocalDraftThread,
    isGitRepo,
    knownIsGitRepo,
    phase,
    runtimeMode,
    sendEnvMode,
    worktreeRepositories,
    startFromOrigin,
    localCheckoutBranchMismatch,
    logicalProjectEnvironments,
    providerInstanceEntries,
    composerRef,
    composerDraftTarget,
    promptRef,
    composerImagesRef,
    composerFilesRef,
    composerTerminalContextsRef,
    feedbackUploadsInFlightRef,
    queuedRunEdit,
    isRevertingCheckpoint,
    threadDetailLoading,
    activeEnvironmentUnavailable,
    isSendBusy,
    sendQueuesBehindSetup,
    isDraftHeroState,
    panelAnimationsActive,
    panelAnimationDurationMs,
    keepFullHistory,
    freshSessionAvailable: freshSessionCommandAvailable,
    onForkLatest,
    resumeCompactionTokens,
    usageLimitsKey,
    usageLimitsOffered,
    openUsageLimits,
    clearUsageLimitsFor,
    needsLoadBalancing,
    loadBalancing,
    refreshBeforeSend,
    readPendingEnvironmentChange,
    pendingApprovals,
    respondingRequestIds,
    activePendingUserInput,
    onAdvanceActivePendingUserInput,
    onRespondToApproval: onRespondToApprovalStable,
    beginLocalDispatch,
    resetLocalDispatch,
    beginWorktreeSetup,
    captureDraftHeroComposerRect,
    setDockedDraftHeroThreadKey,
    setSetupQueueSendThreadKey,
    setOptimisticUserMessages,
    optimisticBlobPreviews: {
      track: (message) => optimisticBlobPreviews.track(threadId, message),
      release: (message) => optimisticBlobPreviews.release(threadId, message),
    },
    setFeedbackSubmissionsByThreadKey,
    setThreadError,
    setKeepFullHistory,
    anchorNewTurn,
    acknowledgeActiveThreadWoke,
    onSideChat: sideChat.available ? sendSideChatStable : undefined,
    sideChatDisabledReason,
    handleNewThreadInActiveProject,
    persistThreadSettingsForNextTurn,
    linkCheckoutPullRequest,
    setDraftGitControlsThreadKey,
  });

  const onWorktreeSetupWorkLocally = () => {
    if (!worktreeSetup || worktreeSetup.phase !== "running" || !draftId) {
      return;
    }
    void cancelWorktreeSetup().then((cancelled) => {
      if (cancelled) setWorkLocallyResendDraftId(draftId);
    });
  };
  const onWorktreeSetupWorkLocallyStable = useStableCallback(onWorktreeSetupWorkLocally);
  const sendWithCurrentProvider = useStableCallback(onSendUntracked);
  const onSend: typeof onSendUntracked = async (...args) => {
    if (providerNeedsSetup) {
      args[0]?.preventDefault();
      if (!(await connectAiBeforeSend())) return false;
    }
    const text = promptRef.current;
    const sent = await sendWithCurrentProvider(...args);
    if (sent === true) reportFirstPrompt(routeThreadKey, text);
    if (sent === true && workspaceApp) {
      trackDesktopEvent("desktop.app.chat_sent", { appId: workspaceApp.appId });
    }
    return sent;
  };
  const onComposerSendStable = useStableCallback(onSend);
  const appChatRunningListeners = useRef(new Set<(running: boolean) => void>());
  const deliverAppChat = useStableCallback(async (request: WorkspaceAppChatRequest) => {
    if (
      !canOperateThread ||
      !composerRef.current ||
      queuedRunEdit.isEditing ||
      activePendingApproval ||
      activePendingUserInput
    )
      return false;
    if (
      promptRef.current.length > 0 ||
      composerRef.current.hasPendingAttachments() ||
      composerDraftHasUserContent(
        useComposerDraftStore.getState().getComposerDraft(composerDraftTarget),
      )
    ) {
      toastManager.add({
        type: "warning",
        title: gt`Send or stash your draft, then try again.`,
      });
      return false;
    }
    if (request.submit && composerRef.current.getSendContext().multipleModelSelections !== null)
      return false;
    if (!composerRef.current.validateProviderInput(request.prompt)) return false;
    promptRef.current = request.prompt;
    setComposerDraftPrompt(composerDraftTarget, request.prompt);
    composerRef.current.resetCursorState({ prompt: request.prompt, cursor: request.prompt.length });
    if (request.reveal) composerRef.current.focusAtEnd();
    if (!request.submit) return true;
    return (
      (await onSend(undefined, "auto", "foreground", undefined, undefined, {
        routeThreadKey,
        prompt: request.prompt,
      })) === true
    );
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- exposes only the main adjacent composer to workspace guests, scoped to its environment
  useLayoutEffect(() => {
    if (embedded) return;
    const listeners = appChatRunningListeners.current;
    const unregister = registerWorkspaceAppChatTarget({
      environmentId,
      deliver: (request) =>
        currentRouteThreadKeyRef.current === routeThreadKey
          ? deliverAppChat(request)
          : Promise.resolve(false),
      subscribeRunning: (listener) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
    });
    return () => {
      unregister();
      for (const listener of listeners) listener(false);
      listeners.clear();
    };
  }, [embedded, environmentId, routeThreadKey, deliverAppChat]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reports the adjacent thread's running transitions to the guest that submitted it
  useLayoutEffect(() => {
    for (const listener of appChatRunningListeners.current) listener(isWorking);
  }, [isWorking]);
  const sendAppUpdateStable = useStableCallback(async (prompt: string) => {
    if (!(await deliverAppChat({ prompt, submit: true, reveal: false }))) {
      throw new Error(gt`Could not send the app's message.`);
    }
  });
  const sendPreviewAnnotation = (
    annotation: PreviewAnnotationPayload,
    image: ComposerImageAttachment | null,
  ) => {
    void onSend(undefined, "auto", "foreground", { annotation, image });
  };
  const sendPreviewAnnotationStable = useStableCallback(sendPreviewAnnotation);
  const onComposerResumeStable = useStableCallback(onResume);
  const onComposerCompactContextStable = useStableCallback(onCompactContext);
  // Rebuilt on every item update but only read from key handlers, so the composer can skip those.
  const readPromptHistoryStable = useStableCallback(readPromptHistory);
  // Read from the projection the footer renders, so the scroll below sees the new message.
  const pendingGuestMessageIds =
    serverProjection?.thread.guestShare?.messages.flatMap((message) =>
      message.status === "pending" ? [message.id] : [],
    ) ?? [];
  const pendingGuestMessageCount = pendingGuestMessageIds.length;
  const pendingGuestMessageKey = pendingGuestMessageIds.join(",");
  const previousPendingGuestMessagesRef = useRef({
    threadKey: routeThreadKey,
    key: pendingGuestMessageKey,
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scrolls the timeline list to the end when a new pending guest message joins its footer
  useEffect(() => {
    const previous = previousPendingGuestMessagesRef.current;
    previousPendingGuestMessagesRef.current = {
      threadKey: routeThreadKey,
      key: pendingGuestMessageKey,
    };
    // Opening another thread is not a new message; its own scroll position wins.
    if (previous.threadKey !== routeThreadKey) return;
    // Pending guest messages sit in the list footer, which the list does not follow on its own.
    // The follow flag reflects the owner's position before the footer grew; a live measure may not.
    // Any new id counts, even when another one was resolved in the same update.
    const previousIds = new Set(previous.key.split(","));
    const hasNewMessage = pendingGuestMessageKey
      .split(",")
      .some((id) => id !== "" && !previousIds.has(id));
    if (hasNewMessage && timelineLiveFollowEnabled) scrollToEnd(true);
  }, [routeThreadKey, pendingGuestMessageKey, timelineLiveFollowEnabled, scrollToEnd]);
  const onExpandTimelineImage = (preview: ExpandedImagePreview) => {
    openExpandedImagePreview(routeThreadKey, preview, true);
  };
  const onExpandTimelineImageStable = useStableCallback(onExpandTimelineImage);
  const onExpandDraftImage = useStableCallback((preview: ExpandedImagePreview) => {
    openExpandedImagePreview(routeThreadKey, preview);
  });
  const canAttachPreviewFile =
    canOperateThread &&
    supportsAttachmentUploads &&
    !isProviderSubagent &&
    activeThreadRef !== null;
  const onAttachPreviewFile = useStableCallback(async (readFile: () => Promise<File>) => {
    const composer = composerRef.current;
    if (!canAttachPreviewFile || !composer?.acceptsNewAttachments) return;
    const draftKey = composer.getAttachmentTargetKey();
    // Claims the clicked draft so it cannot be sent or stashed while the file is read.
    pendingDraftWork.begin(draftKey);
    let staged = false;
    const attach = async () => {
      const file = await readFile();
      if (
        currentRouteThreadKeyRef.current !== routeThreadKey ||
        composerRef.current?.getAttachmentTargetKey() !== draftKey ||
        !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)
      )
        return;
      const staging = composerRef.current?.attachFilesToThread(routeThreadRef, [file], {
        focus: false,
        reservedDraftKey: draftKey,
      });
      if (staging) {
        staged = await staging;
        return;
      }
      toastManager.add({
        type: "error",
        title: gt`Unable to add to chat`,
        description: gt`The chat isn't ready to accept input right now.`,
      });
    };
    // A .finally() call, since the React Compiler cannot compile try/finally.
    await attach()
      .catch((error: unknown) => {
        if (
          currentRouteThreadKeyRef.current !== routeThreadKey ||
          composerRef.current?.getAttachmentTargetKey() !== draftKey
        )
          return;
        toastManager.add({
          type: "error",
          title: gt`Unable to add to chat`,
          description: thrownErrorMessage(error, messages) ?? gt`The attachment is unavailable.`,
        });
      })
      .finally(() => {
        if (!staged) invalidatePendingSubmit(draftKey);
        pendingDraftWork.end(draftKey);
      });
  });
  const steerShortcuts = effectiveShortcutsForCommand(keybindings, "thread.steerQueuedMessage", {
    context: { terminalFocus: false },
  });
  const steerShortcut =
    (steerShortcuts[0]?.key === "enter" &&
    steerShortcuts[0].modKey &&
    steerShortcuts[0].shiftKey &&
    !steerShortcuts[0].altKey &&
    !steerShortcuts[0].ctrlKey &&
    !steerShortcuts[0].metaKey
      ? steerShortcuts.find(
          (shortcut) =>
            shortcut.key === "enter" &&
            shortcut.ctrlKey &&
            !shortcut.metaKey &&
            !shortcut.shiftKey &&
            !shortcut.altKey,
        )
      : undefined) ??
    steerShortcuts[0] ??
    null;
  const queuedRunsControl =
    isServerThread && activeThread ? (
      <>
        <QueuedRunsControl
          ref={queuedRunsControlRef}
          canOperateThread={canOperateThread}
          steerShortcut={steerShortcut}
          editShortcutLabel={shortcutLabelForCommand(keybindings, "thread.editQueuedMessage", {
            context: { composerFocus: true },
          })}
          environmentId={activeThread.environmentId}
          threadId={activeThread.id}
          optimisticMessages={optimisticUserMessages}
          editingRunId={queuedRunEdit.editingRunId}
          isSavingEdit={queuedRunEdit.isSaving}
          workspaceMissing={missingWorkspace !== null}
          editBlockedReason={queuedRunEditBlockedReason(
            { openQuestionCount: pendingUserInputs.length },
            messages,
          )}
          onEditQueuedRun={queuedRunEdit.beginEdit}
          onCancelEdit={queuedRunEdit.cancelEdit}
          timestampFormat={timestampFormat}
          onOpenThread={onOpenRelatedThreadStable}
          onImageExpand={onExpandDraftImage}
        />
      </>
    ) : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The Store sent a specific draft. Consume it only in its own mounted local composer.
  useEffect(() => {
    if (
      !embedded &&
      draftId &&
      library.submitSetupDraft === draftId &&
      launcherChat &&
      isLocalDraftThread &&
      composerRef.current &&
      !isSendBusy &&
      clientSettingsHydrated &&
      !activeEnvironmentUnavailable &&
      !threadDetailLoading &&
      !needsLoadBalancing &&
      !activePendingUserInput &&
      takeSetupSend(draftId)
    ) {
      void onComposerSendStable();
    }
  }, [
    embedded,
    draftId,
    library.submitSetupDraft,
    launcherChat,
    isLocalDraftThread,
    composerRef,
    isSendBusy,
    clientSettingsHydrated,
    activeEnvironmentUnavailable,
    threadDetailLoading,
    needsLoadBalancing,
    activePendingUserInput,
    onComposerSendStable,
  ]);
  const resendAfterWorkLocally = () => {
    setWorkLocallyResendDraftId(null);
    void onComposerSendStable();
  };
  const resendAfterWorkLocallyStable = useStableCallback(resendAfterWorkLocally);
  const workLocallyResendReady =
    workLocallyResendDraftId !== null &&
    workLocallyResendDraftId === draftId &&
    isLocalDraftThread &&
    !isSendBusy &&
    !isRevertingCheckpoint &&
    !threadDetailLoading &&
    clientSettingsHydrated &&
    !needsLoadBalancing &&
    !activeEnvironmentUnavailable &&
    !activePendingUserInput &&
    !feedbackUploading;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- switches the draft to local mode, then resends the waiting message once sending is idle
  useEffect(() => {
    if (
      !workLocallyResendReady ||
      sendInFlightRef.current ||
      feedbackUploadsInFlightRef.current.has(routeThreadKey)
    ) {
      return;
    }
    if (sendEnvMode !== "local") {
      setDraftThreadContext(composerDraftTarget, {
        envMode: "local",
        startFromOrigin: false,
        workspaceExplicit: true,
      });
      return;
    }
    resendAfterWorkLocallyStable();
  }, [
    composerDraftTarget,
    feedbackUploadsInFlightRef,
    resendAfterWorkLocallyStable,
    sendInFlightRef,
    routeThreadKey,
    sendEnvMode,
    setDraftThreadContext,
    workLocallyResendReady,
  ]);

  const shownThreadSyncPhase = activeEnvironmentUnavailable ? null : delayedThreadSyncPhase;
  const hasThreadNow = attentionNow !== null || workNow !== null || goalNow !== null;
  const queuedRunCount = serverProjection ? getUserQueuedThreadRuns(serverProjection).length : 0;
  // The queue control is mounted for every server thread but joins the footer only while it shows
  // something, by its own rule: an optimistic message stops counting once the server has it.
  const hasQueuedTurns =
    queuedRunCount > 0 ||
    optimisticUserMessages.some(
      (message) =>
        message.inputIntent === "queued_turn" &&
        !serverProjection?.messages.some((committed) => committed.id === message.id),
    );
  const threadOwesWorkStable = useStableCallback(
    () => hasQueuedTurns || backgroundWorkHoldsCompletion(pendingBackgroundTasks),
  );
  const scrollToEndSummary =
    [
      childInputNow?.waitingLabel ?? null,
      queuedRunCount === 0
        ? null
        : gt`${plural(
            { count: queuedRunCount },
            {
              one: gtPart`${{ count: queuedRunCount }} queued`,
              other: gtPart`${{ count: queuedRunCount }} queued`,
            },
          )}`,
    ]
      .filter((part) => part !== null)
      .join(" · ") || null;
  // The end of the timeline holds the thread's present and next turns: what it is doing now,
  // its lifecycle status, guest messages awaiting you, then your queued messages.
  const showPendingInstalls = useHasPendingInstalls(
    !embedded && canOperateThread ? routeThreadRef : null,
  );
  const timelineFooter =
    !showPendingInstalls &&
    !mergeBackPending &&
    !hasThreadNow &&
    threadStatusLine === null &&
    pendingGuestMessageCount === 0 &&
    !hasQueuedTurns &&
    missingWorkspace === null ? (
      pendingHandoff
    ) : (
      <>
        {pendingHandoff}
        {mergeBackPending ? (
          <div className="chat-content-lane">
            <PendingMergeBackRow />
          </div>
        ) : null}
        <ThreadNow key={routeThreadKey} attention={attentionNow} work={workNow} goal={goalNow} />
        {threadStatusLine}
        {pendingGuestMessageCount > 0 && isServerThread && activeThread ? (
          <GuestPendingMessages
            threadRef={scopeThreadRef(activeThread.environmentId, activeThread.id)}
            onImageExpand={onExpandTimelineImageStable}
            onFileOpen={openFileAttachmentStable}
          />
        ) : null}
        {hasQueuedTurns ? queuedRunsControl : null}
        {showPendingInstalls ? <PendingInstalls thread={routeThreadRef} /> : null}
        {missingWorkspace !== null && activeThreadRef !== null ? (
          <MissingWorkspaceWarning
            thread={activeThreadRef}
            {...missingWorkspace}
            checking={workspaceRecovery.isPending}
            onCheck={workspaceRecovery.refresh}
          />
        ) : null}
      </>
    );

  const pendingSidebarFileDrops = useSidebarPendingFileDropStore((state) => state.pending);
  const consumePendingFileDrop = useSidebarPendingFileDropStore(
    (state) => state.consumePendingFileDrop,
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hands pending sidebar file drops to the composer's imperative API once it mounts
  useEffect(() => {
    if (pendingSidebarFileDrops.length === 0) return;
    if (
      !pendingSidebarFileDrops.some((drop) =>
        isSameFileDropTarget(composerDraftTarget, drop.target),
      )
    ) {
      return;
    }
    if (!activeThread) return;
    if (!composerRef.current) {
      const raf = window.requestAnimationFrame(() => {
        if (!composerRef.current) return;
        const files = consumePendingFileDrop(composerDraftTarget);
        if (files !== null) composerRef.current?.addDroppedFiles(files);
      });
      return () => window.cancelAnimationFrame(raf);
    }
    const files = consumePendingFileDrop(composerDraftTarget);
    if (files !== null) composerRef.current.addDroppedFiles(files);
  }, [
    activeThread,
    composerDraftTarget,
    composerRef,
    consumePendingFileDrop,
    pendingSidebarFileDrops,
  ]);

  const addDroppedFilesToComposer = useStableCallback(
    (files: Parameters<ChatComposerHandle["addDroppedFiles"]>[0]) =>
      composerRef.current?.addDroppedFiles(files),
  );
  const addDroppedFoldersToComposer = useStableCallback(
    (folders: Parameters<ChatComposerHandle["addDroppedFolders"]>[0]) =>
      composerRef.current?.addDroppedFolders(folders),
  );
  const addDroppedAppViewToComposer = useStableCallback((uriList: string, plainText: string) => {
    const context = appViewContextFromDrop(uriList, plainText, workspaceAppEntryList);
    if (!context) return false;
    return composerRef.current?.addDroppedAppView(context) ?? false;
  });
  const handleUnreadyDroppedImages = () => {
    if (activeThreadId) {
      setThreadError(
        activeThreadId,
        messages(msg("The pasted image has not finished copying. Paste again in a moment.")),
      );
    }
  };
  const handleUnreadyDroppedImagesStable = useStableCallback(handleUnreadyDroppedImages);
  // Above the early return, where React Compiler can cache it for the side chat pane.
  const sideChatParentPanel = {
    hostRef: scopeThreadRef(environmentId, threadId),
    openToolDiff: onOpenToolDiffStable,
    runShellCommand: runSideChatShellCommandStable,
  };

  if (!activeThread) {
    return embedded ? null : <NoActiveThreadState />;
  }

  const rightPanelContent = activeThreadRef ? (
    <ThreadRightPanelSurfaceContent
      surface={renderedRightPanelSurface}
      surfaces={renderedRightPanelSurfaces}
      activeSurfaceId={activeRightPanelSurface?.id ?? null}
      threadRef={activeThreadRef}
      serverThreadRef={routeKind === "server" ? routeThreadRef : null}
      environmentId={activeThread.environmentId}
      visible={rightPanelOpen}
      composerDraftTarget={composerDraftTarget}
      keybindings={keybindings}
      previewScripts={activeProject ? activeProjectScripts : undefined}
      workspace={threadWorkspace}
      filesHead={filesHead}
      getShortcutContext={getShortcutContextStable}
      onSendAnnotation={sendPreviewAnnotationStable}
      onSendAppMessage={sendAppMessageStable}
      onCloseSurface={closeRightPanelSurface}
      sideChatParentPanel={sideChatParentPanel}
      onBackToSubagents={subagentsSurfaceAvailable ? addSubagentsSurfaceStable : undefined}
      onOpenInMainView={openSurfaceInMainView}
      terminal={{
        launchContext: activeTerminalLaunchContext ?? null,
        keybindings,
        onAddTerminalContext: addTerminalContextToDraftStable,
        onSplitTerminal: splitPanelTerminalStable,
        onSplitTerminalVertical: splitPanelTerminalVerticalStable,
        onNewTerminal: addTerminalSurfaceStable,
        onActiveTerminalChange: activatePanelTerminalStable,
        onCloseTerminal: closePanelTerminalStable,
        splitShortcutLabel: splitTerminalShortcutLabel ?? undefined,
        splitVerticalShortcutLabel: splitTerminalVerticalShortcutLabel ?? undefined,
        newShortcutLabel: newTerminalShortcutLabel ?? undefined,
        closeShortcutLabel: closeTerminalShortcutLabel ?? undefined,
      }}
      pullRequest={{
        capabilityKnown: pullRequestsCapabilityKnown,
        supported: supportsPullRequests,
        projectId: activeThread.projectId,
        pullRequests: visiblePullRequests,
        linkedPullRequest: linkedThreadPullRequest,
        branchPullRequest: activeThreadShell?.branchPullRequest ?? activeThread.branchPullRequest,
        onBack:
          pullRequestsSurfaceAvailable && visiblePullRequestCount > 1
            ? addPullRequestsSurfaceStable
            : undefined,
      }}
      issuesSupported={serverConfig?.environment.capabilities.issues === true}
      files={{
        projectId: activeProject?.id,
        projectName: activeProject?.title ?? null,
        workspaceRoot: activeWorkspaceRoot,
        availableEditors,
        pendingSurfaceIds: pendingFileSurfaceIds,
        onOpenFile: openFileSurfaceStable,
        onAttachFile: canAttachPreviewFile ? onAttachPreviewFile : undefined,
        onPendingChange: handleFilePendingChangeStable,
      }}
    />
  ) : null;
  const panelToggleControlProps = {
    terminalAvailable: activeProject !== null,
    terminalOpen: terminalUiState.terminalOpen,
    terminalShortcutLabel: shortcutLabelForCommand(keybindings, "terminal.toggle"),
    threadPanelOpen,
    threadPanelPresentation,
    threadPanelPopoverHandle,
    threadPanelShortcutLabel: shortcutLabelForCommand(keybindings, "threadPanel.toggle"),
    rightPanelAvailable: activeProject !== null,
    rightPanelOpen,
    rightPanelShortcutLabel: shortcutLabelForCommand(keybindings, "rightPanel.toggle"),
    onToggleTerminal: toggleTerminalVisibilityStable,
    onToggleThreadPanel: toggleThreadPanelStable,
    onToggleRightPanel: toggleRightPanelStable,
  } satisfies PanelLayoutControlsProps;
  // Keep editor actions and panel toggles in one row so the title yields to both.
  const inlineChatControls =
    compactComposer || ((launcherHeader || editorPaneHidden) && !rightPanelPresent);
  const tabbedChats = inlineChatControls && chatTabs.length > 1;
  const hideChatTitle = tabbedChats || (launcherHeader && isDraftHeroState);
  const appChatActions =
    (launcherHeader || editorPaneHidden) && !compactComposer && !buildDraft
      ? { onNewChatBesideApp: handleNewThreadInActiveProjectStable, onOpenAppPane: openAppPane }
      : launcherChat
        ? {
            onNewChatBesideApp: handleNewThreadInActiveProjectStable,
            onCloseChatBesideApp: buildDraft ? undefined : toggleEditorChat,
          }
        : workspaceCompact
          ? {
              onNewChatBesideApp: launcherHeader
                ? handleNewThreadInActiveProjectStable
                : startNewChatBesideApp,
              onCloseChatBesideApp:
                library.pickerOpen && !workspaceApp ? undefined : toggleWorkspaceAppChat,
            }
          : {};
  const rightPanelMaximizeShortcutLabel = shortcutLabelForCommand(
    keybindings,
    "rightPanel.toggleMaximized",
  );
  const panelToggleControls = (
    <PanelLayoutControls
      {...panelToggleControlProps}
      showThreadPanelControl={
        !launcherHeader &&
        !isAlwaysOnThread &&
        !compactComposer &&
        !browserApp &&
        !inlineRightPanelOwnsTitleBar
      }
      showTerminalControl={!launcherHeader && !isAlwaysOnThread && !compactComposer && !browserApp}
      showRightPanelControl={!compactComposer && !browserApp && (!launcherHeader || rightPanelOpen)}
      {...appChatActions}
      newChatBesideAppDisabled={
        !launcherHeader && isLocalDraftThread && timelineEmpty && !appTabs?.active
      }
    />
  );
  const threadPanelHeaderControl = <ThreadPanelHeaderControl {...panelToggleControlProps} />;
  const browserChatCloseControl = (
    <ThreadPanelHeaderControl
      {...panelToggleControlProps}
      showThreadPanelControl={false}
      onCloseChatBesideApp={toggleRightPanelMaximizedStable}
    />
  );
  // Agent-Native: once the chat's app pane is closed, the header offers that app back (ENG-14731).
  const chatAppReopenControl =
    launcherHeader || embedded || shellAppEntries.length === 0 ? null : (
      <ChatAppReopenButton appKey={reopenAppKey} />
    );
  const panelLayoutControls = (
    <WorkspaceTitlebarControls
      showMaximizeControl={!shouldUsePlanSidebarSheet}
      rightPanelOpen={rightPanelOpen}
      animationsActive={panelAnimationsActive}
      maximized={rightPanelMaximized}
      onToggleMaximized={toggleRightPanelMaximizedStable}
      chatToggle={browserApp}
      maximizeShortcutLabel={rightPanelMaximizeShortcutLabel}
    >
      {panelToggleControls}
      {chatAppReopenControl}
    </WorkspaceTitlebarControls>
  );
  const workspaceFileDropHandlers = makeWorkspaceFileDropHandlers({
    setDragActive: setIsWorkspaceFileDragActive,
    addFiles: addDroppedFilesToComposer,
    addFolders: addDroppedFoldersToComposer,
    onUriDrop: addDroppedAppViewToComposer,
    onUnreadyImages: handleUnreadyDroppedImagesStable,
  });

  // The details fragment's compiler cache depends on these values instead of the whole thread.
  const {
    environmentId: detailsEnvironmentId,
    id: detailsThreadId,
    projectId: detailsProjectId,
    worktreePath: detailsWorktreePath,
  } = activeThread;
  const detailsTaskList = embedded ? null : findLatestTaskList(serverProjection);

  const content = (
    <div
      ref={setWorkspaceLayoutElement}
      className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden bg-background"
    >
      {embedded ? null : (
        <DeviceSetupDialogHost threadKey={activeThreadKey} threadRef={activeThreadRef} />
      )}
      {rightPanelControlsAtRoot && !embedded && !compactComposer ? panelLayoutControls : null}
      <div
        className={cn(
          "flex min-h-0 flex-col overflow-x-hidden",
          browserChatBeside ? "min-w-[320px]" : "min-w-0",
          rightPanelMaximized ? "w-0 flex-none" : "flex-1",
        )}
        data-chat-column-maximized-away={rightPanelMaximized ? "true" : "false"}
        data-chat-column
        data-sidebar-style={appearance ?? undefined}
        data-app-split-chat={browserChatBeside ? "true" : undefined}
        style={
          {
            "--chat-header-height": embedded ? "0px" : "var(--workspace-topbar-height)",
          } as CSSProperties
        }
        inert={rightPanelMaximized}
        onMouseUp={preventMiddleClickPasteOutsideEditable}
      >
        {embedded ? null : (
          <header
            ref={threadPanelPopoverAnchorRef}
            data-chat-header
            data-launcher-chat={launcherHeader || undefined}
            className={cn(
              "relative bg-background [[data-panel-animations=true]_&]:motion-safe:transition-[padding-left] [[data-panel-animations=true]_&]:motion-safe:duration-(--panel-animation-duration) [[data-panel-animations=true]_&]:motion-safe:ease-out",
              isElectron
                ? cn(
                    "drag-region flex h-[var(--workspace-topbar-height)] min-h-[var(--workspace-topbar-height)] shrink-0 items-center",
                    compactComposer ? "pl-3 pr-2.5 sm:pl-5" : "px-3 sm:px-5",
                    // A chat right of its app ends under the window's own buttons.
                    compactComposer &&
                      "wco:in-data-[chat-edge=right]:pr-(--workspace-native-controls-inset)",
                    reserveTitleBarControlInset &&
                      !inlineRightPanelOwnsTitleBar &&
                      !compactComposer &&
                      "wco:pr-(--workspace-native-controls-inset)",
                  )
                : cn(
                    "flex h-[var(--workspace-topbar-height)] min-h-[var(--workspace-topbar-height)] shrink-0 items-center pl-(--workspace-gutter-start)",
                    compactComposer ? "pr-2.5" : "pr-(--workspace-gutter-end)",
                  ),
              // The wco insets above win over this in the stylesheet, so window buttons keep their space.
              (launcherHeader || appearance) && "pr-3 sm:pr-3",
              hideChatTitle && "justify-end",
              COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS,
            )}
          >
            {isElectron && rightPanelControlsAtRoot ? (
              <span
                aria-hidden
                className="pointer-events-none fixed top-[var(--workspace-controls-top)] right-[var(--workspace-controls-right)] h-[var(--workspace-topbar-height)] w-28 [-webkit-app-region:no-drag]"
              />
            ) : null}
            {!inlineChatControls && !rightPanelControlsAtRoot && !rightPanelControlsInPanel
              ? panelLayoutControls
              : null}
            {inlineRightPanelOwnsTitleBar && !launcherHeader && !browserApp
              ? threadPanelHeaderControl
              : null}
            {browserChatBeside && !shouldUsePlanSidebarSheet ? browserChatCloseControl : null}
            {tabbedChats ? (
              <ChatSidebarTabs
                tabs={chatTabs}
                activeKey={activeThreadKey ?? ""}
                onSelect={selectChatTab}
                onClose={closeChatTab}
              />
            ) : null}
            {hideChatTitle ? null : brandedHeader && appearance ? (
              <SidebarBrand
                iconOnly={isServerThread}
                appearance={appearance}
                showAcp={showAcp}
                provider={override ? selectedProviderEntry?.displayName : undefined}
              />
            ) : null}
            {hideChatTitle ? null : !brandedHeader || !appearance || isServerThread ? (
              <ChatHeader
                activeThreadEnvironmentId={activeThread.environmentId}
                activeThreadId={activeThread.id}
                isServerThread={isServerThread}
                activeThreadTitle={alwaysOnBotDisplayName({
                  isDefault: activeThread.id === ALWAYS_ON_DEFAULT_THREAD_ID,
                  name: appChatHeading({
                    title: activeThread.title,
                    appName: appChatName,
                    renamed: activeThreadShell?.titleRenamed,
                    provider: selectedProviderEntry?.displayName,
                    driver: selectedProvider,
                    agentId: selectedProviderEntry?.acpRegistryAgentId,
                    model: activeUsageModel,
                    draft: !isServerThread,
                  }),
                })}
                activeThreadLinkOrigin={
                  activeThreadShell?.linkOrigin == null
                    ? null
                    : (originEnvironmentLabel ?? activeThreadShell.linkOrigin.label)
                }
                activeProject={activeProject ?? null}
                originTitle={originLink?.title ?? null}
                originDescription={originLink?.description ?? null}
                onOpenOrigin={openOriginStable}
                originThreadEnvironmentId={originRef?.environmentId}
                originThreadId={originRef?.threadId}
                rightPanelOpen={inlineRightPanelOwnsTitleBar}
                besideApp={inlineChatControls}
                // A pop-out is pinned to its thread, so its project is a label there.
                {...(poppedOut
                  ? {}
                  : { onNewThreadInProject: handleNewThreadInActiveProjectStable })}
                {...(activeDraftLogicalProjectKey && !IS_AGENT_NATIVE
                  ? { onOpenProjectSettings: handleOpenDraftProjectSettingsStable }
                  : {})}
                {...(threadFindEnabled ? { onFindInThread: openThreadFindStable } : {})}
              />
            ) : null}
            {inlineChatControls ? panelToggleControls : null}
          </header>
        )}

        <div className="relative flex min-h-0 min-w-0 flex-1">
          <ThreadFindCanvas
            findOptions={{
              skills: timelineSkills,
              progressive: serverConfig?.threadFindProgressive === true,
              serverSkills: serverConfig?.threadFindServerSkills === true,
              providerInstanceId: activeProviderInstanceId,
              thread: activeThreadRef,
              enabled: threadFindEnabled,
            }}
            store={chatCanvasStore}
            rightPanelOpen={rightPanelOpen}
            threadRef={detailsCardThread}
            preview={canvasPreview}
            detailsCardTopInset={isThreadFindActive ? THREAD_FIND_BAR_RESERVED_HEIGHT : 0}
            composerOverlayElement={isDraftHeroState ? null : composerOverlayElement}
            data-chat-workspace-drop-target="true"
            onDragEnter={workspaceFileDropHandlers.onDragEnter}
            onDragOver={workspaceFileDropHandlers.onDragOver}
            onDragLeave={workspaceFileDropHandlers.onDragLeave}
            onDrop={workspaceFileDropHandlers.onDrop}
          >
            <ThreadFind stepRef={findStepRef} onClose={focusComposerStable} />
            {computerUseBanners.dialog}
            {isWorkspaceFileDragActive ? <WorkspaceFileDropOverlay /> : null}
            <ModChatStatus environmentId={activeThread.environmentId} threadId={activeThread.id} />
            <ChatBannerLane
              environmentId={activeThread.environmentId}
              providerStatus={reconnect ? null : visibleProviderStatus}
              providerStatusDismissalKey={providerStatusDismissalKey}
              onOpenProviderSetup={openProviderSetupStable}
              threadId={activeThread.id}
              threadError={
                // The setup card already says why the last message failed, and what to do.
                (workspaceError ||
                  (!reconnect && visibleProviderStatus !== null && providerNeedsSetup)) &&
                threadErrorIsServerRuntimeError
                  ? null
                  : timelineThreadError
              }
              threadErrorClass={
                threadErrorIsServerRuntimeError ? (serverRuntime?.lastErrorClass ?? null) : null
              }
              threadErrorCode={
                threadErrorIsServerRuntimeError ? (serverRuntime?.lastErrorCode ?? null) : null
              }
              onRetry={
                threadErrorIsServerRuntimeError &&
                (transportRetry || reconnect) &&
                resumeAvailable &&
                canOperateThread &&
                !isSendBusy &&
                !isResuming &&
                !isRevertingCheckpoint &&
                !threadDetailLoading &&
                !activeEnvironmentUnavailable &&
                missingWorkspace === null
                  ? onComposerResumeStable
                  : undefined
              }
              threadErrorBannerKey={threadErrorBannerKey}
              setThreadError={setThreadError}
              setThreadErrorBannerDismissTick={setThreadErrorBannerDismissTick}
            />
            <div
              {...conversationArea}
              onPointerDownCapture={(event) => {
                if (!event.isPrimary || event.button !== 0) return;
                lockSelectionDuringTimelineDrag(composerOverlayElement, view);
              }}
              className="relative flex min-h-0 flex-1 flex-col bg-background"
            >
              <ThreadWorkspaceMutationIdProvider workspace={threadWorkspace}>
                <ThreadTimeline
                  installRuns={installRuns}
                  sourceMessage={sourceMessage}
                  onSendAppUpdate={sendAppUpdateStable}
                  turnNavigationRef={turnNavigationRef}
                  pendingApprovals={pendingApprovals}
                  heldApprovalRequestIds={heldApprovalRequestIds}
                  respondingRequestIds={respondingRequestIds}
                  onRespondToApproval={onRespondToApprovalStable}
                  canOperateThread={canOperateThread}
                  threadDetailRef={routeThreadDetailRef}
                  entriesInput={timelineEntriesInput}
                  draftEntries={isServerThread ? null : draftTimelineEntries}
                  activeThreadKey={activeThreadKey}
                  syncing={threadSyncPhase !== null}
                  detailLoading={threadDetailLoading}
                  citationRequest={citationRequest}
                  citationHistory={citationHistory}
                  onCiteAssistantText={citeAssistantTextStable}
                  getShortcutContext={getShortcutContextStable}
                  {...(sideChat.available && sideChatDisabledReason === null
                    ? { onAskAssistantTextInSideChat: askInSideChatStable }
                    : {})}
                  onReplyToResponse={replyToResponseStable}
                  {...(activeProject && !runsOutsideHostCheckout
                    ? { onRunShellCommand: parentPanel?.runShellCommand ?? runShellCommandStable }
                    : {})}
                  isWorking={isWorking}
                  runlessWorkActive={runlessWorkStartedAt !== null}
                  isCompacting={isCompacting}
                  awaitingUser={
                    activePendingApproval !== null
                      ? "approval"
                      : activePendingUserInput !== null ||
                          // A secret request has no runtime request; the shell carries it.
                          activeThreadShell?.hasPendingUserInput === true
                        ? "input"
                        : null
                  }
                  awaitingRequestId={
                    activePendingApproval?.requestId ?? activePendingUserInput?.requestId ?? null
                  }
                  activeTurnStartedAt={activeWorkStartedAt}
                  providerStartingLabel={
                    providerStartingRun?.providerStartingLabelMsg
                      ? messages(providerStartingRun.providerStartingLabelMsg)
                      : null
                  }
                  providerStarting={
                    providerStartingRun?.providerStartingLabelMsg
                      ? (providerStartingRun.providerStarting ?? null)
                      : null
                  }
                  worktreeSetup={worktreeSetup}
                  onCancelWorktreeSetup={onCancelWorktreeSetupStable}
                  retryableWorkspacePreparationRunIds={retryableWorkspacePreparationRunIds}
                  onRetryWorkspacePreparation={onRetryWorkspacePreparationStable}
                  {...(draftId
                    ? { onWorktreeSetupWorkLocally: onWorktreeSetupWorkLocallyStable }
                    : {})}
                  {...(onOpenWorktreeSetupTerminal ? { onOpenWorktreeSetupTerminal } : {})}
                  isPreparingWorktree={isPreparingWorktree}
                  footer={timelineFooter}
                  footerStatus={
                    shownThreadSyncPhase === null ? null : (
                      <ThreadSyncStatus phase={shownThreadSyncPhase} loadError={threadLoadError} />
                    )
                  }
                  listRef={legendListRef}
                  runs={serverProjection?.runs ?? []}
                  latestRun={activeActivityRun}
                  announcedRun={announcedRun(activeActivityRun, serverProjection?.runs ?? [])}
                  detailBehindShell={isDetailBehindShell(
                    activeLatestRun,
                    activeThreadShell?.latestRun ?? null,
                  )}
                  runningRunId={activeRunningTurnId}
                  turnDiffSummaries={turnDiffSummaries}
                  activeThreadEnvironmentId={
                    displayedThreadRef?.environmentId ?? activeThread.environmentId
                  }
                  routeThreadKey={displayedTimelineKey}
                  displayThreadKey={displayedTimelineKey}
                  announceTurnStatus={!isProviderSubagent}
                  onOpenToolDiff={parentPanel?.openToolDiff ?? onOpenToolDiffStable}
                  {...(canForkInView ? { onForkFromRun: onForkFromRunStable } : {})}
                  onOpenThread={onOpenRelatedThreadStable}
                  subagentRequests={subagentRequests}
                  parentThreadLink={timelineOriginLink}
                  workflowOpening={workflowOpening}
                  supportsConversationRollback={supportsConversationRollback}
                  threadStartCheckpointAvailable={threadStartCheckpointAvailable}
                  availableRevertTurnCounts={availableRevertTurnCounts}
                  onRevertToTurnCount={onRevertTimelineTurnStable}
                  onUseArtifactTemplate={insertArtifactTemplateStable}
                  onSendAppMessage={sendAppMessageStable}
                  isRevertingCheckpoint={isRevertingCheckpoint}
                  onImageExpand={onExpandTimelineImageStable}
                  onFileOpen={openFileAttachmentStable}
                  onFileDownload={downloadFileAttachmentStable}
                  markdownCwd={gitCwd ?? undefined}
                  resolvedTheme={resolvedTheme}
                  timestampFormat={timestampFormat}
                  workspaceRoot={activeWorkspaceRoot}
                  skills={timelineSkills}
                  anchorMessageId={timelineAnchorMessageId}
                  onAnchorReady={onTimelineAnchorReadyStable}
                  onAnchorSizeChanged={onTimelineAnchorSizeChangedStable}
                  contentInsetEndAdjustment={composerTimelineInset}
                  liveFollowEnabled={timelineLiveFollowEnabled}
                  onIsAtEndChange={onIsAtEndChangeStable}
                  onViewportAttach={attachTimelineViewport}
                  onFooterGrow={onTimelineFooterGrowStable}
                  onScrollToEnd={scrollToEnd}
                  hideEmptyPlaceholder={
                    buildHero ||
                    isDraftHeroState ||
                    threadDetailLoading ||
                    compactComposer ||
                    !!installTurn
                  }
                  emptyPlaceholderInset={composerReservedHeight}
                  topFadeEnabled={!hasTimelineTopBanner}
                  {...(threadHistoryControls === undefined
                    ? {}
                    : { historyControls: threadHistoryControls })}
                />
              </ThreadWorkspaceMutationIdProvider>

              {showScrollToBottom && !isThreadFindActive && (
                <ScrollToEndButton
                  bottom={scrollToEndClearance + 4}
                  summary={scrollToEndSummary}
                  onScrollToEnd={() => scrollToEnd(true)}
                />
              )}
            </div>

            <div
              {...workspaceAreaProps(
                "composer",
                2,
                showProviderSubagentBar ? "Subagent" : undefined,
              )}
              ref={(overlay: HTMLDivElement | null) => {
                setComposerOverlayElement(overlay);
                attachFollowComposerOverlay(overlay);
              }}
              inert={isRevertingCheckpoint}
              data-chat-composer-overlay="true"
              className={cn(
                TIMELINE_SELECTION_DRAG_LOCK_CLASS,
                "scrollbar-gutter-both",
                buildHero
                  ? "pointer-events-none absolute inset-0 z-20 flex min-h-0 items-start overflow-auto"
                  : isDraftHeroState && launcherHeader
                    ? "pointer-events-none absolute inset-0 z-20 flex min-h-0 flex-col items-start overflow-auto before:basis-[max(0px,calc(33%-3rem))] *:shrink-0"
                    : isDraftHeroState
                      ? "pointer-events-none absolute inset-0 z-20 flex min-h-0 flex-col items-start overflow-auto before:basis-[max(0px,calc(50%-5rem))] *:shrink-0 [@media(max-height:34rem)]:before:basis-[max(0px,calc(100%-12rem))]"
                      : "pointer-events-none absolute inset-x-0 bottom-0 z-20 pt-1.5 sm:pt-2",
              )}
            >
              <div
                ref={draftHeroTransitionGroupRef}
                className={cn("chat-composer-lane w-full", buildHero && "my-auto min-h-0")}
              >
                <div
                  data-chat-composer-stack="true"
                  className="group/composer-stack pointer-events-auto relative z-10 mx-auto w-full max-w-(--chat-content-max-width)"
                >
                  {buildHero ? (
                    <div className="mb-6 text-center">
                      <h1 className="font-semibold text-2xl tracking-tight text-foreground sm:text-3xl">
                        {gt`What would you like to build?`}
                      </h1>
                      <p className="mt-2 text-sm text-muted-foreground">
                        {gt`Private on this Mac. Saves to My Apps when you keep it.`}
                      </p>
                    </div>
                  ) : null}
                  {isDraftHeroState ? (
                    <div
                      className={
                        launcherHeader
                          ? "pb-2"
                          : IS_AGENT_NATIVE && shellAppEntries.length > 0
                            ? "pt-10 pb-2 sm:pt-16"
                            : "absolute inset-x-0 bottom-full"
                      }
                    >
                      <div
                        // The dictation level pill floats in the same spot, so the headline steps up for it.
                        className="pb-4 group-has-data-[composer-shoulder-tab]/composer-stack:pb-0 group-has-data-[chat-composer-dictation-pill]/composer-stack:pb-14"
                        style={
                          forceExpandedMobileComposer
                            ? { viewTransitionName: MOBILE_DRAFT_HEADLINE_VIEW_TRANSITION_NAME }
                            : undefined
                        }
                      >
                        <DraftHeroHeadline
                          appearance={appearance}
                          draftId={draftId}
                          activeProjectRef={activeProjectRef}
                          activeProjectTitle={activeProject?.title ?? null}
                        />
                      </div>
                    </div>
                  ) : null}
                  <div
                    ref={draftHeroComposerAnchorRef}
                    className={cn(
                      "relative z-10",
                      // Only while the transition runs: the name stops the glass inside from blurring.
                      forceExpandedMobileComposer &&
                        "in-data-[mobile-composer-route-transition=true]:[view-transition-name:t3-mobile-composer]",
                    )}
                  >
                    <ChildThreadApprovals
                      threadRef={activeThreadRef}
                      onOpenThread={onOpenRelatedThreadStable}
                    />
                    <PendingAppApprovals
                      updatedAt={activeThreadShell?.updatedAt ?? activeThread.updatedAt}
                      threadRef={
                        activeThreadId === null
                          ? undefined
                          : { environmentId, threadId: activeThreadId }
                      }
                      entries={timelineEntries}
                      environmentId={
                        displayedThreadRef?.environmentId ?? activeThread.environmentId
                      }
                      onSendAppMessage={sendAppMessageStable}
                    />
                    <div className="relative">
                      {sourceRun &&
                        activeProjectCwd &&
                        !activeThreadWorktreePath &&
                        (pendingApprovals.length > 0 ||
                          (!isSendBusy &&
                            optimisticUserMessages.length === 0 &&
                            !activePendingUserInput)) && (
                          <Suspense fallback={null}>
                            <SourceTurnStatus
                              workspace={activeProjectCwd}
                              target={sourceTarget}
                              thread={{ environmentId, threadId: sourceRun.threadId }}
                              messageId={sourceMessage?.messageId ?? sourceRun.userMessageId}
                              messageIds={sourceRunMessageIds}
                              turn={
                                sourceProjection
                                  ? { environmentId, run: sourceRun, projection: sourceProjection }
                                  : undefined
                              }
                              pending={pendingApprovals.length > 0}
                              settled={latestRunSettled && !isWorking}
                              completed={sourceRun.status === "completed"}
                              failed={sourceRun.status === "failed"}
                            />
                          </Suspense>
                        )}
                      {stoppedBuild && (
                        <ComposerBannerStack
                          detached
                          items={[
                            {
                              id: "stopped-build",
                              variant: buildRun?.status === "failed" ? "error" : "warning",
                              icon: <CircleStopIcon />,
                              title:
                                buildRun?.status === "failed"
                                  ? gt`Build failed`
                                  : gt({ context: "agent status" })`Stopped`,
                              description: stoppedBuild.name,
                              actions: (
                                <>
                                  <Button
                                    size="xs"
                                    variant="ghost"
                                    disabled={!canOperateThread || isSendBusy || isResuming}
                                    onClick={() =>
                                      dispatchMenuAction(`launcher.deleteBuild.${stoppedBuild.id}`)
                                    }
                                  >
                                    {gt`Delete`}
                                  </Button>
                                  <Button
                                    size="xs"
                                    disabled={
                                      !canOperateThread ||
                                      isResuming ||
                                      isRevertingCheckpoint ||
                                      isSendBusy ||
                                      threadDetailLoading ||
                                      activeEnvironmentUnavailable ||
                                      !!missingWorkspace ||
                                      !!activePendingApproval ||
                                      !!activePendingUserInput ||
                                      (providerRequiresSetup && !canManageProviders)
                                    }
                                    onClick={() => void onResume()}
                                  >
                                    {providerNeedsSetup ? gt`Connect AI` : gt`Resume`}
                                  </Button>
                                </>
                              ),
                            },
                          ]}
                        />
                      )}
                      {launcherChat &&
                      !editorTab?.buildThread &&
                      !buildDraft &&
                      composerMounted &&
                      !isWorking &&
                      !queuedRunEdit.isEditing &&
                      !activePendingApproval &&
                      !activePendingUserInput ? (
                        <Suspense fallback={null}>
                          <EditorSuggestions
                            workspaceRoot={activeProjectCwd}
                            target={composerDraftTarget}
                            last={timelineMessages.at(-1)}
                            onPick={(prompt) =>
                              void deliverAppChat({ prompt, submit: false, reveal: true })
                            }
                          />
                        </Suspense>
                      ) : null}
                      <ComposerSurface.Shell
                        data-source-composer={(launcherChat && library.sourceChat) || undefined}
                        contextRow={showComposerContextStrip}
                      >
                        <ComposerSurface.Host
                          inert={queuedRunEdit.isSaving}
                          aria-busy={queuedRunEdit.isSaving}
                        >
                          <div className="relative z-10">
                            {showProviderSubagentBar ? (
                              <ProviderSubagentBar
                                provider={selectedProviderEntry ?? null}
                                showInstanceBadge={
                                  selectedProviderEntry !== undefined &&
                                  shouldShowInstanceBadge(
                                    selectedProviderEntry,
                                    providerInstanceEntries,
                                  )
                                }
                                modelLabel={providerSubagentModelLabel}
                                effortLabel={providerSubagentEffortLabel}
                                environmentId={environmentId}
                                status={providerSubagentStatus}
                                onOpenParent={
                                  originLink?.open === undefined ? null : openOriginStable
                                }
                                actions={
                                  selectedProviderEntry?.driverKind === "antigravity" ? (
                                    <NativeChildWorkDialog
                                      environmentId={environmentId}
                                      threadId={threadId}
                                    />
                                  ) : null
                                }
                              />
                            ) : null}
                            {composerMounted && isServerThread && isAlwaysOnThread ? (
                              <AssistantSuggestionChips
                                environmentId={environmentId}
                                thread={activeThread}
                                runs={serverProjection?.runs ?? EMPTY_RUNS}
                                messages={timelineMessages}
                                running={phase === "running" || phase === "connecting"}
                                onSend={sendAppMessageStable}
                              />
                            ) : null}
                            {composerMounted &&
                            !embedded &&
                            isServerThread &&
                            environmentId === primaryEnvironment?.environmentId ? (
                              <ModIdeaPilot
                                environmentId={environmentId}
                                threadId={threadId}
                                runId={latestRunSettled ? (activeLatestRun?.runId ?? null) : null}
                                feedbackMode={settings.agentFeedback.mode}
                              />
                            ) : null}
                            {!composerMounted ? null : (
                              <ChatComposer
                                onPromptEdit={prepareWorktreeOnEdit}
                                canOperateThread={canOperateThread}
                                reportedModelSelection={reportedModelSelection}
                                multipleModelSelections={multipleModelSelections}
                                supportsMultipleModels={
                                  serverConfig?.environment.capabilities
                                    .requiredWorktreeBootstrap === true
                                }
                                onMultipleModelSelectionsChange={setMultipleModelSelectionsStable}
                                composerRef={composerRef}
                                composerDraftTarget={composerDraftTarget}
                                environmentId={environmentId}
                                attachmentUploadsCapabilityKnown={attachmentUploadsCapabilityKnown}
                                supportsAttachmentUploads={supportsAttachmentUploads}
                                supportsQuestionAttachments={supportsQuestionAttachments}
                                maxFileAttachmentBytes={maxFileAttachmentBytes}
                                indirectUploadRoute={indirectRoute}
                                routeKind={routeKind}
                                routeThreadRef={routeThreadRef}
                                draftId={draftId}
                                activeThreadId={activeThreadId}
                                activeThread={activeThread}
                                activeThreadRuns={serverProjection?.runs ?? EMPTY_RUNS}
                                readPromptHistory={readPromptHistoryStable}
                                forceExpandedOnMobile={
                                  forceExpandedMobileComposer && isDraftHeroState
                                }
                                projectSelectionRequired={
                                  isLocalDraftThread && activeProject === null
                                }
                                phase={phase}
                                canSteer={canSteer}
                                canInterrupt={canInterruptRunningThread}
                                isSendBusy={
                                  (isSendBusy && !sendQueuesBehindSetup) ||
                                  (setupQueueSendThreadKey !== null &&
                                    setupQueueSendThreadKey === activeThreadKey) ||
                                  queuedRunEdit.isSaving ||
                                  isResuming
                                }
                                canResume={resumeAvailable && !refused && !stoppedBuild}
                                isRevertingCheckpoint={isRevertingCheckpoint}
                                sendDisabledReason={
                                  !canOperateThread
                                    ? gt`This connection cannot change threads.`
                                    : ((missingWorkspace && !queuedRunEdit.isEditing
                                        ? gt`Workspace folder missing`
                                        : null) ??
                                      threadHandoffSendBlockReason(activeThreadShell, messages) ??
                                      (isEnvironmentChanging
                                        ? gt`Preparing machine`
                                        : isRevertingCheckpoint
                                          ? gt`Rewinding conversation`
                                          : feedbackUploading
                                            ? gt`Sending feedback`
                                            : threadLoadError !== null
                                              ? gt`Could not load conversation`
                                              : threadDetailLoading
                                                ? gt`Messages loading`
                                                : worktreeSetupBlocksSend
                                                  ? gt`Preparing worktree`
                                                  : projectCloneSendBlockReason))
                                }
                                isPreparingWorktree={isPreparingWorktree && !sendQueuesBehindSetup}
                                scrollToEndShown={showScrollToBottom && !isThreadFindActive}
                                bannerItems={
                                  isDraftHeroState || composerBannerItems.length === 0
                                    ? EMPTY_COMPOSER_BANNER_ITEMS
                                    : composerBannerItems
                                }
                                appSelectionScope={
                                  !embedded &&
                                  !queuedRunEdit.isEditing &&
                                  !activePendingApproval &&
                                  !activePendingUserInput &&
                                  (launcherChat || (workspaceAppMode === "panel" && workspaceApp))
                                    ? routeThreadKey
                                    : null
                                }
                                appSelectionWorkspaceKey={
                                  workspaceApp ? shellAppKey(workspaceApp) : null
                                }
                                appSelectionLauncher={launcherChat}
                                resumeCompactionTokens={resumeCompactionTokens}
                                keepFullHistory={keepFullHistory}
                                onToggleKeepFullHistory={toggleKeepFullHistoryStable}
                                sideChatAvailable={sideChat.available}
                                sideChatDisabledReason={sideChatDisabledReason}
                                onForkLatest={onForkLatest}
                                onFreshSession={
                                  freshSessionCommandAvailable ? armFreshSessionStable : undefined
                                }
                                onUsageLimitsCommand={
                                  usageLimitsOffered && usageLimitsKey !== null
                                    ? openUsageLimits
                                    : undefined
                                }
                                environmentUnavailable={activeEnvironmentUnavailableState}
                                activePendingApproval={activePendingApproval}
                                pendingApprovals={pendingApprovals}
                                onHeldRequestIdsChange={onHeldRequestIdsChange}
                                pendingUserInputs={pendingUserInputs}
                                activePendingIsResponding={activePendingIsResponding}
                                respondingRequestIds={respondingRequestIds}
                                runtimeMode={runtimeMode}
                                defaultRuntimeMode={defaultRuntimeMode}
                                lockedProvider={modelPickerLockedProvider}
                                providerStatuses={composerProviders as ServerProvider[]}
                                providerCatalogKnown={serverConfig !== null}
                                connectBeforeSend={providerNeedsSetup}
                                activeProjectDefaultModelSelection={
                                  activeProjectDefaultModelSelection
                                }
                                activeThreadModelSelection={composerThreadModelSelection}
                                activeProjectId={activeProject?.id ?? null}
                                projectName={activeProject?.title}
                                compactThreadUnavailable={compactThreadUnavailable}
                                compactDisabled={compactDisabled}
                                resolvedTheme={resolvedTheme}
                                settings={settings}
                                keybindings={keybindings}
                                getShortcutContext={getShortcutContextStable}
                                terminalOpen={Boolean(terminalUiState.terminalOpen)}
                                gitCwd={gitCwd}
                                pullRequestProjectId={
                                  supportsPullRequests ? (activeProject?.id ?? null) : null
                                }
                                pullRequestRepository={
                                  supportsPullRequests ? activeProjectRepository : null
                                }
                                threadPullRequests={
                                  (activeThreadShell ?? activeThread)?.pullRequests
                                }
                                onComposerOverlayHeightChange={publishComposerOverlayHeightStable}
                                permissionsShownInStrip={
                                  showComposerContextStrip && !isServerThread
                                }
                                promptRef={promptRef}
                                composerImagesRef={composerImagesRef}
                                composerFilesRef={composerFilesRef}
                                composerTerminalContextsRef={composerTerminalContextsRef}
                                onPageScrollKeyDown={onComposerPageScrollKeyDownStable}
                                onPageScrollKeyUp={onComposerPageScrollKeyUpStable}
                                onPageScrollRelease={onComposerPageScrollReleaseStable}
                                onCompactContext={onComposerCompactContextStable}
                                onSend={onComposerSendStable}
                                onSteerNextQueuedMessage={steerNextQueuedMessageStable}
                                threadOwesWork={threadOwesWorkStable}
                                captureDetachedSend={captureDetachedSend}
                                onResume={onComposerResumeStable}
                                onInterrupt={onInterruptStable}
                                onSelectActivePendingUserInputOption={
                                  onSelectActivePendingUserInputOptionStable
                                }
                                onAdvanceActivePendingUserInput={
                                  onAdvanceActivePendingUserInputStable
                                }
                                onSubmitActivePendingUserInputAnswer={
                                  onSubmitActivePendingUserInputAnswer
                                }
                                onDismissActivePendingUserInput={onDismissUserInputStable}
                                onPreviousActivePendingUserInputQuestion={
                                  onPreviousActivePendingUserInputQuestionStable
                                }
                                onChangeActivePendingUserInputCustomAnswer={
                                  onChangeActivePendingUserInputCustomAnswer
                                }
                                onProviderModelSelect={onProviderModelSelectStable}
                                onOpenProviderSetup={openProviderSetupStable}
                                onConnectAi={connectAi}
                                getModelDisabledReason={getModelDisabledReason}
                                handleRuntimeModeChange={handleRuntimeModeChangeStable}
                                focusComposer={focusComposerStable}
                                scheduleComposerFocus={scheduleComposerFocusStable}
                                setThreadError={setThreadError}
                                onExpandImage={onExpandDraftImage}
                                onFileOpen={openFileAttachmentStable}
                                editingQueuedAttachments={queuedRunEdit.editingAttachments}
                                removedEditingQueuedAttachments={
                                  queuedRunEdit.removedEditingAttachments
                                }
                                onRemoveEditingQueuedAttachment={
                                  queuedRunEdit.removeEditingAttachment
                                }
                                onRestoreEditingQueuedAttachment={
                                  queuedRunEdit.restoreEditingAttachment
                                }
                                canMoveEditingQueuedMessageToStash={
                                  queuedRunEdit.canMoveEditToStash
                                }
                                onMoveEditingQueuedMessageToStash={queuedRunEdit.removeEditedRun}
                              />
                            )}
                          </div>
                        </ComposerSurface.Host>
                        <div className="min-h-0">
                          <div
                            data-terminal-open={terminalUiState.terminalOpen ? "true" : undefined}
                            className="relative z-0"
                          >
                            {showComposerContextStrip && (
                              <div className="pointer-events-auto">
                                <BranchToolbar
                                  forceNewWorktree={multipleModelSelections !== null}
                                  ref={branchToolbarRef}
                                  environmentId={activeThread.environmentId}
                                  threadId={activeThread.id}
                                  projectId={activeThread.projectId}
                                  worktreePath={activeThread.worktreePath}
                                  isServerThread={isServerThread}
                                  showGitControls={
                                    workspaceModesOffered &&
                                    (!IS_AGENT_NATIVE ||
                                      !isDraftHeroState ||
                                      multipleModelSelections !== null ||
                                      (draftGitControlsThreadKey !== null &&
                                        draftGitControlsThreadKey === activeThreadKey))
                                  }
                                  showBranchControls={isGitRepo}
                                  {...(routeKind === "draft" && draftId ? { draftId } : {})}
                                  onEnvModeChange={onEnvModeChangeStable}
                                  startFromOrigin={startFromOrigin}
                                  onStartFromOriginChange={onStartFromOriginChange}
                                  envMode={envMode}
                                  {...(canOverrideServerThreadEnvMode
                                    ? {
                                        activeThreadBranchOverride: activeThreadBranch,
                                        onActiveThreadBranchOverrideChange:
                                          setPendingServerThreadBranch,
                                      }
                                    : {})}
                                  envLocked={workspaceLocked}
                                  machineLocked={machineLocked}
                                  onComposerFocusRequest={scheduleComposerFocusStable}
                                  {...(canCheckoutPullRequestIntoThread
                                    ? { onCheckoutPullRequestRequest: openPullRequestDialogStable }
                                    : {})}
                                  {...(canChangeEnvironment
                                    ? { onEnvironmentChange: onEnvironmentChangeStable }
                                    : {})}
                                  autoEnvironmentLabel={autoEnvironmentLabel}
                                  onAutoEnvironment={
                                    draftId &&
                                    !machineLocked &&
                                    canAutoBalanceEnvironments &&
                                    loadBalancingSettings.loadBalancingEnabled
                                      ? onAutoEnvironmentStable
                                      : undefined
                                  }
                                  availableEnvironments={logicalProjectEnvironments}
                                  {...(isServerThread
                                    ? {}
                                    : {
                                        trailing: (
                                          <ComposerContextPermissions
                                            environmentId={environmentId}
                                            runtimeMode={runtimeMode}
                                            supportedRuntimeModes={draftSupportedRuntimeModes(
                                              activeProviderStatus?.supportedRuntimeModes,
                                              multipleModelSelections,
                                              providerStatuses,
                                            )}
                                            instanceId={draftRuntimeModeLimitsInstance(
                                              activeProviderStatus?.instanceId,
                                              multipleModelSelections,
                                            )}
                                            cwd={gitCwd}
                                            onRuntimeModeChange={handleRuntimeModeChangeStable}
                                          />
                                        ),
                                      })}
                                />
                              </div>
                            )}
                          </div>
                        </div>
                      </ComposerSurface.Shell>
                      {buildHero && composerMounted ? (
                        <Suspense fallback={null}>
                          <EditorSuggestions
                            buildIdeas
                            workspaceRoot={activeProjectCwd}
                            target={composerDraftTarget}
                            last={undefined}
                            onPick={(prompt) =>
                              void deliverAppChat({ prompt, submit: false, reveal: true })
                            }
                          />
                        </Suspense>
                      ) : null}
                      {isDraftHeroState && composerBannerItems.length > 0 ? (
                        // Out of flow, like the headline, so a notice never moves the centered composer.
                        // Short windows keep the notice in flow so it can use the space above.
                        <div className="absolute inset-x-0 top-full flex flex-col gap-1 pt-4 [@media(max-height:34rem)]:static">
                          <ComposerBannerStack items={composerBannerItems} detached />
                        </div>
                      ) : null}
                    </div>
                    {installedApps.length > 0 ? (
                      <AppPanePicker installedApps={installedApps} />
                    ) : null}
                    {isDraftHeroState && showStorePreview ? (
                      <Suspense fallback={null}>
                        <StorePreview className="pointer-events-auto mt-6" />
                      </Suspense>
                    ) : null}
                    <div
                      aria-hidden
                      className={cn(
                        "h-[calc(env(safe-area-inset-bottom)+1rem)] sm:h-[calc(env(safe-area-inset-bottom)+1.25rem)]",
                        // Starts behind the card's rounded corners so no message text shows below it.
                        !isDraftHeroState &&
                          "relative before:absolute before:inset-x-0 before:-top-4 before:bottom-0 before:-z-10 before:bg-background",
                      )}
                    />
                  </div>
                </div>
              </div>
            </div>

            {canOperatePreview && activeThreadRef && activeEnvironmentServerBrowser ? (
              <PreviewSessionSync threadRef={activeThreadRef} />
            ) : null}
            {activeThreadRef && shownPreviewMiniPlayer && !embedded ? (
              <ThreadPreviewMiniPlayerHost
                key={`${activeThreadKey}:${previewMiniPlayerSourceKey(shownPreviewMiniPlayer.source)}`}
                threadRef={activeThreadRef}
                miniPlayer={shownPreviewMiniPlayer}
              />
            ) : null}

            {embedded || isElectron || launcherHeader ? null : (
              <>
                <BranchRestoreConfirmHost
                  threadKey={activeThreadKey}
                  threadBranch={localCheckoutBranchMismatch?.threadBranch ?? ""}
                  canWriteSourceControl={canWriteSourceControl}
                  onConfirm={handleSwitchCheckoutToThreadStable}
                />

                <ThreadDetailsPanelHost
                  anchor={threadPanelPopoverAnchorRef}
                  handle={threadPanelPopoverHandle}
                  forceNewWorktree={multipleModelSelections !== null}
                  environmentId={detailsEnvironmentId}
                  threadId={detailsThreadId}
                  projectId={detailsProjectId}
                  worktreePath={detailsWorktreePath}
                  isServerThread={isServerThread}
                  {...(draftId ? { draftId } : {})}
                  composerDraftTarget={composerDraftTarget}
                  activeProjectName={activeProject?.title}
                  activeProjectScripts={activeProject ? activeProjectScripts : undefined}
                  preferredScriptId={
                    activeProject ? (lastInvokedScriptByProjectId[activeProject.id] ?? null) : null
                  }
                  keybindings={keybindings}
                  availableEditors={availableEditors}
                  showOpenInPicker={showOpenInPicker}
                  openInShortcutEnabled={
                    !(
                      rightPanelOpen &&
                      renderedRightPanelSurface?.kind === "file" &&
                      renderedRightPanelSurface.attachment === undefined
                    )
                  }
                  gitCwd={gitCwd}
                  workspace={threadWorkspace}
                  isGitRepo={isGitRepo}
                  offersWorkspaceModes={workspaceModesOffered}
                  envLocked={workspaceLocked}
                  machineLocked={machineLocked}
                  availableEnvironments={logicalProjectEnvironments}
                  autoEnvironmentLabel={autoEnvironmentLabel}
                  onAutoEnvironment={
                    draftId &&
                    !machineLocked &&
                    canAutoBalanceEnvironments &&
                    loadBalancingSettings.loadBalancingEnabled
                      ? onAutoEnvironmentStable
                      : undefined
                  }
                  {...(canChangeEnvironment
                    ? { onEnvironmentChange: onEnvironmentChangeStable }
                    : {})}
                  onEnvModeChange={onEnvModeChangeStable}
                  envMode={envMode}
                  {...(canOverrideServerThreadEnvMode
                    ? {
                        activeThreadBranchOverride: activeThreadBranch,
                        onActiveThreadBranchOverrideChange: setPendingServerThreadBranch,
                      }
                    : {})}
                  startFromOrigin={startFromOrigin}
                  onStartFromOriginChange={onStartFromOriginChange}
                  {...(canCheckoutPullRequestIntoThread
                    ? { onCheckoutPullRequestRequest: openPullRequestDialogStable }
                    : {})}
                  onComposerFocusRequest={scheduleComposerFocusStable}
                  {...(isGitRepo ? { onOpenChanges: openChangesFromThreadPanelStable } : {})}
                  onRunProjectScript={runProjectScriptStable}
                  onAddProjectScript={saveProjectScriptStable}
                  onUpdateProjectScript={updateProjectScriptStable}
                  onDeleteProjectScript={deleteProjectScriptStable}
                  usage={{
                    providerInstanceId: activeProviderInstanceId,
                    model: activeUsageModel,
                    sources: serverConfig?.usageLimitSources ?? EMPTY_USAGE_LIMIT_SOURCES,
                    contextWindow: contextWindowIsSelectedProviders ? activeContextWindow : null,
                  }}
                  taskList={detailsTaskList}
                />

                <PullRequestThreadDialogHost
                  threadKey={activeThreadKey}
                  environmentId={detailsEnvironmentId}
                  threadId={detailsThreadId}
                  cwd={activeProject?.workspaceRoot ?? null}
                  onPrepared={handlePreparedPullRequestThreadStable}
                />
              </>
            )}
          </ThreadFindCanvas>
        </div>

        {embedded ? null : (
          <ChatTerminalDrawers
            activeThreadKey={activeThreadKey}
            activeTerminalOpen={Boolean(terminalUiState.terminalOpen)}
            composerHeight={composerReservedHeight}
            launchContext={activeTerminalLaunchContext ?? null}
            onTerminalOpenChange={setTerminalOpenStable}
            toggleShortcutLabel={toggleTerminalShortcutLabel ?? undefined}
            splitShortcutLabel={splitTerminalShortcutLabel ?? undefined}
            splitVerticalShortcutLabel={splitTerminalVerticalShortcutLabel ?? undefined}
            newShortcutLabel={newTerminalShortcutLabel ?? undefined}
            closeShortcutLabel={closeTerminalShortcutLabel ?? undefined}
            keybindings={keybindings}
            onAddTerminalContext={addTerminalContextToDraftStable}
          />
        )}
        {activeThreadRef && !embedded ? (
          <RightPanelTerminalReconciler threadRef={activeThreadRef} />
        ) : null}
      </div>

      {rightPanelPresent && activeThreadRef && !embedded ? (
        <ChatRightPanel
          ref={rightPanelTabsRef}
          threadRef={activeThreadRef}
          sheet={shouldUsePlanSidebarSheet}
          workspaceLayoutElement={workspaceLayoutElement}
          // `undefined` selects the hook's single app-wide key.
          widthStorageKey={
            settings.sharedPanelWidth ? undefined : `t3code:preview-panel-width:${activeThreadKey}`
          }
          primary={browserApp}
          sheetAnimationDurationMs={panelAnimationsActive ? panelAnimationDurationMs : 0}
          onCloseSheet={closePreviewPanelStable}
          open={rightPanelOpen}
          keybindings={keybindings}
          getShortcutContext={getShortcutContextStable}
          maximized={rightPanelMaximized}
          layoutControls={
            rightPanelOpen ? (
              <div className="mr-px flex items-center gap-1">
                <RightPanelMaximizeControl
                  maximized={rightPanelMaximized}
                  onToggle={toggleRightPanelMaximizedStable}
                  chatToggle={browserApp}
                  shortcutLabel={rightPanelMaximizeShortcutLabel}
                />
                {panelToggleControls}
              </div>
            ) : null
          }
          surfaces={renderedRightPanelSurfaces}
          selectionScope={activeThreadKey}
          environmentId={activeThreadRef.environmentId}
          activeSurfaceId={renderedRightPanelSurface?.id ?? null}
          pendingSurfaceIds={pendingFileSurfaceIds}
          terminalLabelsById={activeTerminalLabelsById}
          onActivate={activateRightPanelSurfaceStable}
          onKeepFile={keepFileSurfaceStable}
          onCloseSurface={closeRightPanelSurfaceStable}
          onCloseSelectedSurfaces={closeSelectedRightPanelSurfaces}
          onOpenInMainView={openSurfaceInMainView}
          onRenameDevice={(surfaceId, title) => {
            if (activeThreadRef)
              useRightPanelStore
                .getState()
                .renameDevice(
                  activeThreadRef,
                  surfaceId,
                  title,
                  messages(msg({ context: "a simulator or emulator" })`Device`),
                );
          }}
          onCloseOtherSurfaces={closeOtherRightPanelSurfacesStable}
          onCloseSurfacesToRight={closeRightPanelSurfacesToRightStable}
          onCloseAllSurfaces={closeAllRightPanelSurfacesStable}
          onMoveSurfaces={moveRightPanelSurfacesStable}
          onCopyFilePath={copyRightPanelFilePathStable}
          onAddBrowser={() => createBrowserSurface()}
          newTabOnly={isBrowserOrigin(activeThread?.originApp)}
          onAddBrowserInProfile={createBrowserSurfaceStable}
          onDuplicateBrowser={duplicateBrowserSurfaceStable}
          onAddTerminal={addTerminalSurfaceStable}
          onAddDiff={addDiffSurfaceStable}
          onAddFiles={addFilesSurfaceStable}
          onAddPullRequest={addPullRequestSurfaceStable}
          onAddPullRequests={addPullRequestsSurfaceStable}
          onAddDevice={addDeviceSurfaceStable}
          onAddSubagents={isServerThread ? addSubagentsSurfaceStable : undefined}
          onAddSideChat={sideChatsOffered ? openSideChatStable : undefined}
          browserAvailable={canOperatePreview && browserAvailable}
          terminalAvailable={activeProject !== null && canOperateTerminal}
          diffAvailable={diffAvailable}
          filesAvailable={activeProject !== null}
          pullRequestAvailable={pullRequestSurfaceAvailable}
          pullRequestsAvailable={linkedItemsSurfaceAvailable}
          deviceAvailable={activeThreadRef !== null}
          subagentsAvailable={subagentsSurfaceAvailable}
          subagentsStatus={subagentsTabStatus}
          sideChatAvailable={sideChat.available}
          sideChatDisabledReason={sideChatDisabledReason}
        >
          {rightPanelContent}
        </ChatRightPanel>
      ) : null}

      <RevertConfirmHost
        threadKey={routeThreadKey}
        environmentId={environmentId}
        taskFolderPath={activeThreadWorktreePath}
        projection={checkpoints && checkpointScopes ? { checkpoints, checkpointScopes } : null}
        worktreePath={activeThread?.worktreePath ?? null}
        onConfirm={onConfirmRevertStable}
      />
      {embedded ? null : <LinkPullRequestDialogHost />}
      {/* A side chat's files open over its parent. A workflow step's thread has no parent chat. */}
      {!activeThreadRef ||
      (parentPanel && scopedThreadKey(parentPanel.hostRef) !== activeThreadKey) ? null : (
        <ThreadFilePreviewDialogHost
          threadRef={activeThreadRef}
          workspaceRoot={activeWorkspaceRoot}
          projectName={activeProject?.title ?? null}
          projectId={activeProject?.id}
          composerDraftTarget={composerDraftTarget}
          keybindings={keybindings}
          availableEditors={availableEditors}
          pendingSurfaceIds={pendingFileSurfaceIds}
          onPendingChange={handleFilePendingChangeStable}
          workspace={threadWorkspace}
          filesHead={filesHead}
        />
      )}
      {embedded || backgroundThread || poppedOut ? null : (
        <ThreadHandoffFollower shell={activeThreadShell} />
      )}
      <ThreadVisitWatermark threadRef={routeThreadRef} />
      <ExpandedImageDialogHost
        threadKey={routeThreadKey}
        onAttachFile={canAttachPreviewFile ? onAttachPreviewFile : undefined}
      />
    </div>
  );
  return (
    <FileMetadataThreadProvider
      threadRef={activeThreadRef}
      cwd={activeWorkspaceRoot}
      checkpoints={serverProjection?.checkpoints}
      checkpointScopes={serverProjection?.checkpointScopes}
    >
      <SpeechCleanupContext.Provider
        value={(targetEnvironment) => {
          if (targetEnvironment !== environmentId) return null;
          return {
            owner:
              routeKind === "server"
                ? { kind: "chat", threadId }
                : {
                    kind: "draft",
                    draftKey: composerDraftTargetKey,
                    projectId: activeProject?.id ?? null,
                  },
            readModel: () => readPickedChatModel(composerDraftTarget, composerRef),
          };
        }}
      >
        {content}
      </SpeechCleanupContext.Provider>
    </FileMetadataThreadProvider>
  );
}

// Keep a standalone handoff footer stable when provider checks only change timestamps.
function usePendingHandoffRow(
  environmentId: EnvironmentId,
  providerEnvironmentId: EnvironmentId | undefined,
  cwd: string | null,
  projection: ReturnType<typeof selectPendingHandoffSource>,
  selection: ModelSelection | null | undefined,
  freshSession: boolean,
) {
  const providers = useAtomValue(
    providersIgnoringCheckedAtAtom(providerEnvironmentId ?? environmentId),
  );
  const available = providerEnvironmentId === undefined ? EMPTY_PROVIDERS : providers;
  const endpoints = resolvePendingHandoff(projection, selection, available, freshSession);
  if (endpoints === null) return null;
  return (
    <div className="chat-content-lane">
      <HandoffRow
        environmentId={environmentId}
        endpoints={endpoints}
        providers={resolveProvidersForCwd(available, cwd)}
        pending
      />
    </div>
  );
}

// Chromium on Linux pastes PRIMARY into the focused editable unless the middle mouseup is cancelled.
function preventMiddleClickPasteOutsideEditable(event: ReactMouseEvent) {
  if (event.button !== 1 || isEditableFocused(event.target)) return;
  event.preventDefault();
}

function PreviewSessionSync(props: { readonly threadRef: ScopedThreadRef }) {
  usePreviewSession(props.threadRef);
  return null;
}

const StorePreview = lazy(() => import("./launcher/StorePreview"));
const SourceTurnStatus = lazy(async () => ({
  default: (await import("./launcher/SourceTurnStatus")).SourceTurnStatus,
}));

const EditorSuggestions = lazy(async () => ({
  default: (await import("./launcher/overlays/EditorSuggestions")).EditorSuggestions,
}));
