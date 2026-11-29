// @effect-diagnostics nodeBuiltinImport:off - a digest of the route is what tells a changed route from the one a gateway started under.
/**
 * The Hermes the Agent runs on is the app's own: a separate data root under the app's state
 * directory, so the person's personal `~/.hermes` (provider keys, MCP servers, memory) is neither
 * read by the Agent nor changed by it.
 */
import * as NodeCrypto from "node:crypto";

import {
  hermesBuilderEnvironment,
  type BuilderHermesRoute,
} from "../builderGateway/hermesRoute.ts";

export const HERMES_HOME_DIRECTORY = "hermes-home";

/**
 * Variables Hermes should not inherit from the process that launched the app: API keys and sign-in
 * tokens that would hand it a model account the person did not give the app, and the package
 * manager's own settings, which Hermes's first-run dependency setup trips over when the app was
 * started from `pnpm`. The Builder.io route is added after.
 */
const INHERITED_NAME =
  /^(npm_|NPM_|PNPM_|VITEST)|^(ANTHROPIC|OPENAI|CODEX|CLAUDE|GEMINI|GOOGLE_GENERATIVE_AI|OPENROUTER|NOUS|XAI|GROQ|MISTRAL|DEEPSEEK|HERMES_INFERENCE)_|^HERMES_MODEL$|(_API_KEY|_AUTH_TOKEN|_OAUTH_TOKEN)$/;

/** The environment for any Hermes process the app starts: its own data root and only its own route. */
export function hermesProcessEnvironment(
  base: NodeJS.ProcessEnv,
  home: string,
  route: BuilderHermesRoute | null,
): NodeJS.ProcessEnv {
  const kept = Object.fromEntries(
    Object.entries(base).filter(
      ([name, value]) =>
        value !== undefined && name !== "HERMES_HOME" && !INHERITED_NAME.test(name),
    ),
  );
  return { ...kept, HERMES_HOME: home, ...(route === null ? {} : hermesBuilderEnvironment(route)) };
}

/**
 * Identifies a route without carrying it: a new Builder.io connection, bearer or model is a new
 * route, and a Hermes gateway started under the old one has to be replaced.
 */
export function hermesRouteKey(route: BuilderHermesRoute | null): string {
  if (route === null) return "unrouted";
  const digest = NodeCrypto.createHash("sha256")
    .update(`${route.baseUrl}\n${route.bearer}`)
    .digest("hex")
    .slice(0, 12);
  return `${route.model}@${digest}`;
}
