import * as NodePath from "node:path";
import { createVoiceHistoryStore } from "./history.ts";
import { createVoiceFlow, sessionIdentity } from "./flow.ts";
import { createLocalVoiceEngine, type LocalAudioInput } from "./local.ts";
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
  const historyStore = createVoiceHistoryStore(
    NodePath.join(options.stateDir, "voice-history"),
    options.scope,
  );
  const assertHistoryOwner = async () => {
    if (closed) throw new Error("Voice history is unavailable");
    const session = options.session();
    const identity = await sessionIdentity(session, options.origin);
    if (
      closed ||
      session !== options.session() ||
      identity !== JSON.stringify([options.scope.accountId, options.scope.workspaceId])
    )
      throw new Error("Voice account changed");
  };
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
    holdShortcut: () =>
      preferences.holdShortcut ??
      (typeof options.holdShortcut === "function"
        ? options.holdShortcut()
        : (options.holdShortcut ?? "fn")),
    onDictation: async (text, signal) => {
      try {
        await assertHistoryOwner();
        signal.throwIfAborted();
        await historyStore.append(text, signal);
      } catch {
        if (!signal.aborted && !closed)
          options.onState("ready", "Text inserted; dictation history could not be saved.");
      }
      await options.onDictation?.(text, signal);
    },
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
    preferences: () => ({
      ...structuredClone(preferences),
      holdShortcut:
        preferences.holdShortcut ??
        (typeof options.holdShortcut === "function"
          ? options.holdShortcut()
          : (options.holdShortcut ?? "fn")),
    }),
    async microphones() {
      await assertHistoryOwner();
      await flow.helper.ready();
      const rows: unknown = await flow.helper.request("listMicrophones");
      await assertHistoryOwner();
      if (
        !Array.isArray(rows) ||
        rows.length > 100 ||
        !rows.every(
          (row) =>
            row &&
            typeof row === "object" &&
            typeof row.id === "string" &&
            row.id.length > 0 &&
            row.id.length <= 512 &&
            typeof row.name === "string" &&
            row.name.length <= 512,
        )
      )
        throw new Error("Microphone list unavailable");
      return rows as { id: string; name: string }[];
    },
    async history() {
      await assertHistoryOwner();
      const rows = await historyStore.list();
      await assertHistoryOwner();
      return rows;
    },
    async copyHistory(id: string, writeText: (text: string) => void) {
      await assertHistoryOwner();
      const row = (await historyStore.list()).find((value) => value.id === id);
      if (!row) throw new Error("This dictation is unavailable");
      await assertHistoryOwner();
      writeText(row.text);
    },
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
          // The persisted model must stay authoritative even if the selected device or
          // shortcut cannot be refreshed. Retrying must never reuse the previous model.
          await engine.dispose();
          engine = makeEngine();
          await flow.refreshPreferences();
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
    busy() {
      return closed || updating > 0 || engine.busy();
    },
    /** Loopback surface: transcribe raw audio bytes without touching history. */
    async transcribe(
      input: Omit<LocalAudioInput, "language"> & { language: string },
      signal: AbortSignal,
    ) {
      await assertHistoryOwner();
      if (closed || updating) throw new Error("Voice engine is unavailable");
      return engine.transcribeBytes(input, signal);
    },
    async modelStatus() {
      await assertHistoryOwner();
      return models.status();
    },
    async prepareModel(id: string, signal: AbortSignal) {
      await assertHistoryOwner();
      await models.prepare(id, signal);
    },
    async dispose() {
      closed = true;
      lifetime.abort();
      await updates.catch(() => {});
      await flow.dispose();
    },
  };
}
