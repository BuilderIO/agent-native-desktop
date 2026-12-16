// @effect-diagnostics nodeBuiltinImport:off globalFetch:off - Tests exercise the real native loopback listener without an OpenAI account.
import * as NodeEvents from "node:events";
import * as NodeHttp from "node:http";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import { it as effectIt } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as ElectronShell from "../electron/ElectronShell.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import {
  cancelProviderAuthCallback,
  receiveProviderAuthCallback,
} from "../ipc/methods/providerAuth.ts";
import { describe, expect, it, vi } from "vite-plus/test";
import { codexAuthDeliveryUrl, readCodexAuthDelivery } from "@t3tools/shared/codexAuthHandoff";
import { EnvironmentId, ProviderInstanceId } from "@t3tools/contracts";
import {
  cancelCodexAuthCallback,
  hasActiveCodexAuthCallback,
  receiveCodexAuthCallback,
} from "./CodexAuthCallback.ts";

vi.mock("electron", () => ({}));

// Holds every probe socket until all ports are read, so one call never returns the same port twice.
async function freePorts(count: number) {
  const servers = Array.from({ length: count }, () => NodeHttp.createServer());
  await Promise.all(
    servers.map((server) => new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))),
  );
  const ports = servers.map((server) => {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("address");
    return address.port;
  });
  await Promise.all(
    servers.map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
  );
  return ports;
}
async function freePort() {
  const [port] = await freePorts(1);
  return port!;
}
function request(port: number, state = "a".repeat(43)) {
  const url = new URL("https://auth.openai.com/api/accounts/authorize");
  url.search = new URLSearchParams({
    client_id: "dynamic_agent_client",
    response_type: "code",
    redirect_uri: `http://127.0.0.1:${port}/auth/callback`,
    state,
    code_challenge_method: "S256",
    code_challenge: "b".repeat(43),
  }).toString();
  return url.toString();
}
function callback(authorizationUrl: string) {
  const request = new URL(authorizationUrl);
  const url = new URL(request.searchParams.get("redirect_uri")!);
  url.search = new URLSearchParams({
    state: request.searchParams.get("state")!,
    code: "test-code",
    client_id: "oaiapp_test",
  }).toString();
  return url.toString();
}

async function fetchCallback(authorizationUrl: string) {
  return fetch(callback(authorizationUrl));
}

async function returnFromBrowser(authorizationUrl: string) {
  const response = await fetchCallback(authorizationUrl);
  return response.ok;
}

