import { expect, it } from "@effect/vitest";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  McpCapabilityUnavailableError,
  PreviewAutomationUnavailableError,
} from "@t3tools/contracts/previewAutomation";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as McpSchema from "effect/ai/McpSchema";

import * as McpInvocationContext from "./McpInvocationContext.ts";

it.effect.each(["2025-06-18", "2025-11-25", "2026-07-28"])(
  "reads only per-request metadata for %s, never initialize metadata",
  (protocolVersion) =>
    Effect.gen(function* () {
      const initializeMetadata = { callId: "initialize", threadId: "wrong" };
      const requestMetadata = { callId: "request", threadId: "native-thread" };
      const context = {
        clientId: 1,
        protocolVersion,
        clientCapabilities: {},
        requestMetadata: protocolVersion === "2026-07-28" ? requestMetadata : initializeMetadata,
      };
      const legacy = {
        ...context,
        protocolVersion: "2025-11-25" as const,
        clientInfo: { name: "test", version: "1" },
        initializePayload: {
          protocolVersion: "2025-11-25" as const,
          capabilities: {},
          clientInfo: { name: "test", version: "1" },
          _meta: initializeMetadata,
        },
        requestMetadata,
        getClient: Effect.die("unused"),
      };
      expect(
        yield* McpInvocationContext.toolRequestMetadata.pipe(
          Effect.provideService(McpSchema.McpRequestContext, context),
          Effect.provideService(McpSchema.McpServerClient, legacy),
        ),
      ).toEqual(requestMetadata);
      expect(
        yield* McpInvocationContext.toolRequestMetadata.pipe(
          Effect.provideService(McpSchema.McpRequestContext, {
            ...context,
            requestMetadata: protocolVersion === "2026-07-28" ? undefined : initializeMetadata,
          }),
          Effect.provideService(McpSchema.McpServerClient, {
            ...legacy,
            requestMetadata: undefined,
          }),
        ),
      ).toBeUndefined();
    }),
);

it.effect("reports other missing capabilities with the neutral error", () => {
  const invocation: McpInvocationContext.McpInvocationScope = {
    environmentId: EnvironmentId.make("environment-1"),
    requestNamespace: "provider-session-1",
    thread: {
      threadId: ThreadId.make("thread-1"),
      providerSessionId: "provider-session-1",
      providerInstanceId: ProviderInstanceId.make("codex"),
    },
    client: undefined,
    capabilities: new Set(["preview"]),
    issuedAt: 1,
  };

  return Effect.gen(function* () {
    const error = yield* McpInvocationContext.requireMcpCapability("pull-requests").pipe(
      Effect.provideService(McpInvocationContext.McpInvocationContext, invocation),
      Effect.flip,
    );

    expect(error).toBeInstanceOf(McpCapabilityUnavailableError);
    expect(error).toMatchObject({
      capability: "pull-requests",
      threadId: invocation.thread?.threadId,
    });

    const scope = yield* McpInvocationContext.requireMcpCapability("preview").pipe(
      Effect.provideService(McpInvocationContext.McpInvocationContext, invocation),
    );
    expect(scope).toBe(invocation);
  });
});

it.effect("refuses thread-owned capabilities to a caller signed in from outside a thread", () => {
  const invocation: McpInvocationContext.McpInvocationScope = {
    environmentId: EnvironmentId.make("environment-1"),
    requestNamespace: "client:session-1",
    thread: undefined,
    client: { sessionId: "session-1", label: "Claude Code", access: "auto" },
    capabilities: new Set(["preview", "orchestration"]),
    issuedAt: 1,
  };

  return Effect.gen(function* () {
    const error = yield* McpInvocationContext.requireThreadMcpCapability("preview").pipe(
      Effect.provideService(McpInvocationContext.McpInvocationContext, invocation),
      Effect.flip,
    );
    expect(error).toBeInstanceOf(PreviewAutomationUnavailableError);
    expect(error).toMatchObject({ capability: "preview", environmentId: "environment-1" });
    expect(error.threadId).toBeUndefined();
  });
});

it("acts at an administrator's ceiling for a client approved above it", () => {
  const scope = (
    access: McpInvocationContext.McpClientCaller["access"],
    narrowedTo?: McpInvocationContext.ClientModes,
  ): McpInvocationContext.McpInvocationScope => ({
    environmentId: EnvironmentId.make("environment-1"),
    requestNamespace: "client:session-1",
    thread: undefined,
    client: { sessionId: "session-1", label: "Claude Code", access, narrowedTo },
    capabilities: new Set(["orchestration"]),
    issuedAt: 1,
  });
  const modes = (invocation: McpInvocationContext.McpInvocationScope, ceiling?: "auto") =>
    McpInvocationContext.clientModeCeiling(
      McpInvocationContext.withRuntimeModeCeiling(invocation, ceiling).client,
    );

  expect(modes(scope("full-access"), "auto")).toEqual({
    runtimeMode: "auto",
    interactionMode: "default",
  });
  // A narrower request and the approved mode still win below the ceiling.
  expect(
    modes(
      scope("full-access", { runtimeMode: "approval-required", interactionMode: "plan" }),
      "auto",
    ),
  ).toEqual({ runtimeMode: "approval-required", interactionMode: "plan" });
  expect(modes(scope("auto-accept-edits"), "auto").runtimeMode).toBe("auto-accept-edits");
  expect(modes(scope("full-access")).runtimeMode).toBe("full-access");
  // The scope says what the ceiling is, for a thread caller too.
  expect(
    McpInvocationContext.withRuntimeModeCeiling(scope("full-access"), "auto").runtimeModeCeiling,
  ).toBe("auto");
  expect(
    McpInvocationContext.withRuntimeModeCeiling(
      { ...scope("full-access"), client: undefined },
      "auto",
    ).runtimeModeCeiling,
  ).toBe("auto");
});
