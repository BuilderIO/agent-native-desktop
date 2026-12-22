// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-fetch -- Exercises real loopback HTTP verification and controller server hardening.
import * as NodeFSP from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import {
  DEVELOPER_TOOL_TOKEN_HEADER,
  startDeveloperToolControllerServer,
  type DeveloperToolControllerServer,
} from "./DeveloperToolsControllerServer.ts";
import {
  UNPRIVILEGED_WEB_PREFERENCES,
  collectBlockedLoopbackPorts,
  createDevToolsUiNavigationPolicy,
  createTargetNavigationPolicy,
  isValidStorybookStoryId,
  validateLoopbackTargetUrl,
  verifyUserStorybookUrl,
} from "./DeveloperToolsSecurity.ts";

const activeServers: Array<{ close(): Promise<void> }> = [];
const tempDirs: string[] = [];

afterEach(async () => {
  while (activeServers.length > 0) {
    await activeServers
      .pop()!
      .close()
      .catch(() => {});
  }
  while (tempDirs.length > 0) {
    await NodeFSP.rm(tempDirs.pop()!, { recursive: true, force: true }).catch(() => {});
  }
});

async function startFixtureHttpServer(
  handler: NodeHttp.RequestListener,
): Promise<{ readonly origin: string; readonly port: number; close(): Promise<void> }> {
  const server = NodeHttp.createServer(handler);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("Failed to bind fixture server");
  const handle = {
    origin: `http://127.0.0.1:${addr.port}`,
    port: addr.port,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
  activeServers.push(handle);
  return handle;
}

describe("DeveloperToolsSecurity", () => {
  it("enforces hardened unprivileged WebPreferences with no preload or Node integration", () => {
    expect(UNPRIVILEGED_WEB_PREFERENCES).toEqual({
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      nodeIntegrationInSubFrames: false,
      webviewTag: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
      navigateOnDragDrop: false,
      spellcheck: false,
    });
    expect("preload" in UNPRIVILEGED_WEB_PREFERENCES).toBe(false);
  });

  it("accepts only canonical loopback HTTP URLs with explicit ports", () => {
    expect(validateLoopbackTargetUrl("http://localhost:3000")).toEqual({
      url: "http://localhost:3000/",
      origin: "http://localhost:3000",
      host: "localhost",
      port: 3000,
    });
    expect(validateLoopbackTargetUrl("http://127.0.0.1:6006/?path=/story/button--primary")).toEqual(
      {
        url: "http://127.0.0.1:6006/?path=/story/button--primary",
        origin: "http://127.0.0.1:6006",
        host: "127.0.0.1",
        port: 6006,
      },
    );
    expect(validateLoopbackTargetUrl("http://[::1]:5173/app")).toEqual({
      url: "http://[::1]:5173/app",
      origin: "http://[::1]:5173",
      host: "[::1]",
      port: 5173,
    });
  });

  it.each([
    "",
    "https://localhost:3000",
    "https://example.com",
    "http://example.com:3000",
    "http://localhost",
    "http://localhost:80/",
    "http://localhost:0/",
    "http://user:pass@localhost:3000/",
    "http://127.0.0.2:3000/",
    "http://0x7f000001:3000/",
    "http://2130706433:3000/",
    "http://[::ffff:127.0.0.1]:3000/",
    "file:///etc/passwd",
    "chrome://settings",
    "devtools://devtools/bundled/devtools_app.html",
    "t3code://app/",
    "javascript:alert(1)",
    "http://localhost:3000/\nheader: bad",
  ])("rejects unsafe or non-loopback target URL: %s", (badUrl) => {
    expect(() => validateLoopbackTargetUrl(badUrl)).toThrow();
  });

  it("blocks host-shell ports across all loopback host aliases", () => {
    const blocked = collectBlockedLoopbackPorts(["http://127.0.0.1:4173", "ws://localhost:8787"]);
    expect(() =>
      validateLoopbackTargetUrl("http://127.0.0.1:4173/", { blockedPorts: blocked }),
    ).toThrow(/host shell/i);
    expect(() =>
      validateLoopbackTargetUrl("http://localhost:4173/", { blockedPorts: blocked }),
    ).toThrow(/host shell/i);
    expect(() =>
      validateLoopbackTargetUrl("http://[::1]:4173/", { blockedPorts: blocked }),
    ).toThrow(/host shell/i);
    expect(() =>
      validateLoopbackTargetUrl("http://127.0.0.1:8787/", { blockedPorts: blocked }),
    ).toThrow(/host shell/i);
    expect(
      validateLoopbackTargetUrl("http://localhost:6006/", { blockedPorts: blocked }).port,
    ).toBe(6006);
  });

  it("locks target navigation and subresource requests strictly to the selected loopback origin", () => {
    const target = validateLoopbackTargetUrl("http://localhost:5173/");
    const policy = createTargetNavigationPolicy(target);

    expect(policy.canNavigate("http://localhost:5173/dashboard")).toBe(true);
    expect(policy.canNavigate("http://localhost:5174/")).toBe(false);
    expect(policy.canNavigate("http://127.0.0.1:5173/")).toBe(false);
    expect(policy.canNavigate("https://example.com/")).toBe(false);
    expect(policy.canNavigate("file:///etc/passwd")).toBe(false);

    expect(policy.canRequest(new URL("http://localhost:5173/main.js"), "GET", "script")).toBe(true);
    expect(policy.canRequest(new URL("ws://localhost:5173/hmr"), "GET", "webSocket")).toBe(true);
    expect(policy.canRequest(new URL("data:image/png;base64,AAAA"), "GET", "image")).toBe(true);
    expect(policy.canRequest(new URL("blob:http://localhost:5173/123"), "GET", "other")).toBe(true);
    expect(policy.canRequest(new URL("blob:https://evil.example/123"), "GET", "other")).toBe(false);
    expect(policy.canRequest(new URL("https://evil.example/a.js"), "GET", "script")).toBe(false);
    expect(policy.canRequest(new URL("http://localhost:5174/api"), "GET", "xhr")).toBe(false);
  });

  it("locks Chromium DevTools UI navigation strictly to devtools://devtools/", () => {
    const policy = createDevToolsUiNavigationPolicy();

    expect(policy.canNavigate("devtools://devtools/bundled/devtools_app.html")).toBe(true);
    expect(policy.canNavigate("about:blank")).toBe(true);
    expect(policy.canNavigate("http://localhost:3000/")).toBe(false);
    expect(policy.canNavigate("https://example.com/")).toBe(false);
    expect(policy.canNavigate("file:///etc/passwd")).toBe(false);

    expect(
      policy.canRequest(new URL("devtools://devtools/bundled/core/root/root.js"), "GET", "script"),
    ).toBe(true);
    expect(policy.canRequest(new URL("http://127.0.0.1:3000/x"), "GET", "xhr")).toBe(false);
    expect(policy.canRequest(new URL("https://example.com/x"), "GET", "xhr")).toBe(false);
  });

  it("validates Storybook story IDs against path or query injection", () => {
    expect(isValidStorybookStoryId("components-button--primary")).toBe(true);
    expect(isValidStorybookStoryId("components_card--with_footer")).toBe(true);
    expect(isValidStorybookStoryId("")).toBe(false);
    expect(isValidStorybookStoryId("../evil")).toBe(false);
    expect(isValidStorybookStoryId("a&url=https://evil.example")).toBe(false);
  });

  it("verifies live local Storybook via /index.json and rejects redirects or non-Storybook servers", async () => {
    const sb = await startFixtureHttpServer((req, res) => {
      if (req.url === "/index.json") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            v: 5,
            entries: {
              "components-button--primary": {
                id: "components-button--primary",
                title: "Components/Button",
                name: "Primary",
                type: "story",
              },
              "components-card--default": {
                id: "components-card--default",
                title: "Components/Card",
                name: "Default",
                type: "story",
              },
            },
          }),
        );
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const ok = await verifyUserStorybookUrl(sb.origin);
    expect(ok).toEqual({
      url: `${sb.origin}/`,
      origin: sb.origin,
      ok: true,
      protocol: "v5",
      storyCount: 2,
      stories: [
        { id: "components-button--primary", title: "Components/Button", name: "Primary" },
        { id: "components-card--default", title: "Components/Card", name: "Default" },
      ],
    });

    const redirecting = await startFixtureHttpServer((_req, res) => {
      res.writeHead(302, { location: "https://evil.example/" });
      res.end();
    });
    const redirResult = await verifyUserStorybookUrl(redirecting.origin);
    expect(redirResult.ok).toBe(false);
    expect(redirResult.error).toMatch(/Redirects are not allowed/i);

    const generic = await startFixtureHttpServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/html" });
      res.end("<html><body>Hello world</body></html>");
    });
    const genericResult = await verifyUserStorybookUrl(generic.origin);
    expect(genericResult.ok).toBe(false);
    expect(genericResult.error).toMatch(/did not respond like a Storybook/i);
  });
});

