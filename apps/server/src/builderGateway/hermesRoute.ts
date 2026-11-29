/**
 * Routes a Hermes ACP session through the loopback Builder proxy. Hermes speaks Anthropic Messages
 * to `ANTHROPIC_BASE_URL` when its provider is `anthropic`, and the proxy takes the per-run bearer
 * as that provider's API key, so the Builder token never reaches Hermes.
 */
import type { BuilderGatewayModel } from "./models.ts";

export interface BuilderHermesRoute {
  readonly baseUrl: string;
  readonly bearer: string;
  /** A gateway model id, such as `claude-sonnet-5-5`. */
  readonly model: string;
}

export interface BuilderHermesEnvironmentEntry {
  readonly name: string;
  readonly value: string;
  readonly sensitive: boolean;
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

export const hermesBuilderEnvironment = (
  route: BuilderHermesRoute,
): ReadonlyArray<BuilderHermesEnvironmentEntry> => [
  { name: "HERMES_INFERENCE_PROVIDER", value: "anthropic", sensitive: false },
  { name: "ANTHROPIC_BASE_URL", value: route.baseUrl, sensitive: false },
  { name: "ANTHROPIC_API_KEY", value: route.bearer, sensitive: true },
];

export const HERMES_BUILDER_ENVIRONMENT_NAMES: ReadonlySet<string> = new Set(
  hermesBuilderEnvironment({ baseUrl: "", bearer: "", model: "" }).map((entry) => entry.name),
);