describe("desktop Codex callback helper", () => {
  it("binds before opening sign-in, ignores a foreign response, and returns only the code callback", async ({
    onTestFinished,
  }) => {
    const authorizationUrl = request(await freePort());
    const expected = callback(authorizationUrl);
    const opening = Promise.withResolvers<boolean>();
    onTestFinished(() => opening.resolve(true));
    const checkResponse = async () => {
      const invalid = new URL(expected);
      invalid.searchParams.set("state", "foreign");
      expect((await fetch(invalid)).status).toBe(400);
      const response = await fetch(expected);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(await response.text()).not.toContain("test-code");
    };
    let responseChecked!: Promise<void>;
    const received = await receiveCodexAuthCallback(authorizationUrl, () => {
      responseChecked = checkResponse();
      return responseChecked.then(() => opening.promise);
    });
    await responseChecked;
    expect(received).toBe(expected);
  });
  it("returns hosted web to the exact instance and environment without putting the code in its query", async () => {
    const authorizationUrl = request(await freePort());
    const expected = callback(authorizationUrl);
    const input = {
      authorizationUrl,
      returnUrl:
        "https://labs.agent-native.com/settings/providers?environmentId=remote-one&instanceId=work",
      environmentId: EnvironmentId.make("remote-one"),
      instanceId: ProviderInstanceId.make("work"),
      flowId: "flow-one",
    };
    const openBrowser = async () => {
      const response = await fetch(expected, { redirect: "manual" });
      expect(response.status).toBe(303);
      const delivery = response.headers.get("location")!;
      expect(new URL(delivery).searchParams.has("code")).toBe(false);
      expect(readCodexAuthDelivery(delivery)?.callbackUrl).toBe(expected);
      expect(readCodexAuthDelivery(delivery)?.returnUrl).toBe(input.returnUrl);
      return true;
    };
    let opening!: Promise<boolean>;
    await receiveCodexAuthCallback(
      authorizationUrl,
      () => (opening = openBrowser()),
      (url) => codexAuthDeliveryUrl(input, url),
    );
    await opening;
  });
  it("cancels and releases its listener so exact-port reauthorization can run again", async ({
    onTestFinished,
    signal,
  }) => {
    for (const external of [false, true]) {
      const authorizationUrl = request(await freePort());
      const abort = new AbortController();
      const opening = Promise.withResolvers<boolean>();
      onTestFinished(() => opening.resolve(true));
      await expect(
        receiveCodexAuthCallback(
          authorizationUrl,
          async () => {
            if (external) abort.abort();
            else cancelCodexAuthCallback(authorizationUrl);
            return opening.promise;
          },
          undefined,
          abort.signal,
        ),
      ).rejects.toThrow("cancelled");
      if (signal.aborted) return;
      expect(
        await receiveCodexAuthCallback(authorizationUrl, () => returnFromBrowser(authorizationUrl)),
      ).toBe(callback(authorizationUrl));
    }
  });
  it.each(["same", "fresh"])(
    "retires an expired listener before an immediate same-port retry with %s state",
    async (state) => {
      const port = await freePort();
      const expired = request(port);
      const retryUrl = state === "same" ? expired : request(port, "r".repeat(43));
      const opened = Promise.withResolvers<void>();
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      try {
        const first = receiveCodexAuthCallback(expired, async () => {
          opened.resolve();
          return true;
        });
        const expiry = expect(first).rejects.toThrow("Sign-in expired");
        await opened.promise;
        vi.advanceTimersByTime(300_000);
        const stillActive = hasActiveCodexAuthCallback(expired);
        const retry = receiveCodexAuthCallback(retryUrl, async () => {
          if (state === "fresh") expect((await fetchCallback(expired)).status).toBe(400);
          return returnFromBrowser(retryUrl);
        });
        await Promise.all([expiry, expect(retry).resolves.toBe(callback(retryUrl))]);
        expect(stillActive).toBe(false);
        expect(hasActiveCodexAuthCallback(retryUrl)).toBe(false);
      } finally {
        vi.useRealTimers();
      }
    },
  );
  it("allows two accounts to complete independently", async () => {
    const [portA, portB] = await freePorts(2);
    const a = request(portA!, "a".repeat(43));
    const b = request(portB!, "c".repeat(43));
    const openedA = Promise.withResolvers<void>();
    const openedB = Promise.withResolvers<void>();
    const receiveA = receiveCodexAuthCallback(a, async () => {
      openedA.resolve();
      await openedB.promise;
      await fetch(callback(a));
      return true;
    });
    const receiveB = receiveCodexAuthCallback(b, async () => {
      openedB.resolve();
      await openedA.promise;
      await fetch(callback(b));
      return true;
    });
    expect(await Promise.all([receiveA, receiveB])).toEqual([callback(a), callback(b)]);
  });
});

effectIt.effect.each(["did-navigate", "render-process-gone", "destroyed", "did-navigate-in-page"])(
  "keeps the ChatGPT listener only while its document survives %s",
  (event) =>
    Effect.gen(function* () {
      const authorizationUrl = request(yield* Effect.promise(freePort));
      const opened = yield* Deferred.make<void>();
      const sender = Object.assign(new NodeEvents.EventEmitter(), {
        id: 1,
        isDestroyed: () => false,
      });
      const reveal = vi.fn(() => Effect.void);
      const pending = yield* receiveProviderAuthCallback.handler(authorizationUrl, { sender }).pipe(
        Effect.provideService(ElectronShell.ElectronShell, {
          openExternal: () => Deferred.succeed(opened, undefined).pipe(Effect.as(true)),
        } as unknown as ElectronShell.ElectronShell["Service"]),
        Effect.provideService(ElectronWindow.ElectronWindow, {
          currentMainOrFirst: Effect.succeedSome({}),
          reveal,
        } as unknown as ElectronWindow.ElectronWindow["Service"]),
        Effect.exit,
        Effect.forkChild,
      );
      yield* Deferred.await(opened);
      sender.emit(event);
      // A late browser return must not finish the abandoned request or focus a new window.
      yield* Effect.promise(() => returnFromBrowser(authorizationUrl).catch(() => false));
      const result = yield* Fiber.join(pending);
      expect(sender.eventNames()).toEqual([]);
      if (event === "did-navigate-in-page") {
        expect(result._tag).toBe("Success");
        expect(reveal).toHaveBeenCalledTimes(1);
        return;
      }
      expect(result._tag).toBe("Failure");
      expect(reveal).not.toHaveBeenCalled();
      const retry = yield* Effect.promise(() =>
        receiveCodexAuthCallback(authorizationUrl, () => returnFromBrowser(authorizationUrl)),
      );
      expect(retry).toBe(callback(authorizationUrl));
    }),
);