describe("DeveloperToolsControllerServer", () => {
  it("enforces per-launch token, Host check, Origin check, CSP, and starter CSF3 reads", async () => {
    const tmp = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "devtool-ctrl-test-"));
    tempDirs.push(tmp);
    const uiDir = NodePath.join(tmp, "ui");
    const storiesDir = NodePath.join(tmp, "starter-stories");
    await NodeFSP.mkdir(uiDir, { recursive: true });
    await NodeFSP.mkdir(storiesDir, { recursive: true });
    await NodeFSP.writeFile(NodePath.join(uiDir, "index.html"), "<!doctype html><title>SB</title>");
    await NodeFSP.writeFile(NodePath.join(uiDir, "styles.css"), "body{}");
    await NodeFSP.writeFile(NodePath.join(uiDir, "app.js"), "console.log('ok');");
    await NodeFSP.writeFile(
      NodePath.join(storiesDir, "Button.stories.tsx"),
      "export default { title: 'Button' };\nexport const Primary = {};\n",
    );

    let connectedUrl: string | null = null;
    const ctrl: DeveloperToolControllerServer = await startDeveloperToolControllerServer({
      uiDir,
      starterStoriesDir: storiesDir,
      handlers: {
        getState: () => ({
          appId: "storybook",
          connected: connectedUrl !== null,
          presentation: "tab",
          dockMode: "right",
          activeUrl: connectedUrl,
          lastUrl: connectedUrl ?? "",
          enabledMods: [],
          viewport: "desktop",
        }),
        onConnect: async ({ url }) => {
          connectedUrl = url;
          return {
            appId: "storybook",
            connected: true,
            presentation: "tab",
            dockMode: "right",
            activeUrl: url,
            lastUrl: url,
            enabledMods: [],
            viewport: "desktop",
          };
        },
        onDisconnect: async () => {
          connectedUrl = null;
          return {
            appId: "storybook",
            connected: false,
            presentation: "tab",
            dockMode: "right",
            activeUrl: null,
            lastUrl: "",
            enabledMods: [],
            viewport: "desktop",
          };
        },
        onReload: async () => ({
          appId: "storybook",
          connected: connectedUrl !== null,
          presentation: "tab",
          dockMode: "right",
          activeUrl: connectedUrl,
          lastUrl: connectedUrl ?? "",
          enabledMods: [],
          viewport: "desktop",
        }),
      },
    });
    activeServers.push(ctrl);

    // Reject missing or wrong launch token.
    const unauth = await fetch(ctrl.url);
    expect(unauth.status).toBe(403);

    const badToken = await fetch(ctrl.url, {
      headers: { [DEVELOPER_TOOL_TOKEN_HEADER]: "wrong" },
    });
    expect(badToken.status).toBe(403);

    // Serve static UI with strict CSP and nosniff when authenticated.
    const page = await fetch(ctrl.url, {
      headers: { [DEVELOPER_TOOL_TOKEN_HEADER]: ctrl.token },
    });
    expect(page.status).toBe(200);
    expect(page.headers.get("x-content-type-options")).toBe("nosniff");
    expect(page.headers.get("content-security-policy")).toContain("default-src 'self'");
    expect(await page.text()).toContain("<title>SB</title>");

    // Block path traversal outside allowed static routes.
    const traversal = await fetch(`${ctrl.origin}/../secret.txt`, {
      headers: { [DEVELOPER_TOOL_TOKEN_HEADER]: ctrl.token },
    });
    expect(traversal.status).toBe(404);

    // Serve CSF3 starter story examples.
    const starterRes = await fetch(`${ctrl.origin}/api/starter-stories`, {
      headers: { [DEVELOPER_TOOL_TOKEN_HEADER]: ctrl.token },
    });
    expect(starterRes.status).toBe(200);
    const starterJson = (await starterRes.json()) as {
      stories: Array<{ filename: string; content: string }>;
    };
    expect(starterJson.stories).toHaveLength(1);
    expect(starterJson.stories[0]?.filename).toBe("Button.stories.tsx");

    // Reject cross-origin POST even with token.
    const crossOriginPost = await fetch(`${ctrl.origin}/api/connect`, {
      method: "POST",
      headers: {
        [DEVELOPER_TOOL_TOKEN_HEADER]: ctrl.token,
        origin: "https://evil.example",
        "content-type": "application/json",
      },
      body: JSON.stringify({ url: "http://localhost:6006/" }),
    });
    expect(crossOriginPost.status).toBe(403);

    // Accept same-origin authenticated POST.
    const okPost = await fetch(`${ctrl.origin}/api/connect`, {
      method: "POST",
      headers: {
        [DEVELOPER_TOOL_TOKEN_HEADER]: ctrl.token,
        origin: ctrl.origin,
        "content-type": "application/json",
      },
      body: JSON.stringify({ url: "http://localhost:6006/" }),
    });
    expect(okPost.status).toBe(200);
    expect((await okPost.json()) as { connected: boolean; activeUrl: string }).toMatchObject({
      connected: true,
      activeUrl: "http://localhost:6006/",
    });
  });
});
