import { it as effectIt } from "@effect/vitest";
import {
  DEFAULT_BROWSER_PROFILE_ID,
  INCOGNITO_BROWSER_PROFILE_ID,
} from "@t3tools/contracts/browserProfile";
import { PreviewCaptureFailure } from "@t3tools/contracts/previewCapture";
import * as NodeEvents from "node:events";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import * as PreviewManager from "../../preview/Manager.ts";
import { classifyAgentNativeSession } from "../../electron/LabsSession.ts";
import * as PreviewIpc from "./preview.ts";
import * as DesktopIpc from "../DesktopIpc.ts";
import * as DesktopClientSettings from "../../settings/DesktopClientSettings.ts";

const { fromPartition, WebContentsView } = vi.hoisted(() => ({
  WebContentsView: vi.fn(),
  fromPartition: vi.fn(() => {
    throw new Error("Session can only be received when app is ready");
  }),
}));

vi.mock("electron", () => ({
  WebContentsView,
  BrowserWindow: {
    getAllWindows: vi.fn(() => []),
  },
  session: {
    fromPartition,
  },
  webContents: {
    fromId: vi.fn(() => null),
  },
}));

const decodeCaptureFailure = Schema.decodeUnknownEffect(PreviewCaptureFailure);

describe("preview IPC methods", () => {
  const invokeCapture = (
    method: typeof PreviewIpc.startRecording | typeof PreviewIpc.captureScreenshot,
    manager: Partial<PreviewManager.PreviewManager["Service"]>,
  ) =>
    Effect.scoped(
      Effect.gen(function* () {
        let listener: DesktopIpc.DesktopIpcHandleListener | undefined;
        const ipc = DesktopIpc.make(
          {
            removeHandler: vi.fn(),
            handle: (_channel, registered) => {
              listener = registered;
            },
            removeAllListeners: vi.fn(),
            on: vi.fn(),
          },
          () => Effect.succeed(true),
        );
        yield* ipc.handle(method);
        return yield* Effect.promise(async () =>
          structuredClone(await listener!({ sender: { id: 7 } }, { tabId: "capture-tab" })),
        );
      }).pipe(
        Effect.provideService(
          PreviewManager.PreviewManager,
          manager as PreviewManager.PreviewManager["Service"],
        ),
        Effect.provideService(DesktopClientSettings.DesktopClientSettings, {
          get: Effect.succeedNone,
          set: () => Effect.void,
        }),
      ),
    );

  effectIt.effect.each([
    {
      cause: new Error("Current display surface not available for capture"),
      reason: "capture-unavailable",
      guidance: ["target tab", "unlocked", "display is on", "window is restored"],
    },
  ])(
    "transports a safe $reason screenshot diagnostic through registered IPC",
    ({ cause, reason, guidance }) =>
      Effect.gen(function* () {
        const result = yield* invokeCapture(PreviewIpc.captureScreenshot, {
          captureScreenshot: (tabId) =>
            Effect.fail(
              new PreviewManager.PreviewOperationError({
                operation: "captureScreenshot.capturePage",
                tabId,
                artifactPath: "/private/capture.png",
                cause,
              }),
            ),
        });
        expect(result).toEqual({
          _tag: "PreviewCaptureFailure",
          reason,
          stage: "capture-page",
        });
        const failure = yield* decodeCaptureFailure(result);
        for (const phrase of guidance) expect(failure.message).toContain(phrase);
      }),
  );

  beforeEach(() => {
    fromPartition.mockClear();
    WebContentsView.mockReset();
  });

  const dispatch = {
    environmentId: "local",
    profileId: "anapp-4-beta-8-dispatch",
    url: "https://labs.agent-native.com/dispatch",
  };
  const loadAccount = (input = dispatch, logout = false) => {
    // A main-process fetch sees the guest as signed out even after a successful page login.
    const session = { fetch: vi.fn(async () => Response.json(null)) };
    const manager: Partial<PreviewManager.PreviewManager["Service"]> = {
      getBrowserSession: () => Effect.succeed(session as unknown as Electron.Session),
    };
    const contents = Object.assign(new NodeEvents.EventEmitter(), {
      loadURL: vi.fn(async (url: string) => {
        contents.emit("did-navigate", {}, url, 200);
      }),
      getURL: () => dispatch.url + "/_agent-native/auth/session",
      setWindowOpenHandler: vi.fn(),
      executeJavaScriptInIsolatedWorld: vi.fn(
        async (): Promise<unknown> => '{"email":"qa@example.com"}',
      ),
      isDestroyed: () => false,
      close: vi.fn(),
    });
    WebContentsView.mockImplementation(function () {
      return { webContents: contents };
    });
    const read = (logout ? PreviewIpc.signOutAgentNativeAccount : PreviewIpc.readAgentNativeAccount)
      .handler(input)
      .pipe(
        Effect.provideService(
          PreviewManager.PreviewManager,
          manager as PreviewManager.PreviewManager["Service"],
        ),
      );
    return { read, session, contents };
  };

  effectIt.effect("reads the Labs account as a Dispatch page in its own app session", () =>
    Effect.gen(function* () {
      const { read, contents, session } = loadAccount();
      expect(yield* read).toEqual({ status: "signed-in", email: "qa@example.com" });
      expect(session.fetch).not.toHaveBeenCalled();
      expect(WebContentsView).toHaveBeenCalledWith({
        webPreferences: {
          session,
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          javascript: false,
        },
      });
      expect(contents.loadURL.mock.calls[0]?.[0]).toBe(
        dispatch.url + "/_agent-native/auth/session",
      );
      expect(contents.close).toHaveBeenCalledOnce();
    }),
  );

  it("returns the display name and only trusted profile images", () => {
    const user = {
      email: "qa@example.com",
      name: "Sky",
      image: "https://lh3.googleusercontent.com/a/qa",
    };
    expect(classifyAgentNativeSession(200, JSON.stringify(user))).toEqual({
      status: "signed-in",
      ...user,
    });
    expect(
      classifyAgentNativeSession(
        200,
        JSON.stringify({ ...user, image: "https://invalid.test/user" }),
      ),
    ).not.toHaveProperty("image");
  });
  effectIt.effect("ends only the Dispatch session after a successful logout response", () =>
    Effect.gen(function* () {
      for (const ok of [true, false]) {
        const { read, contents } = loadAccount(dispatch, true);
        contents.executeJavaScriptInIsolatedWorld
          .mockResolvedValueOnce('{"email":"qa@example.com"}')
          .mockResolvedValueOnce(ok);
        expect(yield* read).toEqual({ status: ok ? "signed-out" : "unavailable" });
        expect(contents.executeJavaScriptInIsolatedWorld).toHaveBeenCalledTimes(2);
        expect(contents.close).toHaveBeenCalledOnce();
      }
    }),
  );
  effectIt.effect("does not open an account check outside Dispatch", () =>
    Effect.gen(function* () {
      for (const input of [
        { ...dispatch, url: "https://labs.example.com/dispatch" },
        { ...dispatch, url: dispatch.url + "/other" },
        { ...dispatch, profileId: "anapp-4-beta-4-mail" },
      ]) {
        const { read } = loadAccount(input);
        expect(yield* read).toEqual({ status: "unavailable" });
      }
      expect(WebContentsView).not.toHaveBeenCalled();
    }),
  );

  effectIt.effect("rejects a redirect and closes an interrupted account check", () =>
    Effect.gen(function* () {
      const { read, contents } = loadAccount();
      const preventDefault = vi.fn();
      contents.loadURL.mockImplementationOnce(async () => {
        contents.emit("will-redirect", { preventDefault });
        throw new Error("Navigation interrupted");
      });
      expect(yield* read).toEqual({ status: "unavailable" });
      expect(preventDefault).toHaveBeenCalledOnce();
      expect(contents.executeJavaScriptInIsolatedWorld).not.toHaveBeenCalled();
      expect(contents.close).toHaveBeenCalledOnce();
    }),
  );

  effectIt.effect("releases the account page when the endpoint never answers", () =>
    Effect.gen(function* () {
      const { read, contents } = loadAccount();
      contents.loadURL.mockReturnValueOnce(new Promise<void>(() => {}));
      const pending = yield* read.pipe(Effect.forkChild);
      yield* TestClock.adjust("5 seconds");
      expect(yield* Fiber.join(pending)).toEqual({ status: "unavailable" });
      expect(contents.close).toHaveBeenCalledOnce();
    }),
  );

  it("tells a signed-out Agent-Native session apart from one it could not read", () => {
    const classify = classifyAgentNativeSession;
    expect(classify(200, '{"email":"qa@example.com"}')).toEqual({
      status: "signed-in",
      email: "qa@example.com",
    });
    expect(classify(200, '{"error":"Not authenticated"}')).toEqual({ status: "signed-out" });
    expect(classify(200, "null")).toEqual({ status: "signed-out" });
    expect(classify(401, "")).toEqual({ status: "signed-out" });
    expect(classify(200, "<html>")).toEqual({ status: "unavailable" });
    expect(classify(200, '{"email":""}')).toEqual({ status: "unavailable" });
    expect(classify(200, "[]")).toEqual({ status: "unavailable" });
    expect(classify(500, '{"error":"boom"}')).toEqual({ status: "unavailable" });
  });

  it("keeps the legacy default partition scope and incognito persistence", () => {
    expect(PreviewIpc.resolvePartitionScope("environment::legacy", undefined)).toEqual({
      scope: "environment::legacy",
      persistent: true,
    });
    expect(
      PreviewIpc.resolvePartitionScope("environment::legacy", DEFAULT_BROWSER_PROFILE_ID),
    ).toEqual({ scope: "environment::legacy", persistent: true });
    expect(
      PreviewIpc.resolvePartitionScope("environment::legacy", INCOGNITO_BROWSER_PROFILE_ID),
    ).toEqual({
      scope: '["environment::legacy","incognito"]',
      persistent: false,
      namespace: "profile",
    });
  });

  const makeStarterView = (
    overrides?: Partial<{
      loadURL: (url: string) => Promise<void>;
      executeJavaScriptInIsolatedWorld: ReturnType<typeof vi.fn>;
      navStatus: number;
    }>,
  ) => {
    const contents = Object.assign(new NodeEvents.EventEmitter(), {
      loadURL: vi.fn(
        overrides?.loadURL ??
          (async (url: string) => {
            contents.emit("did-navigate", {}, url, overrides?.navStatus ?? 200);
          }),
      ),
      getURL: () => dispatch.url + "/_agent-native/auth/session",
      setWindowOpenHandler: vi.fn(),
      executeJavaScriptInIsolatedWorld:
        overrides?.executeJavaScriptInIsolatedWorld ??
        vi
          .fn()
          .mockResolvedValueOnce('{"email":"qa@example.com"}')
          .mockResolvedValueOnce({
            status: "ready",
            overrides: { "mail-priority-inbox": true },
            available: ["mail-priority-inbox", "calendar-focus-blocks"],
          }),
      isDestroyed: () => false,
      close: vi.fn(),
    });
    return contents;
  };

  const invokeStarterSetup = (
    request:
      | { readonly operation: "read" }
      | { readonly operation: "apply"; readonly id: string; readonly enabled: boolean },
    session = {} as Electron.Session,
  ) =>
    PreviewIpc.requestStarterSetup.handler({ environmentId: "local", request }).pipe(
      Effect.provideService(PreviewManager.PreviewManager, {
        getBrowserSession: () => Effect.succeed(session),
      } as unknown as PreviewManager.PreviewManager["Service"]),
    );

  effectIt.effect(
    "reads starter setups via a lightweight first-party session view without loading the Dispatch SPA",
    () =>
      Effect.gen(function* () {
        const session = {} as Electron.Session;
        const contents = makeStarterView();
        WebContentsView.mockImplementationOnce(function () {
          return { webContents: contents };
        });

        const result = yield* invokeStarterSetup({ operation: "read" }, session);
        expect(result).toEqual({
          status: "ready",
          overrides: { "mail-priority-inbox": true },
          available: ["mail-priority-inbox", "calendar-focus-blocks"],
        });
        expect(WebContentsView).toHaveBeenCalledWith({
          webPreferences: {
            session,
            sandbox: true,
            contextIsolation: true,
            nodeIntegration: false,
            javascript: false,
          },
        });
        expect(contents.loadURL.mock.calls[0]?.[0]).toBe(
          dispatch.url + "/_agent-native/auth/session",
        );
        expect(contents.executeJavaScriptInIsolatedWorld).toHaveBeenCalledTimes(2);
        expect(contents.close).toHaveBeenCalledOnce();
      }),
  );

  effectIt.effect(
    "returns sign-in-required immediately when the session view reports signed-out",
    () =>
      Effect.gen(function* () {
        const contents = makeStarterView({
          executeJavaScriptInIsolatedWorld: vi
            .fn()
            .mockResolvedValueOnce('{"error":"Not authenticated"}'),
        });
        WebContentsView.mockImplementationOnce(function () {
          return { webContents: contents };
        });

        const result = yield* invokeStarterSetup({ operation: "read" });
        expect(result).toEqual({ status: "sign-in-required" });
        expect(contents.executeJavaScriptInIsolatedWorld).toHaveBeenCalledTimes(1);
        expect(contents.close).toHaveBeenCalledOnce();
      }),
  );

  effectIt.effect("retries once on a transient 503 starter read and recovers", () =>
    Effect.gen(function* () {
      const first = makeStarterView({
        executeJavaScriptInIsolatedWorld: vi
          .fn()
          .mockResolvedValueOnce('{"email":"qa@example.com"}')
          .mockResolvedValueOnce({
            status: "unavailable",
            failure: { code: "http", httpStatus: 503 },
          }),
      });
      const second = makeStarterView();
      WebContentsView.mockImplementationOnce(function () {
        return { webContents: first };
      }).mockImplementationOnce(function () {
        return { webContents: second };
      });

      const result = yield* invokeStarterSetup({ operation: "read" });
      expect(result).toEqual({
        status: "ready",
        overrides: { "mail-priority-inbox": true },
        available: ["mail-priority-inbox", "calendar-focus-blocks"],
      });
      expect(WebContentsView).toHaveBeenCalledTimes(2);
      expect(first.close).toHaveBeenCalledOnce();
      expect(second.close).toHaveBeenCalledOnce();
    }),
  );

  effectIt.effect("returns actionable network error detail without retrying when offline", () =>
    Effect.gen(function* () {
      const contents = makeStarterView({
        loadURL: async () => {
          throw Object.assign(new Error("ERR_INTERNET_DISCONNECTED (-106)"), {
            code: "ERR_INTERNET_DISCONNECTED",
          });
        },
      });
      WebContentsView.mockImplementationOnce(function () {
        return { webContents: contents };
      });

      const result = yield* invokeStarterSetup({ operation: "read" });
      expect(result).toEqual({
        status: "unavailable",
        failure: { code: "network", netError: "ERR_INTERNET_DISCONNECTED" },
      });
      expect(WebContentsView).toHaveBeenCalledTimes(1);
      expect(contents.close).toHaveBeenCalledOnce();
    }),
  );

  effectIt.effect("rejects unknown starter mod IDs on apply without opening a view", () =>
    Effect.gen(function* () {
      const result = yield* invokeStarterSetup({
        operation: "apply",
        id: "not-a-real-mod",
        enabled: true,
      });
      expect(result).toEqual({
        status: "unavailable",
        failure: { code: "invalid-response" },
      });
      expect(WebContentsView).not.toHaveBeenCalled();
    }),
  );

  effectIt.effect("does not auto-retry failed starter apply writes", () =>
    Effect.gen(function* () {
      const contents = makeStarterView({
        executeJavaScriptInIsolatedWorld: vi
          .fn()
          .mockResolvedValueOnce('{"email":"qa@example.com"}')
          .mockResolvedValueOnce({
            status: "unavailable",
            failure: { code: "http", httpStatus: 503 },
          }),
      });
      WebContentsView.mockImplementationOnce(function () {
        return { webContents: contents };
      });

      const result = yield* invokeStarterSetup({
        operation: "apply",
        id: "mail-split-pane",
        enabled: true,
      });
      expect(result).toEqual({
        status: "unavailable",
        failure: { code: "http", httpStatus: 503 },
      });
      expect(WebContentsView).toHaveBeenCalledTimes(1);
      expect(contents.close).toHaveBeenCalledOnce();
    }),
  );
});
