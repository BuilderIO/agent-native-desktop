import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { type ServerProvider } from "@t3tools/contracts/server";
import * as Option from "effect/Option";
import { useGT } from "gt-react";
import { useEffect, useRef, useState, useLayoutEffect, useSyncExternalStore } from "react";
import {
  composerDraftHasUserContent,
  setupDraftId,
  getComposerDraftState,
  useComposerDraftStore,
} from "~/composerDraftStore";
import { useEnvironmentSettings } from "~/hooks/useSettings";
import { useTheme } from "~/hooks/useTheme";
import { subscribeConnectAi, visibleConnectAi } from "~/lib/connectAi";
import { LauncherSetupContext } from "~/lib/appLauncher";
import { newThreadId } from "~/lib/utils";
import { isProviderInstancePickerReady, providerInstanceEntriesFor } from "~/providerInstances";
import { useEnvironment, useEnvironmentProviders } from "~/state/environments";
import { localEnvironmentIdAtom } from "~/state/primaryEnvironment";
import { environmentServerConfigsAtom, primaryServerKeybindingsAtom } from "~/state/server";
import { useEnvironmentScope, usePreparedConnection } from "~/state/session";
import { BackgroundThreadContext } from "../chat/backgroundThread";
import {
  ChatComposer,
  type ChatComposerHandle,
  type ChatComposerProps,
} from "../chat/ChatComposer";
import { environmentFileUploadLimit } from "../chat/composerAttachmentFiles";
import { ComposerSurface } from "../chat/ComposerSurface";
import { ExpandedImageDialogHost, openExpandedImagePreview } from "../chat/ExpandedImageDialog";
import { toastManager } from "../ui/toast";
import { connectForCustomization, hasAppProvider } from "./installSession";
import { editors, saveSetupDraft } from "./library";
import { preferredAppChoice } from "./sourceAgent";
import type { SetupSubmission } from "./useSourceChat";

type Props = {
  appId: string;
  disabled: boolean;
  busy: boolean;
  onContinue: (submission: SetupSubmission) => void;
};

