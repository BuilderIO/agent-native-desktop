// @effect-diagnostics nodeBuiltinImport:off -- Temp profile directory fixtures for the pinned-browser tests.
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, beforeEach, vi } from "vite-plus/test";

const { execFileMock, openExternalMock, writeTextMock } = vi.hoisted(() => ({
  execFileMock: vi.fn(),
  openExternalMock: vi.fn(),
  writeTextMock: vi.fn(),
}));

vi.mock("node:child_process", () => ({ execFile: execFileMock }));

vi.mock("electron", () => ({
  shell: {
    openExternal: openExternalMock,
  },
  clipboard: {
    writeText: writeTextMock,
  },
}));

import * as ElectronShell from "./ElectronShell.ts";

describe("ElectronShell", () => {
  beforeEach(() => {
    openExternalMock.mockReset();
    writeTextMock.mockReset();
  });

  it.effect("opens remote SSH editor URLs", () =>
    Effect.gen(function* () {
      openExternalMock.mockResolvedValue(undefined);

      const electronShell = yield* ElectronShell.ElectronShell;
      const result = yield* electronShell.openExternal(
        "vscode://vscode-remote/ssh-remote+user%40example.com/home/user/project",
      );

      assert.equal(result, true);
      assert.deepEqual(openExternalMock.mock.calls, [
        ["vscode://vscode-remote/ssh-remote+user%40example.com/home/user/project"],
      ]);
    }).pipe(Effect.provide(ElectronShell.layer)),
  );

  it.effect("opens the JetBrains Toolbox ssh deep link", () =>
    Effect.gen(function* () {
      openExternalMock.mockResolvedValue(undefined);

      const url =
        "jetbrains://gateway/ssh/environment?h=example.com&launchIde=true&ideHint=IU&projectHint=%2Fhome%2Fuser%2Fproject&u=user";
      const electronShell = yield* ElectronShell.ElectronShell;
      const result = yield* electronShell.openExternal(url);

      assert.equal(result, true);
      assert.deepEqual(openExternalMock.mock.calls, [[url]]);
    }).pipe(Effect.provide(ElectronShell.layer)),
  );

  it.effect("opens only the Grok Bot prompt link", () =>
    Effect.gen(function* () {
      openExternalMock.mockResolvedValue(undefined);

      const prompt = "grokbot://app/v1/prompt?text=Add%20the%20MCP%20server";
      const electronShell = yield* ElectronShell.ElectronShell;
      const results = yield* Effect.forEach(
        [
          prompt,
          "grokbot://app",
          "grokbot://app/v1/prompt?id=bot&text=hi",
          "grokbot://app/v1/prompt?text=a&text=b",
          "grokbot://app/v1/other?text=hi",
          "grokbot://app/v1/prompt?text=hi#x",
          "grokbot://:secret@app/v1/prompt?text=hi",
          "grokbot://user@app/v1/prompt?text=hi",
          "grokbot://other/v1/prompt?text=hi",
          "other://app/v1/prompt?text=hi",
        ],
        (url) => electronShell.openExternal(url),
      );

      assert.deepEqual(results, [true, ...Array<boolean>(9).fill(false)]);
      assert.deepEqual(openExternalMock.mock.calls, [[prompt]]);
    }).pipe(Effect.provide(ElectronShell.layer)),
  );

  it.effect("opens local editor file deep links", () =>
    Effect.gen(function* () {
      openExternalMock.mockResolvedValue(undefined);

      const urls = [
        "cursor://file/Users/me/repo/file.md:186",
        "vscode://file/Users/me/repo/file.md:3:7",
        "vscode-insiders://file/Users/me/repo/file.md",
        "vscodium://file/C:/Users/me/repo/file.md:3",
      ];
      const electronShell = yield* ElectronShell.ElectronShell;
      const results = yield* Effect.forEach(urls, (url) => electronShell.openExternal(url));

      assert.deepEqual(results, [true, true, true, true]);
      assert.deepEqual(
        openExternalMock.mock.calls,
        urls.map((url) => [url]),
      );
    }).pipe(Effect.provide(ElectronShell.layer)),
  );

  it.effect("normalizes the scheme case of local editor file deep links", () =>
    Effect.gen(function* () {
      openExternalMock.mockResolvedValue(undefined);

      const electronShell = yield* ElectronShell.ElectronShell;
      const result = yield* electronShell.openExternal("VSCode://file/Users/me/repo/file.md:3");

      assert.equal(result, true);
      assert.deepEqual(openExternalMock.mock.calls, [["vscode://file/Users/me/repo/file.md:3"]]);
    }).pipe(Effect.provide(ElectronShell.layer)),
  );

  it.effect("does not open editor URLs that are not absolute local file links", () =>
    Effect.gen(function* () {
      openExternalMock.mockResolvedValue(undefined);

      const electronShell = yield* ElectronShell.ElectronShell;
      const results = yield* Effect.forEach(
        [
          "cursor://user@file/Users/me/repo/file.md",
          "cursor://:secret@file/Users/me/repo/file.md",
          "cursor://file:8080/Users/me/repo/file.md",
          "cursor://anysphere.cursor-deeplink/prompt?text=hi",
          "vscode://vscode.git/clone?url=https%3A%2F%2Fexample.com%2Frepo.git",
          "cursor://file",
          "cursor://file/",
          "cursor:file/Users/me/repo/file.md",
          "foo://file/Users/me/repo/file.md",
          "zed://file/Users/me/repo/file.md",
          "jetbrains://file/Users/me/repo/file.md",
          "javascript:alert(1)",
        ],
        (url) => electronShell.openExternal(url),
      );

      assert.deepEqual(results, Array(12).fill(false));
      assert.equal(openExternalMock.mock.calls.length, 0);
    }).pipe(Effect.provide(ElectronShell.layer)),
  );

  it.effect("does not open editor URLs that mix up link shapes", () =>
    Effect.gen(function* () {
      openExternalMock.mockResolvedValue(undefined);

      const electronShell = yield* ElectronShell.ElectronShell;
      const results = yield* Effect.all([
        electronShell.openExternal("zed://extension/attacker"),
        electronShell.openExternal("vscode://ssh/example.com/home/user/project"),
        electronShell.openExternal("jetbrains://idea/navigate/reference?project=x&path=y"),
        electronShell.openExternal("jetbrains://gateway/ssh/environment?launchIde=true"),
        electronShell.openExternal("jetbrains://gateway/com.example.provider/connect?h=x"),
      ]);

      assert.deepEqual(results, [false, false, false, false, false]);
      assert.equal(openExternalMock.mock.calls.length, 0);
    }).pipe(Effect.provide(ElectronShell.layer)),
  );

  it.effect("does not open remote editor URLs with userinfo", () =>
    Effect.gen(function* () {
      openExternalMock.mockResolvedValue(undefined);

      const electronShell = yield* ElectronShell.ElectronShell;
      const results = yield* Effect.all([
        electronShell.openExternal(
          "vscode://user@vscode-remote/ssh-remote+example.com/home/user/project",
        ),
        electronShell.openExternal(
          "vscode://:secret@vscode-remote/ssh-remote+example.com/home/user/project",
        ),
        electronShell.openExternal("zed://ssh/user:secret@example.com/home/user/project"),
        electronShell.openExternal("jetbrains://user@gateway/ssh/environment?h=example.com"),
      ]);

      assert.deepEqual(results, [false, false, false, false]);
      assert.equal(openExternalMock.mock.calls.length, 0);
    }).pipe(Effect.provide(ElectronShell.layer)),
  );

  it.effect("does not open unsafe external URLs", () =>
    Effect.gen(function* () {
      const electronShell = yield* ElectronShell.ElectronShell;
      const result = yield* electronShell.openExternal("file:///etc/passwd");

      assert.equal(result, false);
      assert.equal(openExternalMock.mock.calls.length, 0);
    }).pipe(Effect.provide(ElectronShell.layer)),
  );

  it.effect("refuses non-loopback web links in desktop smoke mode", () =>
    Effect.gen(function* () {
      vi.stubEnv("AGENT_NATIVE_DESKTOP_SMOKE", "1");
      openExternalMock.mockResolvedValue(undefined);

      const electronShell = yield* ElectronShell.ElectronShell;
      const result = yield* electronShell.openExternal("https://example.com/oauth/authorize");

      assert.equal(result, false);
      assert.equal(openExternalMock.mock.calls.length, 0);
    }).pipe(
      Effect.provide(ElectronShell.layer),
      Effect.ensuring(Effect.sync(() => vi.unstubAllEnvs())),
    ),
  );
});

