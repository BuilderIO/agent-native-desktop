import { AuthOrchestrationOperateScope, AuthOrchestrationReadScope } from "@t3tools/contracts/auth";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { type ServerProvider } from "@t3tools/contracts/server";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerRespondable from "effect/http/HttpServerRespondable";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import { eventStreamResponse } from "../eventStreamResponse.ts";
import { authenticateRawRouteWithScope } from "../http.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import {
  TERMINAL_ASSIST_SYSTEM_PROMPT,
  buildTerminalAssistUserPrompt,
  parseTerminalAssistOutput,
} from "../textGeneration/TerminalAssistPrompt.ts";

const TERMINAL_ASSIST_PROVIDERS_ROUTE = "/api/terminal-assist/providers";
const TERMINAL_ASSIST_STREAM_ROUTE = "/api/terminal-assist/stream";

const CLAUDE_DRIVER = ProviderDriverKind.make("claudeAgent");
const CODEX_DRIVER = ProviderDriverKind.make("codex");

export type TerminalAssistProviderKind = "claude" | "chatgpt";

export interface TerminalAssistProviderSummary {
  readonly provider: TerminalAssistProviderKind;
  readonly instanceId: string | null;
  readonly displayName: string;
  readonly connected: boolean;
  readonly model: string | null;
}

export interface TerminalAssistProvidersResponse {
  readonly providers: readonly TerminalAssistProviderSummary[];
  readonly defaultProvider: TerminalAssistProviderKind | null;
}

const TerminalAssistStreamPayload = Schema.Struct({
  mode: Schema.Literals(["natural-language-terminal", "fix-this-error"]),
  provider: Schema.Literals(["claude", "chatgpt"]),
  request: Schema.String,
  selectedError: Schema.optionalKey(Schema.NullOr(Schema.String)),
  cwd: Schema.optionalKey(Schema.NullOr(Schema.String)),
});

const TerminalAssistEvent = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("delta"),
    text: Schema.String,
    command: Schema.String,
    explanation: Schema.String,
    needsEditor: Schema.Boolean,
  }),
  Schema.Struct({
    type: Schema.Literal("done"),
    command: Schema.String,
    explanation: Schema.String,
    needsEditor: Schema.Boolean,
  }),
  Schema.Struct({
    type: Schema.Literal("error"),
    message: Schema.String,
  }),
]);

const encodeEvent = Schema.encodeEffect(Schema.fromJsonString(TerminalAssistEvent));
const decodePayload = Schema.decodeUnknownEffect(TerminalAssistStreamPayload);

function isProviderReady(provider: ServerProvider): boolean {
  return (
    provider.enabled &&
    provider.installed &&
    provider.status !== "error" &&
    provider.auth.status === "authenticated"
  );
}

function selectFastModelSlug(provider: ServerProvider): string | null {
  const active = provider.models.filter((model) => !model.isLegacy && !model.isCustom);
  if (provider.driver === CLAUDE_DRIVER) {
    const sonnet = active.find((model) => /sonnet/i.test(model.slug));
    if (sonnet) return sonnet.slug;
  }
  const preferred = active.find((model) => model.isDefault) ?? active[0] ?? provider.models[0];
  return preferred?.slug ?? null;
}

export function summarizeTerminalAssistProviders(
  available: ReadonlyArray<ServerProvider>,
  defaultInstanceId: string | null | undefined,
): TerminalAssistProvidersResponse {
  const pickDriver = (driver: ProviderDriverKind): ServerProvider | undefined => {
    const matching = available.filter((provider) => provider.driver === driver);
    return (
      matching.find(
        (provider) => provider.instanceId === defaultInstanceId && isProviderReady(provider),
      ) ??
      matching.find(isProviderReady) ??
      matching[0]
    );
  };

  const claude = pickDriver(CLAUDE_DRIVER);
  const codex = pickDriver(CODEX_DRIVER);

  const claudeReady = claude !== undefined && isProviderReady(claude);
  const codexReady = codex !== undefined && isProviderReady(codex);

  const providers: TerminalAssistProviderSummary[] = [
    {
      provider: "claude",
      instanceId: claudeReady ? claude.instanceId : null,
      displayName: "Claude",
      connected: claudeReady,
      model: claudeReady ? selectFastModelSlug(claude) : null,
    },
    {
      provider: "chatgpt",
      instanceId: codexReady ? codex.instanceId : null,
      displayName: "ChatGPT",
      connected: codexReady,
      model: codexReady ? selectFastModelSlug(codex) : null,
    },
  ];

  let defaultProvider: TerminalAssistProviderKind | null = null;
  if (defaultInstanceId && claudeReady && claude.instanceId === defaultInstanceId) {
    defaultProvider = "claude";
  } else if (defaultInstanceId && codexReady && codex.instanceId === defaultInstanceId) {
    defaultProvider = "chatgpt";
  } else if (claudeReady) {
    defaultProvider = "claude";
  } else if (codexReady) {
    defaultProvider = "chatgpt";
  }

  return { providers, defaultProvider };
}

