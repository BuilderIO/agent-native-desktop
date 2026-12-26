import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  AuthAccessWriteScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  type AuthEnvironmentScope,
} from "@t3tools/contracts/auth";
import { AuthSessionId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  EnvironmentAssistantsHttpApi,
  EnvironmentAuthenticatedAuth,
  EnvironmentAuthenticatedPrincipal,
} from "@t3tools/contracts/environmentHttp";
import { ServerProvider } from "@t3tools/contracts/server";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import { PNG } from "pngjs";
import * as Effect from "effect/Effect";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Simulate the separate Desktop process switching its installation while the HTTP server runs.
import * as NodeFSP from "node:fs/promises";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Layer from "effect/Layer";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import { expect, it, vi } from "vite-plus/test";

import { ServerConfig } from "../config.ts";
import * as SecretStore from "../auth/ServerSecretStore.ts";
import { ProviderInstanceRegistry } from "../provider/ProviderInstanceRegistry.ts";
import { ProviderRegistry } from "../provider/ProviderRegistry.ts";
import * as AlwaysOn from "./AlwaysOnService.ts";
import { layer } from "./http.ts";

vi.mock("../../../../agent-native/shell/editorDownloads.ts", () => ({
  editorDownloads: { photocraft: { sha256: "a".repeat(64), url: "https://example.invalid" } },
}));

const decodeProvider = Schema.decodeSync(ServerProvider);
const mention = {
  app: "workspace-chat",
  handle: "stevie",
  deliveryId: "message-1",
  sender: "Jamie",
  senderIsOwner: true,
  text: "@stevie Can you summarize this?",
};

