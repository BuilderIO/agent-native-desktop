import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { type ModelSelection } from "@t3tools/contracts/modelSelection";
import { type TextGenerationError } from "@t3tools/contracts/git";
import { type ServerProvider } from "@t3tools/contracts/server";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import type { ManagedServerProvider } from "@t3tools/provider-core/server/snapshot";
import * as TextGenerationOperations from "@t3tools/provider-core/server/textGenerationOperations";
import * as Quiescence from "@t3tools/shared/Quiescence";
import * as TestSourceControlHost from "@t3tools/source-control-testing/TestSourceControlHost";
import * as Deferred from "effect/Deferred";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { expect } from "vite-plus/test";

import * as Calls from "../../testkit/story/Calls.ts";
import * as StubAdapter from "../../testkit/story/StubAdapter.ts";
import * as ProviderInstallationGate from "../provider/ProviderInstallationGate.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ServerConfig from "../config.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as SourceControlProviderRegistry from "../sourceControl/SourceControlProviderRegistry.ts";
import * as VcsDriverRegistry from "../vcs/VcsDriverRegistry.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as SpeechPostProcessing from "../speech/postProcessing.ts";
import * as TextGeneration from "./TextGeneration.ts";
import * as TextGenerators from "./TextGenerators.ts";

const makeStaticSnapshot = (snapshot: ServerProvider): ManagedServerProvider => ({
  resolveMaintenance: () =>
    Effect.succeed({ provider: snapshot.driver, packageName: null, update: null }),
  getSnapshot: Effect.succeed(snapshot),
  refresh: Effect.succeed(snapshot),
  streamChanges: Stream.empty,
  applyUsageLimits: () => Effect.void,
});

const makeTestOrchestrationAdapter = (instanceId: ProviderInstanceId, driver: ProviderDriverKind) =>
  StubAdapter.make({
    key: instanceId,
    config: { driver },
    calls: Calls.make(Quiescence.makeController().tracker),
    turns: new Map(),
  });

const makeRecordingTextGeneration = (
  calls: ModelSelection[],
  replyJson: string,
  options: { readonly investigatesCheckout?: boolean } = {},
) => {
  const runner: TextGenerationOperations.Runner = (request) =>
    Effect.sync(() => {
      calls.push(request.modelSelection);
    }).pipe(Effect.andThen(TextGenerationOperations.decodeJsonReply(request, "Test", replyJson)));
  return TextGenerationOperations.fromRunner(
    "Test",
    options.investigatesCheckout === false
      ? TextGenerationOperations.withoutInvestigation("Test", runner)
      : runner,
  );
};

const layerProviderInstanceRegistry = (instances: ReadonlyArray<ProviderInstance>) =>
  Layer.effect(
    ProviderInstanceRegistry.ProviderInstanceRegistry,
    Effect.map(ProviderInstanceRegistry.ProviderInstanceRegistry, (empty) =>
      ProviderInstanceRegistry.ProviderInstanceRegistry.of({
        ...empty,
        listInstances: Effect.succeed(instances),
        getInstance: (id) =>
          Effect.succeed(instances.find((instance) => instance.instanceId === id)),
      }),
    ),
  ).pipe(Layer.provide(ProviderInstanceRegistry.layerEmpty));

