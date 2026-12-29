import { DesktopComputerUsePermissionKind, DesktopMacPermissions } from "@t3tools/contracts/ipc";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as DesktopSnapShot from "../../snapShot/DesktopSnapShot.ts";
import * as IpcChannels from "../channels.ts";
import * as DesktopIpc from "../DesktopIpc.ts";
import { ensureTrustedSnapShotSender } from "./snapShot.ts";

export class ComputerUseUnsupportedPlatformError extends Schema.TaggedError<ComputerUseUnsupportedPlatformError>()(
  "ComputerUseUnsupportedPlatformError",
  {},
) {
  override get message(): string {
    return "Computer use requires macOS.";
  }
}

// Computer use needs the same two macOS grants as window capture, so it reuses that service's readers and the drag-into-list helper.
export const getComputerUsePermissions = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.GET_COMPUTER_USE_PERMISSIONS_CHANNEL,
  payload: Schema.Void,
  result: DesktopMacPermissions,
  handler: Effect.fn("desktop.ipc.computerUse.getPermissions")(function* (_, event) {
    yield* ensureTrustedSnapShotSender(event);
    const permissions = yield* (yield* DesktopSnapShot.DesktopSnapShot).macPermissions;
    return permissions ?? (yield* new ComputerUseUnsupportedPlatformError());
  }),
});

export const requestComputerUsePermission = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.REQUEST_COMPUTER_USE_PERMISSION_CHANNEL,
  payload: DesktopComputerUsePermissionKind,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.computerUse.requestPermission")(function* (kind, event) {
    yield* ensureTrustedSnapShotSender(event);
    const capture = yield* DesktopSnapShot.DesktopSnapShot;
    if ((yield* capture.macPermissions) === undefined) {
      return yield* new ComputerUseUnsupportedPlatformError();
    }
    yield* capture.setup(
      kind === "accessibility" ? "allow-accessibility" : "allow-screen-recording",
    );
  }),
});
