// oxlint-disable effecttsgo/node-builtin-import -- Plain file writes for a config file read by the pi binary; no Effect runtime is involved.
/**
 * Managed pi provider routing a pi instance through the proxy. The instance has its
 * own agent dir (the user's pi login stays untouched) and the proxy bearer lives in
 * its environment, referenced from models.json by name.
 */
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import {
  BUILDER_PROVIDER_DISPLAY_NAME,
  BUILDER_PROVIDER_INSTANCE_ID,
  ProviderDriverKind,
  type ProviderInstanceMutation,
} from "@t3tools/contracts/providerInstance";

import type { BuilderGatewayModel } from "./models.ts";

export const BUILDER_PI_INSTANCE_ID = BUILDER_PROVIDER_INSTANCE_ID;
const BUILDER_PI_PROVIDER_KEY = "builder";
const BUILDER_PI_PROXY_KEY_ENV = "BUILDER_GATEWAY_PROXY_KEY";
const PI_AGENT_DIR_ENV = "PI_CODING_AGENT_DIR";
const MODELS_FILENAME = "models.json";

const DEFAULT_CONTEXT_WINDOW = 128_000;
const CLAUDE_CONTEXT_WINDOW = 1_000_000;
const DEFAULT_MAX_TOKENS = 16_384;
const VISION_PROVIDERS = new Set(["Anthropic", "OpenAI", "Google (Vertex)"]);
const REASONING_PROVIDERS = new Set(["Anthropic", "OpenAI", "Google (Vertex)"]);

interface PiModelEntry {
  readonly id: string;
  readonly name: string;
  readonly reasoning: boolean;
  readonly input: ReadonlyArray<"text" | "image">;
  readonly contextWindow: number;
  readonly maxTokens: number;
}

function piModelEntry(model: BuilderGatewayModel): PiModelEntry {
  return {
    id: model.id,
    name: model.label,
    reasoning: REASONING_PROVIDERS.has(model.provider),
    input: VISION_PROVIDERS.has(model.provider) ? ["text", "image"] : ["text"],
    contextWindow: model.id.startsWith("claude-") ? CLAUDE_CONTEXT_WINDOW : DEFAULT_CONTEXT_WINDOW,
    maxTokens: DEFAULT_MAX_TOKENS,
  };
}

/** The provider block, keyed by `builder` inside models.json's `providers`. */
function builderPiProviderBlock(input: {
  readonly proxyBaseUrl: string;
  readonly models: ReadonlyArray<BuilderGatewayModel>;
}) {
  return {
    name: "Builder.io",
    baseUrl: input.proxyBaseUrl,
    api: "anthropic-messages",
    apiKey: `$${BUILDER_PI_PROXY_KEY_ENV}`,
    compat: {
      // The gateway takes no sampling parameters and no per-tool eager streaming flag.
      supportsTemperature: false,
      supportsEagerToolInputStreaming: false,
    },
    models: input.models.map(piModelEntry),
  };
}

export type BuilderPiPlan =
  | { readonly kind: "skipped"; readonly reason: "no_builder_token" | "proxy_not_running" }
  | {
      readonly kind: "configured";
      readonly modelsPath: string;
      readonly provider: ReturnType<typeof builderPiProviderBlock>;
      readonly mutation: ProviderInstanceMutation;
    };

/**
 * Decides what the pi instance should look like. The Builder token only gates the
 * decision; it is never copied into the plan, the file, or the instance settings.
 */
export function planBuilderPiProvider(input: {
  readonly hasBuilderToken: boolean;
  readonly proxy: { readonly baseUrl: string; readonly bearer: string } | undefined;
  readonly models: ReadonlyArray<BuilderGatewayModel>;
  readonly agentDir: string;
  readonly piBinaryPath?: string;
}): BuilderPiPlan {
  if (!input.hasBuilderToken) return { kind: "skipped", reason: "no_builder_token" };
  if (input.proxy === undefined) return { kind: "skipped", reason: "proxy_not_running" };
  return {
    kind: "configured",
    modelsPath: NodePath.join(input.agentDir, MODELS_FILENAME),
    provider: builderPiProviderBlock({ proxyBaseUrl: input.proxy.baseUrl, models: input.models }),
    mutation: {
      operation: "upsert",
      instanceId: BUILDER_PI_INSTANCE_ID,
      instance: {
        driver: ProviderDriverKind.make("pi"),
        displayName: BUILDER_PROVIDER_DISPLAY_NAME,
        enabled: true,
        environment: [
          { name: PI_AGENT_DIR_ENV, value: input.agentDir, sensitive: false },
          { name: BUILDER_PI_PROXY_KEY_ENV, value: input.proxy.bearer, sensitive: true },
        ],
        ...(input.piBinaryPath
          ? { config: { enabled: true, binaryPath: input.piBinaryPath } }
          : {}),
      },
    },
  };
}

/** What to apply when the user signs out of Builder: take the instance away again. */
export const removeBuilderPiProviderMutation = (): ProviderInstanceMutation => ({
  operation: "remove",
  instanceId: BUILDER_PI_INSTANCE_ID,
});

async function readExistingProviders(modelsPath: string): Promise<Record<string, unknown>> {
  let raw: string;
  try {
    raw = await NodeFSP.readFile(modelsPath, "utf8");
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw cause;
  }
  // An unreadable file is surfaced rather than replaced: it may hold providers
  // somebody added by hand.
  const parsed: unknown = JSON.parse(raw);
  const providers =
    parsed !== null && typeof parsed === "object"
      ? (parsed as { providers?: unknown }).providers
      : undefined;
  return providers !== null && typeof providers === "object" && !Array.isArray(providers)
    ? { ...(providers as Record<string, unknown>) }
    : {};
}

/** Writes (or updates) the managed provider in models.json, keeping any other providers in it. */
export async function writeBuilderPiModelsFile(
  plan: Extract<BuilderPiPlan, { kind: "configured" }>,
): Promise<void> {
  const providers = await readExistingProviders(plan.modelsPath);
  providers[BUILDER_PI_PROVIDER_KEY] = plan.provider;
  const contents = `${JSON.stringify(
    { $schema: "https://pi.dev/schemas/models.schema.json", providers },
    null,
    2,
  )}\n`;
  await NodeFSP.mkdir(NodePath.dirname(plan.modelsPath), { recursive: true, mode: 0o700 });
  const temporaryPath = `${plan.modelsPath}.${NodeCrypto.randomUUID()}.tmp`;
  await NodeFSP.writeFile(temporaryPath, contents, { mode: 0o600 });
  await NodeFSP.rename(temporaryPath, plan.modelsPath);
}
