import { assert, it } from "@effect/vitest";

import { hermesProcessEnvironment, hermesRouteKey } from "./hermesProfile.ts";

const route = { baseUrl: "http://127.0.0.1:4010", bearer: "bgp_one", model: "claude-sonnet-5-5" };

it("starts Hermes on the app's data root without the shell's model accounts", () => {
  const environment = hermesProcessEnvironment(
    {
      PATH: "/usr/bin",
      HOME: "/Users/someone",
      HERMES_HOME: "/Users/someone/.hermes",
      ANTHROPIC_API_KEY: "sk-shell",
      OPENAI_API_KEY: "sk-openai",
      CODEX_HOME: "/Users/someone/.codex",
      CLAUDE_CODE_OAUTH_TOKEN: "oauth-shell",
      SOMETHING_API_KEY: "key",
      npm_config_pm_on_fail: "error",
      PNPM_HOME: "/pnpm",
    },
    "/app/hermes-home",
    null,
  );
  assert.deepStrictEqual(environment, {
    PATH: "/usr/bin",
    HOME: "/Users/someone",
    HERMES_HOME: "/app/hermes-home",
  });
});

it("gives Hermes the Builder.io route and nothing else from the shell's accounts", () => {
  const environment = hermesProcessEnvironment(
    { PATH: "/usr/bin", ANTHROPIC_API_KEY: "sk-shell", ANTHROPIC_BASE_URL: "https://elsewhere" },
    "/app/hermes-home",
    route,
  );
  assert.strictEqual(environment.ANTHROPIC_API_KEY, "bgp_one");
  assert.strictEqual(environment.ANTHROPIC_BASE_URL, "http://127.0.0.1:4010");
  assert.strictEqual(environment.HERMES_INFERENCE_PROVIDER, "anthropic");
  assert.strictEqual(environment.HERMES_HOME, "/app/hermes-home");
});

it("tells a new bearer, base URL or model from the route a gateway started under", () => {
  const key = hermesRouteKey(route);
  assert.notStrictEqual(key, hermesRouteKey({ ...route, bearer: "bgp_two" }));
  assert.notStrictEqual(key, hermesRouteKey({ ...route, baseUrl: "http://127.0.0.1:4011" }));
  assert.notStrictEqual(key, hermesRouteKey({ ...route, model: "claude-opus-5-5" }));
  assert.notStrictEqual(key, hermesRouteKey(null));
  assert.strictEqual(key, hermesRouteKey({ ...route }));
  assert.notInclude(key, "bgp_one");
});
