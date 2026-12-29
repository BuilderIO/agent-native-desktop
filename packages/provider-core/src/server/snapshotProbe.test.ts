import { describe, expect, it } from "@effect/vitest";
import type { ModelCapabilities } from "@t3tools/contracts/model";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { createModelCapabilities } from "@t3tools/shared/model";
import * as Effect from "effect/Effect";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import {
  describeSpawnFailure,
  isCommandMissingCause,
  isCommandSpawnFailure,
  resolveProviderProbeTimeoutMs,
  parseGenericCliVersion,
  providerModelsFromSettings,
  spawnAndCollect,
} from "./snapshotProbe.ts";

const OPENCODE_CUSTOM_MODEL_CAPABILITIES: ModelCapabilities = createModelCapabilities({
  optionDescriptors: [
    {
      id: "variant",
      label: "Reasoning",
      type: "select",
      options: [{ id: "medium", label: "Medium", isDefault: true }],
      currentValue: "medium",
    },
    {
      id: "agent",
      label: "Agent",
      type: "select",
      options: [{ id: "build", label: "Build", isDefault: true }],
      currentValue: "build",
    },
  ],
});

describe("providerModelsFromSettings", () => {
  it("keeps an entry's own name and capabilities over the driver default", () => {
    const capabilities = createModelCapabilities({
      optionDescriptors: [{ id: "fastMode", label: "Fast Mode", type: "boolean" }],
    });
    const models = providerModelsFromSettings(
      [],
      ["bare", { slug: "named", name: "Named", capabilities }],
      OPENCODE_CUSTOM_MODEL_CAPABILITIES,
    );

    expect(models).toEqual([
      {
        slug: "bare",
        name: "bare",
        isCustom: true,
        capabilities: OPENCODE_CUSTOM_MODEL_CAPABILITIES,
      },
      { slug: "named", name: "Named", isCustom: true, capabilities },
    ]);
  });

  it("promotes a hidden legacy built-in model to a visible custom model when added by slug", () => {
    const legacyCaps = createModelCapabilities({
      optionDescriptors: [
        {
          id: "effort",
          label: "Reasoning",
          type: "select",
          options: [{ id: "high", label: "High" }],
        },
      ],
    });
    const fallbackCaps = createModelCapabilities({ optionDescriptors: [] });
    const models = providerModelsFromSettings(
      [
        {
          slug: "claude-opus-5-5",
          name: "Claude Opus 5.5",
          isCustom: false,
          capabilities: fallbackCaps,
        },
        {
          slug: "claude-opus-4-7",
          name: "Claude Opus 4.7",
          isCustom: false,
          isLegacy: true,
          capabilities: legacyCaps,
        },
        {
          slug: "gpt-5.3-codex",
          name: "GPT-5.3 Codex",
          isCustom: false,
          isLegacy: true,
          capabilities: legacyCaps,
        },
      ],
      ["claude-opus-4-7", { slug: "gpt-5.3-codex", name: "Codex 5.3 Custom" }],
      fallbackCaps,
    );

    expect(models).toEqual([
      {
        slug: "claude-opus-5-5",
        name: "Claude Opus 5.5",
        isCustom: false,
        capabilities: fallbackCaps,
      },
      {
        slug: "claude-opus-4-7",
        name: "Claude Opus 4.7",
        isCustom: true,
        capabilities: legacyCaps,
      },
      {
        slug: "gpt-5.3-codex",
        name: "Codex 5.3 Custom",
        isCustom: true,
        capabilities: legacyCaps,
      },
    ]);
  });
});

describe("parseGenericCliVersion", () => {
  it("parses a v-prefixed version", () => {
    expect(parseGenericCliVersion("opencode v2.0.3")).toBe("2.0.3");
    expect(parseGenericCliVersion("v22.19.0")).toBe("22.19.0");
  });
});

