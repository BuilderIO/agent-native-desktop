// oxlint-disable effecttsgo/node-builtin-import -- Bind to the local backend's environment, never to a client-supplied identity.
import type { LauncherResult } from "@agent-native/shell/launcherControl";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { msg } from "gt-i18n";
import { m } from "../../i18n/messages.ts";
import { MessageChannelMain } from "electron";
import { DesktopNativeChannel } from "../../native/DesktopNativeChannel.ts";
import * as ElectronDialog from "../../electron/ElectronDialog.ts";
import * as ElectronWindow from "../../electron/ElectronWindow.ts";
import { LAUNCHER_CONTROL_CHANNEL } from "../../ipc/channels.ts";
import type { DesktopLauncherHandoffRuntime } from "../../ipc/methods/launcherPackages.ts";
import { createDesktopHandler } from "./desktopCommands.ts";
import { listenDesktop } from "./desktopSocket.ts";

export const installDesktopBridge = Effect.fn("desktop.installDesktopBridge")(function* (
  runtime: DesktopLauncherHandoffRuntime,
  stateDir: string,
  origin: string,
) {
  const root = NodePath.join(stateDir, "launcher-packages");
  const dialogs = yield* ElectronDialog.ElectronDialog;
  const windows = yield* ElectronWindow.ElectronWindow;
  const run = Effect.runPromiseWith(yield* Effect.context<never>());
  async function main() {
    const window = Option.getOrUndefined(await run(windows.main));
    if (
      !window ||
      window.isDestroyed() ||
      !window.isVisible() ||
      !window.webContents.mainFrame.url.startsWith(origin + "/")
    )
      return;
    return window;
  }
  const native = yield* Effect.serviceOption(DesktopNativeChannel);
  const handle = createDesktopHandler({
    root,
    ...(Option.isSome(native) ? { workspaceNotes: native.value.workspaceNotes } : {}),
    runtime,
    async approve(action, name, signal) {
      const prompts = {
        download: msg`Download ${{ name }} on this Mac?`,
        update: msg`Update to ${{ name }} on this Mac?`,
        open: msg`Open ${{ name }} in the launcher?`,
        enable: msg`Match the launcher theme in ${{ name }}?`,
        disable: msg`Stop matching the launcher theme in ${{ name }}?`,
        undo: msg`Undo the last connector theme change in ${{ name }}?`,
      };
      const window = await main();
      if (!window || signal.aborted) return false;
      const result = await run(
        dialogs.showMessageBox(
          {
            type: "question",
            message: m(prompts[action]),
            buttons: [m(msg("Cancel")), m(msg("Allow once"))],
            defaultId: 0,
            cancelId: 0,
            detail: m(
              msg("A local process requested this change through the Claude Desktop connector."),
            ),
            signal,
          },
          window,
        ),
      );
      return result.response === 1 && !signal.aborted && window === (await main());
    },
    async renderer(request, signal) {
      const environmentId = (
        await NodeFSP.readFile(NodePath.join(stateDir, "environment-id"), "utf8")
      ).trim();
      const window = await main();
      if (!window || !environmentId || signal.aborted) return { status: "unavailable" };
      const expires = (await run(Clock.currentTimeMillis)) + 4000;
      const { port1, port2 } = new MessageChannelMain();
      const timeout = AbortSignal.any([signal, AbortSignal.timeout(5000)]);
      return new Promise<LauncherResult>((resolve) => {
        const stop = () => resolve({ status: "unavailable" });
        timeout.addEventListener("abort", stop, { once: true });
        port1.once("close", stop);
        port1.once("message", ({ data }) => {
          if (request.action === "workspaceNotes") {
            if (
              data?.status === "workspace" &&
              data.environmentId === environmentId &&
              typeof data.appId === "string" &&
              typeof data.selection === "string" &&
              (data.account === undefined || typeof data.account === "string")
            ) {
              resolve({
                status: "workspace",
                appId: data.appId,
                selection: data.selection,
                environmentId,
                ...(data.account === undefined ? {} : { account: data.account }),
              });
            } else stop();
            return;
          }
          if (
            data?.status === "opened" ||
            data?.status === "save_failed" ||
            data?.status === "stale_target"
          )
            resolve({ status: data.status });
          else if (
            data?.status === "ok" &&
            typeof data.target === "string" &&
            typeof data.matchTheme === "boolean" &&
            typeof data.canUndo === "boolean"
          )
            resolve({
              status: "ok",
              target: data.target,
              matchTheme: data.matchTheme,
              canUndo: data.canUndo,
            });
          else stop();
        });
        port1.start();
        window.webContents.mainFrame.postMessage(
          LAUNCHER_CONTROL_CHANNEL,
          {
            ...request,
            environmentId,
            expires,
          },
          [port2],
        );
      }).finally(() => port1.close());
    },
  });
  yield* Effect.acquireRelease(
    Effect.tryPromise({
      try: () => listenDesktop(root, handle),
      catch: () => "DesktopBridgeUnavailable" as const,
    }),
    (close) => Effect.promise(close),
  );
});
