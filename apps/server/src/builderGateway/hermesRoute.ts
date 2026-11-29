/**
 * Routes Hermes through the loopback Builder proxy. Hermes speaks Anthropic Messages to
 * `ANTHROPIC_BASE_URL` when its provider is `anthropic`, and the proxy takes its own bearer as that
 * provider's API key, so the Builder token never reaches Hermes.
 */
import type { BuilderGatewayModel } from "./models.ts";

export interface BuilderHermesRoute {
  readonly baseUrl: string;
  readonly bearer: string;
  /** A gateway model id, such as `claude-sonnet-5-5`. */
  readonly model: string;
}

const PREFERRED_MODEL = /sonnet/i;

/** Sonnet when the gateway offers it, else any Claude model: the gateway's answer to Anthropic Messages. */
export function pickBuilderHermesModel(
  models: ReadonlyArray<BuilderGatewayModel>,
): string | undefined {
  const claude = models.filter((model) => model.id.startsWith("claude-"));
  return (claude.find((model) => PREFERRED_MODEL.test(model.id)) ?? claude[0])?.id;
}

/** The model id Hermes's ACP picker uses for an Anthropic-provider model. */
export const hermesBuilderModelSlug = (route: BuilderHermesRoute) => `anthropic:${route.model}`;

export const hermesBuilderEnvironment = (route: BuilderHermesRoute): Record<string, string> => ({
  HERMES_INFERENCE_PROVIDER: "anthropic",
  ANTHROPIC_BASE_URL: route.baseUrl,
  ANTHROPIC_API_KEY: route.bearer,
});
