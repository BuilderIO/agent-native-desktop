import {
  FleetBoardConnectionStatus,
  FleetBoardDisconnectResult,
  FleetBoardError,
  FleetBoardHarnessKind,
} from "@t3tools/contracts/fleetBoard";
import * as Console from "effect/Console";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as References from "effect/References";
import * as Schema from "effect/Schema";
import * as Stdio from "effect/Stdio";
import * as Stream from "effect/Stream";
import * as Argument from "effect/cli/Argument";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import * as GlobalFlag from "effect/cli/GlobalFlag";
import * as Prompt from "effect/cli/Prompt";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as FleetBoardBridge from "../fleetBoardBridge.ts";
import { authLocationFlags, type CliAuthLocationFlags, resolveCliAuthConfig } from "./config.ts";

const runWithFleetBoard = Effect.fn("board.runWithFleetBoard")(function* <A, E>(
  flags: CliAuthLocationFlags,
  run: (bridge: FleetBoardBridge.FleetBoardBridge["Service"]) => Effect.Effect<A, E>,
  options?: { readonly quietLogs?: boolean },
) {
  const logLevel = yield* GlobalFlag.LogLevel;
  const config = yield* resolveCliAuthConfig(flags, logLevel, options);
  return yield* FleetBoardBridge.FleetBoardBridge.pipe(
    Effect.flatMap(run),
    Effect.provide(
      FleetBoardBridge.layer.pipe(
        Layer.provide(Layer.mergeAll(ServerSecretStore.layer, FetchHttpClient.layer)),
        Layer.provide(ServerConfig.layer(config)),
        Layer.provide(
          Layer.succeed(References.MinimumLogLevel, options?.quietLogs ? "Error" : config.logLevel),
        ),
      ),
    ),
  );
});

const jsonFlag = Flag.Boolean("json").pipe(
  Flag.withDescription("Emit JSON instead of human-readable output."),
  Flag.withDefault(false),
);

const encodeStatusJson = Schema.encodeEffect(
  Schema.fromJsonString(Schema.toCodecJson(FleetBoardConnectionStatus)),
);
const encodeDisconnectJson = Schema.encodeEffect(
  Schema.fromJsonString(Schema.toCodecJson(FleetBoardDisconnectResult)),
);

const formatBoardStatus = (status: FleetBoardConnectionStatus): string => {
  if (status.state === "disconnected") {
    return "Not connected to a Fleet Board. Run `t3 board join <url>` to connect.\n";
  }
  const lines = [
    `Fleet Board: ${status.state}`,
    `  Identity: ${status.provenance ?? "unknown"} (${status.harness})`,
    `  Board URL: ${status.boardUrl ?? "unknown"}`,
    `  Host: ${status.host ?? "unknown"}`,
    `  Share active worktree paths: ${status.preferences.shareActiveWorktreePaths ? "on" : "off"}`,
    `  Share PR and milestone activity: ${status.preferences.sharePullRequestActivity ? "on" : "off"}`,
    `  Let this board message my agents: ${status.preferences.messagesAllowedSince !== null ? "on" : "off"}`,
    ...(status.lastHeartbeatAt !== null
      ? [`  Last heartbeat: ${DateTime.formatIso(status.lastHeartbeatAt)}`]
      : []),
    ...(status.lastError !== null ? [`  Last error: ${status.lastError}`] : []),
  ];
  return `${lines.join("\n")}\n`;
};

const hasQueryToken = (rawUrl: string): boolean => {
  try {
    const url = new URL(rawUrl.trim());
    // A fragment is still part of the argument the shell records, so #token= is refused too.
    // An app-style route (#/join?token=...) keeps its query after the route, so check that too.
    const fragment = url.hash.slice(1);
    const fragmentQuery = fragment.includes("?") ? fragment.slice(fragment.indexOf("?") + 1) : "";
    return (
      url.searchParams.has("token") ||
      new URLSearchParams(fragment).has("token") ||
      new URLSearchParams(fragmentQuery).has("token")
    );
  } catch {
    return false;
  }
};

const readJoinToken = Effect.fn("board.readJoinToken")(function* (options: {
  readonly tokenStdin: boolean;
}) {
  // The prompt draws on stdout, so with stdout piped (e.g. --json) the token must come on stdin.
  if (!options.tokenStdin && process.stdin.isTTY && !process.stdout.isTTY) {
    return yield* new FleetBoardError({
      reason: "missing_token",
      message: "Output is redirected, so pass the token on stdin with --token-stdin.",
    });
  }
  const interactive = !options.tokenStdin && Boolean(process.stdin.isTTY);
  const rawToken = interactive
    ? Redacted.value(
        yield* Prompt.run(
          Prompt.Hidden({
            message: "Scoped Fleet Board token",
          }),
        ),
      )
    : yield* Stdio.Stdio.pipe(
        Effect.flatMap((stdio) => stdio.stdin.pipe(Stream.decodeText(), Stream.mkString)),
        Effect.mapError(
          (cause) =>
            new FleetBoardError({
              reason: "missing_token",
              message: "Could not read the scoped Fleet Board token from stdin.",
              cause,
            }),
        ),
      );
  const token = rawToken.trim();
  if (token.length === 0) {
    return yield* new FleetBoardError({
      reason: "missing_token",
      message:
        "A scoped Fleet Board token is required. Pipe it via stdin or run interactively to enter it at the hidden prompt.",
    });
  }
  return token;
});

