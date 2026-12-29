import { expect, it } from "@effect/vitest";
import {
  ComposerContextId,
  type OrchestrationMessageContext,
} from "@t3tools/contracts/composerContext";
import { EnvironmentId, MessageId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as ComputerUse from "../../../computerUse/ComputerUseService.ts";
import * as Threads from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { idleThreadProjection, liveThreadShell } from "../../McpToolAccess.testkit.ts";
import { layerScreenshot, layerStandard } from "./handlers.ts";
import { ComputerUseScreenshotToolkit, ComputerUseStandardToolkit } from "./tools.ts";

it.effect("checks the current app turn before computer access even on a reused session", () =>
  Effect.gen(function* () {
    const threadId = ThreadId.make("thread:computer");
    let runId = RunId.make("run:computer");
    const shell = liveThreadShell(threadId, { activeRunId: runId, runtimeMode: "auto" });
    const projection = idleThreadProjection(shell);
    let active = shell;
    let context: OrchestrationMessageContext | undefined;
    let missing = false;
    let switchTurn = false;
    const calls: string[] = [];
    const attempt = () =>
      Effect.sync(() => {
        calls.push("access");
        return { status: "needs_user" as const, output: "pending", truncated: false };
      });
    const dependencies = Layer.mergeAll(
      Layer.succeed(McpInvocationContext.McpInvocationContext, {
        environmentId: EnvironmentId.make("env:computer"),
        requestNamespace: "provider:computer",
        thread: {
          threadId,
          providerSessionId: "provider:computer",
          providerInstanceId: ProviderInstanceId.make("codex"),
        },
        client: undefined,
        capabilities: new Set(["computer-use" as const]),
        issuedAt: 0,
      }),
      Layer.mock(Threads.ThreadManagementService)({
        getThreadShell: () => Effect.sync(() => active),
        getThreadRecords: (_, fields, filter) =>
          Effect.sync(() => {
            expect(fields).toEqual(["messages"]);
            expect(filter).toEqual({ messageRunIds: [runId], messageRoles: ["user"] });
            if (switchTurn) active = { ...shell, activeRunId: RunId.make("run:next") };
            return {
              ...projection,
              messages: missing
                ? []
                : [
                    {
                      id: MessageId.make("message:computer"),
                      threadId,
                      runId,
                      nodeId: null,
                      createdBy: "user" as const,
                      creationSource: "web" as const,
                      role: "user" as const,
                      text: "Change the label",
                      attachments: [],
                      streaming: false,
                      createdAt: shell.createdAt,
                      updatedAt: shell.updatedAt,
                      ...(context ? { context } : {}),
                    },
                  ],
            };
          }),
      }),
      Layer.mock(ComputerUse.ComputerUse)({
        run: attempt,
        screenshot: attempt,
        release: () =>
          Effect.sync(() => {
            calls.push("release");
            return {
              threadId,
              status: "idle" as const,
              armed: false,
              actionCount: 0,
              lastActionAt: null,
              lastAction: null,
              app: null,
              frameSeq: 0,
              pending: null,
            };
          }),
      }),
    );
    yield* Effect.gen(function* () {
      const standard = yield* ComputerUseStandardToolkit;
      const screenshots = yield* ComputerUseScreenshotToolkit;
      const run = () =>
        standard.handle("computer_run", { args: ["snapshot"] }).pipe(
          Stream.unwrap,
          Stream.runCollect,
          Effect.map((parts) => parts.at(-1)?.result),
        );
      const refused = { reason: expect.stringContaining("app chat") };
      expect(yield* run()).toMatchObject({ status: "needs_user" });
      runId = RunId.make("run:app");
      active = { ...shell, activeRunId: runId };
      context = { version: 1, appChat: true, records: [] };
      expect(yield* run().pipe(Effect.flip)).toMatchObject(refused);
      expect(
        yield* standard
          .handle("computer_status", {})
          .pipe(Stream.unwrap, Stream.runDrain, Effect.flip),
      ).toMatchObject(refused);
      expect(
        yield* screenshots
          .handle("computer_screenshot", {})
          .pipe(Stream.unwrap, Stream.runDrain, Effect.flip),
      ).toMatchObject(refused);
      yield* standard.handle("computer_release", {}).pipe(Stream.unwrap, Stream.runDrain);
      context = {
        version: 1,
        records: [
          {
            version: 1,
            contextId: ComposerContextId.make("view"),
            kind: "app-view",
            label: "Editor",
            payload: {},
          },
        ],
      };
      expect(yield* run().pipe(Effect.flip)).toMatchObject(refused);
      context = undefined;
      active = { ...shell, originApp: "editor" };
      expect(yield* run().pipe(Effect.flip)).toMatchObject(refused);
      active = { ...shell, activeRunId: runId };
      missing = true;
      expect(yield* run().pipe(Effect.flip)).toMatchObject(refused);
      missing = false;
      switchTurn = true;
      expect(yield* run().pipe(Effect.flip)).toMatchObject(refused);
      switchTurn = false;
      runId = RunId.make("run:ordinary");
      active = { ...shell, activeRunId: runId };
      expect(yield* run()).toMatchObject({ status: "needs_user" });
      // A launcher chat that carries only its app's live state, with no editor or pane, still
      // allows computer use as it did before the state was sent.
      runId = RunId.make("run:app-state");
      active = { ...shell, activeRunId: runId };
      context = {
        version: 1,
        records: [
          {
            version: 1,
            contextId: ComposerContextId.make("state"),
            kind: "app-view",
            label: "Ghostty",
            payload: { app: "Ghostty", appId: "ghostty", liveAppState: "{}" },
          },
        ],
      };
      expect(yield* run()).toMatchObject({ status: "needs_user" });
      context = {
        version: 1,
        records: [
          {
            version: 1,
            contextId: ComposerContextId.make("pane"),
            kind: "app-view",
            label: "FigCraft",
            payload: { appId: "figcraft", liveAppState: "{}", note: "The open editor." },
          },
        ],
      };
      expect(yield* run().pipe(Effect.flip)).toMatchObject(refused);
      expect(calls).toEqual(["access", "release", "access", "access"]);
    }).pipe(
      Effect.provide(
        Layer.merge(
          McpToolAccess.HandlersLayer.layer(layerStandard),
          McpToolAccess.HandlersLayer.layer(layerScreenshot),
        ).pipe(Layer.provideMerge(dependencies)),
      ),
    );
  }),
);