export function CustomizationPrompt(props: Props) {
  const environment = useEnvironment(useAtomValue(localEnvironmentIdAtom));
  const [entrance, setEntrance] = useState(() => {
    const transition = document.activeViewTransition;
    return transition?.types.has("store-get") ? transition : null;
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Mount the rich text editor after the Store header finishes moving.
  useEffect(() => {
    if (!entrance) return;
    const done = () => setEntrance(null);
    void entrance.finished.then(done, done);
  }, [entrance]);
  if (!environment || entrance) return null;
  return <SetupComposer key={props.appId} {...props} environment={environment} />;
}

const noop = () => {};
// Setup has no running turn, history, review queue or pending approvals. It owns a
// separate draft even when an unrelated thread is mounted behind the Store.
function SetupComposer({
  appId,
  environment,
  disabled,
  busy,
  onContinue,
}: Props & {
  environment: NonNullable<ReturnType<typeof useEnvironment>>;
}) {
  const gt = useGT();
  const { environmentId, serverConfig } = environment;
  const [threadId] = useState(newThreadId);
  const id = setupDraftId(environmentId, appId);
  const composer = useRef<ChatComposerHandle>(null);
  const prompt = useRef("");
  const images = useRef<ChatComposerProps["composerImagesRef"]["current"]>([]);
  const files = useRef<ChatComposerProps["composerFilesRef"]["current"]>([]);
  const terminals = useRef<ChatComposerProps["composerTerminalContextsRef"]["current"]>([]);
  const draft = useComposerDraftStore((s) => getComposerDraftState(s, id));
  const hasContent = composerDraftHasUserContent(draft);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep the setup step mounted when the download switches to its installed tab.
  useLayoutEffect(() => saveSetupDraft(appId, hasContent), [appId, hasContent]);
  const settings = useEnvironmentSettings(environmentId);
  const providers = providerInstanceEntriesFor(
    useEnvironmentProviders().get(environmentId) ?? [],
    settings,
    null,
  )
    .filter(
      (entry) =>
        entry.installed &&
        entry.snapshot.auth.status !== "unauthenticated" &&
        isProviderInstancePickerReady(entry),
    )
    .map((entry) => entry.snapshot) as ServerProvider[];
  const config = useAtomValue(environmentServerConfigsAtom).get(environmentId);
  const name = editors.find((app) => app.id === appId)?.name ?? appId;
  const shell = useRef<HTMLDivElement>(null);
  // Keep Connect AI mounted as the popover anchor even if the account
  // becomes available before the user finishes the sign-in flow.
  const picking = useSyncExternalStore(subscribeConnectAi, () => {
    const request = visibleConnectAi();
    return request?.appId === appId && !!request.anchor;
  });
  const connecting = useRef(false);
  const connect = async () => {
    if (connecting.current) return;
    connecting.current = true;
    const anchor = shell.current?.querySelector<HTMLElement>("[data-chat-provider-unavailable]");
    // Keyboard submission can leave the anchor clipped, which hides the account picker.
    anchor?.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
    return connectForCustomization(appId, name, anchor ?? undefined).finally(() => {
      connecting.current = false;
    });
  };
  const focus = () => composer.current?.focusAtEnd();
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const limit = environmentFileUploadLimit(
    serverConfig,
    Option.getOrNull(usePreparedConnection(environmentId)),
  );
  const theme = useTheme();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const runtimeMode = draft?.runtimeMode ?? settings.defaultRuntimeMode;
  return (
    <BackgroundThreadContext value>
      <LauncherSetupContext value="customize">
        <ComposerSurface.Shell
          ref={shell}
          data-setup-composer=""
          className="mx-0 max-w-2xl"
          inert={busy}
          onDragOver={(e) => {
            if (e.dataTransfer.types.includes("Files")) e.preventDefault();
          }}
          onDrop={(e) => {
            if (!e.dataTransfer.files.length) return;
            e.preventDefault();
            e.stopPropagation();
            composer.current?.addDroppedFiles(Array.from(e.dataTransfer.files));
          }}
        >
          <ComposerSurface.Host>
            <ChatComposer
              setupPrompt
              embedded={false}
              composerRef={composer}
              promptRef={prompt}
              composerImagesRef={images}
              composerFilesRef={files}
              composerTerminalContextsRef={terminals}
              composerDraftTarget={id}
              draftId={id}
              environmentId={environmentId}
              canOperateThread={canOperate}
              attachmentUploadsCapabilityKnown={!!serverConfig}
              supportsAttachmentUploads={!!serverConfig}
              supportsQuestionAttachments={false}
              maxFileAttachmentBytes={limit.maxFileAttachmentBytes}
              indirectUploadRoute={limit.indirectRoute}
              threadOwesWork={() => false}
              onPromptEdit={() => {}}
              routeKind="draft"
              routeThreadRef={scopeThreadRef(environmentId, threadId)}
              multipleModelSelections={null}
              supportsMultipleModels={false}
              onMultipleModelSelectionsChange={noop}
              activeThreadId={threadId}
              activeThread={undefined}
              activeThreadRuns={[]}
              readPromptHistory={() => ({ entries: [], earlier: null })}
              forceExpandedOnMobile
              projectSelectionRequired={false}
              phase="ready"
              canInterrupt={false}
              isSendBusy={busy}
              canResume={false}
              sendDisabledReason={disabled || busy ? gt`Preparing…` : null}
              isPreparingWorktree={false}
              canSteer={false}
              bannerItems={[]}
              resumeCompactionTokens={null}
              keepFullHistory={false}
              onToggleKeepFullHistory={noop}
              environmentUnavailable={null}
              activePendingApproval={null}
              pendingApprovals={[]}
              onHeldRequestIdsChange={noop}
              pendingUserInputs={[]}
              activePendingIsResponding={false}
              respondingRequestIds={[]}
              runtimeMode={runtimeMode}
              defaultRuntimeMode={settings.defaultRuntimeMode}
              lockedProvider={null}
              providerStatuses={picking ? [] : providers}
              providerCatalogKnown={!!serverConfig}
              activeProjectDefaultModelSelection={preferredAppChoice(config)?.selection}
              activeThreadModelSelection={null}
              activeProjectId={null}
              compactThreadUnavailable
              compactDisabled
              resolvedTheme={theme.resolvedTheme}
              settings={settings}
              keybindings={keybindings}
              scriptKeybindings={serverConfig?.keybindings ?? keybindings}
              getShortcutContext={() => ({
                terminalFocus: false,
                terminalOpen: false,
                previewFocus: false,
                previewOpen: false,
                composerFocus: true,
                editableFocus: true,
                draftThreadRoute: true,
                isWeb: !window.desktopBridge,
                isDesktop: !!window.desktopBridge,
              })}
              terminalOpen={false}
              gitCwd={null}
              pullRequestProjectId={null}
              pullRequestRepository={null}
              threadPullRequests={undefined}
              onComposerOverlayHeightChange={noop}
              permissionsShownInStrip={false}
              onPageScrollKeyDown={() => false}
              onPageScrollKeyUp={noop}
              onPageScrollRelease={noop}
              editingQueuedAttachments={null}
              onRemoveEditingQueuedAttachment={noop}
              onCompactContext={noop}
              onSend={async (e) => {
                e?.preventDefault();
                const current = useComposerDraftStore.getState().getComposerDraft(id);
                if (
                  !current ||
                  !composerDraftHasUserContent(current) ||
                  disabled ||
                  busy ||
                  connecting.current
                )
                  return;
                // Read the live composer after sign-in. If the picker is still
                // closing, use the verified account instead of a draft default.
                const needsConnection = !providers.length || !hasAppProvider();
                const connected = needsConnection ? await connect() : undefined;
                if (needsConnection && !connected) return;
                const visible = composer.current?.getSendContext().selectedModelSelection;
                const model =
                  connected && visible?.instanceId !== connected.instanceId ? connected : visible;
                if (
                  !model ||
                  !shell.current ||
                  useComposerDraftStore.getState().getComposerDraft(id) !== current
                )
                  return;
                onContinue({
                  id,
                  draft: current,
                  model,
                });
              }}
              onSteerNextQueuedMessage={() => false}
              onResume={noop}
              onInterrupt={noop}
              onSelectActivePendingUserInputOption={() => false}
              onAdvanceActivePendingUserInput={noop}
              onSubmitActivePendingUserInputAnswer={noop}
              onDismissActivePendingUserInput={noop}
              onPreviousActivePendingUserInputQuestion={noop}
              onChangeActivePendingUserInputCustomAnswer={noop}
              onProviderModelSelect={(instanceId, model, options) => {
                useComposerDraftStore
                  .getState()
                  .setModelSelection(id, { instanceId, model }, { explicit: true });
                if (options?.focusComposer !== false) focus();
              }}
              onOpenProviderSetup={() => void connect()}
              onConnectAi={() => void connect()}
              getModelDisabledReason={() => null}
              handleRuntimeModeChange={(mode) =>
                useComposerDraftStore.getState().setRuntimeMode(id, mode)
              }
              focusComposer={focus}
              scheduleComposerFocus={focus}
              setThreadError={(_, title) => {
                if (title) toastManager.add({ type: "error", title });
              }}
              onExpandImage={(preview) => openExpandedImagePreview(id, preview)}
              onFileOpen={noop}
            />
          </ComposerSurface.Host>
          <ExpandedImageDialogHost threadKey={id} />
        </ComposerSurface.Shell>
      </LauncherSetupContext>
    </BackgroundThreadContext>
  );
}
