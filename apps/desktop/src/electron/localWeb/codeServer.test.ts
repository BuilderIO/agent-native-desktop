// oxlint-disable effecttsgo/node-builtin-import -- Offline unit tests for the pinned VS Code (OSS) manifest and explicit project folder store.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vite-plus/test";
import {
  CODE_SERVER_SESSION_COOKIE,
  CODE_SERVER_VERSION,
  OPEN_VSX_GALLERY,
  codeServer,
  codeServerSessionHash,
} from "./codeServer.ts";
import { codeServerWindow } from "./codeServerWindow.ts";
import { createCodeServerProjectStore, validateProjectFolder } from "./codeServerProject.ts";

const tempDirs: string[] = [];

async function makeTempDir(prefix: string) {
  const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => NodeFSP.rm(dir, { recursive: true, force: true })),
  );
});

describe("codeServer manifest", () => {
  it("pins upstream coder/code-server v4.150.0 with no Microsoft branding or Marketplace", () => {
    expect(codeServer.id).toBe("code-server");
    expect(codeServer.name).toBe("VS Code (OSS)");
    expect(codeServer.version).toBe(CODE_SERVER_VERSION);
    expect(codeServer.repo).toBe("https://github.com/coder/code-server");
    expect(codeServer.license).toBe("MIT");
    expect(codeServer.release.arm64.url).toContain(
      `code-server-${CODE_SERVER_VERSION}-macos-arm64.tar.gz`,
    );
    expect(codeServer.release.x64?.url).toContain(
      `code-server-${CODE_SERVER_VERSION}-macos-amd64.tar.gz`,
    );
    expect(codeServer.release.arm64.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(codeServer.release.x64?.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(codeServer.release.arm64.entrySha256).toMatch(/^[a-f0-9]{64}$/);
    expect(codeServer.release.arm64.teamId).toBeUndefined();
    expect(codeServer.release.x64?.teamId).toBeUndefined();
  });

  it("isolates socket, profile, auth cookie, Open VSX and explicit project folder", () => {
    const context = {
      socket: "/tmp/anw-1234/s",
      profile: "/private/profile/code-server",
      runtime: "/private/runtime/code-server",
      secret: "per-launch-secret-1",
      project: "/Users/example/Projects/my-app",
    };
    const args = codeServer.run.args(context);
    expect(args).toContain("--socket");
    expect(args).toContain(context.socket);
    expect(args).toContain("--socket-mode");
    expect(args).toContain("0600");
    expect(args).toContain("--session-socket");
    expect(args).toContain("/tmp/anw-1234/ipc.sock");
    expect(args).toContain("--auth");
    expect(args).toContain("password");
    expect(args).toContain("--user-data-dir");
    expect(args).toContain("/private/profile/code-server/user-data");
    expect(args).toContain("--extensions-dir");
    expect(args).toContain("/private/profile/code-server/extensions");
    expect(args).toContain("--config");
    expect(args).toContain("/private/profile/code-server/config/config.yaml");
    expect(args).toContain("--disable-telemetry");
    expect(args).toContain("--disable-update-check");
    expect(args).toContain("--disable-getting-started-override");
    expect(args).toContain("--disable-proxy");
    expect(args).toContain("--ignore-last-opened");
    expect(args).toContain("--app-name");
    expect(args).toContain("VS Code (OSS)");
    expect(args.at(-1)).toBe(context.project);

    const noFolderContext = {
      socket: context.socket,
      profile: context.profile,
      runtime: context.runtime,
      secret: context.secret,
    };
    const noFolderArgs = codeServer.run.args(noFolderContext);
    expect(noFolderArgs).toContain("--ignore-last-opened");
    expect(noFolderArgs).toContain("VS Code (OSS)");
    expect(noFolderArgs.at(-1)).toBe("VS Code (OSS)");

    const env = codeServer.run.env?.(context);
    const expectedHash = codeServerSessionHash(context.secret);
    expect(env?.HASHED_PASSWORD).toBe(expectedHash);
    expect(env?.HASHED_PASSWORD).toMatch(/^[a-f0-9]{64}$/);
    expect(env?.HASHED_PASSWORD).not.toContain("$argon");
    expect(codeServerSessionHash("per-launch-secret-2")).not.toBe(expectedHash);
    expect(env?.DO_NOT_TRACK).toBe("1");

    const gallery = JSON.parse(env?.EXTENSIONS_GALLERY ?? "{}");
    expect(gallery).toEqual(OPEN_VSX_GALLERY);
    expect(JSON.stringify(gallery)).not.toMatch(/visualstudio\.com|microsoft\.com/i);

    expect(codeServer.run.upstreamHeaders?.(context)).toEqual({
      cookie: `${CODE_SERVER_SESSION_COOKIE}=${expectedHash}`,
    });
    expect(codeServer.run.hiddenCookies).toEqual([CODE_SERVER_SESSION_COOKIE]);
    expect(codeServer.run.startPath?.(context)).toBe(
      `/?folder=${encodeURIComponent(context.project)}`,
    );
    expect(
      codeServer.run.startPath?.({
        socket: context.socket,
        profile: context.profile,
        runtime: context.runtime,
        secret: context.secret,
      }),
    ).toBe("/");
    expect(codeServer.run.websockets).toBe(true);
    expect(codeServer.run.ready).toBe("/healthz");
  });

  it("limits guest extra reach to real Open VSX and same-origin blob workers", () => {
    expect(codeServer.guest).toEqual({
      allowedReadOrigins: ["https://open-vsx.org"],
      blobUrls: true,
      allowBlobExport: expect.any(Function),
    });
  });

  function workbenchPage(marker: string) {
    const frame = document.createElement("iframe");
    document.body.append(frame);
    onTestFinished(() => frame.remove());
    const page = frame.contentDocument!;
    page.head.innerHTML = `<style>.monaco-workbench .tab.${marker} { color: red; }</style>`;
    page.body.innerHTML = `<div class="monaco-workbench"><div class="part editor"><div class="tab active"></div><div class="tab ${marker}"></div></div></div>`;
    return page;
  }

  it("checks inactive tabs without starting workbench shutdown", () => {
    const check = new Function("document", "return " + codeServerWindow.checkDirty);
    expect(check(document.implementation.createHTMLDocument())).toBeNull();
    const page = workbenchPage("dirty");
    expect(check(page)).toBe(true);
    page.querySelector(".dirty")!.classList.remove("dirty");
    expect(check(page)).toBe(false);
  });

  it("returns unknown when tabs remain but the dirty marker has changed", () => {
    const check = new Function("document", "return " + codeServerWindow.checkDirty);
    const page = workbenchPage("modified");
    page.head.insertAdjacentHTML("beforeend", "<style>.other .tab.dirty { color: red; }</style>");
    expect(check(page)).toBeNull();
  });

  it("ships independent starter mods with gateway-safe ids and valid JS", () => {
    expect(codeServer.mods?.map((mod) => mod.id)).toEqual([
      "ask-selection",
      "route-comments",
      "modern-workbench",
      "vertical-tabs",
    ]);
    for (const mod of codeServer.mods ?? []) {
      expect(mod.id).toMatch(/^[a-z0-9-]+$/);
      expect(mod.name.length).toBeGreaterThan(0);
      expect(mod.description.length).toBeGreaterThan(0);
      expect(mod.script || mod.style || mod.prepare).toBeTruthy();
      if (mod.script) {
        expect(() => new Function(mod.script!)).not.toThrow();
      }
    }
  });

  it("adds a selection-only extension to the existing profile and removes only its own entry", async () => {
    const profile = await makeTempDir("code-oss-");
    const extensions = NodePath.join(profile, "extensions");
    const index = NodePath.join(extensions, "extensions.json");
    const dir = NodePath.join(extensions, "agent-native.ask-selection");
    const other = { relativeLocation: "another-extension", metadata: { installedTimestamp: 1 } };
    await NodeFSP.mkdir(extensions);
    await NodeFSP.writeFile(index, JSON.stringify([other]));
    const prepare = codeServer.mods?.find((mod) => mod.id === "ask-selection")?.prepare;
    if (!prepare) throw new Error("Missing selection extension");
    await prepare(profile, true);
    await prepare(profile, true);
    expect(JSON.parse(await NodeFSP.readFile(index, "utf8"))).toEqual([
      other,
      expect.objectContaining({ relativeLocation: "agent-native.ask-selection" }),
    ]);
    const { contributes } = JSON.parse(
      await NodeFSP.readFile(NodePath.join(dir, "package.json"), "utf8"),
    );
    for (const menu of ["editor/context", "commandPalette"]) {
      expect(contributes.menus[menu]).toMatchObject([
        { command: contributes.commands[0].command, when: "editorHasSelection" },
      ]);
    }
    const writeText = vi.fn();
    const registerTextEditorCommand = vi.fn();
    const vscode = {
      commands: { registerTextEditorCommand },
      env: { clipboard: { writeText } },
      window: { setStatusBarMessage: vi.fn() },
    };
    const script = await NodeFSP.readFile(NodePath.join(dir, "extension.js"), "utf8");
    new Function("require", "exports", script + "\nexports.activate({ subscriptions: [] });")(
      (name: string) => (name === "vscode" ? vscode : NodePath),
      {},
    );
    const run = registerTextEditorCommand.mock.calls[0]![1];
    const document = {
      fileName: "/private/src/a.ts",
      getText: (range: { text: string }) => range.text,
    };
    await run({ document, selections: [{ isEmpty: true }] });
    expect(writeText).not.toHaveBeenCalled();
    await run({ document, selections: [{ text: "  const x = 2;" }, { text: "  return x;" }] });
    expect(writeText).toHaveBeenCalledExactlyOnceWith(
      "In a.ts:\n\n```\n  const x = 2;\n  return x;\n```\n",
    );
    const route = codeServer.mods?.find((mod) => mod.id === "route-comments")?.prepare;
    if (!route) throw new Error("Missing Route comments extension");
    await route(profile, true);
    await route(profile, true);
    await prepare(profile, false);
    expect(JSON.parse(await NodeFSP.readFile(index, "utf8"))).toEqual([
      other,
      expect.objectContaining({ relativeLocation: "agent-native.route-comments" }),
    ]);
    await route(profile, false);
    await expect(
      NodeFSP.stat(NodePath.join(extensions, "agent-native.route-comments")),
    ).rejects.toMatchObject({ code: "ENOENT" });
    expect(JSON.parse(await NodeFSP.readFile(index, "utf8"))).toEqual([other]);
    await expect(NodeFSP.stat(dir)).rejects.toMatchObject({ code: "ENOENT" });
  });
});

describe("Vertical Tabs", () => {
  afterEach(() => {
    window.dispatchEvent(new Event("pagehide"));
    document.body.replaceChildren();
    localStorage.clear();
  });

  function mount() {
    document.body.innerHTML = `
      <div class="monaco-workbench vs">
        <div class="part activitybar"><div class="content"><div class="composite-bar">
          <button class="action-item checked">Explorer</button>
        </div></div></div>
        <div class="part sidebar"></div>
        <div class="part editor">
          ${["orbit.ts", "planets.ts"]
            .map(
              (file, index) => `
            <div class="editor-group-container ${index === 0 ? "active" : ""}">
              <div class="title tabs"><div class="tabs-and-actions-container">
                <div class="monaco-scrollable-element"><div class="tabs-container">
                  <div class="tab active" aria-selected="true">
                    <span class="label-name">${file}</span>
                    <div class="tab-actions"><button class="action-label">Close</button></div>
                  </div>
                </div></div>
                <div class="editor-actions"></div>
              </div></div>
            </div>`,
            )
            .join("")}
        </div>
      </div>`;
    for (const panel of document.querySelectorAll(".part.sidebar, .part.activitybar")) {
      panel.getBoundingClientRect = () => new DOMRect(0, 0, 240, 720);
    }
    const script = codeServer.mods?.find((mod) => mod.id === "vertical-tabs")?.script;
    if (!script) throw new Error("Missing Vertical Tabs");
    new Function(script)();
    return document.querySelector<HTMLElement>(".monaco-workbench .an-vt-rail")!;
  }

  it("filters across groups and delegates activation and close to the corresponding native tab", () => {
    const rail = mount();
    const nativeTabs = document.querySelectorAll(".tabs-container .tab");
    const activate = vi.fn();
    const close = vi.fn();
    nativeTabs[1]!.addEventListener("mousedown", activate);
    nativeTabs[1]!.querySelector("button")!.addEventListener("click", close);
    const filter = rail.querySelector("input")!;
    filter.value = "Planet";
    filter.dispatchEvent(new Event("input"));
    expect(rail.querySelectorAll('[role="tab"]')).toHaveLength(1);
    rail.querySelector<HTMLElement>('[role="tab"]')!.click();
    expect(activate).toHaveBeenCalledOnce();
    rail.querySelector<HTMLButtonElement>(".an-vt-close-btn")!.click();
    expect(close).toHaveBeenCalledOnce();
  });

  it("restores horizontal tabs on dismissal, native navigation and teardown", () => {
    const rail = mount();
    const root = document.documentElement;
    const toggle = () => {
      const key = new KeyboardEvent("keydown", {
        code: "KeyV",
        altKey: true,
        shiftKey: true,
        cancelable: true,
      });
      window.dispatchEvent(key);
      expect(key.defaultPrevented).toBe(true);
    };
    expect(root.dataset.anVtHideHorizontal).toBe("1");
    rail.querySelector<HTMLButtonElement>('[data-an-vt-action="close-rail"]')!.click();
    expect(rail.hidden).toBe(true);
    expect(root.dataset.anVtHideHorizontal).toBeUndefined();
    expect(document.querySelector(".an-vt-group-bar")).toBeNull();
    toggle();
    expect(rail.hidden).toBe(false);
    expect(document.querySelectorAll(".an-vt-group-bar")).toHaveLength(2);
    document.querySelector<HTMLButtonElement>(".composite-bar button")!.click();
    expect(rail.hidden).toBe(true);
    expect(root.dataset.anVtHideHorizontal).toBeUndefined();
    toggle();
    window.dispatchEvent(new Event("pagehide"));
    expect(root.dataset.anVtHideHorizontal).toBeUndefined();
    expect(document.querySelector(".an-vt-group-bar, .an-vt-activity-btn, .an-vt-rail")).toBeNull();
    expect(document.querySelectorAll(".editor-actions")).toHaveLength(2);
  });
});

describe("codeServerProject store", () => {
  it("never exposes any folder automatically before an explicit pick", async () => {
    const root = await makeTempDir("code-oss-root-");
    const pick = vi.fn(async () => undefined);
    const store = createCodeServerProjectStore(root, pick);
    expect(await store.current()).toBeUndefined();
    expect(pick).not.toHaveBeenCalled();
  });

  it("rejects home directory, system roots, symlinks to excluded directories, relative paths and files", async () => {
    const fakeHome = await makeTempDir("code-oss-home-");
    const file = NodePath.join(fakeHome, "README.md");
    const linkToHome = NodePath.join(fakeHome, "home-link");
    const linkToTmp = NodePath.join(fakeHome, "tmp-link");
    await NodeFSP.writeFile(file, "hello");
    await NodeFSP.symlink(fakeHome, linkToHome);
    await NodeFSP.symlink("/tmp", linkToTmp);

    await expect(validateProjectFolder("/", fakeHome)).rejects.toThrow(/specific project folder/i);
    await expect(validateProjectFolder("/Users", fakeHome)).rejects.toThrow(
      /specific project folder/i,
    );
    await expect(validateProjectFolder("/Users/", fakeHome)).rejects.toThrow(
      /specific project folder/i,
    );
    await expect(validateProjectFolder(fakeHome, fakeHome)).rejects.toThrow(
      /specific project folder/i,
    );
    await expect(validateProjectFolder(linkToHome, fakeHome)).rejects.toThrow(
      /specific project folder/i,
    );
    await expect(validateProjectFolder(linkToTmp, fakeHome)).rejects.toThrow(
      /specific project folder/i,
    );
    await expect(validateProjectFolder("relative/path", fakeHome)).rejects.toThrow(/absolute/i);
    await expect(validateProjectFolder(file, fakeHome)).rejects.toThrow(/not a file/i);
  });

  it("reports a clean message when the picked folder vanishes before validation", async () => {
    const fakeHome = await makeTempDir("code-oss-gone-home-");
    const gone = NodePath.join(fakeHome, "gone");
    await NodeFSP.mkdir(gone);
    const store = createCodeServerProjectStore(
      await makeTempDir("code-oss-gone-root-"),
      async () => {
        await NodeFSP.rm(gone, { recursive: true });
        return gone;
      },
      fakeHome,
    );
    await expect(store.pick()).rejects.toThrow(
      "That folder no longer exists. Choose another folder.",
    );
    await expect(validateProjectFolder(gone, fakeHome)).rejects.not.toThrow(/ENOENT/);
  });

  it("persists a picked project, handles cancel cleanly, and supports switch/clear", async () => {
    const root = await makeTempDir("code-oss-store-");
    const fakeHome = await makeTempDir("code-oss-user-");
    const repoA = NodePath.join(fakeHome, "repo-a");
    const repoB = NodePath.join(fakeHome, "repo-b");
    await NodeFSP.mkdir(repoA);
    await NodeFSP.mkdir(repoB);

    const pick = vi
      .fn<() => Promise<string | undefined>>()
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(repoA)
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(repoB);
    const store = createCodeServerProjectStore(root, pick, fakeHome);

    // First open has no folder and never triggers a picker automatically.
    expect(await store.current()).toBeUndefined();
    expect(pick).not.toHaveBeenCalled();

    // First cancelled explicit pick saves nothing and throws no error.
    expect(await store.pick()).toEqual({ cancelled: true });
    expect(await store.current()).toBeUndefined();

    // First real explicit pick saves and persists for subsequent current() reads.
    const chosenA = await NodeFSP.realpath(repoA);
    expect(await store.pick()).toEqual({ cancelled: false, project: chosenA });
    expect(await store.current()).toBe(chosenA);
    expect(pick).toHaveBeenCalledTimes(2);

    // Cancelled switch preserves existing folder.
    expect(await store.pick()).toEqual({ cancelled: true, project: chosenA });
    expect(await store.current()).toBe(chosenA);

    // Explicit switch replaces folder.
    const chosenB = await NodeFSP.realpath(repoB);
    expect(await store.pick()).toEqual({ cancelled: false, project: chosenB });
    expect(await store.current()).toBe(chosenB);

    // Clear removes the saved choice so subsequent opens launch without a folder.
    await store.clear();
    expect(await store.current()).toBeUndefined();
  });
});

describe("Route comments", () => {
  it("registers only explicit Quick Fix actions for supported comment tags", async () => {
    const { reviewScript } =
      await import("../../../../../agent-native/upstream/packages/mods/desktop/localWeb/codeServerRouteComments.ts");
    const provide = vi.fn();
    const command = vi.fn();
    const api = {
      CodeActionKind: { QuickFix: "quickfix" },
      CodeActionTriggerKind: { Automatic: 2 },
      CodeAction: class {
        readonly title: string;
        readonly kind: string;
        constructor(title: string, kind: string) {
          this.title = title;
          this.kind = kind;
        }
      },
      languages: { registerCodeActionsProvider: provide },
      commands: { registerCommand: command },
      workspace: { registerTextDocumentContentProvider: vi.fn() },
      window: { tabGroups: { onDidChangeTabs: vi.fn() } },
    };
    const activate = new Function(
      "process",
      "require",
      "exports",
      reviewScript + "\nreturn exports.activate;",
    )(
      { env: { AGENT_NATIVE_REVIEW_SOCKET: "test" } },
      (id: string) => (id === "vscode" ? api : {}),
      {},
    );
    activate({ subscriptions: [] });
    const provider = provide.mock.calls[0]![1];
    const actions = (text: string, triggerKind = 1) =>
      provider.provideCodeActions(
        { uri: "file:///test", version: 2, lineAt: () => ({ text }) },
        { start: { line: 4 } },
        { triggerKind },
      );
    for (const [note, title] of [
      ["// @Claude explain", "Claude"],
      ["  # @ChatGPT: simplify", "ChatGPT"],
      ["/* @claude fix this */", "Claude"],
      ["x++; // @chatgpt check", "ChatGPT"],
    ] as const) {
      expect(actions(note, 2)).toBeUndefined();
      expect(actions(note)).toMatchObject([
        {
          title: "Review with " + title,
          kind: "quickfix",
          command: { arguments: ["file:///test", 2, 4] },
        },
      ]);
    }
    for (const text of [
      "@Claude text",
      "// @ClaudeCode test",
      "// @Claude",
      "/* @Claude */",
      "// @Someone fix",
    ])
      expect(actions(text)).toBeUndefined();
    expect(command).toHaveBeenCalledTimes(3);
  });
});
