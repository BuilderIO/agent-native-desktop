import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { type CodexSettings } from "@t3tools/contracts/settings";
import { type ModelSelection } from "@t3tools/contracts/modelSelection";
import { type ServerProviderModel } from "@t3tools/contracts/server";
import { TextGenerationError } from "@t3tools/contracts/git";
import { resolveSpawnCommand } from "@t3tools/shared/shell";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { codexModelFamily, readCustomModelEntries } from "@t3tools/shared/model";

import { codexExecLaunchArgs, resolveCodexLaunchArgs } from "../provider/codexLaunchArgs.ts";
import { codexAppServerEnvironment } from "../provider/CodexProvider.ts";

const OPERATION = "terminalAssist";
const TIMEOUT_MS = 60_000;
const MAX_PROMPT_CHARS = 8_000;

const CODEX_NO_PLUGIN_ARGS = [
  "--config",
  "features.connectors=false",
  "--config",
  "features.plugins=false",
  "--config",
  "features.apps=false",
  "--config",
  "features.codex_hooks=false",
  "--config",
  "features.hooks=false",
] as const;

const decodeLine = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));
const isRecord = (value: unknown): value is Record<string, unknown> => Predicate.isObject(value);

export interface CodexTerminalAssistInput {
  readonly systemPrompt: string;
  readonly userPrompt: string;
  readonly modelSelection: ModelSelection;
}

export function extractCodexStreamText(
  line: string,
):
  | { readonly kind: "delta"; readonly text: string }
  | { readonly kind: "snapshot"; readonly text: string }
  | { readonly kind: "error"; readonly message: string }
  | null {
  const trimmed = line.trim();
  if (!trimmed) return null;
  const event = Option.getOrUndefined(decodeLine(trimmed));
  if (!isRecord(event)) return null;

  if (event.type === "error" && typeof event.message === "string") {
    return { kind: "error", message: event.message };
  }
  if (
    event.type === "turn.failed" &&
    isRecord(event.error) &&
    typeof event.error.message === "string"
  ) {
    return { kind: "error", message: event.error.message };
  }
  if (
    event.type === "item.agentMessage.delta" &&
    typeof event.delta === "string" &&
    event.delta.length > 0
  ) {
    return { kind: "delta", text: event.delta };
  }
  if (
    (event.type === "item.updated" || event.type === "item.completed") &&
    isRecord(event.item) &&
    event.item.type === "agent_message" &&
    typeof event.item.text === "string" &&
    event.item.text.length > 0
  ) {
    return { kind: "snapshot", text: event.item.text };
  }
  return null;
}

