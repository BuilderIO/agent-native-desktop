import * as NodeCrypto from "node:crypto";
import * as NodePath from "node:path";
import type { CaptureRouter } from "./meeting-chunk-recording.ts";
import type { CaptureHelperHost } from "./host.ts";

export type MicrophoneTarget = { bundleId: string; pid?: number };

export type SpeakerTarget = { bundleId: string; pid: number; windowId: string } & (
  | { platform: "zoom" | "teams" }
  | { platform: "meet"; joinUrl: string; documentId: string }
);

/** The caller must authorize the capability and revalidate the active identity. */
export function createMeetingCaptureRouter(
  host: CaptureHelperHost,
  userData: string,
  sources: { systemAudio: boolean } = { systemAudio: true },
  speakerTarget?: SpeakerTarget,
  microphoneTarget?: MicrophoneTarget,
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
        const response: unknown = await host.request(
          "capture.audio.start",
          {
            recordingId: id,
            outputDir: NodePath.join(userData, "capture-recordings", appDir, id),
            captureSystem,
            chunked: true,
            ...(microphoneTarget ? { microphoneTarget } : {}),
            ...(captureSystem && speakerTarget ? { speakerTarget } : {}),
          },
          revalidate,
        );
        if (!response || typeof response !== "object" || Array.isArray(response))
          throw new Error("Invalid capture helper start response");
        const startedAt = (response as Record<string, unknown>).captureStartedAtUnixMs;
        if (
          startedAt !== undefined &&
          (!Number.isSafeInteger(startedAt) || (startedAt as number) <= 0)
        )
          throw new Error("Invalid capture helper start time");
        revalidate();
        return {
          status: "ok",
          ...(startedAt === undefined ? {} : { captureStartedAtUnixMs: startedAt as number }),
        };
      } else if (method === "stop") {
        await host.request("capture.audio.stop", {}, revalidate);
      } else throw new Error("Unsupported capture method");
      return { status: "ok" };
    },
  };
}