effectIt.effect(
  "reports a busy callback port without opening the browser or revealing the window, then succeeds once freed",
  () =>
    Effect.gen(function* () {
      const port = yield* Effect.promise(freePort);
      const blocker = yield* Effect.acquireRelease(
        Effect.promise(
          () =>
            new Promise<NodeHttp.Server>((resolve, reject) => {
              const server = NodeHttp.createServer();
              server.once("error", reject);
              server.listen(port, "127.0.0.1", () => resolve(server));
            }),
        ),
        (server) =>
          Effect.promise(() => new Promise<void>((resolve) => server.close(() => resolve()))),
      );
      const authorizationUrl = request(port, "p".repeat(43));
      const sender = Object.assign(new NodeEvents.EventEmitter(), {
        id: 2,
        isDestroyed: () => false,
      });
      const openExternal = vi.fn(() => Effect.succeed(true));
      const reveal = vi.fn(() => Effect.void);

      const outcome = yield* receiveProviderAuthCallback.handler(authorizationUrl, { sender }).pipe(
        Effect.provideService(ElectronShell.ElectronShell, {
          openExternal,
        } as unknown as ElectronShell.ElectronShell["Service"]),
        Effect.provideService(ElectronWindow.ElectronWindow, {
          currentMainOrFirst: Effect.succeedSome({}),
          reveal,
        } as unknown as ElectronWindow.ElectronWindow["Service"]),
        Effect.exit,
      );

      expect(Exit.isFailure(outcome)).toBe(true);
      if (Exit.isFailure(outcome)) {
        const failure = Option.getOrUndefined(Cause.findErrorOption(outcome.cause));
        expect(failure?.message).toContain("port is in use");
      }
      expect(openExternal).not.toHaveBeenCalled();
      expect(reveal).not.toHaveBeenCalled();
      expect(sender.eventNames()).toEqual([]);

      yield* Effect.promise(() => new Promise<void>((resolve) => blocker.close(() => resolve())));
      const recovered = yield* receiveProviderAuthCallback
        .handler(authorizationUrl, { sender })
        .pipe(
          Effect.provideService(ElectronShell.ElectronShell, {
            openExternal: () => Effect.promise(() => returnFromBrowser(authorizationUrl)),
          } as unknown as ElectronShell.ElectronShell["Service"]),
          Effect.provideService(ElectronWindow.ElectronWindow, {
            currentMainOrFirst: Effect.succeedSome({}),
            reveal,
          } as unknown as ElectronWindow.ElectronWindow["Service"]),
        );
      expect(recovered).toBe(callback(authorizationUrl));
      expect(reveal).toHaveBeenCalledTimes(1);
    }),
);

