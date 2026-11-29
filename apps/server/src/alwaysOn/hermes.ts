// Hermes runs as a Local ACP command: the always-on bots talk to `hermes acp` like any provider.
// The registered command path is absolute because the background service starts with a smaller
// PATH than the terminal the person installed Hermes from.
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts";
import {
  parseCliVersionResult,
  spawnAndCollect,
} from "@t3tools/provider-core/server/snapshotProbe";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import type * as ServerSettings from "../serverSettings.ts";

export const HERMES_INSTANCE_ID = ProviderInstanceId.make("hermes");

const PROBE_TIMEOUT = "8 seconds";

export interface HermesProbe {
  readonly path: string | null;
  readonly version: string | null;
}

/** Finds `hermes` on PATH and the usual install directories, then asks it for its version. */
export const makeHermesProbe = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const environment = yield* HostProcess.Environment;
  const home = yield* HostProcess.HomeDirectory;
  const pathSeparator = (yield* HostProcess.Platform) === "win32" ? ";" : ":";

  const directories = new Set([
    ...(environment.PATH ?? "").split(pathSeparator).filter((entry) => entry !== ""),
    path.join(home, ".local", "bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
  ]);

  return Effect.fn("hermes.probe")(function* () {
    for (const directory of directories) {
      const candidate = path.join(directory, "hermes");
      const executable = yield* fs.stat(candidate).pipe(
        Effect.map((info) => info.type === "File" && (Number(info.mode) & 0o111) !== 0),
        Effect.orElseSucceed(() => false),
      );
      if (!executable) continue;
      const version = yield* spawnAndCollect(
        candidate,
        ChildProcess.make(candidate, ["--version"]),
      ).pipe(
        Effect.timeout(PROBE_TIMEOUT),
        Effect.map((result) => parseCliVersionResult(result)),
        Effect.orElseSucceed(() => null),
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      );
      return { path: candidate, version } satisfies HermesProbe;
    }
    return { path: null, version: null } satisfies HermesProbe;
  });
});

/** Every Hermes session the app starts uses the app's own data root, never the person's `~/.hermes`. */
export const hermesHomeEnvironment = (home: string) => [
  { name: "HERMES_HOME", value: home, sensitive: false },
];

export const registerHermes = (
  settings: ServerSettings.ServerSettingsService["Service"],
  commandPath: string,
  home: string,
) =>
  settings.updateProviderInstance({
    operation: "upsert",
    instanceId: HERMES_INSTANCE_ID,
    instance: {
      driver: ProviderDriverKind.make("acpRegistry"),
      displayName: "Hermes",
      enabled: true,
      environment: hermesHomeEnvironment(home),
      config: {
        source: "local",
        enabled: true,
        agentId: "",
        commandPath,
        commandArgs: ["acp"],
        authMethodId: "",
        distribution: "auto",
        customModels: [],
      },
    },
  });

/**
 * Hermes's editor mode (`hermes acp`) defaults to its coding tools: terminal, file writes, code
 * execution. The Agent is a personal assistant, so it gets web, memory and skills instead. Hermes
 * reads `platform_toolsets.acp` from its own config and `hermes config set` is its supported way to
 * write it. A list the person already saved is theirs and is never replaced.
 */
const ASSISTANT_TOOLSETS = "[web, memory, skills, session_search, todo]";
const CONFIG_KEY = "platform_toolsets.acp";

export type HermesToolsetOutcome =
  /** The assistant toolsets were saved. */
  | { readonly state: "applied" }
  /** The person had already chosen toolsets for editor mode. */
  | { readonly state: "kept" }
  /** Hermes did not answer the way its config commands do, so nothing was changed. */
  | { readonly state: "unchecked"; readonly detail: string };

export const makeHermesToolsets = Effect.gen(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

  const run = (
    commandPath: string,
    args: ReadonlyArray<string>,
    env: NodeJS.ProcessEnv | undefined,
  ) =>
    spawnAndCollect(
      commandPath,
      ChildProcess.make(commandPath, [...args], env === undefined ? {} : { env, extendEnv: false }),
    ).pipe(
      Effect.timeout(PROBE_TIMEOUT),
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
    );

  /** `env` is the data root's environment: the toolsets are saved in the app's Hermes, not the person's. */
  return Effect.fn("hermes.applyAssistantToolsets")(function* (
    commandPath: string,
    env?: NodeJS.ProcessEnv,
  ) {
    const current = yield* run(commandPath, ["config", "get", CONFIG_KEY], env);
    if (current.code === 0 && current.stdout.trim().startsWith("-")) {
      return { state: "kept" } satisfies HermesToolsetOutcome;
    }
    // Exit 1 with "not set" is Hermes saying the key is absent; anything else is not an answer.
    if (!(current.code === 1 && /not set/i.test(current.stdout + current.stderr))) {
      return {
        state: "unchecked",
        detail: (current.stdout + current.stderr).replace(/\s+/g, " ").trim().slice(0, 200),
      } satisfies HermesToolsetOutcome;
    }
    const saved = yield* run(commandPath, ["config", "set", CONFIG_KEY, ASSISTANT_TOOLSETS], env);
    if (saved.code !== 0) {
      return {
        state: "unchecked",
        detail: (saved.stdout + saved.stderr).replace(/\s+/g, " ").trim().slice(0, 200),
      } satisfies HermesToolsetOutcome;
    }
    return { state: "applied" } satisfies HermesToolsetOutcome;
  });
});
