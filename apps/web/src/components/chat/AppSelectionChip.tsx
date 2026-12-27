import { Tooltip, TooltipTrigger, TooltipPopup } from "../ui/tooltip";
import { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  currentAppSelection,
  dismissAppSelection,
  publishHighlightedText,
  subscribeAppSelection,
} from "@agent-native/shell";
import { useGT } from "gt-react";
import {
  BoxIcon,
  FrameIcon,
  LayersIcon,
  MousePointer2Icon,
  TextCursorIcon,
  XIcon,
} from "lucide-react";
import { useLauncherThreads } from "~/launcherThreadTabs";
import { attachHexSelection, hexSelectionCurrent } from "../launcher/hexSelection";
import { externalChatApp } from "../launcher/liveAppState";
import { nativeAccessibility, nativeExternalListing } from "../launcher/nativeExternalClient";
import { source } from "../launcher/sourceClient";
import { bindSelectedItem } from "~/lib/selectedItem";
import { Button } from "../ui/button";
import { isChatShown, useLibrary } from "../launcher/library";

export function AppSelectionChip({
  scope,
  workspaceKey,
  launcher,
}: {
  scope: string;
  workspaceKey: string | null;
  launcher: boolean;
}) {
  const { active, panel, modsBesideChat, styleWorkspace } = useLibrary();
  const native = useSyncExternalStore(useLauncherThreads.subscribe, () =>
    launcher && !workspaceKey ? externalChatApp(scope) : null,
  );
  const key = native
    ? `native:${native}:${scope}`
    : launcher && active && isChatShown({ panel, modsBesideChat })
      ? styleWorkspace
        ? null
        : "editor:" + active
      : workspaceKey;
  const visible = useSyncExternalStore(subscribeAppSelection, () =>
    key ? currentAppSelection(key, scope) : null,
  );
  const gt = useGT();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- bind only the chip painted in this composer, including after route changes.
  useLayoutEffect(() => (visible ? bindSelectedItem(scope, visible) : undefined), [scope, visible]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Release private text when its owning composer leaves the screen.
  useLayoutEffect(() => {
    if (!native || !key) return;
    const name = selectionName(native);
    if (!name) return;
    const clear = () => publishHighlightedText(key, native, name, "");
    if (native === "meetily") window.addEventListener("blur", clear);
    return () => {
      window.removeEventListener("blur", clear);
      clear();
    };
  }, [native, key]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Recheck an explicit attachment when returning from the guest.
  useLayoutEffect(() => {
    if (native !== "hex" || !visible) return;
    let active = true;
    const verify = async () => {
      const current = await hexSelectionCurrent(scope, visible);
      if (active && !current && currentAppSelection(visible.key, scope) === visible)
        publishHighlightedText(visible.key, "hex", "Hex", "");
    };
    window.addEventListener("focus", verify);
    return () => {
      active = false;
      window.removeEventListener("focus", verify);
    };
  }, [native, scope, visible]);
  if (!visible)
    return native && key ? <NativeChatTarget key={key} scope={scope} id={native} /> : null;
  const highlighted = visible.kind === "text" && visible.id === "highlight";
  const excerpt = native && highlighted ? String(visible.metadata.text) : null;
  const label = highlighted ? gt`Selected text` : visible.title;
  return (
    <div className="mb-2 flex min-w-0" data-app-selection="">
      <div className="inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-lg border border-border/70 bg-muted/50 py-0.5 pr-0.5 pl-2 text-xs">
        <Tooltip>
          <TooltipTrigger render={<span className="flex min-w-0 items-center gap-1.5" />}>
            <SelectionIcon kind={visible.kind} />
            {native && <span className="shrink-0 text-muted-foreground">{visible.appName}</span>}
            <span
              className={
                native
                  ? "max-h-24 overflow-auto font-mono whitespace-pre-wrap wrap-anywhere"
                  : "truncate font-medium"
              }
            >
              {excerpt ?? label}
            </span>
          </TooltipTrigger>
          <TooltipPopup>
            {visible.appName} · {highlighted ? label : `${visible.kind} · ${label}`}
          </TooltipPopup>
        </Tooltip>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={gt`Remove ${{ name: label }} from context`}
          onClick={() =>
            native
              ? publishHighlightedText(visible.key, native, visible.appName, "")
              : dismissAppSelection(visible, scope)
          }
        >
          <XIcon className="size-3" />
        </Button>
      </div>
    </div>
  );
}

function selectionName(id: string) {
  switch (id) {
    case "ghostty":
    case "hex":
    case "meetily":
      return nativeExternalListing(id)?.name;
    default:
      return undefined;
  }
}

function NativeChatTarget({ scope, id }: { scope: string; id: string }) {
  const gt = useGT();
  const name = selectionName(id);
  const [state, setState] = useState<"idle" | "reading" | "empty" | "denied">("idle");
  const mounted = useRef(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- A delayed IPC reply must never attach to a later composer.
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const attach = async () => {
    if (!name || externalChatApp(scope) !== id) return;
    setState("reading");
    const granted = await nativeAccessibility.granted().catch(() => false);
    if (!mounted.current || externalChatApp(scope) !== id) return;
    if (!granted) {
      setState("denied");
      return;
    }
    const reply = await source({ action: "nativeSelection", id }).catch(() => null);
    if (!mounted.current || externalChatApp(scope) !== id) return;
    if (!reply?.nativeSelectedText) {
      setState("empty");
      return;
    }
    if (id === "hex") {
      if (
        !reply.nativeSelectionPid ||
        !attachHexSelection(scope, reply.nativeSelectedText, reply.nativeSelectionPid)
      )
        setState("empty");
      return;
    }
    publishHighlightedText(`native:${id}:${scope}`, id, name, reply.nativeSelectedText);
  };
  return (
    <div className="mb-2 flex min-w-0 flex-wrap items-center gap-2 text-xs text-muted-foreground">
      <span>{nativeExternalListing(id)?.name}</span>
      {name && (
        <Button
          variant="ghost"
          size="xs"
          aria-label={
            id === "meetily"
              ? gt`Attach Meetily Community selection`
              : id === "hex"
                ? gt`Attach Hex selection`
                : gt`Attach Ghostty selection`
          }
          disabled={state === "reading"}
          onClick={() => void attach()}
        >
          <TextCursorIcon aria-hidden="true" className="size-3.5" />
          {gt`Attach selection`}
        </Button>
      )}
      {id === "meetily" && state === "reading" && (
        <span role="status">
          {gt`Switch to the selected Meetily passage within eight seconds, then return here.`}
        </span>
      )}
      {state === "empty" && <span role="status">{gt`No selected text available`}</span>}
      {state === "denied" && (
        <>
          <span role="status">
            {gt`Paste the text or allow Accessibility to read the selection.`}
          </span>
          <Button
            variant="outline"
            size="xs"
            onClick={() => void nativeAccessibility.request().catch(() => setState("denied"))}
          >
            {gt`Allow Accessibility`}
          </Button>
        </>
      )}
    </div>
  );
}

function SelectionIcon({ kind }: { kind: string }) {
  const lower = kind.toLowerCase();
  const className = "size-3.5 shrink-0 text-muted-foreground";
  if (lower === "text") return <TextCursorIcon className={className} aria-hidden="true" />;
  if (lower === "frame") return <FrameIcon className={className} aria-hidden="true" />;
  if (lower === "layer") return <LayersIcon className={className} aria-hidden="true" />;
  if (lower === "object" || lower === "scene")
    return <BoxIcon className={className} aria-hidden="true" />;
  return <MousePointer2Icon className={className} aria-hidden="true" />;
}

/** The composer's chip as it reads in a sent message: same look, nothing to remove. */
export function SentSelectionChip({ kind, title }: { kind: string; title: string }) {
  return (
    <div className="mb-1.5 flex min-w-0" data-app-selection="sent">
      <span className="inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-lg border border-border/70 bg-muted/50 px-2 py-0.5 text-xs">
        <SelectionIcon kind={kind} />
        <span className="truncate font-medium">{title}</span>
      </span>
    </div>
  );
}
