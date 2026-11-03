import {
  DESKTOP_WORKSPACES,
  DESKTOP_ORIGIN_ALLOWLIST,
  resolveWorkspaceApps,
} from "@agent-native/shell/appProfile";
import { assert, describe, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { beforeEach, vi } from "vite-plus/test";

const { fromPartition, sessions } = vi.hoisted(() => ({
  fromPartition: vi.fn(),
  sessions: new Map<
    string,
    {
      readonly webRequest: { readonly onBeforeRequest: ReturnType<typeof vi.fn> };
      readonly clearCache: ReturnType<typeof vi.fn>;
      readonly clearStorageData: ReturnType<typeof vi.fn>;
      readonly getUserAgent: ReturnType<typeof vi.fn<() => string>>;
      readonly setPermissionRequestHandler: ReturnType<typeof vi.fn>;
      readonly setPermissionCheckHandler: ReturnType<typeof vi.fn>;
      readonly setDisplayMediaRequestHandler: ReturnType<typeof vi.fn>;
      readonly setUserAgent: ReturnType<typeof vi.fn>;
    }
  >(),
}));

const { fromWebContents, mediaStatus, askForMediaAccess } = vi.hoisted(() => ({
  fromWebContents: vi.fn<(webContents: unknown) => unknown>(() => null),
  mediaStatus: vi.fn<(kind: string) => string>(() => "granted"),
  askForMediaAccess: vi.fn<(kind: string) => Promise<boolean>>(() => Promise.resolve(true)),
}));

vi.mock("electron", () => ({
  BrowserWindow: { fromWebContents },
  desktopCapturer: { getSources: vi.fn(() => Promise.resolve([])) },
  session: {
    fromPartition,
  },
  systemPreferences: { getMediaAccessStatus: mediaStatus, askForMediaAccess },
}));

import * as ElectronDialog from "../electron/ElectronDialog.ts";
import * as BrowserSession from "./BrowserSession.ts";
import {
  registerAuthPopup,
  unregisterAuthPopup,
  allowGoogleNavigation,
} from "@agent-native/shell/authPolicy";

const { showMessageBox } = vi.hoisted(() => ({
  showMessageBox: vi.fn<
    (options: Electron.MessageBoxOptions, owner?: Electron.BrowserWindow) => number
  >(() => 1),
}));
const layerDialog = Layer.succeed(ElectronDialog.ElectronDialog, {
  pickFolder: () => Effect.die("unused"),
  pickFiles: () => Effect.die("unused"),
  showMessageBox: (options, owner) =>
    Effect.sync(() => ({ response: showMessageBox(options, owner), checkboxChecked: false })),
  showErrorBox: () => Effect.void,
});
const layer = BrowserSession.layer.pipe(
  Layer.provide(Layer.merge(NodeServices.layer, layerDialog)),
);

describe("BrowserSession", () => {
  beforeEach(() => {
    sessions.clear();
    fromPartition.mockReset();
    fromPartition.mockImplementation((partition: string) => {
      const browserSession = {
        webRequest: { onBeforeRequest: vi.fn() },
        clearCache: vi.fn(() => Promise.resolve()),
        clearStorageData: vi.fn(() => Promise.resolve()),
        getUserAgent: vi.fn(() => "Mozilla/5.0 Electron/41.5.0 t3code/0.0.27"),
        setPermissionRequestHandler: vi.fn(),
        setPermissionCheckHandler: vi.fn(),
        setDisplayMediaRequestHandler: vi.fn(),
        setUserAgent: vi.fn(),
      };
      sessions.set(partition, browserSession);
      return browserSession;
    });
  });

  it.effect("shares the Labs session across app tabs and keeps other origins isolated", () =>
    Effect.gen(function* () {
      const service = yield* BrowserSession.BrowserSession;
      const entries = resolveWorkspaceApps(DESKTOP_WORKSPACES, DESKTOP_ORIGIN_ALLOWLIST).entries;
      const partitions = [];
      const appSessions = [];
      for (const entry of entries) {
        const scope = JSON.stringify(["local", entry.profileId]);
        partitions.push(yield* service.getPartition(scope, true, "agent-native-app"));
        appSessions.push(yield* service.getSession(scope, true, "agent-native-app"));
      }
      assert.strictEqual(new Set(partitions.slice(0, 8)).size, 1);
      assert.strictEqual(new Set(appSessions.slice(0, 8)).size, 1);
      assert.notStrictEqual(partitions[0], partitions[8]);
      assert.notStrictEqual(appSessions[0], appSessions[8]);
      const otherEnvironment = yield* service.getPartition(
        JSON.stringify(["remote", entries[0]!.profileId]),
        true,
        "agent-native-app",
      );
      assert.notStrictEqual(otherEnvironment, partitions[0]);
      assert.notStrictEqual(
        yield* service.getPartition(
          JSON.stringify(["local", entries[0]!.profileId]),
          true,
          "profile",
        ),
        partitions[0],
      );
    }).pipe(Effect.provide(layer)),
  );

  it.effect(
    "browses web pages freely but blocks non-web schemes, closing the window only for its main frame",
    () =>
      Effect.gen(function* () {
        const browserSessions = yield* BrowserSession.BrowserSession;
        const scope = JSON.stringify(["local", "anapp-4-beta-3-crm"]);
        const browserSession = yield* browserSessions.getSession(scope, true, "agent-native-app");
        const mock = [...sessions.values()][0];
        assert.isDefined(mock);
        const requestHandler = mock?.webRequest.onBeforeRequest.mock.calls[0]?.[0];
        assert.isFunction(requestHandler);
        let reports = 0;
        registerAuthPopup(browserSession, 12, {
          parentId: 10,
          parentIsValid: () => true,
          onBlockedNavigation: () => {
            reports += 1;
          },
        });
        const cancel = vi.fn();
        // Steve 11/3: like a standard browser, any https page loads (a provider's sign-in, such as mcp.notion.com).
        for (const [resourceType, url] of [
          ["subFrame", "https://accounts.youtube.com.evil.invalid/accounts/CheckConnection"],
          ["mainFrame", "https://mcp.notion.com/authorize"],
        ] as const) {
          requestHandler({ resourceType, webContentsId: 12, url }, cancel);
        }
        assert.deepStrictEqual(cancel.mock.calls, [[{ cancel: false }], [{ cancel: false }]]);
        assert.strictEqual(reports, 0);
        requestHandler(
          { resourceType: "subFrame", webContentsId: 12, url: "file:///etc/hosts" },
          cancel,
        );
        assert.deepStrictEqual(cancel.mock.calls[2], [{ cancel: true }]);
        assert.strictEqual(reports, 0);
        for (const url of ["file:///etc/hosts", "https://user:pass@example.com/"]) {
          requestHandler({ resourceType: "mainFrame", webContentsId: 12, url }, cancel);
        }
        assert.deepStrictEqual(cancel.mock.calls.slice(3), [
          [{ cancel: true }],
          [{ cancel: true }],
        ]);
        assert.strictEqual(reports, 2);
        unregisterAuthPopup(browserSession, 12);
      }).pipe(Effect.provide(layer)),
  );

  it.effect("allows required verification relay hosts only in the registered app auth popup", () =>
    Effect.gen(function* () {
      const service = yield* BrowserSession.BrowserSession;
      const session = yield* service.getSession(
        JSON.stringify(["local", "anapp-4-beta-3-crm"]),
        true,
        "agent-native-app",
      );
      registerAuthPopup(session, 12, { parentId: 10, parentIsValid: () => true });
      for (const host of ["accounts.google.com", "accounts.youtube.com", "gds.google.com"]) {
        assert.strictEqual(
          allowGoogleNavigation(session, 12, `https://${host}/accounts/CheckConnection`, false),
          true,
        );
        assert.strictEqual(
          allowGoogleNavigation(session, 99, `https://${host}/accounts/CheckConnection`, false),
          false,
        );
        assert.strictEqual(
          allowGoogleNavigation(session, 12, `https://${host}.evil.invalid/`, false),
          false,
        );
      }
      unregisterAuthPopup(session, 12);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("derives deterministic partitions and memoizes sessions", () =>
    Effect.gen(function* () {
      const browserSessions = yield* BrowserSession.BrowserSession;

      const partition = yield* browserSessions.getPartition("scope-a");
      const first = yield* browserSessions.getSession("scope-a");
      const second = yield* browserSessions.getSession("scope-a");

      assert.strictEqual(partition, "persist:t3code-preview-f051bb2c68cb7b2fe969");
      assert.strictEqual(first, second);
      assert.strictEqual(fromPartition.mock.calls.length, 1);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("keeps scopes that differ only by a lone surrogate in separate partitions", () =>
    Effect.gen(function* () {
      const browserSessions = yield* BrowserSession.BrowserSession;

      const loneSurrogate = yield* browserSessions.getPartition("p\ud800");
      const replacementChar = yield* browserSessions.getPartition("p\ufffd");
      assert.notStrictEqual(loneSurrogate, replacementChar);

      const literal = yield* browserSessions.getPartition("p\\ud800");
      assert.notStrictEqual(literal, loneSurrogate);

      assert.strictEqual(
        yield* browserSessions.getPartition("scope-a"),
        "persist:t3code-preview-f051bb2c68cb7b2fe969",
      );
    }).pipe(Effect.provide(layer)),
  );

  it.effect("keeps legacy defaults disjoint from nondefault profile partitions", () =>
    Effect.gen(function* () {
      const browserSessions = yield* BrowserSession.BrowserSession;

      const legacyDefault = yield* browserSessions.getPartition("a::b");
      const nondefaultProfile = yield* browserSessions.getPartition("a::b", true, "profile");

      assert.strictEqual(legacyDefault, "persist:t3code-preview-78f0be89237d77f7a70e");
      assert.strictEqual(nondefaultProfile, "persist:t3code-preview-profile-78f0be89237d77f7a70e");
      assert.notStrictEqual(nondefaultProfile, legacyDefault);
      assert.isTrue(browserSessions.isPartition(legacyDefault));
      assert.isTrue(browserSessions.isPartition(nondefaultProfile));
    }).pipe(Effect.provide(layer)),
  );

  it.effect("keeps the guest's effective User-Agent equal to Electron's native one", () =>
    Effect.gen(function* () {
      const nativeUserAgent =
        "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) T3Code(Alpha)/0.0.33 Chrome/146.0.7680.216 Electron/41.5.0 Safari/537.36";
      fromPartition.mockReset();
      fromPartition.mockImplementation((partition: string) => {
        let userAgent = nativeUserAgent;
        const browserSession = {
          webRequest: { onBeforeRequest: vi.fn() },
          clearCache: vi.fn(() => Promise.resolve()),
          clearStorageData: vi.fn(() => Promise.resolve()),
          getUserAgent: vi.fn(() => userAgent),
          setPermissionRequestHandler: vi.fn(),
          setPermissionCheckHandler: vi.fn(),
          setDisplayMediaRequestHandler: vi.fn(),
          setUserAgent: vi.fn((next: string) => {
            userAgent = next;
          }),
        };
        sessions.set(partition, browserSession);
        return browserSession;
      });

      const browserSessions = yield* BrowserSession.BrowserSession;
      const partition = yield* browserSessions.getPartition("scope-a");
      yield* browserSessions.getSession("scope-a");

      const browserSession = sessions.get(partition);
      assert.isDefined(browserSession);
      assert.strictEqual(browserSession.getUserAgent(), nativeUserAgent);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("lets our own app pages record, prompting macOS once when access is undecided", () =>
    Effect.gen(function* () {
      const service = yield* BrowserSession.BrowserSession;
      yield* service.getSession(
        JSON.stringify(["local", "anapp-4-beta-3-crm"]),
        true,
        "agent-native-app",
      );
      const mock = [...sessions.values()][0]!;
      const request = mock.setPermissionRequestHandler.mock.calls[0]?.[0];
      const check = mock.setPermissionCheckHandler.mock.calls[0]?.[0];
      const ask = (mediaTypes: string[]) =>
        new Promise<boolean>((resolve) => request(null, "media", resolve, { mediaTypes }));
      mediaStatus.mockReturnValue("granted");
      assert.isTrue(yield* Effect.promise(() => ask(["audio"])));
      assert.isTrue(check(null, "media", "https://beta.crm-2.agent-native.com") as boolean);
      mediaStatus.mockReturnValue("not-determined");
      askForMediaAccess.mockClear();
      assert.isTrue(yield* Effect.promise(() => ask(["audio", "video"])));
      assert.deepStrictEqual(
        askForMediaAccess.mock.calls.map(([kind]) => kind),
        ["microphone", "camera"],
      );
      mediaStatus.mockReturnValue("denied");
      assert.isFalse(yield* Effect.promise(() => ask(["audio"])));
      assert.strictEqual(mock.setDisplayMediaRequestHandler.mock.calls.length, 1);
      mediaStatus.mockReturnValue("granted");
    }).pipe(Effect.provide(layer)),
  );

  it.effect("never gives an untrusted preview microphone, camera or screen capture", () =>
    Effect.gen(function* () {
      const browserSessions = yield* BrowserSession.BrowserSession;
      const partition = yield* browserSessions.getPartition("scope-b");
      yield* browserSessions.getSession("scope-b");
      const mock = sessions.get(partition)!;
      let granted: boolean | undefined;
      mock.setPermissionRequestHandler.mock.calls[0]?.[0](
        null,
        "media",
        (v: boolean) => {
          granted = v;
        },
        { mediaTypes: ["audio"] },
      );
      assert.isFalse(granted);
      assert.isFalse(mock.setPermissionCheckHandler.mock.calls[0]?.[0](null, "media") as boolean);
      assert.strictEqual(mock.setDisplayMediaRequestHandler.mock.calls.length, 0);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("grants preview permissions through both the request and check handlers", () =>
    Effect.gen(function* () {
      const browserSessions = yield* BrowserSession.BrowserSession;
      const partition = yield* browserSessions.getPartition("scope-a");
      yield* browserSessions.getSession("scope-a");

      const browserSession = sessions.get(partition);
      assert.isDefined(browserSession);

      const requestHandler = browserSession.setPermissionRequestHandler.mock.calls[0]?.[0];
      const checkHandler = browserSession.setPermissionCheckHandler.mock.calls[0]?.[0];
      assert.isFunction(requestHandler);
      assert.isFunction(checkHandler);

      const requestAllows = (permission: string): boolean => {
        let granted: boolean | undefined;
        requestHandler(null, permission, (value: boolean) => {
          granted = value;
        });
        assert.isDefined(granted);
        return granted;
      };

      for (const permission of [
        "clipboard-sanitized-write",
        "geolocation",
        "fullscreen",
        "loopback-network",
      ]) {
        assert.isTrue(requestAllows(permission), `request handler should allow ${permission}`);
        assert.isTrue(
          checkHandler(null, permission) as boolean,
          `check handler should allow ${permission}`,
        );
      }

      // `clipboard-write` is not a real Electron permission — the async write API
      // uses `clipboard-sanitized-write` — so the stale name must not be granted,
      // and unrelated permissions stay denied.
      for (const permission of [
        "clipboard-write",
        "notifications",
        "midi",
        "local-network",
        "local-network-access",
      ]) {
        assert.isFalse(requestAllows(permission), `request handler should deny ${permission}`);
        assert.isFalse(
          checkHandler(null, permission) as boolean,
          `check handler should deny ${permission}`,
        );
      }
    }).pipe(Effect.provide(layer)),
  );

  it.effect("opens custom-scheme links externally only after the user confirms", () =>
    Effect.gen(function* () {
      const browserSessions = yield* BrowserSession.BrowserSession;
      const partition = yield* browserSessions.getPartition("scope-a");
      yield* browserSessions.getSession("scope-a");
      const requestHandler =
        sessions.get(partition)?.setPermissionRequestHandler.mock.calls[0]?.[0];
      assert.isFunction(requestHandler);

      const request = (externalURL: string) =>
        Effect.callback<boolean>((resume) => {
          requestHandler(
            null,
            "openExternal",
            (granted: boolean) => resume(Effect.succeed(granted)),
            { externalURL },
          );
        });

      showMessageBox.mockReset();
      showMessageBox.mockReturnValueOnce(0).mockReturnValueOnce(1);
      assert.isTrue(yield* request("slack://open?team=T1"));
      assert.isFalse(yield* request("zoommtg://zoom.us/join"));
      assert.strictEqual(showMessageBox.mock.calls.length, 2);

      for (const url of ["file:///etc/passwd", "javascript:alert(1)", "data:text/html,x"]) {
        assert.isFalse(yield* request(url), `${url} must never open externally`);
      }
      assert.strictEqual(showMessageBox.mock.calls.length, 2);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("asks once per origin before a page reads the clipboard", () =>
    Effect.gen(function* () {
      const browserSessions = yield* BrowserSession.BrowserSession;
      const partition = yield* browserSessions.getPartition("scope-a");
      yield* browserSessions.getSession("scope-a");
      const browserSession = sessions.get(partition);
      assert.isDefined(browserSession);
      const requestHandler = browserSession.setPermissionRequestHandler.mock.calls[0]?.[0];
      const checkHandler = browserSession.setPermissionCheckHandler.mock.calls[0]?.[0];
      assert.isFunction(requestHandler);
      assert.isFunction(checkHandler);

      const readClipboard = (requestingUrl: string) =>
        Effect.callback<boolean>((resume) => {
          requestHandler(
            null,
            "clipboard-read",
            (granted: boolean) => resume(Effect.succeed(granted)),
            { requestingUrl, isMainFrame: true },
          );
        });
      const checkClipboard = (origin: string): boolean =>
        checkHandler(null, "clipboard-read", origin, {}) as boolean;

      showMessageBox.mockReset();
      showMessageBox.mockReturnValueOnce(0).mockReturnValueOnce(1);

      assert.isFalse(checkClipboard("https://allowed.test"));
      assert.isTrue(yield* readClipboard("https://allowed.test/page"));
      assert.strictEqual(showMessageBox.mock.calls.length, 1);
      assert.strictEqual(
        showMessageBox.mock.calls[0]?.[0].message,
        "https://allowed.test wants to see text and images copied to the clipboard",
      );
      assert.deepStrictEqual(showMessageBox.mock.calls[0]?.[0].buttons, ["Allow", "Block"]);
      // Enter must not accept a prompt the page raised while the user was typing.
      assert.strictEqual(showMessageBox.mock.calls[0]?.[0].defaultId, 1);

      assert.isTrue(yield* readClipboard("https://allowed.test/other"));
      assert.isTrue(checkClipboard("https://allowed.test"));

      assert.isFalse(yield* readClipboard("https://blocked.test/"));
      assert.isFalse(yield* readClipboard("https://blocked.test/again"));
      assert.isFalse(checkClipboard("https://blocked.test"));
      assert.isTrue(checkClipboard("https://allowed.test"));
      assert.strictEqual(showMessageBox.mock.calls.length, 2);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("clears a partition whose session has not been opened yet", () =>
    Effect.gen(function* () {
      const browserSessions = yield* BrowserSession.BrowserSession;
      const partition = yield* browserSessions.getPartition("scope-untouched");

      assert.isUndefined(sessions.get(partition));
      yield* browserSessions.clearCookies([partition]);
      assert.isUndefined(sessions.get(partition));

      yield* browserSessions.getSession("scope-untouched");
      const other = yield* browserSessions.getSession("scope-other");
      yield* browserSessions.clearCookies([partition]);

      const created = sessions.get(partition);
      assert.isDefined(created);
      assert.strictEqual(created.clearStorageData.mock.calls.length, 1);
      assert.deepStrictEqual(created.clearStorageData.mock.calls[0]?.[0], {
        storages: ["cookies", "localstorage", "indexdb", "serviceworkers", "cachestorage"],
      });
      assert.strictEqual(vi.mocked(other.clearStorageData).mock.calls.length, 0);
    }).pipe(Effect.provide(layer)),
  );
});
