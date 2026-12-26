import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { type ClaudeSettings } from "@t3tools/contracts/settings";
import { type ModelSelection } from "@t3tools/contracts/modelSelection";
import { TextGenerationError } from "@t3tools/contracts/git";
import { resolveSpawnCommand } from "@t3tools/shared/shell";

import {
  BUNDLED_CLAUDE_MODEL_CATALOG,
  type ClaudeModelCatalog,
  resolveClaudeCatalogApiModelId,
  resolveClaudeModelSlug,
  scopeClaudeModelCatalog,
} from "../provider/ClaudeModelCatalog.ts";
import { makeClaudeEnvironment } from "../provider/Drivers/ClaudeHome.ts";

const OPERATION = "terminalAssist";
const TIMEOUT_MS = 60_000;
const MAX_PROMPT_CHARS = 8_000;

const decodeLine = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));
const isRecord = (value: unknown): value is Record<string, unknown> => Predicate.isObject(value);
const isEmptyList = (value: unknown) =>
  value === undefined || (Array.isArray(value) && value.length === 0);

export interface ClaudeTerminalAssistInput {
  readonly systemPrompt: string;
  readonly userPrompt: string;
  readonly modelSelection: ModelSelection;
}

export function extractClaudeStreamDelta(
  line: string,
):
  | { readonly kind: "init"; readonly isolated: boolean }
  | { readonly kind: "delta"; readonly text: string }
  | { readonly kind: "snapshot"; readonly text: string }
  | { readonly kind: "result"; readonly text: string; readonly isError: boolean }
  | { readonly kind: "tool_violation" }
  | null {
  const trimmed = line.trim();
  if (!trimmed) return null;
  const message = Option.getOrUndefined(decodeLine(trimmed));
  if (!isRecord(message)) return null;

  if (message.type === "system" && message.subtype === "init") {
    const isolated =
      isEmptyList(message.tools) &&
      isEmptyList(message.mcp_servers) &&
      isEmptyList(message.skills) &&
      isEmptyList(message.slash_commands);
    return { kind: "init", isolated };
  }

  if (message.type === "stream_event" && isRecord(message.event)) {
    const event = message.event;
    if (
      event.type === "content_block_delta" &&
      isRecord(event.delta) &&
      event.delta.type === "text_delta" &&
      typeof event.delta.text === "string" &&
      event.delta.text.length > 0
    ) {
      return { kind: "delta", text: event.delta.text };
    }
    return null;
  }

  if (message.type === "assistant" && isRecord(message.message)) {
    const content = message.message.content;
    if (Array.isArray(content)) {
      if (
        content.some((part) => isRecord(part) && part.type !== "text" && part.type !== "thinking")
      ) {
        return { kind: "tool_violation" };
      }
      const text = content
        .filter((part): part is { type: "text"; text: string } =>
          Boolean(isRecord(part) && part.type === "text" && typeof part.text === "string"),
        )
        .map((part) => part.text)
        .join("");
      if (text.length > 0) return { kind: "snapshot", text };
    }
    return null;
  }

  if (message.type === "result") {
    const isError = message.is_error === true || message.subtype !== "success";
    const text = typeof message.result === "string" ? message.result : "";
    return { kind: "result", text, isError };
  }

  return null;
}

