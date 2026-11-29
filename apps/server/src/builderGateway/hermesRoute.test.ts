import { assert, it } from "@effect/vitest";

import {
  HERMES_BUILDER_ENVIRONMENT_NAMES,
  hermesBuilderEnvironment,
  hermesBuilderModelSlug,
  pickBuilderHermesModel,
} from "./hermesRoute.ts";
import type { BuilderGatewayModel } from "./models.ts";

const model = (id: string, provider = "Anthropic"): BuilderGatewayModel => ({
  id,
  label: id,
  provider,
});

it("asks the gateway for a Sonnet when it has one", () => {
  const models = [model("claude-opus-5-5"), model("claude-sonnet-5-5"), model("gpt-6")];
  assert.strictEqual(pickBuilderHermesModel(models), "claude-sonnet-5-5");
});

it("falls back to another Claude model, and to none when the gateway has no Claude", () => {
  assert.strictEqual(
    pickBuilderHermesModel([model("gpt-6", "OpenAI"), model("claude-haiku-5-5")]),
    "claude-haiku-5-5",
  );
  assert.isUndefined(pickBuilderHermesModel([model("gpt-6", "OpenAI")]));
});

it("points Hermes's Anthropic provider at the proxy with only the proxy bearer", () => {
  const route = {
    baseUrl: "http://127.0.0.1:4010",
    bearer: "bgp_proxy",
    model: "claude-sonnet-5-5",
  };
  const environment = hermesBuilderEnvironment(route);
  assert.deepStrictEqual(
    environment.map(({ name, value }) => [name, value]),
    [
      ["HERMES_INFERENCE_PROVIDER", "anthropic"],
      ["ANTHROPIC_BASE_URL", "http://127.0.0.1:4010"],
      ["ANTHROPIC_API_KEY", "bgp_proxy"],
    ],
  );
  assert.deepStrictEqual(
    environment.filter((entry) => entry.sensitive).map((entry) => entry.name),
    ["ANTHROPIC_API_KEY"],
  );
  assert.deepStrictEqual(
    [...HERMES_BUILDER_ENVIRONMENT_NAMES].sort(),
    environment.map((entry) => entry.name).sort(),
  );
  assert.strictEqual(hermesBuilderModelSlug(route), "anthropic:claude-sonnet-5-5");
});