const layerEmptySourceControlRegistry = Layer.effect(
  SourceControlProviderRegistry.SourceControlProviderRegistry,
  SourceControlProviderRegistry.makeWithProviders([]),
).pipe(
  Layer.provide(
    Layer.mergeAll(
      VcsDriverRegistry.layer.pipe(Layer.provide(VcsProcess.layer)),
      TestSourceControlHost.layer(),
      ServerConfig.layerTest(process.cwd(), { prefix: "t3code-text-generation-test-" }),
    ),
  ),
  Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const PREFLIGHT_PRIMARY_STATES = [
  "ready",
  "pending",
  "signed out",
  "local ready",
  "named local ready",
  "local quota exhausted",
  "named local quota exhausted",
  "exhausted",
  "not installed",
  "disabled",
  "disabled, thread default model cannot generate text",
  "disabled, fallback disabled for project",
] as const;

it.effect.each(PREFLIGHT_PRIMARY_STATES)("text generation preflight: %s", (primaryState) =>
  Effect.gen(function* () {
    const local = primaryState.includes("local");
    const primary = ProviderInstanceId.make(
      local ? (primaryState.startsWith("named") ? "work-local" : "opencode") : "codex",
    );
    const fallback = ProviderInstanceId.make("claude_work");
    const projectId = ProjectId.make("project-a");
    const blockedProjectId = ProjectId.make("no-local-provider");
    const selection = {
      instanceId: primary,
      model: local ? "ollama/local" : "chat-model",
      options: [{ id: "effort", value: "high" }],
    };
    const threadDefault = {
      instanceId: fallback,
      model: "z-ai/glm-5.3-flash",
      options: [{ id: "thinking", value: false }],
    };
    const calls: ModelSelection[] = [];
    const instances: ProviderInstance[] = [primary, fallback].map((instanceId) => {
      const driver = ProviderDriverKind.make(
        instanceId === primary ? (local ? "opencode" : "codex") : "claudeAgent",
      );
      const snapshot: ServerProvider = {
        instanceId,
        driver,
        enabled: true,
        installed: true,
        status: "ready",
        auth: { status: "authenticated" },
        version: null,
        checkedAt: "1970-01-01T00:00:00Z",
        models:
          local && instanceId === primary
            ? [
                {
                  slug: selection.model,
                  aliases: ["old-local"],
                  name: "Local",
                  isCustom: true,
                  capabilities: null,
                },
              ]
            : [],
        slashCommands: [],
        skills: [],
        ...(primaryState === "pending" && instanceId === primary
          ? { installed: false, status: "warning", auth: { status: "unknown" } }
          : {}),
        ...(primaryState === "not installed" && instanceId === primary
          ? { installed: false, status: "error", auth: { status: "unknown" } }
          : {}),
        ...(primaryState === "disabled, thread default model cannot generate text" &&
        instanceId === fallback
          ? {
              models: [
                {
                  slug: threadDefault.model,
                  name: threadDefault.model,
                  isCustom: true,
                  supportsTextGeneration: false,
                  capabilities: null,
                },
              ],
            }
          : {}),
        ...(primaryState.startsWith("disabled") && instanceId === primary
          ? { enabled: false, status: "disabled" }
          : {}),
        ...(primaryState === "signed out" && instanceId === primary
          ? { auth: { status: "unauthenticated" } }
          : {}),
        ...((primaryState === "exhausted" || primaryState.endsWith("quota exhausted")) &&
        instanceId === primary
          ? {
              usageLimits: {
                checkedAt: "1970-01-01T00:00:00Z",
                windows: [{ id: "session", kind: "session", label: "Session", usedPercent: 100 }],
              },
            }
          : {}),
      };
      return {
        instanceId,
        driverKind: driver,
        continuationIdentity: { driverKind: driver, continuationKey: instanceId },
        displayName: undefined,
        enabled: true,
        snapshot: makeStaticSnapshot(snapshot),
        orchestrationAdapter: makeTestOrchestrationAdapter(instanceId, driver),
        textGeneration: makeRecordingTextGeneration(
          calls,
          JSON.stringify({
            title: "Generated title",
            subject: "Update file",
            body: "Update description",
            branch: "update-file",
            transcription: "Private note",
          }),
        ),
      };
    });
    const settingsLayer = ServerSettings.layerTest({
      providerInstances: {
        [primary]: {
          driver: ProviderDriverKind.make(local ? "opencode" : "codex"),
          enabled: true,
          config: {},
        },
        [fallback]: {
          driver: ProviderDriverKind.make("claudeAgent"),
          config: { customModels: [threadDefault.model] },
        },
      },
      defaultModelSelection: threadDefault,
      speechPostProcessingModelSelection: threadDefault,
      projectSettingsOverrides: {
        [blockedProjectId]: { providerInstances: { [primary]: { enabled: false } } },
        ...(primaryState === "disabled, fallback disabled for project"
          ? { [projectId]: { providerInstances: { [fallback]: { enabled: false } } } }
          : {}),
      },
    });
    const service = yield* TextGeneration.make.pipe(
      Effect.provide(
        Layer.mergeAll(
          layerProviderInstanceRegistry(instances),
          TextGenerators.layer.pipe(
            Layer.provide(
              Layer.succeed(
                HttpClient.HttpClient,
                HttpClient.make(() => Effect.die("unexpected http request")),
              ),
            ),
            Layer.provide(NodeServices.layer),
            Layer.provide(NodeCrypto.layer),
          ),
          layerEmptySourceControlRegistry,
          ProviderInstallationGate.layer,
        ).pipe(Layer.provideMerge(settingsLayer)),
      ),
    );
    const generated = yield* service
      .generateThreadTitle({
        cwd: "/tmp",
        message: "hello",
        linkedContext: "",
        modelSelection:
          primaryState === "disabled, thread default model cannot generate text"
            ? threadDefault
            : selection,
        projectId,
      })
      .pipe(Effect.exit);
    const ready = primaryState.endsWith("ready") || primaryState === "pending";
    expect(Exit.isSuccess(generated)).toBe(ready);
    expect(calls.splice(0)).toEqual(ready ? [selection] : []);
    if (primaryState === "pending") {
      yield* service.generateBranchName({
        cwd: "/tmp",
        message: "private",
        modelSelection: selection,
        projectId,
      });
      yield* Effect.flip(
        service.generateCommitMessage({
          cwd: "/tmp",
          branch: "main",
          stagedPatch: "private",
          stagedSummary: "summary",
          modelSelection: selection,
          projectId,
        }),
      );
      expect(calls).toEqual([selection]);
    }
    if (local) {
      // A hosted cleanup model is selected and available. Only the chat model may see this text.
      const threadId = ThreadId.make("local-thread");
      const aliased = ThreadId.make("old-name");
      const blocked = ThreadId.make("blocked");
      const deleted = ThreadId.make("deleted");
      const changed = ThreadId.make("changed-provider");
      // The picker is local even while a change is pending or after saving it failed.
      const staleSelections = new Map<ThreadId, ModelSelection>([
        [ThreadId.make("pending-provider-switch"), threadDefault],
        [ThreadId.make("failed-model-change"), { ...selection, model: "opencode/hosted" }],
        [ThreadId.make("same-slug-different-provider"), { ...selection, instanceId: fallback }],
      ]);
      const thread = { projectId, modelSelection: selection, providerInstanceId: primary };
      const now = yield* DateTime.now;
      const makeSpeech = SpeechPostProcessing.make((id) => {
        if (id === aliased) {
          return Effect.succeed({
            ...thread,
            modelSelection: { ...selection, model: "old-local" },
            deletedAt: null,
          });
        }
        if (id === deleted) return Effect.succeed({ ...thread, deletedAt: now });
        if (id === changed) {
          return Effect.succeed({ ...thread, providerInstanceId: fallback, deletedAt: null });
        }
        const saved = staleSelections.get(id);
        if (saved) {
          return Effect.succeed({
            projectId,
            modelSelection: saved,
            providerInstanceId: saved.instanceId,
            deletedAt: null,
          });
        }
        if (id === blocked) {
          return Effect.succeed({ ...thread, projectId: blockedProjectId, deletedAt: null });
        }
        return Effect.succeed(id === threadId ? { ...thread, deletedAt: null } : null);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            settingsLayer,
            NodeServices.layer,
            layerProviderInstanceRegistry(instances),
          ),
        ),
      );
      const speech = yield* makeSpeech.pipe(
        Effect.provideService(TextGeneration.TextGeneration, service),
      );
      const request = {
        transcript: "private transcript",
        options: {
          speechCustomWords: [],
          speechPostProcessingPrompt: { mode: "default" as const, customInstructions: "" },
        },
      };
      const draft = { text: "private draft", selection: { start: 1, end: 1 } };
      const skipped = { text: request.transcript, skipped: true };
      expect(yield* speech.process(request)).toEqual(skipped);
      const chatScope = { kind: "chat", threadId, modelSelection: selection } as const;
      const unavailable = [ThreadId.make("missing"), deleted, changed, blocked];
      for (const id of [...unavailable, ...staleSelections.keys()]) {
        const result = yield* speech.process({
          ...request,
          target: { draft, scope: { ...chatScope, threadId: id } },
        });
        expect(result).toEqual(skipped);
        expect(calls).toEqual([]);
      }
      for (const scope of [
        chatScope,
        { ...chatScope, threadId: aliased },
        { kind: "draft", projectId, modelSelection: selection },
      ] as const) {
        const result = yield* speech.process({ ...request, target: { scope, draft } });
        expect(result).toEqual(ready ? { text: "Private note" } : skipped);
        expect(calls.splice(0)).toEqual(ready ? [selection] : []);
      }
      const outside = {
        ...request,
        target: { draft, scope: { kind: "outsideChat" as const } },
      };
      yield* speech.process(outside);
      expect(calls.splice(0)).toEqual([threadDefault]);
      const unconfigured = yield* SpeechPostProcessing.make(() => Effect.succeed(null)).pipe(
        Effect.provideService(TextGeneration.TextGeneration, service),
        Effect.provide(
          Layer.mergeAll(
            ServerSettings.layerTest(),
            NodeServices.layer,
            ProviderInstanceRegistry.layerEmpty,
          ),
        ),
      );
      expect(yield* unconfigured.process(outside)).toEqual(skipped);
      expect(calls).toEqual([]);

      const common = { cwd: "/tmp", modelSelection: selection, projectId };
      if (ready) {
        // A text generator with the chat provider's ID must never receive chat content.
        const generatorCalls: ModelSelection[] = [];
        const runner: TextGenerationOperations.Runner = (input) => {
          generatorCalls.push(input.modelSelection);
          return TextGenerationOperations.decodeJsonReply(
            input,
            "Hosted",
            JSON.stringify({ transcription: "Hosted result" }),
          );
        };
        const collision = yield* TextGeneration.make.pipe(
          Effect.provideService(TextGenerators.TextGenerators, {
            runner: (id) => Effect.succeed(id === primary ? runner : undefined),
            listModels: () => Effect.die("Unexpected model discovery"),
          }),
          Effect.provide(
            Layer.mergeAll(
              layerProviderInstanceRegistry(instances),
              layerEmptySourceControlRegistry,
              ProviderInstallationGate.layer,
            ).pipe(Layer.provideMerge(settingsLayer)),
          ),
        );
        const chat = yield* makeSpeech.pipe(
          Effect.provideService(TextGeneration.TextGeneration, collision),
        );
        const result = yield* chat.process({
          ...request,
          target: { draft, scope: chatScope },
        });
        expect(result).toEqual({ text: "Private note" });
        expect(generatorCalls).toEqual([]);
        expect(calls.splice(0)).toEqual([selection]);
        yield* collision.generateTranscriptionPostProcessing({ ...common, prompt: "dictation" });
        expect(generatorCalls).toEqual([selection]);
        expect(calls).toEqual([]);
      }
      const attempts: Effect.Effect<unknown, TextGenerationError>[] = [
        service.generateBranchName({ ...common, message: "private note" }),
        service.generateCommitMessage({
          ...common,
          branch: "main",
          stagedPatch: "private",
          stagedSummary: "summary",
        }),
        service.generatePrContent({
          ...common,
          baseBranch: "main",
          headBranch: "test",
          commitSummary: "private",
          diffPatch: "patch",
          diffSummary: "summary",
        }),
        service.generateTranscriptionPostProcessing({ ...common, prompt: "private transcript" }),
      ];
      for (const attempt of attempts) {
        expect(Exit.isSuccess(yield* Effect.exit(attempt))).toBe(ready);
      }
      yield* Effect.flip(
        service.generateReviewGuide({
          ...common,
          projectCwd: "/tmp",
          number: 1,
          title: "private",
          description: "",
          baseBranch: "main",
          baseCommit: "abc",
          settledReview: "",
        }),
      );
      expect(calls).toEqual(ready ? [selection, selection, selection, selection] : []);
    }
  }),
);

