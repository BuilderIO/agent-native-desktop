import {
  DEFAULT_SPEECH_POST_PROCESSING_PROMPT,
  type EnvironmentSpeechPostProcessingRequest,
  type SpeechCleanupScope,
} from "@t3tools/contracts/speech";
import { type OrchestrationV2AppThread } from "@t3tools/contracts/orchestrationV2";
import { type ThreadId } from "@t3tools/contracts/baseSchemas";
import { resolveChatTextModel } from "@t3tools/shared/model";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import {
  ProjectionStoreV2,
  type ProjectionStoreV2Error,
} from "../orchestration-v2/ProjectionStore.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import { buildTranscriptionPostProcessingPrompt } from "../textGeneration/TranscriptionPostProcessing.ts";
import { applySpeechAliases } from "./customWords.ts";

export class SpeechPostProcessing extends Context.Service<
  SpeechPostProcessing,
  {
    readonly process: (
      input: EnvironmentSpeechPostProcessingRequest,
    ) => Effect.Effect<{ readonly text: string; readonly skipped?: true }>;
  }
>()("t3/speech/postProcessing/SpeechPostProcessing") {}

type CleanupThread = Pick<
  OrchestrationV2AppThread,
  "projectId" | "modelSelection" | "providerInstanceId" | "deletedAt"
>;

export const make = Effect.fn("SpeechPostProcessing.make")(function* (
  findThread: (id: ThreadId) => Effect.Effect<CleanupThread | null, ProjectionStoreV2Error>,
) {
  const settingsService = yield* ServerSettings.ServerSettingsService;
  const registry = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
  const fileSystem = yield* FileSystem.FileSystem;
  const textGeneration = yield* TextGeneration.TextGeneration;

  const resolve = Effect.fn("Speech.resolveCleanup")(function* (scope: SpeechCleanupScope) {
    switch (scope.kind) {
      case "chat": {
        const thread = yield* findThread(scope.threadId);
        if (
          !thread ||
          thread.deletedAt !== null ||
          thread.providerInstanceId !== thread.modelSelection.instanceId ||
          thread.modelSelection.instanceId !== scope.modelSelection.instanceId
        ) {
          return null;
        }
        const instance = yield* registry.getInstance(thread.providerInstanceId);
        if (!instance) return null;
        const modelSelection = resolveChatTextModel(
          thread.modelSelection,
          scope.modelSelection,
          yield* instance.snapshot.getSnapshot,
        );
        return modelSelection ? { modelSelection, projectId: thread.projectId } : null;
      }
      case "draft":
        return { modelSelection: scope.modelSelection, projectId: scope.projectId };
      case "outsideChat": {
        const settings = yield* settingsService.getSettings;
        const modelSelection = ServerSettings.chosenTextModel(
          settings,
          settings.speechPostProcessingModelSelection,
        );
        return modelSelection ? { modelSelection, projectId: null } : null;
      }
    }
  });

  const clean = Effect.fn("SpeechPostProcessing.clean")(function* (
    input: EnvironmentSpeechPostProcessingRequest,
  ) {
    if (!input.target) return null;
    const { scope, draft } = input.target;
    const selection = yield* resolve(scope);
    if (!selection) return null;
    const { mode, customInstructions } = input.options.speechPostProcessingPrompt;
    const instructions =
      (mode === "custom" ? customInstructions.trim() : "") || DEFAULT_SPEECH_POST_PROCESSING_PROMPT;
    // Providers run in a working directory. Cleanup must not read a checkout.
    const cwd = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-voice-cleanup-" });
    const generated = yield* textGeneration.generateTranscriptionPostProcessing({
      cwd,
      prompt: buildTranscriptionPostProcessingPrompt(
        instructions,
        input.transcript,
        draft,
        input.options.speechCorrectionWord,
      ),
      ...selection,
      fromChat: scope.kind !== "outsideChat",
    });
    const text = generated.transcription.trim();
    return text.length > 0 ? applySpeechAliases(text, input.options.speechCustomWords) : null;
  }, Effect.scoped);

  return SpeechPostProcessing.of({
    process: Effect.fn("SpeechPostProcessing.process")(function* (input) {
      if (!input.transcript.trim()) return { text: input.transcript };
      const text = yield* clean(input).pipe(
        Effect.timeout("15 seconds"),
        Effect.orElseSucceed(() => null),
      );
      return text === null ? { text: input.transcript, skipped: true as const } : { text };
    }),
  });
});

export const layer = Layer.effect(
  SpeechPostProcessing,
  Effect.flatMap(ProjectionStoreV2, (store) => make(store.findThread)),
);