describe("ProviderCommandNotFoundError", () => {
  it.effect("retains safe failed-command diagnostics without process output", () => {
    const stderr = "'codex' is not recognized: secret-token-value";
    const spawner = ChildProcessSpawner.make(() =>
      Effect.succeed(
        ChildProcessSpawner.makeHandle({
          pid: ChildProcessSpawner.ProcessId(1),
          exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(9009)),
          exitStatus: Effect.succeed({ _tag: "Exited", code: ChildProcessSpawner.ExitCode(9009) }),
          isRunning: Effect.succeed(false),
          kill: () => Effect.void,
          unref: Effect.succeed(Effect.void),
          stdin: Sink.drain,
          stdout: Stream.empty,
          stderr: Stream.encodeText(Stream.make(stderr)),
          all: Stream.empty,
          getInputFd: () => Sink.drain,
          getOutputFd: () => Stream.empty,
        }),
      ),
    );
    return Effect.gen(function* () {
      const error = yield* spawnAndCollect(
        "C:\\tools\\codex.cmd",
        ChildProcess.make("codex", ["--version"]),
      ).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.provideService(HostProcess.Platform, "win32"),
        Effect.flip,
      );

      if (error._tag !== "ProviderCommandNotFoundError") {
        throw new Error(`Unexpected error: ${error._tag}`);
      }

      expect(error.binaryPath).toBe("C:\\tools\\codex.cmd");
      expect(error.exitCode).toBe(9009);
      expect(error.stdoutLength).toBe(0);
      expect(error.stderrLength).toBe(stderr.length);
      expect(error.message).toBe(
        "Provider command C:\\tools\\codex.cmd was not found (exit code 9009).",
      );
      expect(isCommandMissingCause(error)).toBe(true);
      expect(error).not.toHaveProperty("stdout");
      expect(error).not.toHaveProperty("stderr");
      expect(error.message).not.toContain("secret-token-value");
    });
  });
});

describe("isCommandMissingCause", () => {
  it("recognises a PlatformError-shaped NotFound from another effect copy", () => {
    expect(isCommandMissingCause({ _tag: "PlatformError", reason: { _tag: "NotFound" } })).toBe(
      true,
    );
    expect(
      isCommandMissingCause({
        _tag: "PlatformError",
        reason: { _tag: "Unknown", cause: { code: "ENOENT" } },
      }),
    ).toBe(true);
  });

  it("does not treat other spawn failures as a missing binary", () => {
    expect(
      isCommandMissingCause({ _tag: "PlatformError", reason: { _tag: "PermissionDenied" } }),
    ).toBe(false);
    expect(isCommandMissingCause(new Error("boom"))).toBe(false);
    expect(isCommandMissingCause(null)).toBe(false);
  });
});

describe("isCommandSpawnFailure", () => {
  it("matches only platform errors raised while spawning", () => {
    const spawn = { _tag: "PlatformError", reason: { _tag: "PermissionDenied", method: "spawn" } };
    expect(isCommandSpawnFailure(spawn)).toBe(true);
    expect(
      isCommandSpawnFailure({ _tag: "PlatformError", reason: { _tag: "Busy", method: "kill" } }),
    ).toBe(false);
    expect(isCommandSpawnFailure(new Error("boom"))).toBe(false);
    expect(
      describeSpawnFailure({ ...spawn, reason: { ...spawn.reason, cause: { code: "EACCES" } } }),
    ).toEqual({ reasonTag: "PermissionDenied", code: "EACCES" });
  });
});

describe("resolveProviderProbeTimeoutMs", () => {
  it.each(["codex"])("uses only %s's readiness override", (provider) => {
    const key = `T3CODE_${provider.toUpperCase()}_PROBE_TIMEOUT_MS`;
    expect(resolveProviderProbeTimeoutMs(provider, 25000, { [key]: "60000" })).toBe(60000);
    expect(resolveProviderProbeTimeoutMs(provider, 25000, { [key]: "1000" })).toBe(25000);
    expect(
      resolveProviderProbeTimeoutMs(provider, 25000, { T3CODE_OTHER_PROBE_TIMEOUT_MS: "60000" }),
    ).toBe(25000);
  });
});