it.effect.each(["openrouter", "opencode"] as const)(
  "a review guide aimed at %s does not transfer the checkout to an unselected agent",
  (writer) =>
    Effect.gen(function* () {
      const claude = ProviderInstanceId.make("claudeAgent");
      const driver = ProviderDriverKind.make("claudeAgent");
      const calls: ModelSelection[] = [];
      const claudeSnapshot: ServerProvider = {
        instanceId: claude,
        driver,
        enabled: true,
        installed: true,
        status: "ready",
        auth: { status: "authenticated" },
        version: null,
        checkedAt: "1970-01-01T00:00:00Z",
        models: [],
        slashCommands: [],
        skills: [],
      };
      const instance = {
        instanceId: claude,
        driverKind: driver,
        continuationIdentity: { driverKind: driver, continuationKey: claude },
        displayName: undefined,
        enabled: true,
        snapshot: makeStaticSnapshot(claudeSnapshot),
        orchestrationAdapter: makeTestOrchestrationAdapter(claude, driver),
        investigatesCheckout: true,
        textGeneration: makeRecordingTextGeneration(calls, JSON.stringify({ stops: [] })),
      } satisfies ProviderInstance;
      const writerId = ProviderInstanceId.make(writer);
      const openCodeDriver = ProviderDriverKind.make("opencode");
      const openCode = {
        ...instance,
        instanceId: writerId,
        driverKind: openCodeDriver,
        continuationIdentity: { driverKind: openCodeDriver, continuationKey: writerId },
        snapshot: makeStaticSnapshot({
          ...claudeSnapshot,
          instanceId: writerId,
          driver: openCodeDriver,
          supportsTextGeneration: true,
        }),
        orchestrationAdapter: makeTestOrchestrationAdapter(writerId, openCodeDriver),
        investigatesCheckout: false,
        textGeneration: makeRecordingTextGeneration(calls, JSON.stringify({ stops: [] }), {
          investigatesCheckout: false,
        }),
      } satisfies ProviderInstance;
      const serviceWith = (instances: ReadonlyArray<ProviderInstance>) =>
        TextGeneration.make.pipe(
          Effect.provide(
            Layer.mergeAll(
              layerProviderInstanceRegistry(instances),
              TextGenerators.layer.pipe(
                Layer.provide(
                  Layer.succeed(
                    HttpClient.HttpClient,
                    HttpClient.make(() => Effect.die("a text generator cannot investigate")),
                  ),
                ),
                Layer.provide(NodeServices.layer),
                Layer.provide(NodeCrypto.layer),
              ),
              layerEmptySourceControlRegistry,
              ProviderInstallationGate.layer,
            ).pipe(
              Layer.provideMerge(
                ServerSettings.layerTest({
                  textGenerators: {
                    [ProviderInstanceId.make("openrouter")]: {
                      kind: "openaiCompatible",
                      baseUrl: "https://openrouter.test/v1",
                      apiKey: "test-key",
                      enabled: true,
                    },
                  },
                }),
              ),
            ),
          ),
        );
      const input = {
        cwd: "/tmp",
        projectCwd: "/tmp",
        number: 1,
        title: "Change",
        description: "",
        baseBranch: "main",
        baseCommit: "abc",
        settledReview: "",
        modelSelection: { instanceId: writerId, model: "some/model" },
      };
      const writers = writer === "opencode" ? [openCode] : [];
      yield* Effect.flip((yield* serviceWith([...writers, instance])).generateReviewGuide(input));
      expect(calls).toEqual([]);

      // With no agent ready, it says what is missing instead of calling the selected writer.
      const failure = yield* Effect.flip((yield* serviceWith(writers)).generateReviewGuide(input));
      expect(failure.detail).toMatch(
        /^Review guides need a coding agent that can read the checkout/,
      );
    }),
);

