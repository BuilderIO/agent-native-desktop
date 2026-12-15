import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Option from "effect/Option";
import {
  receiveCodexAuthCallback,
  cancelCodexAuthCallback,
  CodexAuthCallbackError,
} from "../../app/CodexAuthCallback.ts";
import * as ElectronShell from "../../electron/ElectronShell.ts";
import * as ElectronWindow from "../../electron/ElectronWindow.ts";
import * as DesktopIpc from "../DesktopIpc.ts";
import * as IpcChannels from "../channels.ts";

const Request = Schema.String.check(Schema.isMaxLength(16_384));
const isCodexAuthCallbackError = Schema.is(CodexAuthCallbackError);

export const receiveProviderAuthCallback = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.RECEIVE_PROVIDER_AUTH_CALLBACK_CHANNEL,
  payload: Request,
  result: Schema.String,
  handler: Effect.fn("desktop.ipc.providerAuth.receive")(function* (authorizationUrl, event) {
    const shell = yield* ElectronShell.ElectronShell;
    const windows = yield* ElectronWindow.ElectronWindow;
    const context = yield* Effect.context<ElectronShell.ElectronShell>();
    const runPromise = Effect.runPromiseWith(context);
    const callbackUrl = yield* Effect.tryPromise({
      try: async (signal) => {
        // Only this document can finish the IPC request. A reload can skip React cleanup.
        const sender = event?.sender as Electron.WebContents | undefined;
        const lifetime = new AbortController();
        const dispose = () => lifetime.abort();
        if (sender?.isDestroyed()) dispose();
        sender?.once("did-navigate", dispose);
        sender?.once("render-process-gone", dispose);
        sender?.once("destroyed", dispose);
        try {
          const result = await receiveCodexAuthCallback(
            authorizationUrl,
            (url) => runPromise(shell.openExternal(url)),
            undefined,
            AbortSignal.any([signal, lifetime.signal]),
          );
          lifetime.signal.throwIfAborted();
          return result;
        } finally {
          sender?.off("did-navigate", dispose);
          sender?.off("render-process-gone", dispose);
          sender?.off("destroyed", dispose);
        }
      },
      catch: (cause) =>
        isCodexAuthCallbackError(cause)
          ? cause
          : new CodexAuthCallbackError({
              detail:
                "Could not receive ChatGPT sign-in on this computer. Try again or paste the redirect URL.",
            }),
    });
    const window = yield* windows.currentMainOrFirst;
    if (Option.isSome(window)) yield* windows.reveal(window.value);
    return callbackUrl;
  }),
});

export const cancelProviderAuthCallback = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.CANCEL_PROVIDER_AUTH_CALLBACK_CHANNEL,
  payload: Request,
  result: Schema.Void,
  handler: (authorizationUrl) =>
    Effect.tryPromise({
      try: () => cancelCodexAuthCallback(authorizationUrl),
      catch: () => new CodexAuthCallbackError({ detail: "Invalid ChatGPT sign-in request." }),
    }),
});
