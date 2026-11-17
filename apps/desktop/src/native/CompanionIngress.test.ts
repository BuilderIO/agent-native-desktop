import * as NodeEvents from "node:events";
import type * as Electron from "electron";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { CallerContext } from "@agent-native/runtime/core";
const state = vi.hoisted(() => ({ guests: [] as Electron.WebContents[] }));
vi.mock("electron", () => ({ webContents: { getAllWebContents: () => state.guests } }));
import { insertCompanionReturn } from "./CompanionIngress.ts";
const context: CallerContext = {
  connection: {
    authority: "https://beta.clips.agent-native.com",
    workspaceId: "workspace",
    kind: "hosted",
  },
  identity: {
    authority: "https://beta.clips.agent-native.com",
    workspaceId: "workspace",
    principalId: "person",
    epoch: "1",
    revocation: "1",
  },
  environmentId: "environment",
  sessionId: "session",
  threadId: "thread",
  runId: "run",
  target: "desktop",
  generation: "1",
};
const clip = { id: "abc", url: "https://beta.clips.agent-native.com/r/abc", title: "QA test" };
function fixture() {
  const web = Object.assign(new NodeEvents.EventEmitter(), { send: vi.fn() });
  const main = Object.assign(new NodeEvents.EventEmitter(), {
    webContents: web,
    isDestroyed: () => false,
  }) as unknown as Electron.BrowserWindow;
  const guest = Object.assign(new NodeEvents.EventEmitter(), {
    isDestroyed: () => false,
    getType: () => "webview",
    hostWebContents: web,
    getURL: () => "https://beta.clips.agent-native.com/",
    loadURL: vi.fn().mockResolvedValue(undefined),
    executeJavaScript: vi.fn().mockResolvedValue(undefined),
  }) as unknown as Electron.WebContents;
  return {
    main,
    guest,
    web,
    options: {
      resourcesPath: "/unused",
      getWindow: () => main,
      isCurrent: vi.fn().mockResolvedValue(true),
    },
  };
}
beforeEach(() => {
  state.guests = [];
});
describe("companion return navigation", () => {
  it("opens the fixed app before awaiting its guest when Settings closed it", async () => {
    const f = fixture();
    f.web.send.mockImplementation(() => {
      state.guests = [f.guest];
      f.web.emit("did-attach-webview", {}, f.guest);
    });
    await insertCompanionReturn(f.options, context, clip, new AbortController().signal);
    expect(f.web.send).toHaveBeenCalledExactlyOnceWith("desktop:native-open-app", "clips");
    expect(f.guest.executeJavaScript).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining(`history.pushState(null, "", ${JSON.stringify(clip.url)})`),
    );
    expect(f.guest.loadURL).not.toHaveBeenCalled();
  });
  it("rechecks scope after navigation before inserting the private link", async () => {
    const f = fixture();
    f.options.isCurrent.mockResolvedValueOnce(true).mockResolvedValue(false);
    f.web.send.mockImplementation(() => {
      state.guests = [f.guest];
      f.web.emit("did-attach-webview", {}, f.guest);
    });
    await expect(
      insertCompanionReturn(f.options, context, clip, new AbortController().signal),
    ).rejects.toThrow("scope revoked");
    expect(f.guest.loadURL).not.toHaveBeenCalled();
    expect(f.guest.executeJavaScript).not.toHaveBeenCalled();
  });
  it("cancels its guest wait without loading a private URL", async () => {
    const f = fixture();
    const abort = new AbortController();
    f.web.send.mockImplementation(() => abort.abort());
    await expect(insertCompanionReturn(f.options, context, clip, abort.signal)).rejects.toThrow(
      "scope revoked",
    );
    expect(f.guest.loadURL).not.toHaveBeenCalled();
    expect(f.guest.executeJavaScript).not.toHaveBeenCalled();
  });
  it("waits for navigation when the newly attached guest is blank", async () => {
    const f = fixture();
    let url = "about:blank";
    f.guest.getURL = () => url;
    f.web.send.mockImplementation(() => {
      state.guests = [f.guest];
      f.web.emit("did-attach-webview", {}, f.guest);
      queueMicrotask(() => {
        url = "https://beta.clips.agent-native.com/";
        f.guest.emit("did-navigate");
      });
    });
    await insertCompanionReturn(f.options, context, clip, new AbortController().signal);
    expect(f.guest.executeJavaScript).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining(`history.pushState(null, "", ${JSON.stringify(clip.url)})`),
    );
    expect(f.guest.loadURL).not.toHaveBeenCalled();
  });
  it("rejects ambiguous owned guests", async () => {
    const f = fixture();
    f.web.send.mockImplementation(() => {
      state.guests = [f.guest, fixture().guest];
      Object.assign(state.guests[1]!, { hostWebContents: f.web });
    });
    await expect(
      insertCompanionReturn(f.options, context, clip, new AbortController().signal),
    ).rejects.toThrow("Ambiguous");
    expect(f.guest.loadURL).not.toHaveBeenCalled();
    expect(f.guest.executeJavaScript).not.toHaveBeenCalled();
  });
  it("rechecks guest ownership after asynchronous account validation", async () => {
    const f = fixture();
    f.web.send.mockImplementation(() => {
      state.guests = [f.guest];
    });
    f.options.isCurrent.mockResolvedValueOnce(true).mockImplementationOnce(async () => {
      Object.assign(f.guest, { hostWebContents: fixture().web });
      return true;
    });
    await expect(
      insertCompanionReturn(f.options, context, clip, new AbortController().signal),
    ).rejects.toThrow("scope revoked");
    expect(f.guest.loadURL).not.toHaveBeenCalled();
    expect(f.guest.executeJavaScript).not.toHaveBeenCalled();
  });
  it("follows the Clips app path on the shared Labs origin", async () => {
    const f = fixture();
    const labsContext: CallerContext = {
      ...context,
      connection: { ...context.connection, authority: "https://labs.agent-native.com" },
      identity: { ...context.identity, authority: "https://labs.agent-native.com" },
    };
    const labsClip = {
      id: "abc",
      url: "https://labs.agent-native.com/clips/r/abc",
      title: "QA test",
    };
    Object.assign(f.guest, { getURL: () => "https://labs.agent-native.com/clips/library" });
    f.web.send.mockImplementation(() => {
      state.guests = [f.guest];
      f.web.emit("did-attach-webview", {}, f.guest);
    });
    await insertCompanionReturn(f.options, labsContext, labsClip, new AbortController().signal);
    expect(f.guest.executeJavaScript).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining(`history.pushState(null, "", ${JSON.stringify(labsClip.url)})`),
    );
    expect(f.guest.loadURL).not.toHaveBeenCalled();
  });
  it("rejects the companion for an authority that is not a Clips app", async () => {
    const f = fixture();
    const foreign: CallerContext = {
      ...context,
      connection: { ...context.connection, authority: "https://clips.agent-native.com" },
      identity: { ...context.identity, authority: "https://clips.agent-native.com" },
    };
    await expect(
      insertCompanionReturn(f.options, foreign, clip, new AbortController().signal),
    ).rejects.toThrow("scope revoked");
    expect(f.web.send).not.toHaveBeenCalled();
  });
});
