import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as DesktopDiagnostics from "../../diagnostics/DesktopDiagnostics.ts";
import * as DesktopIpc from "../DesktopIpc.ts";
import * as IpcChannels from "../channels.ts";

/** True once a bundle was saved; false when the person cancelled or the export failed. */
export const exportDiagnostics = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.EXPORT_DIAGNOSTICS_CHANNEL,
  payload: Schema.Void,
  result: Schema.Boolean,
  handler: Effect.fn("desktop.ipc.diagnostics.export")(function* () {
    const diagnostics = yield* DesktopDiagnostics.DesktopDiagnostics;
    return Option.isSome(yield* diagnostics.exportBundle);
  }),
});
