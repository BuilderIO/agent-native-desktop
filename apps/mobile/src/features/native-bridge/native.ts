import { requireOptionalNativeModule, NativeModule } from "expo";
import type { NativeAudioStatus, NativeParams } from "@t3tools/contracts/nativeBridge";

type AudioEvents = { onAudioStatus: (event: { owner: string; status: NativeAudioStatus }) => void };
declare class BridgeModule extends NativeModule<AudioEvents> {
  capabilities(): Promise<{
    audio: boolean;
    liveActivity: boolean;
    liveActivityAllowed: boolean;
    microphoneDenied: boolean;
  }>;
  requestMicrophone(): Promise<boolean>;
  audioStart(owner: string, json: string): Promise<NativeAudioStatus>;
  audioStatus(owner: string): Promise<NativeAudioStatus>;
  audioCommand(
    owner: string,
    command: string,
    id: string,
  ): Promise<NativeAudioStatus | { ok: true }>;
  liveStart(owner: string, returnPath: string, json: string): Promise<string>;
  liveUpdate(owner: string, id: string, json: string): Promise<void>;
  liveEnd(owner: string, id: string | null): Promise<void>;
}

export const nativeBridgeModule = requireOptionalNativeModule<BridgeModule>("AgentNativeBridge");

export function validateUpload(params: NativeParams<"audio.start">, baseUrl: string) {
  if (!params.upload) return true;
  try {
    const url = new URL(params.upload.endpoint);
    const base = new URL(baseUrl);
    return (
      url.origin === base.origin &&
      url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      !/[\r\n]/.test(params.upload.token) &&
      (url.pathname === base.pathname ||
        url.pathname.startsWith(base.pathname.replace(/\/$/, "") + "/"))
    );
  } catch {
    return false;
  }
}