const providersRoute = HttpRouter.add(
  "GET",
  TERMINAL_ASSIST_PROVIDERS_ROUTE,
  Effect.gen(function* () {
    yield* authenticateRawRouteWithScope(AuthOrchestrationReadScope);
    const registry = yield* ProviderRegistry.ProviderRegistry;
    const settingsService = yield* ServerSettings.ServerSettingsService;
    const [available, settings] = yield* Effect.all([
      registry.getProviders,
      settingsService.getSettings.pipe(Effect.orElseSucceed(() => null)),
    ]);
    const summary = summarizeTerminalAssistProviders(
      available,
      settings?.defaultModelSelection?.instanceId,
    );
    return HttpServerResponse.jsonUnsafe(summary, {
      headers: { "cache-control": "private, no-store" },
    });
  }).pipe(
    Effect.catchTags({
      EnvironmentAuthInvalidError: HttpServerRespondable.toResponse,
      EnvironmentInternalError: HttpServerRespondable.toResponse,
      EnvironmentScopeRequiredError: HttpServerRespondable.toResponse,
    }),
  ),
);

const streamRoute = HttpRouter.add(
  "POST",
  TERMINAL_ASSIST_STREAM_ROUTE,
  Effect.gen(function* () {
    yield* authenticateRawRouteWithScope(AuthOrchestrationOperateScope);
    const request = yield* HttpServerRequest.HttpServerRequest;
    const body = yield* request.json.pipe(Effect.orElseSucceed(() => null));
    const payload = yield* decodePayload(body).pipe(Effect.orElseSucceed(() => null));
    if (!payload || (!payload.request.trim() && !payload.selectedError?.trim())) {
      return HttpServerResponse.jsonUnsafe(
        { error: "Provide a command request or terminal error." },
        { status: 400 },
      );
    }

    const providerRegistry = yield* ProviderRegistry.ProviderRegistry;
    const instanceRegistry = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
    const settingsService = yield* ServerSettings.ServerSettingsService;
    const [available, settings] = yield* Effect.all([
      providerRegistry.getProviders,
      settingsService.getSettings.pipe(Effect.orElseSucceed(() => null)),
    ]);

    const summary = summarizeTerminalAssistProviders(
      available,
      settings?.defaultModelSelection?.instanceId,
    );
    const chosen = summary.providers.find((entry) => entry.provider === payload.provider);
    if (!chosen?.connected || !chosen.instanceId || !chosen.model) {
      return HttpServerResponse.jsonUnsafe(
        { error: `${payload.provider === "claude" ? "Claude" : "ChatGPT"} is not connected.` },
        { status: 409 },
      );
    }

    const instance = yield* instanceRegistry.getInstance(
      chosen.instanceId as ProviderInstanceRegistry.ProviderInstanceRegistry["Service"] extends {
        getInstance: (id: infer Id) => unknown;
      }
        ? Id
        : never,
    );
    if (!instance?.streamTerminalAssist) {
      return HttpServerResponse.jsonUnsafe(
        { error: "Selected provider does not support terminal assist streaming." },
        { status: 503 },
      );
    }

    const userPrompt = buildTerminalAssistUserPrompt({
      mode: payload.mode,
      request: payload.request,
      selectedError: payload.selectedError ?? null,
      cwd: payload.cwd ?? null,
    });

    let accumulated = "";
    const textStream = instance.streamTerminalAssist({
      systemPrompt: TERMINAL_ASSIST_SYSTEM_PROMPT,
      userPrompt,
      modelSelection: {
        instanceId: instance.instanceId,
        model: chosen.model,
      },
    });

    const events: Stream.Stream<typeof TerminalAssistEvent.Type> = Stream.concat(
      textStream.pipe(
        Stream.map((chunk): typeof TerminalAssistEvent.Type => {
          accumulated += chunk;
          const parsed = parseTerminalAssistOutput(accumulated);
          return {
            type: "delta",
            text: chunk,
            command: parsed.command,
            explanation: parsed.explanation,
            needsEditor: parsed.needsEditor,
          };
        }),
      ),
      Stream.sync((): typeof TerminalAssistEvent.Type => {
        const parsed = parseTerminalAssistOutput(accumulated);
        if (!parsed.command && !parsed.explanation) {
          return {
            type: "error",
            message: "No command suggestion was returned. Try rephrasing your request.",
          };
        }
        return {
          type: "done",
          command: parsed.command,
          explanation: parsed.explanation,
          needsEditor: parsed.needsEditor,
        };
      }),
    ).pipe(
      Stream.catch((error) =>
        Stream.succeed<typeof TerminalAssistEvent.Type>({
          type: "error",
          message:
            error &&
            typeof error === "object" &&
            "detail" in error &&
            typeof error.detail === "string"
              ? error.detail
              : "Could not reach your connected AI provider.",
        }),
      ),
    );

    return eventStreamResponse(events, encodeEvent);
  }).pipe(
    Effect.catchTags({
      EnvironmentAuthInvalidError: HttpServerRespondable.toResponse,
      EnvironmentInternalError: HttpServerRespondable.toResponse,
      EnvironmentScopeRequiredError: HttpServerRespondable.toResponse,
    }),
  ),
);

export const layer = Layer.mergeAll(providersRoute, streamRoute);