describe("ElectronShell pinned QA browser profile", () => {
  const authUrl = "https://www.builder.io/cli-auth?p=desktop&state=ephemeral";
  const browserPath = "/devtools/browser/abc-123";
  let profileDir: string;
  const sockets: Array<{ url: string; sent: Array<string> }> = [];

  const stubBrowser = (liveBrowserPath: string) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        json: async () => ({ webSocketDebuggerUrl: `ws://127.0.0.1:9455${liveBrowserPath}` }),
      })),
    );
    vi.stubGlobal(
      "WebSocket",
      class {
        sent: Array<string> = [];
        private listeners = new Map<string, (event: unknown) => void>();
        readonly url: string;
        constructor(url: string) {
          this.url = url;
          sockets.push(this);
          queueMicrotask(() => this.listeners.get("open")?.({}));
        }
        addEventListener(type: string, listener: (event: unknown) => void) {
          this.listeners.set(type, listener);
        }
        send(message: string) {
          this.sent.push(message);
          queueMicrotask(() => this.listeners.get("message")?.({ data: '{"id":1,"result":{}}' }));
        }
        close() {}
      },
    );
  };

  beforeEach(() => {
    sockets.length = 0;
    execFileMock.mockReset();
    profileDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "qa-chrome-"));
    vi.stubEnv("AGENT_NATIVE_EXTERNAL_BROWSER_USER_DATA_DIR", profileDir);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    NodeFS.rmSync(profileDir, { recursive: true, force: true });
  });

  const open = (url: string) =>
    Effect.gen(function* () {
      const shell = yield* ElectronShell.ElectronShell;
      return yield* shell.openExternal(url);
    }).pipe(Effect.provide(ElectronShell.layer));

  it.effect("opens through the guarded instance without touching the default browser", () =>
    Effect.gen(function* () {
      NodeFS.writeFileSync(
        NodePath.join(profileDir, "DevToolsActivePort"),
        `9455\n${browserPath}\n`,
      );
      stubBrowser(browserPath);

      assert.equal(yield* open(authUrl), true);
      assert.equal(openExternalMock.mock.calls.length, 0);
      assert.equal(sockets.length, 1);
      assert.deepEqual(JSON.parse(sockets[0]!.sent[0]!).params, { url: authUrl });
    }),
  );

  it.effect("refuses when the profile does not own the live debugging instance", () =>
    Effect.gen(function* () {
      NodeFS.writeFileSync(
        NodePath.join(profileDir, "DevToolsActivePort"),
        `9455\n${browserPath}\n`,
      );
      stubBrowser("/devtools/browser/another-instance");

      assert.equal(yield* open(authUrl), false);
      assert.equal(openExternalMock.mock.calls.length, 0);
      assert.equal(sockets.length, 0);
    }),
  );

  it.effect("refuses a profile with no debugging instance and never falls back", () =>
    Effect.gen(function* () {
      stubBrowser(browserPath);

      assert.equal(yield* open(authUrl), false);
      assert.equal(openExternalMock.mock.calls.length, 0);
    }),
  );

  it.effect("refuses the user's default Chrome profile", () =>
    Effect.gen(function* () {
      vi.stubEnv(
        "AGENT_NATIVE_EXTERNAL_BROWSER_USER_DATA_DIR",
        NodePath.join(
          NodeOS.homedir(),
          "Library",
          "Application Support",
          "Google",
          "Chrome",
          "Profile 1",
        ),
      );
      stubBrowser(browserPath);

      assert.equal(yield* open(authUrl), false);
      assert.equal(openExternalMock.mock.calls.length, 0);
    }),
  );

  const stubListener = (pids: ReadonlyArray<string>, command: string) =>
    execFileMock.mockImplementation(
      (
        file: string,
        _args: ReadonlyArray<string>,
        _options: unknown,
        done: (error: Error | null, stdout: string) => void,
      ) =>
        done(
          null,
          file.endsWith("lsof") ? pids.map((pid) => `p${pid}\nf20\n`).join("") : `${command}\n`,
        ),
    );
  const chromeCommand = (dir: string) =>
    `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome --remote-debugging-port=9455 --user-data-dir=${dir} --no-first-run`;

  it.effect("opens a fixed-port profile with no DevToolsActivePort when the listener owns it", () =>
    Effect.gen(function* () {
      vi.stubEnv("AGENT_NATIVE_EXTERNAL_BROWSER_DEBUG_PORT", "9455");
      stubListener(["4242"], chromeCommand(NodeFS.realpathSync(profileDir)));
      stubBrowser(browserPath);

      assert.equal(yield* open(authUrl), true);
      assert.equal(openExternalMock.mock.calls.length, 0);
      assert.deepEqual(JSON.parse(sockets[0]!.sent[0]!).params, { url: authUrl });
      assert.ok(execFileMock.mock.calls.every((call) => !call[1].join(" ").includes("builder.io")));
    }),
  );

  it.effect("refuses a fixed-port listener running another profile or the default profile", () =>
    Effect.gen(function* () {
      vi.stubEnv("AGENT_NATIVE_EXTERNAL_BROWSER_DEBUG_PORT", "9455");
      stubBrowser(browserPath);
      stubListener(["4242"], chromeCommand("/Users/someone/personal-profile"));
      assert.equal(yield* open(authUrl), false);

      stubListener(
        ["4242"],
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome --remote-debugging-port=9455",
      );
      assert.equal(yield* open(authUrl), false);
      assert.equal(sockets.length, 0);
      assert.equal(openExternalMock.mock.calls.length, 0);
    }),
  );

  it.effect("refuses a fixed port with several listeners or no port configured", () =>
    Effect.gen(function* () {
      stubBrowser(browserPath);
      stubListener(["4242", "4343"], chromeCommand(profileDir));
      vi.stubEnv("AGENT_NATIVE_EXTERNAL_BROWSER_DEBUG_PORT", "9455");
      assert.equal(yield* open(authUrl), false);

      vi.stubEnv("AGENT_NATIVE_EXTERNAL_BROWSER_DEBUG_PORT", "");
      stubListener(["4242"], chromeCommand(profileDir));
      assert.equal(yield* open(authUrl), false);
      assert.equal(sockets.length, 0);
    }),
  );

  it.effect("refuses the real user's Chrome profile even when HOME is isolated", () =>
    Effect.gen(function* () {
      vi.stubEnv("HOME", profileDir);
      vi.stubEnv(
        "AGENT_NATIVE_EXTERNAL_BROWSER_USER_DATA_DIR",
        NodePath.join(
          NodeOS.userInfo().homedir,
          "Library",
          "Application Support",
          "Google",
          "Chrome",
          "Default",
        ),
      );
      stubBrowser(browserPath);

      assert.equal(yield* open(authUrl), false);
      assert.equal(sockets.length, 0);
      assert.equal(openExternalMock.mock.calls.length, 0);
    }),
  );

  it.effect("keeps default handling when no profile is pinned", () =>
    Effect.gen(function* () {
      vi.unstubAllEnvs();
      openExternalMock.mockResolvedValue(undefined);

      assert.equal(yield* open(authUrl), true);
      assert.deepEqual(openExternalMock.mock.calls, [[authUrl]]);
    }),
  );
});
