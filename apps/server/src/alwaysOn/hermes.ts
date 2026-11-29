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

export const registerHermes = (
  settings: ServerSettings.ServerSettingsService["Service"],
  commandPath: string,
) =>
  settings.updateProviderInstance({
    operation: "upsert",
    instanceId: HERMES_INSTANCE_ID,
    instance: {
      driver: ProviderDriverKind.make("acpRegistry"),
      displayName: "Hermes",
      enabled: true,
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
