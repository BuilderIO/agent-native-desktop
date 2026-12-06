import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  AuthAccessWriteScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSessionId,
  type AuthEnvironmentScope,
  EnvironmentAssistantsHttpApi,
  EnvironmentAuthenticatedAuth,
  EnvironmentAuthenticatedPrincipal,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import { expect, it, vi } from "vite-plus/test";

import * as AlwaysOn from "./AlwaysOnService.ts";
import { layer } from "./http.ts";

const mention = {
  app: "workspace-chat",
  handle: "stevie",
  deliveryId: "message-1",
  sender: "Jamie",
  senderIsOwner: true,
  text: "@stevie Can you summarize this?",
};

it("authorizes app mention ingestion before handing it to the assistant", async () => {
  const receiveMention = vi.fn(() => Effect.succeed(ThreadId.make("always-on-bot-stevie")));
  const scopes = new Set<AuthEnvironmentScope>([AuthOrchestrationReadScope]);
  const routes = HttpApiBuilder.layer(
    HttpApi.make("environment").add(EnvironmentAssistantsHttpApi),
  ).pipe(
    Layer.provide(layer),
    Layer.provide(
      Layer.mock(AlwaysOn.AlwaysOnService)({
        receiveMention,
        listBots: Effect.succeed([]),
      }),
    ),
    Layer.provide(
      Layer.succeed(EnvironmentAuthenticatedAuth, (effect) =>
        effect.pipe(
          Effect.provideService(EnvironmentAuthenticatedPrincipal, {
            sessionId: AuthSessionId.make("test-session"),
            subject: "test",
            method: "bearer-access-token",
            scopes,
          }),
        ),
      ),
    ),
    Layer.provide(HttpServer.layerServices),
    Layer.provide(NodeServices.layer),
  );
  const { handler, dispose } = HttpRouter.toWebHandler(routes, { disableLogger: true });
  const deliver = (payload: typeof mention) =>
    handler(
      new Request("https://desktop.example/api/assistants/mentions", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      }),
    );

  try {
    const list = await handler(new Request("https://desktop.example/api/assistants"));
    expect(await list.json()).toEqual({ bots: [] });
    expect((await deliver(mention)).status).toBe(403);
    scopes.add(AuthOrchestrationOperateScope);
    expect((await deliver(mention)).status).toBe(403);
    expect(receiveMention).not.toHaveBeenCalled();

    scopes.add(AuthAccessWriteScope);
    expect((await deliver({ ...mention, app: "invalid/app" })).status).toBe(400);
    expect(receiveMention).not.toHaveBeenCalled();

    const delivered = await deliver(mention);
    expect(delivered.status).toBe(200);
    expect(await delivered.json()).toEqual({ threadId: "always-on-bot-stevie" });
    expect(receiveMention).toHaveBeenCalledExactlyOnceWith(mention);
  } finally {
    await dispose();
  }
});
