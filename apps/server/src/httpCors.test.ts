import { expect, it } from "vite-plus/test";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as ServerConfig from "./config.ts";
import { layerBrowserApiCors } from "./http.ts";
import { DESKTOP_RENDERER_ORIGINS, resolveBrowserApiCorsOptions } from "./httpCors.ts";

/**
 * QA-zero first-hour blocker: a packaged desktop build runs its renderer on an app scheme, so every
 * request to its local environment is cross-origin and cookie-credentialed. If the renderer's real
 * origin is missing from this allowlist the browser rejects the response and the app renders
 * "Environment disconnected" forever - no threads, no Connect AI, no Open in Finder/VS Code.
 */
it("allows the packaged and proof renderer origins", () => {
  expect(DESKTOP_RENDERER_ORIGINS).toContain("agentnative-app://app");
  expect(DESKTOP_RENDERER_ORIGINS).toContain("t3code://app");
  expect(DESKTOP_RENDERER_ORIGINS).toContain("t3code-dev://app");
});

it("has no duplicates and no wildcard entries", () => {
  expect(new Set(DESKTOP_RENDERER_ORIGINS).size).toBe(DESKTOP_RENDERER_ORIGINS.length);
  expect(DESKTOP_RENDERER_ORIGINS.some((origin) => origin.includes("*"))).toBe(false);
});

it("gives a packaged build explicit origins with credentials, never a wildcard", () => {
  // Packaged desktop has no dev origin; it must still send an allowlist the browser will accept for a
  // credentialed (cookie) request from the app scheme.
  const options = resolveBrowserApiCorsOptions({ devOrigin: undefined, devAllowedOrigins: [] });
  expect(options.credentials).toBe(true);
  expect(options.allowedOrigins).toContain("agentnative-app://app");
  expect(options.allowedOrigins).not.toContain("*");
});

it("keeps the dev origin and configured origins, without duplicates", () => {
  const options = resolveBrowserApiCorsOptions({
    devOrigin: "http://localhost:5173",
    devAllowedOrigins: ["https://preview.example.test", "agentnative-app://app"],
  });
  expect(options.allowedOrigins).toContain("http://localhost:5173");
  expect(options.allowedOrigins).toContain("https://preview.example.test");
  expect(new Set(options.allowedOrigins).size).toBe(options.allowedOrigins.length);
});

it("accepts only the exact proof origin for credentialed preflights", async () => {
  const route = Layer.effectDiscard(
    Effect.gen(function* () {
      const router = yield* HttpRouter.HttpRouter;
      yield* router.add("GET", "/api/auth/session", HttpServerResponse.empty());
    }),
  );
  const app = Layer.merge(route, layerBrowserApiCors).pipe(
    Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "proof-cors-test-" })),
    Layer.provide(NodeServices.layer),
  );
  const { handler, dispose } = HttpRouter.toWebHandler(app, { disableLogger: true });
  try {
    for (const [origin, allowed] of [
      ["agent-native-proof://app", true],
      ["agent-native-proof://app.attacker.test", false],
      ["agent-native-proof://attacker", false],
      ["https://attacker.test", false],
    ] as const) {
      const response = await handler(
        new Request("http://127.0.0.1:3774/api/auth/session", {
          method: "OPTIONS",
          headers: { origin, "access-control-request-method": "GET" },
        }),
      );
      expect(response.headers.get("access-control-allow-origin")).toBe(allowed ? origin : null);
      if (allowed) expect(response.headers.get("access-control-allow-credentials")).toBe("true");
    }
  } finally {
    await dispose();
  }
});