export const makeClaudeTerminalAssist = Effect.fn("makeClaudeTerminalAssist")(function* (
  claudeSettings: ClaudeSettings,
  environment?: NodeJS.ProcessEnv,
  modelCatalog: Effect.Effect<ClaudeModelCatalog> = Effect.succeed(BUNDLED_CLAUDE_MODEL_CATALOG),
  resolveBinaryPath?: Effect.Effect<string>,
) {
  const commandSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const fileSystem = yield* FileSystem.FileSystem;
  const claudeEnvironment = yield* makeClaudeEnvironment(claudeSettings, environment);

  const fail = (detail: string, cause?: unknown) =>
    new TextGenerationError({
      operation: OPERATION,
      detail,
      ...(cause === undefined ? {} : { cause }),
    });

  return (input: ClaudeTerminalAssistInput): Stream.Stream<string, TextGenerationError> => {
    const userPrompt = input.userPrompt.trim();
    if (!userPrompt || userPrompt.length > MAX_PROMPT_CHARS) {
      return Stream.fail(fail("Terminal prompt is empty or exceeds the maximum length."));
    }

    return Stream.unwrap(
      Effect.gen(function* () {
        const catalog = scopeClaudeModelCatalog(yield* modelCatalog, claudeSettings.customModels);
        const model = resolveClaudeCatalogApiModelId(catalog, {
          ...input.modelSelection,
          model: resolveClaudeModelSlug(catalog, input.modelSelection.model),
        });
        const binaryPath = resolveBinaryPath
          ? yield* resolveBinaryPath
          : claudeSettings.binaryPath || "claude";
        const spawnCommand = yield* resolveSpawnCommand(
          binaryPath,
          [
            "-p",
            "--output-format",
            "stream-json",
            "--include-partial-messages",
            "--verbose",
            "--model",
            model,
            "--safe-mode",
            "--tools",
            "",
            "--strict-mcp-config",
            "--mcp-config",
            '{"mcpServers":{}}',
            "--settings",
            '{"disableAllHooks":true}',
            "--disable-slash-commands",
            "--no-session-persistence",
            "--permission-mode",
            "dontAsk",
            "--system-prompt",
            input.systemPrompt,
          ],
          { env: claudeEnvironment },
        ).pipe(Effect.mapError((cause) => fail("Claude CLI is not available.", cause)));

        const directory = yield* fileSystem
          .makeTempDirectoryScoped({ prefix: "t3code-terminal-assist-" })
          .pipe(Effect.mapError((cause) => fail("Could not create isolated work dir.", cause)));
        const child = yield* commandSpawner
          .spawn(
            ChildProcess.make(spawnCommand.command, spawnCommand.args, {
              env: claudeEnvironment,
              cwd: directory,
              shell: spawnCommand.shell,
              stdin: { stream: Stream.encodeText(Stream.make(userPrompt)) },
              forceKillAfter: "1 second",
            }),
          )
          .pipe(Effect.mapError((cause) => fail("Could not start Claude.", cause)));

        // Drain stderr concurrently so the child never blocks on a full pipe.
        yield* Stream.runDrain(child.stderr).pipe(Effect.ignore, Effect.forkScoped);

        let emitted = "";
        let sawInit = false;
        let isolated = false;
        let violation = false;

        const lineStream = child.stdout.pipe(
          Stream.decodeText(),
          Stream.splitLines,
          Stream.mapError((cause) => fail("Failed while reading Claude stream.", cause)),
          Stream.mapEffect((line) =>
            Effect.gen(function* () {
              const parsed = extractClaudeStreamDelta(line);
              if (!parsed) return "";
              if (parsed.kind === "init") {
                sawInit = true;
                isolated = parsed.isolated;
                if (!isolated) {
                  violation = true;
                  return yield* fail("Claude session could not be isolated.");
                }
                return "";
              }
              if (parsed.kind === "tool_violation") {
                violation = true;
                return yield* fail("Claude attempted to invoke a tool in read-only HUD mode.");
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
                return "";
              }
              if (parsed.kind === "result") {
                if (parsed.isError) {
                  return yield* fail("Claude could not suggest a command.");
                }
                if (!emitted && parsed.text) {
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
            Effect.mapError((cause) => fail("Could not read Claude exit status.", cause)),
            Effect.flatMap((code) => {
              if (violation || (sawInit && !isolated)) {
                return Effect.fail(fail("Claude session was not isolated."));
              }
              if (code !== 0 && emitted.length === 0) {
                return Effect.fail(fail("Claude could not answer right now."));
              }
              return Effect.succeed(Stream.empty);
            }),
          ),
        );

        return Stream.concat(lineStream, verifyExit);
      }).pipe(
        Effect.timeoutOrElse({
          duration: TIMEOUT_MS,
          orElse: () => Effect.fail(fail("Claude request timed out.")),
        }),
      ),
    );
  };
});
