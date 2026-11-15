import { BuilderProxyError } from "./proxyError.ts";

export const DEFAULT_BUILDER_GATEWAY_BASE_URL = "https://api.builder.io/agent-native/gateway/v1";

export interface BuilderGatewayModel {
  readonly id: string;
  readonly label: string;
  readonly provider: string;
}

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

const joinUrl = (baseUrl: string, path: string): string =>
  `${baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`}${path}`;

/** Reads the gateway's public model catalog. Throws a typed error when it cannot be read. */
export async function fetchBuilderGatewayModels(input: {
  readonly gatewayBaseUrl: string;
  readonly fetch?: FetchLike;
  readonly signal?: AbortSignal;
}): Promise<ReadonlyArray<BuilderGatewayModel>> {
  const doFetch = input.fetch ?? fetch;
  let response: Response;
  try {
    response = await doFetch(joinUrl(input.gatewayBaseUrl, "discover"), {
      headers: { accept: "application/json" },
      ...(input.signal ? { signal: input.signal } : {}),
    });
  } catch (cause) {
    throw new BuilderProxyError({
      type: "api_error",
      status: 502,
      code: "builder_gateway_unreachable",
      message: `Could not reach the Builder gateway: ${cause instanceof Error ? cause.message : "network error"}`,
    });
  }
  if (!response.ok) {
    throw new BuilderProxyError({
      type: "api_error",
      status: 502,
      code: `http_${response.status}`,
      message: `Builder gateway model catalog returned ${response.status}.`,
    });
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new BuilderProxyError({
      type: "api_error",
      status: 502,
      code: "builder_gateway_invalid_catalog",
      message: "Builder gateway model catalog was not valid JSON.",
    });
  }
  const rawModels =
    payload !== null && typeof payload === "object"
      ? (payload as { models?: unknown }).models
      : undefined;
  if (!Array.isArray(rawModels)) {
    throw new BuilderProxyError({
      type: "api_error",
      status: 502,
      code: "builder_gateway_invalid_catalog",
      message: "Builder gateway model catalog has no models list.",
    });
  }
  const models: BuilderGatewayModel[] = [];
  for (const raw of rawModels) {
    if (raw === null || typeof raw !== "object") continue;
    const record = raw as Record<string, unknown>;
    if (typeof record.publicId !== "string" || record.publicId.length === 0) continue;
    models.push({
      id: record.publicId,
      label: typeof record.label === "string" ? record.label : record.publicId,
      provider: typeof record.provider === "string" ? record.provider : "Builder",
    });
  }
  if (models.length === 0) {
    throw new BuilderProxyError({
      type: "api_error",
      status: 502,
      code: "builder_gateway_invalid_catalog",
      message: "Builder gateway model catalog is empty.",
    });
  }
  return models;
}

export function toAnthropicModelList(models: ReadonlyArray<BuilderGatewayModel>) {
  const data = models.map((model) => ({
    type: "model" as const,
    id: model.id,
    display_name: model.label,
    created_at: "1970-01-01T00:00:00Z",
  }));
  return {
    data,
    has_more: false,
    first_id: data[0]?.id ?? null,
    last_id: data[data.length - 1]?.id ?? null,
  };
}
