// @effect-diagnostics globalDate:off globalDateInEffect:off - Electron request intents expire after two seconds.
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { WebFrameMain } from "electron";
import * as Electron from "electron";
import { appAuthOrigin } from "@agent-native/shell/authPolicy";
import {
  isClipsAppUrl,
  isClipsCaptureSession,
  prepareDisplayCaptureIntent,
} from "../../native/DisplayCaptureIntent.ts";
import type { DesktopIpcInvokeEvent } from "../DesktopIpc.ts";

const CHANNEL = "desktop:prepare-display-capture";

class DisplayCaptureIntentError extends Schema.TaggedError<DisplayCaptureIntentError>()(
  "DisplayCaptureIntentError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "Display capture intent was rejected.";
  }
}

export const prepareDisplayCaptureIntentMethod = {
  channel: CHANNEL,
  // The sender is the Clips webview. Validate its owning frame and session below.
  authorizesSender: true as const,
  handler: (raw: unknown, event?: DesktopIpcInvokeEvent) =>
    Effect.tryPromise({
      try: async () => {
        // The IPC layer types senderFrame as unknown; it is validated against the owning webContents below.
        const frame = event?.senderFrame as WebFrameMain | null | undefined;
        if (!frame || frame.isDestroyed() || frame !== frame.top || !isClipsAppUrl(frame.url))
          throw new Error("Display capture intent rejected");
        const contents = Electron.webContents.fromFrame(frame);
        if (
          !contents ||
          contents.isDestroyed() ||
          contents.id !== event?.sender.id ||
          contents.getType() !== "webview" ||
          contents.mainFrame !== frame ||
          !isClipsCaptureSession(contents.session) ||
          appAuthOrigin(contents.session) !== new URL(frame.url).origin
        )
          throw new Error("Display capture intent rejected");
        if (raw !== "monitor" && raw !== "window")
          throw new Error("Display capture intent rejected");
        const surface = raw;
        if (surface === "window") {
          prepareDisplayCaptureIntent(frame, { surface, expiresAt: Date.now() + 2_000 });
          return {};
        }
        const primary = Electron.screen.getPrimaryDisplay();
        const width = Math.round(primary.bounds.width * primary.scaleFactor);
        const height = Math.round(primary.bounds.height * primary.scaleFactor);
        prepareDisplayCaptureIntent(frame, {
          surface,
          expiresAt: Date.now() + 2_000,
          displayId: String(primary.id),
          width,
          height,
        });
        return { width, height };
      },
      catch: (cause) => new DisplayCaptureIntentError({ cause }),
    }),
};
// @effect-diagnostics globalDate:off - This Electron IPC validates a short-lived request intent.