export const makeCodexTerminalAssist = Effect.fn("makeCodexTerminalAssist")(function* (
  codexConfig: CodexSettings,
  environment?: NodeJS.ProcessEnv,
  getModels: Effect.Effect<ReadonlyArray<ServerProviderModel>> = Effect.succeed([]),
  resolveRuntime?: Effect.Effect<
    import("../provider/CodexManagedRuntime.ts").CodexEffectiveRuntime,
    import("@t3tools/contracts/providerSetup").ProviderSetupError,
    Scope.Scope
  >,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const commandSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const homeDirectory = yield* HostProcess.HomeDirectory;
  const resolvedEnvironment = environment ?? process.env;

  const fail = (detail: string, cause?: unknown) =>
    new TextGenerationError({
      operation: OPERATION,
      detail,
      ...(cause === undefined ? {} : { cause }),
    });

  return (input: CodexTerminalAssistInput): Stream.Stream<string, TextGenerationError> => {
    const userPrompt = input.userPrompt.trim();
    if (!userPrompt || userPrompt.length > MAX_PROMPT_CHARS) {
      return Stream.fail(fail("Terminal prompt is empty or exceeds the maximum length."));
    }

    const fullPrompt = `${input.systemPrompt}\n\n${userPrompt}`;

    return Stream.unwrap(
      Effect.gen(function* () {
        const resolved = resolveRuntime
          ? yield* resolveRuntime.pipe(Effect.mapError((cause) => fail(cause.detail, cause)))
          : undefined;
        const effectiveConfig = resolved?.config ?? codexConfig;
        const effectiveEnvironment = resolved?.environment ?? resolvedEnvironment;
        const models = yield* getModels;
        const requestedModel = input.modelSelection.model;
        const listed = models.filter((candidate) => !candidate.isCustom);
        const requestedFamily = codexModelFamily(requestedModel);
        const matchedModel =
          models.find((candidate) => candidate.slug === requestedModel)?.slug ??
          readCustomModelEntries(codexConfig.customModels).find(
            (entry) => entry.slug === requestedModel,
          )?.slug ??
          listed.find((candidate) => codexModelFamily(candidate.slug) === requestedFamily)?.slug;
        const model =
          matchedModel ??
          listed.find((candidate) => candidate.isDefault)?.slug ??
          listed.find((candidate) => !candidate.isLegacy)?.slug ??
          listed[0]?.slug ??
          requestedModel;

        const launchArgs = resolveCodexLaunchArgs(effectiveConfig.launchArgs, effectiveEnvironment);
        const execLaunchArgs = codexExecLaunchArgs(launchArgs);
        const binary = effectiveConfig.binaryPath || "codex";
        const env = {
          ...codexAppServerEnvironment(effectiveEnvironment),
          ...(effectiveConfig.homePath
            ? { CODEX_HOME: expandHomePath(effectiveConfig.homePath, homeDirectory) }
            : {}),
        };

        const spawnCommand = yield* resolveSpawnCommand(
          binary,
          [
            "exec",
            ...execLaunchArgs,
            ...CODEX_NO_PLUGIN_ARGS,
            "--json",
            "--ephemeral",
            "--skip-git-repo-check",
            "-s",
            "read-only",
            "--model",
            model,
            "--config",
            'model_reasoning_effort="low"',
            "-",
          ],
          { env: effectiveEnvironment },
        ).pipe(Effect.mapError((cause) => fail("ChatGPT / Codex CLI is not available.", cause)));

        const directory = yield* fileSystem
          .makeTempDirectoryScoped({ prefix: "t3code-codex-terminal-assist-" })
          .pipe(Effect.mapError((cause) => fail("Could not create isolated work dir.", cause)));

        const child = yield* commandSpawner
          .spawn(
            ChildProcess.make(spawnCommand.command, spawnCommand.args, {
              env,
              cwd: directory,
              shell: spawnCommand.shell,
              stdin: { stream: Stream.encodeText(Stream.make(fullPrompt)) },
              forceKillAfter: "1 second",
            }),
          )
          .pipe(Effect.mapError((cause) => fail("Could not start ChatGPT.", cause)));

        yield* Stream.runDrain(child.stderr).pipe(Effect.ignore, Effect.forkScoped);

        let emitted = "";

        const lineStream = child.stdout.pipe(
          Stream.decodeText(),
          Stream.splitLines,
          Stream.mapError((cause) => fail("Failed while reading ChatGPT stream.", cause)),
          Stream.mapEffect((line) =>
            Effect.gen(function* () {
              const parsed = extractCodexStreamText(line);
              if (!parsed) return "";
              if (parsed.kind === "error") {
                return yield* fail(parsed.message);
              }
              if (parsed.kind === "delta") {
                emitted += parsed.text;
                return parsed.text;
              }
              if (parsed.kind === "snapshot") {
                if (parsed.text.startsWith(emitted)) {
                  const tail = parsed.text.slice(emitted.length);
                  emitted = parsed.text;
                  return tail;
                }
                if (!emitted) {
                  emitted = parsed.text;
                  return parsed.text;
                }
                return "";
              }
              return "";
            }),
          ),
          Stream.filter((chunk) => chunk.length > 0),
        );

        const verifyExit = Stream.unwrap(
          child.exitCode.pipe(
            Effect.mapError((cause) => fail("Could not read ChatGPT exit status.", cause)),
            Effect.flatMap((code) => {
              if (code !== 0 && emitted.length === 0) {
                return Effect.fail(fail("ChatGPT could not answer right now."));
              }
              return Effect.succeed(Stream.empty);
            }),
          ),
        );

        return Stream.concat(lineStream, verifyExit);
      }).pipe(
        Effect.timeoutOrElse({
          duration: TIMEOUT_MS,
          orElse: () => Effect.fail(fail("ChatGPT request timed out.")),
        }),
      ),
    );
  };
});
