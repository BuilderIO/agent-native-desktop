import { createPortal } from "react-dom";
import { useGT } from "gt-react";
import { MessageSquareIcon, ArrowRightIcon } from "lucide-react";
import {
  ComposerPromptEditorTiptap,
  type ComposerPromptEditorHandle,
} from "../ComposerPromptEditorTiptap";
import { useRef, useState } from "react";
import { NativeRollback } from "./NativeRollback";
import { Button } from "../ui/button";
import { useHostMods } from "./hostMods";
import { useRouter } from "@tanstack/react-router";
import {
  acquire,
  activeEditor,
  editors,
  isAppInstalled,
  setEditor,
  useLibrary,
  saveSetupDraft,
} from "./library";
import { connectForCustomization } from "./installSession";
import { startAppInstall } from "./installChat";
import { NativeMods } from "./NativeMods";
import {
  nativeExternalPrepareEdit,
  type NativeExternalAppId,
  type NativeExternalAppStatus,
} from "./nativeExternalClient";
import { useNativeExternalCards } from "./useNativeExternalCards";
import { useSourceChat } from "./useSourceChat";

export function NativeExternalDetailMods({
  appId,
  appName,
  customizeSlot,
}: {
  readonly customizeSlot?: HTMLSpanElement | null | undefined;
  readonly appId: NativeExternalAppId;
  readonly appName: string;
}) {
  const gt = useGT();
  const { status, setStatus: setState, error: readError } = useHostMods(appId);
  const state = status && "installed" in status ? status : null;
  const [busyEdit, setBusyEdit] = useState<"edit" | "rollback" | null>(null);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const mods = useNativeExternalCards(appId, state);

  const customize = state?.editableWorkspace && (
    <NativeCustomizeButton
      state={state}
      appName={appName}
      mode={customizeSlot ? "compact" : "detail"}
      disabled={!!busyEdit}
      onBusyChange={(busy) => {
        setBusyEdit(busy ? "edit" : null);
        if (busy) {
          setError("");
          setNotice("");
        }
      }}
      onStatus={setState}
      onError={setError}
    />
  );
  return (
    <div className="space-y-4">
      <NativeMods
        appId={appId}
        mods={mods}
        busy={!!busyEdit}
        error={error || readError || undefined}
      />
      {state?.editableWorkspace && (
        <div className="flex flex-wrap items-center gap-2 border-t pt-3">
          {customizeSlot ? createPortal(customize, customizeSlot) : customize}
          <NativeRollback
            appId={appId}
            state={state}
            disabled={!!busyEdit}
            onBusyChange={(busy) => {
              setBusyEdit(busy ? "rollback" : null);
              if (busy) {
                setNotice("");
                setError("");
              }
            }}
            onStatus={setState}
            onRestored={() => {
              setNotice(gt`Restored previous ${{ name: appName }} profile files.`);
            }}
          />
        </div>
      )}
      {notice ? (
        <p role="status" className="text-xs text-muted-foreground">
          {notice}
        </p>
      ) : null}
    </div>
  );
}

export function NativeCustomizeButton({
  state,
  appName,
  mode,
  disabled,
  onBusyChange,
  onStatus,
  onError,
}: {
  state: NativeExternalAppStatus;
  appName: string;
  mode: "compact" | "detail" | "build";
  disabled: boolean;
  onBusyChange: (busy: boolean) => void;
  onStatus: (status: NativeExternalAppStatus) => void;
  onError: (message: string) => void;
}) {
  const gt = useGT();
  const appId = state.id;
  const build = mode === "build";

  const openPromptChat = useSourceChat(true);
  const [busy, setBusy] = useState(false);
  const router = useRouter();
  async function prepareCustomization(idea: string) {
    if (build && (!state.installed || activeEditor() !== appId)) return;
    const origin = router?.state.location.href;
    let visible: (() => boolean) | undefined;
    if (state.installed) {
      const location = router.state.location.href;
      if (
        !(await connectForCustomization(appId, appName)) ||
        router.state.location.href !== location
      )
        return;
    } else {
      const app = editors.find((entry) => entry.id === appId);
      if (!app) return;
      const location = router?.state.location;
      const current = () => router?.state.location === location;
      const install = startAppInstall(appId, current, { router });
      if (
        (await acquire(app, { current, install })) ||
        !isAppInstalled(appId) ||
        !install.current()
      )
        return;
      visible = install.current;
    }
    const session = await nativeExternalPrepareEdit(appId);
    if (
      (visible && !visible()) ||
      (build && (activeEditor() !== appId || router.state.location.href !== origin))
    )
      return;
    onStatus(session.status);
    if (visible) await openPromptChat(session.workspace, session.prompt, visible);
    else if (idea) await openPromptChat(session.workspace, session.prompt, undefined, idea);
    else await openPromptChat(session.workspace, session.prompt);
    if (build && activeEditor() === appId) {
      setEditor(appId, true, { source: session.workspace });
    }
  }

  function customizeWithPrompt(idea = "") {
    if (busy || disabled) return;
    setBusy(true);
    onBusyChange(true);
    void prepareCustomization(idea)
      .then(
        () => undefined,
        (cause: unknown) => {
          onError(
            cause instanceof Error
              ? cause.message
              : gt`Could not start prompt editing for ${{ name: appName }}.`,
          );
        },
      )
      .finally(() => {
        setBusy(false);
        onBusyChange(false);
      });
  }

  if (build)
    return (
      <CustomizationPrompt
        appId={appId}
        disabled={disabled || !state.supported}
        busy={busy}
        onContinue={customizeWithPrompt}
      />
    );
  return (
    <Button
      size="sm"
      variant="ghost-muted"
      disabled={!state.supported || disabled || busy}
      onClick={() => customizeWithPrompt()}
    >
      <MessageSquareIcon className="size-3.5" />
      {busy ? gt`Opening chat…` : mode === "compact" ? gt`Customize` : gt`Customize with a prompt`}
    </Button>
  );
}

export function CustomizationPrompt({
  appId,
  disabled,
  busy,
  onContinue,
}: {
  disabled: boolean;
  busy: boolean;
  onContinue: (idea: string) => void;
  appId: string;
}) {
  const gt = useGT();
  const editor = useRef<ComposerPromptEditorHandle>(null);
  const { setupDraft } = useLibrary();
  const text = setupDraft?.id === appId ? setupDraft.text : "";
  const [position, setPosition] = useState(text.length);

  return (
    <div className="flex items-center gap-3 rounded-2xl border bg-background px-4 py-3 shadow-xs focus-within:border-ring">
      <div className="min-w-0 flex-1">
        <ComposerPromptEditorTiptap
          testId="customization-editor"
          className="min-h-0"
          literalText
          ariaLabel={gt`What would you like to change?`}
          editorRef={editor}
          value={text}
          cursor={position}
          contextRecords={new Map()}
          skills={[]}
          disabled={busy}
          placeholder={gt`What would you like to change?`}
          onChange={(value, cursor) => {
            setPosition(cursor);
            if (text !== value) saveSetupDraft(appId, value);
          }}
          onCommandKeyDown={(key, event) => {
            if (key !== "Enter" || event.shiftKey || event.isComposing || disabled || busy)
              return false;
            onContinue(text);
            return true;
          }}
          onPaste={(_, read) => {
            read(true);
          }}
        />
      </div>
      <Button
        size="sm-pill"
        variant="secondary"
        disabled={disabled || busy}
        onClick={() => onContinue(text)}
      >
        {busy ? gt`Opening chat…` : gt`Continue in chat`}
        <ArrowRightIcon />
      </Button>
    </div>
  );
}
