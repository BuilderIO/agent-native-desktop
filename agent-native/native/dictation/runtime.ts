import * as NodePath from "node:path";
import { createVoiceFlow } from "./flow.ts";
import { createLocalVoiceEngine } from "./local.ts";
import { createVoiceModelStore } from "./models.ts";
import { createPreferencesStore } from "./preferences.ts";

export async function createVoiceRuntime(
  options: Omit<Parameters<typeof createVoiceFlow>[0], "preferences" | "localTranscriber"> & {
    localHelper: string;
    scope: { workspaceId: string; accountId: string };
    onModelProgress?(
      modelId: string,
      state: "downloading" | "verifying" | "ready",
      progress?: { downloadedBytes: number; totalBytes: number },
    ): void;
  },
) {
  const preferencesStore = createPreferencesStore(
    NodePath.join(options.stateDir, "voice-preferences"),
    options.scope,
  );
  let preferences = await preferencesStore.load();
  const models = createVoiceModelStore({
    directory: NodePath.join(options.stateDir, "voice-models"),
    ...(options.onModelProgress ? { onProgress: options.onModelProgress } : {}),
  });
  const makeEngine = () => {
    const selected = preferences.modelId;
    return createLocalVoiceEngine({
      helperPath: options.localHelper,
      modelPath: (signal) => models.prepare(selected, signal),
      vadPath: (signal) => models.prepare("silero-vad", signal),
    });
  };
  let engine = makeEngine();
  let closed = false;
  let updating = 0;
  let updates: Promise<void> = Promise.resolve();
  const lifetime = new AbortController();
  const flow = createVoiceFlow({
    ...options,
    preferences: () => structuredClone(preferences),
    canStart: () => !closed && updating === 0 && options.canStart?.() !== false,
    localTranscriber: {
      transcribe(path, signal, language) {
        return engine.transcribe(path, signal, language);
      },
      dispose() {
        return engine.dispose();
      },
    },
  });
  return {
    ...flow,
    preferences: () => structuredClone(preferences),
    async enable() {
      if (closed || updating) throw new Error("Voice engine is unavailable");
      if (preferences.mode === "local") {
        try {
          await engine.warm(lifetime.signal);
        } catch (error) {
          if (!preferences.allowCloudFallback || lifetime.signal.aborted) throw error;
          options.onState(
            "error",
            "Local speech is unavailable. Cloud fallback is enabled and will upload recordings.",
          );
        }
      }
      if (closed || updating) throw new Error("Voice engine is unavailable");
      await flow.enable();
    },
    updatePreferences(input: unknown) {
      if (closed) return Promise.reject(new Error("Voice settings are unavailable"));
      const snapshot = structuredClone(input);
      updating++;
      const update = async () => {
        try {
          if (closed) throw new Error("Voice settings are unavailable");
          await flow.cancel();
          await preferencesStore.save(snapshot);
          preferences = await preferencesStore.load();
          await engine.dispose();
          engine = makeEngine();
        } finally {
          updating--;
        }
      };
      updates = updates.catch(() => {}).then(update);
      return updates;
    },
    async warm(signal: AbortSignal) {
      if (closed || updating) throw new Error("Voice engine is unavailable");
      if (preferences.mode === "local") await engine.warm(signal);
    },
    async dispose() {
      closed = true;
      lifetime.abort();
      await updates.catch(() => {});
      await flow.dispose();
    },
  };
}