effectIt.effect(
  "releases the port before cancel returns so an immediate retry rejects stale returns and accepts the fresh code",
  () =>
    Effect.gen(function* () {
      const port = yield* Effect.promise(freePort);
      const firstUrl = request(port, "1".repeat(43));
      const secondUrl = request(port, "2".repeat(43));
      const openedFirst = yield* Deferred.make<void>();
      const openedSecond = yield* Deferred.make<void>();
      const sender = Object.assign(new NodeEvents.EventEmitter(), {
        id: 3,
        isDestroyed: () => false,
      });
      const reveal = vi.fn(() => Effect.void);

      const first = yield* receiveProviderAuthCallback.handler(firstUrl, { sender }).pipe(
        Effect.provideService(ElectronShell.ElectronShell, {
          openExternal: () => Deferred.succeed(openedFirst, undefined).pipe(Effect.as(true)),
        } as unknown as ElectronShell.ElectronShell["Service"]),
        Effect.provideService(ElectronWindow.ElectronWindow, {
          currentMainOrFirst: Effect.succeedSome({}),
          reveal,
        } as unknown as ElectronWindow.ElectronWindow["Service"]),
        Effect.exit,
        Effect.forkChild,
      );
      yield* Deferred.await(openedFirst);

      // Cancel via IPC, then immediately start a fresh retry on the same port without waiting on the first fiber.
      yield* cancelProviderAuthCallback.handler(firstUrl);
      const second = yield* receiveProviderAuthCallback.handler(secondUrl, { sender }).pipe(
        Effect.provideService(ElectronShell.ElectronShell, {
          openExternal: () => Deferred.succeed(openedSecond, undefined).pipe(Effect.as(true)),
        } as unknown as ElectronShell.ElectronShell["Service"]),
        Effect.provideService(ElectronWindow.ElectronWindow, {
          currentMainOrFirst: Effect.succeedSome({}),
          reveal,
        } as unknown as ElectronWindow.ElectronWindow["Service"]),
        Effect.exit,
        Effect.forkChild,
      );
      yield* Deferred.await(openedSecond);

      const staleResponse = yield* Effect.promise(() => fetchCallback(firstUrl));
      expect(staleResponse.status).toBe(400);

      const freshResponse = yield* Effect.promise(() => fetchCallback(secondUrl));
      expect(freshResponse.status).toBe(200);
      expect(freshResponse.headers.get("cache-control")).toBe("no-store");

      const firstResult = yield* Fiber.join(first);
      const secondResult = yield* Fiber.join(second);
      expect(firstResult._tag).toBe("Failure");
      expect(secondResult._tag).toBe("Success");
      if (secondResult._tag === "Success") {
        expect(secondResult.value).toBe(callback(secondUrl));
      }
      expect(reveal).toHaveBeenCalledTimes(1);
    }),
);

effectIt.effect(
  "allows an immediate same-state retry after cancelProviderAuthCallback without awaiting the abandoned receive",
  () =>
    Effect.gen(function* () {
      const authorizationUrl = request(yield* Effect.promise(freePort), "r".repeat(43));
      const openedFirst = yield* Deferred.make<void>();
      const sender = Object.assign(new NodeEvents.EventEmitter(), {
        id: 4,
        isDestroyed: () => false,
      });
      const reveal = vi.fn(() => Effect.void);

      const first = yield* receiveProviderAuthCallback.handler(authorizationUrl, { sender }).pipe(
        Effect.provideService(ElectronShell.ElectronShell, {
          openExternal: () => Deferred.succeed(openedFirst, undefined).pipe(Effect.as(true)),
        } as unknown as ElectronShell.ElectronShell["Service"]),
        Effect.provideService(ElectronWindow.ElectronWindow, {
          currentMainOrFirst: Effect.succeedSome({}),
          reveal,
        } as unknown as ElectronWindow.ElectronWindow["Service"]),
        Effect.exit,
        Effect.forkChild,
      );
      yield* Deferred.await(openedFirst);

      yield* cancelProviderAuthCallback.handler(authorizationUrl);
      const retry = yield* receiveProviderAuthCallback.handler(authorizationUrl, { sender }).pipe(
        Effect.provideService(ElectronShell.ElectronShell, {
          openExternal: () => Effect.promise(() => returnFromBrowser(authorizationUrl)),
        } as unknown as ElectronShell.ElectronShell["Service"]),
        Effect.provideService(ElectronWindow.ElectronWindow, {
          currentMainOrFirst: Effect.succeedSome({}),
          reveal,
        } as unknown as ElectronWindow.ElectronWindow["Service"]),
      );

      expect(retry).toBe(callback(authorizationUrl));
      expect((yield* Fiber.join(first))._tag).toBe("Failure");
      expect(reveal).toHaveBeenCalledTimes(1);
    }),
);