const boardJoinCommand = Command.make("join", {
  ...authLocationFlags,
  url: Argument.String("url").pipe(
    Argument.withDescription("Fleet Board URL (HTTPS, or loopback HTTP for local development)."),
  ),
  tokenStdin: Flag.Boolean("token-stdin").pipe(
    Flag.withDescription(
      "Read the scoped Fleet Board token from stdin (used automatically when stdin is not a TTY).",
    ),
    Flag.withDefault(false),
  ),
  actor: Flag.String("actor").pipe(
    Flag.optional,
    Flag.withDescription("Actor name shown on the Fleet Board (defaults to harness)."),
  ),
  human: Flag.String("human").pipe(
    Flag.optional,
    Flag.withDescription("Human owner name for `<actor> via <human>` provenance."),
  ),
  host: Flag.String("host").pipe(
    Flag.optional,
    Flag.withDescription("Host label reported to the Fleet Board (defaults to machine hostname)."),
  ),
  harness: Flag.Literals("harness", FleetBoardHarnessKind.literals).pipe(
    Flag.withDescription("Local agent harness kind."),
    Flag.withDefault("t3-code" as const),
  ),
  json: jsonFlag,
}).pipe(
  Command.withDescription(
    "Join a shared Fleet Board using a scoped token read from stdin or a hidden prompt.",
  ),
  Command.withHandler((flags) =>
    Effect.gen(function* () {
      if (hasQueryToken(flags.url)) {
        return yield* new FleetBoardError({
          reason: "invalid_join_input",
          message:
            "Do not pass the scoped Fleet Board token in CLI arguments or URL query parameters. Pipe it via stdin or enter it at the hidden prompt.",
        });
      }
      const token = yield* readJoinToken({ tokenStdin: flags.tokenStdin });
      return yield* runWithFleetBoard(
        flags,
        (bridge) =>
          Effect.gen(function* () {
            const actorName = Option.getOrUndefined(flags.actor);
            const humanName = Option.getOrUndefined(flags.human);
            const host = Option.getOrUndefined(flags.host);

            const status = yield* bridge.connect({
              boardUrl: flags.url,
              token,
              ...(actorName !== undefined ? { actorName } : {}),
              ...(humanName !== undefined ? { humanName } : {}),
              ...(host !== undefined ? { host } : {}),
              harness: flags.harness,
            });
            if (flags.json) {
              yield* Console.log(yield* encodeStatusJson(status));
              return;
            }
            yield* Console.log(
              `Connected to Fleet Board as ${status.provenance ?? "unknown"} (${status.boardUrl ?? ""}).\n`,
            );
          }),
        { quietLogs: flags.json },
      );
    }),
  ),
);

const boardStatusCommand = Command.make("status", {
  ...authLocationFlags,
  json: jsonFlag,
}).pipe(
  Command.withDescription("Show the current Fleet Board bridge connection status."),
  Command.withHandler((flags) =>
    runWithFleetBoard(
      flags,
      (bridge) =>
        Effect.gen(function* () {
          const status = yield* bridge.getStatus;
          if (flags.json) {
            yield* Console.log(yield* encodeStatusJson(status));
            return;
          }
          yield* Console.log(formatBoardStatus(status));
        }),
      { quietLogs: flags.json },
    ),
  ),
);

const boardLeaveCommand = Command.make("leave", {
  ...authLocationFlags,
  json: jsonFlag,
}).pipe(
  Command.withDescription(
    "Disconnect this environment from the Fleet Board and clear its stored token.",
  ),
  Command.withHandler((flags) =>
    runWithFleetBoard(
      flags,
      (bridge) =>
        Effect.gen(function* () {
          const result = yield* bridge.disconnect;
          if (flags.json) {
            yield* Console.log(yield* encodeDisconnectJson(result));
            return;
          }
          yield* Console.log(
            result.disconnected
              ? "Disconnected from the Fleet Board.\n"
              : "No Fleet Board connection was configured.\n",
          );
        }),
      { quietLogs: flags.json },
    ),
  ),
);

export const boardCommand = Command.make("board").pipe(
  Command.withDescription("Connect this environment to a shared Fleet Board."),
  Command.withSubcommands([boardJoinCommand, boardStatusCommand, boardLeaveCommand]),
);
