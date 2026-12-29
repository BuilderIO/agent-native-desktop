import type { DesktopBridge, DesktopVoiceSetupCommand } from "@t3tools/contracts/ipc";
import type { VoiceSetupHost } from "./onboarding";

export function createVoiceSetupClient(
  api: Pick<DesktopBridge["native"], "voiceSetup" | "abortVoiceSetup" | "onVoiceSetupEvent">,
) {
  const call = async (command: DesktopVoiceSetupCommand, signal?: AbortSignal) => {
    signal?.throwIfAborted();
    const operationId = crypto.randomUUID();
    const abort = () => {
      void api.abortVoiceSetup(operationId).catch(() => {});
    };
    signal?.addEventListener("abort", abort, { once: true });
    try {
      const result = await api.voiceSetup(command, operationId);
      signal?.throwIfAborted();
      if (result.status !== "ok")
        throw new Error(
          result.message ?? "Voice setup is unavailable. Check your workspace sign-in.",
        );
      return result;
    } finally {
      signal?.removeEventListener("abort", abort);
    }
  };
  const host: VoiceSetupHost = {
    checkPermissions: async (signal) => {
      const result = await call({ type: "checkPermissions" }, signal);
      if (!result.permissions) throw new Error("Voice permissions unavailable");
      return { ...result.permissions };
    },
    requestPermission: async (permission, signal) => {
      await call({ type: "requestPermission", permission }, signal);
    },
    registerShortcut: async (shortcut, signal) => {
      await call({ type: "registerShortcut", shortcut }, signal);
    },
    preparePractice: async (shortcut, signal) => {
      await call({ type: "preparePractice", shortcut }, signal);
    },
    beginPractice: async (attempt, signal) => {
      await call({ type: "beginPractice", attempt }, signal);
    },
    endPractice: async (attempt, signal) => {
      await call({ type: "endPractice", attempt }, signal);
    },
    cancelPractice: async (attempt) => {
      await call({ type: "cancelPractice", attempt });
    },
    saveCompletion: async (value, signal) => {
      await call({ type: "saveCompletion", value }, signal);
    },
    saveProgress: async (value, signal) => {
      await call({ type: "saveProgress", value }, signal);
    },
    subscribe: (listener) => api.onVoiceSetupEvent(listener),
  };
  return {
    host,
    open: (signal?: AbortSignal) => call({ type: "open" }, signal),
    close: () => call({ type: "close" }),
  };
}