it.effect(
  "cleans up a transcript only after the built-in model is explicitly selected for cleanup",
  () => {
    const calls: ModelSelection[] = [];
    return Effect.gen(function* () {
      const settings = yield* ServerSettings.ServerSettingsService;
      const cleanup = yield* SpeechPostProcessing.SpeechPostProcessing;
      const input = {
        transcript: "orchid",
        target: {
          scope: { kind: "outsideChat" as const },
          draft: { text: "", selection: { start: 0, end: 0 } },
        },
        options: {
          speechCustomWords: [],
          speechPostProcessingPrompt: { mode: "default" as const, customInstructions: "" },
        },
      };
      expect(yield* cleanup.process(input)).toEqual({ text: input.transcript, skipped: true });
      expect(calls).toEqual([]);
      const model = DEFAULT_SERVER_SETTINGS.textGenerationModelSelection;
      yield* settings.updateSettings({ speechPostProcessingModelSelection: model });
      expect(yield* cleanup.process(input)).toEqual({ text: "Orchid." });
      expect(calls).toEqual([model]);
    }).pipe(
      Effect.provide(
        Layer.effect(
          SpeechPostProcessing.SpeechPostProcessing,
          SpeechPostProcessing.make(() => Effect.die("Unexpected chat lookup")),
        ).pipe(
          Layer.provide(ProviderInstanceRegistry.layerEmpty),
          Layer.provideMerge(ServerSettings.layerTest()),
          Layer.provide(
            Layer.succeed(
              TextGeneration.TextGeneration,
              makeRecordingTextGeneration(calls, JSON.stringify({ transcription: "Orchid." })),
            ),
          ),
          Layer.provide(NodeServices.layer),
        ),
      ),
    );
  },
);