it("authorizes mentions and rejects remote or unapproved image edits before using a provider", async () => {
  const receiveMention = vi.fn(() => Effect.succeed(ThreadId.make("always-on-bot-stevie")));
  const scopes = new Set<AuthEnvironmentScope>([AuthOrchestrationReadScope]);
  const provider = decodeProvider({
    instanceId: "codex",
    driver: "codex",
    enabled: true,
    installed: true,
    status: "ready",
    version: null,
    auth: { status: "authenticated", type: "chatgpt", workspaceId: "sample-workspace" },
    checkedAt: "2026-01-01T00:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
  });
  let subject = "test";
  const packageId = "package:" + "a".repeat(64);
  let serve!: (id: string) => Promise<void>;
  let session = AuthSessionId.make("test-session");
  let current = provider;
  let beforeSnapshot: (() => Promise<void>) | undefined;
  let instance: ProviderInstance | undefined;
  const getInstance = vi.fn(() => Effect.succeed(instance));
  const routes = HttpApiBuilder.layer(
    HttpApi.make("environment").add(EnvironmentAssistantsHttpApi),
  ).pipe(
    Layer.provide(layer),
    Layer.provide(SecretStore.layer),
    Layer.provide(
      Layer.effect(
        ServerConfig,
        Effect.gen(function* () {
          const config = yield* ServerConfig;
          const path = yield* Path.Path;
          const root = path.join(
            config.stateDir,
            "launcher-packages",
            "editor-source",
            "photocraft",
          );
          serve = async (id) => {
            const dir = path.join(config.stateDir, "launcher-packages", "photocraft");
            await NodeFSP.mkdir(dir, { recursive: true });
            await NodeFSP.writeFile(path.join(dir, "a".repeat(64) + ".zip"), "test");
            await NodeFSP.mkdir(root, { recursive: true });
            await NodeFSP.writeFile(path.join(root, "served-edition"), id);
          };
          return { ...config, mode: "desktop" as const };
        }),
      ).pipe(Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "photo-fill-" }))),
    ),
    Layer.provide(
      Layer.mock(ProviderRegistry)({
        getProviders: Effect.promise(async () => {
          await beforeSnapshot?.();
          return [current];
        }),
      }),
    ),
    Layer.provide(Layer.mock(ProviderInstanceRegistry)({ getInstance })),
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
            get sessionId() {
              return session;
            },
            get subject() {
              return subject;
            },
            method: "bearer-access-token",
            scopes,
          }),
        ),
      ),
    ),
    Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
    Layer.provide(HttpServer.layerServices),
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

    const remote = await handler(
      new Request("https://desktop.example/api/assistants/photocraft/fill", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "edit",
          id: "sample",
          image: "A".repeat(1100000),
          mask: "",
          prompt: "",
        }),
      }),
    );
    expect(await remote.json()).toEqual({ ready: false, connected: false, error: "not_connected" });

    subject = "desktop-bootstrap";
    const unapproved = await handler(
      new Request("https://desktop.example/api/assistants/photocraft/fill", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "edit", id: "sample", image: "", mask: "", prompt: "" }),
      }),
    );
    expect(await unapproved.json()).toEqual({
      ready: false,
      connected: false,
      error: "not_allowed",
    });
    expect(getInstance).not.toHaveBeenCalled();

    const stencil = new PNG({ width: 1, height: 1 });
    stencil.data.fill(255);
    const png = PNG.sync.write(stencil).toString("base64");
    const fill = async (action: string) => {
      const response = await handler(
        new Request("https://desktop.example/api/assistants/photocraft/fill", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ action, id: "sample", image: png, mask: png, prompt: "" }),
        }),
      );
      return response.json();
    };
    expect(await fill("allow")).toMatchObject({ error: "not_allowed" });
    await serve(packageId);
    expect(await fill("allow")).toMatchObject({ error: "not_allowed" });
    expect(await fill("enable")).toMatchObject({ ready: false, connected: true });
    expect(await fill("edit")).toMatchObject({ error: "not_allowed" });
    expect(await fill("allow")).toMatchObject({ ready: true });
    session = AuthSessionId.make("new-session");
    expect(await fill("status")).toMatchObject({ ready: false });
    expect(await fill("edit")).toMatchObject({ error: "not_allowed" });
    expect(await fill("enable")).toMatchObject({ ready: true });
    for (const id of [
      "package:70021a1f6c209a2aed6f408faa65baafe6c84981c2ad9200513ebeefaa9348d8",
      "edition-abcdef",
      "",
    ]) {
      await serve(id);
      expect(await fill("edit")).toMatchObject({ error: "not_allowed" });
    }
    expect(getInstance).not.toHaveBeenCalled();
    await serve(packageId);
    expect(await fill("edit")).toMatchObject({ error: "not_connected" });
    expect(getInstance).toHaveBeenCalledTimes(1);
    expect(await fill("revoke")).toMatchObject({ ready: false });
    expect(await fill("edit")).toMatchObject({ error: "not_allowed" });
    expect(getInstance).toHaveBeenCalledTimes(1);

    expect(await fill("allow")).toMatchObject({ error: "not_allowed" });
    expect(await fill("enable")).toMatchObject({ ready: false });
    expect(await fill("allow")).toMatchObject({ ready: true });
    const entered = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    beforeSnapshot = () => {
      entered.resolve();
      return resume.promise;
    };
    const early = fill("edit");
    await entered.promise;
    beforeSnapshot = undefined;
    try {
      await fill("cancel");
    } finally {
      resume.resolve();
    }
    expect(await early).toMatchObject({ error: "cancelled" });
    expect(getInstance).toHaveBeenCalledTimes(1);

    for (const outcome of ["ok", "cancel", "switch", "missing", "edition", "revoke"]) {
      const started = Promise.withResolvers<AbortSignal>();
      const release = Promise.withResolvers<void>();
      const editImage: NonNullable<ProviderInstance["editImage"]> = ({ image, signal }) =>
        Effect.promise(async () => {
          started.resolve(signal);
          await release.promise;
          return image;
        });
      instance = { enabled: true, driverKind: "codex", editImage } as ProviderInstance;
      const pending = fill("edit");
      const signal = await Promise.race([
        started.promise,
        pending.then(() => {
          throw new Error("Unexpected early reply");
        }),
      ]);
      try {
        if (outcome === "ok") expect(await fill("edit")).toMatchObject({ error: "busy" });
        if (outcome === "missing") {
          current = decodeProvider({
            ...provider,
            auth: { status: "authenticated", type: "chatgpt" },
          });
          expect(await fill("edit")).toMatchObject({ error: "not_connected" });
        }
        if (outcome === "switch")
          current = decodeProvider({
            ...provider,
            auth: { ...provider.auth, workspaceId: "other" },
          });
        if (outcome === "edition") await serve("edition-ghijkl");
        if (outcome === "cancel" || outcome === "revoke") {
          await fill(outcome);
          expect(signal.aborted).toBe(true);
        }
      } finally {
        release.resolve();
      }
      const response = await pending;
      if (outcome === "ok" || outcome === "missing") expect(response).toMatchObject({ image: png });
      else expect(response).toMatchObject({ error: "cancelled" });
      if (outcome === "edition") await serve(packageId);
      current = provider;
    }
    expect(await fill("edit")).toMatchObject({ error: "not_allowed" });

    const delivered = await deliver(mention);
    expect(delivered.status).toBe(200);
    expect(await delivered.json()).toEqual({ threadId: "always-on-bot-stevie" });
    expect(receiveMention).toHaveBeenCalledExactlyOnceWith(mention);
  } finally {
    await dispose();
  }
});
