import { artcraftCatalog } from "@agent-native/shell/artcraftCatalog";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { createLauncherPackages } from "../../electron/LauncherPackages.ts";
import * as DesktopIpc from "../DesktopIpc.ts";
import * as Channels from "../channels.ts";

class LauncherPackageError extends Schema.TaggedError<LauncherPackageError>()(
  "LauncherPackageError",
  { message: Schema.String },
) {}

export const installLauncherPackages = Effect.fn("desktop.ipc.launcherPackages")(function* (
  directory: string,
  origin: string,
) {
  const ipc = yield* DesktopIpc.DesktopIpc;
  const packages = createLauncherPackages(directory, origin, artcraftCatalog);
  yield* Effect.addFinalizer(() => Effect.sync(() => packages.close()));

  // DesktopIpc verifies the app window and main frame. Also bind the operation to its document.
  function invoke<T>(event: DesktopIpc.DesktopIpcInvokeEvent | undefined, run: () => Promise<T>) {
    const frame = event?.senderFrame as Electron.WebFrameMain | undefined;
    if (!frame?.url.startsWith(origin + "/")) {
      return Effect.fail(new LauncherPackageError({ message: "Untrusted launcher origin" }));
    }
    return Effect.tryPromise({
      try: run,
      catch: (cause) =>
        new LauncherPackageError({
          message: cause instanceof Error ? cause.message : "Launcher package operation failed",
        }),
    });
  }

  yield* ipc.handle(
    DesktopIpc.makeIpcMethod({
      channel: Channels.LAUNCHER_ENSURE_CHANNEL,
      payload: Schema.Struct({
        id: Schema.String,
        frequency: Schema.Literals(["daily", "weekly", "manual", "now"]),
      }),
      result: Schema.Struct({
        url: Schema.String,
        version: Schema.String,
        checkedAt: Schema.Number,
      }),
      handler: ({ id, frequency }, event) => invoke(event, () => packages.ensure(id, frequency)),
    }),
  );
  yield* ipc.handle(
    DesktopIpc.makeIpcMethod({
      channel: Channels.LAUNCHER_REMOVE_CHANNEL,
      payload: Schema.String,
      result: Schema.Void,
      handler: (id, event) => invoke(event, () => packages.remove(id)),
    }),
  );
  return packages.serve;
});
