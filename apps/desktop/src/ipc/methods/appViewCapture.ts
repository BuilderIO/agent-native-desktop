import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { captureAppView, type AppViewCaptureSources } from "../../electron/AppViewCapture.ts";
import * as DesktopIpc from "../DesktopIpc.ts";
import * as Channels from "../channels.ts";

class AppViewCaptureIpcError extends Schema.TaggedError<AppViewCaptureIpcError>()(
  "AppViewCaptureIpcError",
  { message: Schema.String },
) {}

const appViewCapturePayload = Schema.Struct({
  kind: Schema.Literals(["editor-frame", "app-tab", "t3-view", "workspace-webview"]),
  id: Schema.optional(Schema.String.check(Schema.isMaxLength(120))),
  guestWebContentsId: Schema.optional(Schema.Finite),
  rect: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        x: Schema.Finite,
        y: Schema.Finite,
        width: Schema.Finite,
        height: Schema.Finite,
      }),
    ),
  ),
});

const emptySources: AppViewCaptureSources = {
  appTab: () => undefined,
  t3View: () => undefined,
};

export const installAppViewCapture = Effect.fn("desktop.ipc.appViewCapture")(function* (
  sources: AppViewCaptureSources = emptySources,
) {
  const ipc = yield* DesktopIpc.DesktopIpc;
  yield* ipc.handle(
    DesktopIpc.makeIpcMethod({
      channel: Channels.CAPTURE_APP_VIEW_CHANNEL,
      payload: appViewCapturePayload,
      result: Schema.Unknown,
      handler: (request, event) =>
        Effect.tryPromise({
          try: () =>
            captureAppView(event?.sender as Electron.WebContents | undefined, request, sources),
          catch: (cause) =>
            new AppViewCaptureIpcError({
              message: cause instanceof Error ? cause.message : "Could not capture the active app.",
            }),
        }),
    }),
  );
});
