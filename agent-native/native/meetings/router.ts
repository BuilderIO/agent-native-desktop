import * as NodeCrypto from "node:crypto";
import * as NodePath from "node:path";
import type { CaptureRouter } from "./meeting-chunk-recording.ts";
import type { CaptureHelperHost } from "./host.ts";

/** The caller must authorize the capability and revalidate the active identity. */
export function createMeetingCaptureRouter(
  host: CaptureHelperHost,
  userData: string,
  sources: { systemAudio: boolean } = { systemAudio: true },
): CaptureRouter {
  const captureSystem = sources.systemAudio;
  if (typeof captureSystem !== "boolean") throw new Error("Invalid meeting audio source");
  return {
    async call(app, capability, method, params, revalidate = () => {}) {
      if (capability !== "capture.audio@1") throw new Error("Unsupported capability");
      revalidate();
      if (method === "start") {
        const id = params.recordingId;
        if (
          typeof id !== "string" ||
          !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id)
        )
          throw new Error("Invalid recording ID");
        const appDir = NodeCrypto.createHash("sha256").update(app.id).digest("hex");
        await host.request(
          "capture.audio.start",
          {
            outputDir: NodePath.join(userData, "capture-recordings", appDir, id),
            captureSystem,
            chunked: true,
          },
          revalidate,
        );
      } else if (method === "stop") {
        await host.request("capture.audio.stop", {}, revalidate);
      } else throw new Error("Unsupported capture method");
      return { status: "ok" };
    },
  };
}
