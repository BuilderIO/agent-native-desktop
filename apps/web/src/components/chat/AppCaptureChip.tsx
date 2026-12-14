import {
  currentAppCaptureTarget,
  currentAppSelection,
  subscribeAppCaptureTarget,
  subscribeAppSelection,
  type AppCaptureTarget,
} from "@agent-native/shell";
import { useGT } from "gt-react";
import {
  AlertTriangleIcon,
  CameraIcon,
  CameraOffIcon,
  LoaderCircleIcon,
  RefreshCwIcon,
  XIcon,
} from "lucide-react";
import { useLayoutEffect, useState, useSyncExternalStore } from "react";
import { useStableCallback } from "~/hooks/useStableCallback";
import {
  bindAppCapture,
  captureAppTarget,
  hasAppCaptureBridge,
  type CapturedAppScreen,
} from "../launcher/appCapture";
import { useLibrary } from "../launcher/library";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { openExpandedImagePreview } from "./ExpandedImageDialog";

function targetUrl(target: AppCaptureTarget | null): string {
  if (!target) return "";
  try {
    return target.getUrl?.() ?? target.url ?? "";
  } catch {
    return target.url ?? "";
  }
}

export function AppCaptureChip({
  scope,
  workspaceKey,
  launcher,
  canSendImages,
}: {
  readonly scope: string;
  readonly workspaceKey: string | null;
  readonly launcher: boolean;
  readonly canSendImages: boolean;
}) {
  const { active, panel, styleWorkspace } = useLibrary();
  const key =
    launcher && active && panel === "chat"
      ? styleWorkspace
        ? null
        : "editor:" + active
      : workspaceKey;
  const target = useSyncExternalStore(subscribeAppCaptureTarget, () =>
    key ? currentAppCaptureTarget(key) : null,
  );
  const selection = useSyncExternalStore(subscribeAppSelection, () =>
    key ? currentAppSelection(key) : null,
  );
  const gt = useGT();

  const [explicitPreview, setExplicitPreview] = useState<CapturedAppScreen | null>(null);
  const [dismissedToken, setDismissedToken] = useState<string | null>(null);
  const [capturing, setCapturing] = useState(false);
  const [errorState, setErrorState] = useState<{
    readonly token: string;
    readonly message: string;
  } | null>(null);

  const liveUrl = targetUrl(target);
  const activePreview =
    target &&
    explicitPreview &&
    explicitPreview.key === target.key &&
    explicitPreview.token === target.token &&
    explicitPreview.url === liveUrl
      ? explicitPreview
      : null;
  const activeError =
    target && errorState && errorState.token === target.token ? errorState.message : null;

  const captureAvailable = hasAppCaptureBridge();
  const autoFallbackActive = Boolean(
    target &&
    target.kind !== "unsupported" &&
    captureAvailable &&
    target.autoFallback === true &&
    !selection &&
    dismissedToken !== target.token,
  );

  const attachedMode: "explicit" | "auto-fallback" | null = activePreview
    ? "explicit"
    : autoFallbackActive
      ? "auto-fallback"
      : null;

  const clearExplicitPreview = useStableCallback(() => {
    setExplicitPreview(null);
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- bind only the screen context currently displayed in this composer.
  useLayoutEffect(() => {
    if (!target || target.kind === "unsupported" || !captureAvailable || !attachedMode) {
      return undefined;
    }
    return bindAppCapture(scope, {
      key: target.key,
      token: target.token,
      appId: target.appId,
      appName: target.appName,
      routeKind: target.routeKind,
      url: liveUrl,
      mode: attachedMode,
      ...(activePreview ? { preview: activePreview, onConsumed: clearExplicitPreview } : {}),
    });
  }, [scope, target, liveUrl, captureAvailable, attachedMode, activePreview, clearExplicitPreview]);

  if (!target) return null;

  const unsupportedReason = !captureAvailable
    ? gt("Screen capture requires the desktop app.")
    : target.kind === "unsupported"
      ? (target.unsupportedReason ?? gt("This app cannot be captured."))
      : null;

  if (unsupportedReason) {
    return (
      <div className="flex min-w-0 px-3 pt-2" data-app-capture="unsupported">
        <Tooltip>
          <TooltipTrigger
            render={
              <span
                className="inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-md border border-border/50 bg-muted/30 px-2 py-0.5 text-xs text-muted-foreground"
                aria-label={unsupportedReason}
              />
            }
          >
            <CameraOffIcon className="size-3.5 shrink-0" aria-hidden="true" />
            <span className="truncate">{gt("Screen unavailable")}</span>
          </TooltipTrigger>
          <TooltipPopup>{unsupportedReason}</TooltipPopup>
        </Tooltip>
      </div>
    );
  }

  const handleCapture = async () => {
    if (capturing) return;
    setCapturing(true);
    setErrorState(null);
    const result = await captureAppTarget(target);
    setCapturing(false);
    if (result.ok) {
      setExplicitPreview(result.screen);
      setDismissedToken(null);
    } else {
      setErrorState({ token: target.token, message: result.message });
    }
  };

  const handleRemove = () => {
    setExplicitPreview(null);
    setErrorState(null);
    setDismissedToken(target.token);
  };

  const routeLabel =
    target.routeKind === "local" ? gt("Local") : target.routeKind === "hosted" ? gt("Web") : null;

  if (attachedMode) {
    const filename = `${target.appId}-screen.png`;
    return (
      <div
        className="flex min-w-0 flex-wrap items-center gap-1.5 px-3 pt-2"
        data-app-capture="attached"
        data-app-capture-mode={attachedMode}
        data-app-capture-app={target.appId}
      >
        <div className="inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-md border border-border/70 bg-muted/50 py-0.5 pr-0.5 pl-1.5 text-xs">
          {activePreview ? (
            <button
              type="button"
              className="flex min-w-0 cursor-pointer items-center gap-1.5 text-left"
              aria-label={gt("Preview {name} screenshot", { name: target.appName })}
              onClick={() =>
                openExpandedImagePreview(scope, {
                  images: [{ src: activePreview.dataUrl, name: filename }],
                  index: 0,
                })
              }
            >
              <img
                src={activePreview.dataUrl}
                alt={gt("{name} screen preview", { name: target.appName })}
                className="h-4 w-6 shrink-0 rounded-xs border border-border/60 object-cover"
              />
              <span className="truncate font-medium">
                {gt("{name} screen", { name: target.appName })}
              </span>
              {routeLabel ? (
                <span className="shrink-0 text-3xs text-muted-foreground">{routeLabel}</span>
              ) : null}
            </button>
          ) : (
            <Tooltip>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    className="flex min-w-0 cursor-pointer items-center gap-1.5 text-left"
                    disabled={capturing}
                    aria-label={gt("Preview {name} screen", { name: target.appName })}
                    onClick={() => void handleCapture()}
                  />
                }
              >
                {capturing ? (
                  <LoaderCircleIcon
                    className="size-3.5 shrink-0 animate-spin text-muted-foreground"
                    aria-hidden="true"
                  />
                ) : (
                  <CameraIcon
                    className="size-3.5 shrink-0 text-muted-foreground"
                    aria-hidden="true"
                  />
                )}
                <span className="truncate font-medium">
                  {gt("{name} screen", { name: target.appName })}
                </span>
                {routeLabel ? (
                  <span className="shrink-0 text-3xs text-muted-foreground">{routeLabel}</span>
                ) : null}
              </TooltipTrigger>
              <TooltipPopup>
                {gt("Current {name} view is attached on send. Click to preview now.", {
                  name: target.appName,
                })}
              </TooltipPopup>
            </Tooltip>
          )}
          {!canSendImages ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <span
                    className="inline-flex shrink-0 items-center gap-1 rounded bg-warning-surface px-1.5 py-0.5 text-3xs font-medium text-warning-foreground"
                    data-app-capture-warning="no-vision"
                  />
                }
              >
                <AlertTriangleIcon className="size-3 shrink-0" aria-hidden="true" />
                {gt("No vision")}
              </TooltipTrigger>
              <TooltipPopup>
                {gt(
                  "The selected model does not support images. Switch to a vision model or remove this screenshot before sending.",
                )}
              </TooltipPopup>
            </Tooltip>
          ) : null}
          {activePreview ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    disabled={capturing}
                    aria-label={gt("Refresh {name} screenshot", { name: target.appName })}
                    onClick={() => void handleCapture()}
                  />
                }
              >
                <RefreshCwIcon
                  className={capturing ? "size-3 animate-spin" : "size-3"}
                  aria-hidden="true"
                />
              </TooltipTrigger>
              <TooltipPopup>{gt("Refresh screenshot")}</TooltipPopup>
            </Tooltip>
          ) : null}
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={gt("Remove {name} screen from context", { name: target.appName })}
            onClick={handleRemove}
          >
            <XIcon className="size-3" />
          </Button>
        </div>
        {activeError ? (
          <span role="status" className="text-xs text-destructive" data-app-capture-error="">
            {activeError}
          </span>
        ) : null}
      </div>
    );
  }

  return (
    <div
      className="flex min-w-0 flex-wrap items-center gap-1.5 px-3 pt-2"
      data-app-capture="trigger"
      data-app-capture-app={target.appId}
    >
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              disabled={capturing}
              aria-label={gt("Capture {name} screen", { name: target.appName })}
              className="inline-flex min-w-0 max-w-full cursor-pointer items-center gap-1.5 rounded-md border border-border/60 bg-background px-2 py-0.5 text-xs text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground disabled:cursor-not-allowed disabled:opacity-60"
              onClick={() => void handleCapture()}
            />
          }
        >
          {capturing ? (
            <LoaderCircleIcon className="size-3.5 shrink-0 animate-spin" aria-hidden="true" />
          ) : (
            <CameraIcon className="size-3.5 shrink-0" aria-hidden="true" />
          )}
          <span className="truncate">{gt("Capture {name}", { name: target.appName })}</span>
        </TooltipTrigger>
        <TooltipPopup>
          {canSendImages
            ? gt("Attach a screenshot of the current {name} view to this message.", {
                name: target.appName,
              })
            : gt(
                "Current model does not support images. Capture to preview, or switch to a vision model before sending.",
              )}
        </TooltipPopup>
      </Tooltip>
      {activeError ? (
        <span role="status" className="text-xs text-destructive" data-app-capture-error="">
          {activeError}
        </span>
      ) : null}
    </div>
  );
}