it.effect("a provider update does not hold a branch name past its timeout", () =>
  Effect.gen(function* () {
    const instanceId = ProviderInstanceId.make("codex");
    const driver = ProviderDriverKind.make("codex");
    const calls: ModelSelection[] = [];
    const instance = {
      instanceId,
      driverKind: driver,
      continuationIdentity: { driverKind: driver, continuationKey: instanceId },
      displayName: undefined,
      enabled: true,
      snapshot: makeStaticSnapshot({
        instanceId,
        driver,
        enabled: true,
        installed: true,
        status: "ready",
        auth: { status: "authenticated" },
        version: null,
        checkedAt: "1970-01-01T00:00:00Z",
        models: [],
        slashCommands: [],
        skills: [],
      }),
      orchestrationAdapter: makeTestOrchestrationAdapter(instanceId, driver),
      textGeneration: makeRecordingTextGeneration(calls, JSON.stringify({ branch: "named" })),
    } satisfies ProviderInstance;
    const gate = ProviderInstallationGate.make({
      isInstalling: () => Effect.succeed(false),
      hold: () => Effect.void,
    });
    const service = yield* TextGeneration.make.pipe(
      Effect.provide(
        Layer.mergeAll(
          layerProviderInstanceRegistry([instance]),
          TextGenerators.layer.pipe(
            Layer.provide(
              Layer.succeed(
                HttpClient.HttpClient,
                HttpClient.make(() => Effect.die("unexpected http request")),
              ),
            ),
            Layer.provide(NodeServices.layer),
            Layer.provide(NodeCrypto.layer),
          ),
          layerEmptySourceControlRegistry,
          Layer.succeed(ProviderInstallationGate.ProviderInstallationGate, gate),
        ).pipe(Layer.provideMerge(ServerSettings.layerTest({}))),
      ),
    );
    const installing = yield* Deferred.make<void>();
    const update = yield* gate
      .update(
        [instanceId],
        Deferred.succeed(installing, undefined).pipe(Effect.andThen(Effect.never)),
      )
      .pipe(Effect.forkChild);
    yield* Deferred.await(installing);
    const generate = service.generateBranchName({
      cwd: "/tmp",
      message: "hello",
      modelSelection: { instanceId, model: "chat-model" },
      responseTimeout: "20 seconds",
    });

    const blocked = yield* generate.pipe(Effect.flip, Effect.forkChild);
    yield* TestClock.adjust("20 seconds");
    expect((yield* Fiber.join(blocked)).detail).toBe("Timed out after 20 seconds.");
    expect(calls).toEqual([]);

    yield* Fiber.interrupt(update);
    expect((yield* generate).branch).toContain("named");
  }),
);
