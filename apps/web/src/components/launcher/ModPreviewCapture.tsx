import { CUSTOM_APP_MOD_SCREENSHOT_MAX_COUNT } from "@t3tools/contracts";
import { currentAppCaptureTarget, subscribeAppCaptureTarget } from "@agent-native/shell";
import { useGT } from "gt-react";
import { CameraIcon } from "lucide-react";
import { useState, useSyncExternalStore } from "react";

import { type Draft, shrinkImage } from "../customApps/ModTransfer";
import { Button } from "../ui/button";
import { captureAppTarget, type CapturedAppScreen, hasAppCaptureBridge } from "./appCapture";

const TARGET_KEY = "editor:t3";

function dataUrlToFile(dataUrl: string, mimeType: string): File | null {
  const base64 = dataUrl.slice(dataUrl.indexOf(",") + 1);
  try {
    const raw = atob(base64);
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);
    return new File([bytes], "preview.png", { type: mimeType });
  } catch {
    return null;
  }
}

/**
 * Optional "Capture preview" for the submit form. Nothing is captured until the author clicks, and
 * nothing joins the listing until they have looked at the picture and chosen to use it.
 */
export function ModPreviewCapture({
  draft,
  onChange,
  disabled,
}: {
  draft: Draft;
  onChange: (draft: Draft) => void;
  disabled: boolean;
}) {
  const gt = useGT();
  const target = useSyncExternalStore(subscribeAppCaptureTarget, () =>
    currentAppCaptureTarget(TARGET_KEY),
  );
  const [pending, setPending] = useState<CapturedAppScreen | null>(null);
  const [capturing, setCapturing] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const manual = gt("Add a picture with the file picker instead.");
  const full = draft.screenshots.length >= CUSTOM_APP_MOD_SCREENSHOT_MAX_COUNT;
  // A capture is only good for the T3 view it was taken from.
  const stale = pending !== null && (target === null || target.token !== pending.token);

  if (full && pending === null) return null;

  const unavailable = !hasAppCaptureBridge()
    ? gt("Screen capture needs the desktop app.")
    : target === null
      ? gt("T3 is not open in this tab.")
      : target.kind === "unsupported"
        ? (target.unsupportedReason ?? gt("This view cannot be captured."))
        : null;

  const capture = async () => {
    if (target === null || capturing) return;
    setCapturing(true);
    setMessage(null);
    const result = await captureAppTarget(target);
    setCapturing(false);
    if (result.ok) setPending(result.screen);
    else setMessage(`${result.message} ${manual}`);
  };

  const use = async () => {
    if (pending === null || stale || full) return;
    const file = dataUrlToFile(pending.dataUrl, pending.mimeType);
    const url = file === null ? null : await shrinkImage(file);
    if (url === null) {
      setMessage(`${gt("That capture could not be added.")} ${manual}`);
      return;
    }
    setPending(null);
    setMessage(null);
    onChange({ ...draft, screenshots: [...draft.screenshots, url] });
  };

  return (
    <div className="space-y-2" data-mod-preview-capture>
      {pending !== null ? (
        <div className="space-y-2">
          <img
            src={pending.dataUrl}
            alt={gt("Preview of {name} to review", { name: pending.appName })}
            className="max-h-56 w-full rounded-md border object-contain"
          />
          <p role="status" className="text-xs text-muted-foreground">
            {stale
              ? gt("T3 changed since this was captured. Retake it before using it.")
              : gt(
                  "Check this picture. Anything on screen is shared, so hide personal details first.",
                )}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" disabled={disabled || stale || full} onClick={() => void use()}>
              {gt("Use this screenshot")}
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={disabled || capturing || unavailable !== null}
              onClick={() => void capture()}
            >
              {gt("Retake")}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={disabled}
              onClick={() => {
                setPending(null);
                setMessage(null);
              }}
            >
              {gt("Discard")}
            </Button>
          </div>
        </div>
      ) : (
        <Button
          size="sm"
          variant="outline"
          disabled={disabled || capturing || unavailable !== null}
          onClick={() => void capture()}
        >
          <CameraIcon />
          {capturing ? gt("Capturing...") : gt("Capture preview")}
        </Button>
      )}
      {unavailable !== null || message !== null ? (
        <p role="status" className="text-xs text-muted-foreground">
          {message ?? `${unavailable} ${manual}`}
        </p>
      ) : null}
    </div>
  );
}
