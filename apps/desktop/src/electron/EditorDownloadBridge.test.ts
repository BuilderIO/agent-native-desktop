import * as NodeEvents from "node:events";
import { describe, expect, it, vi } from "vite-plus/test";
import {
  attachEditorDownloadBridge,
  formatEditorDownloadDispatchScript,
  parseEditorBlobOriginKey,
  type EditorDownloadFrameLike,
  type EditorDownloadItemLike,
  type EditorDownloadSessionLike,
  type EditorDownloadState,
  type EditorDownloadWebContentsLike,
} from "./EditorDownloadBridge.ts";

class FakeSession extends NodeEvents.EventEmitter implements EditorDownloadSessionLike {}

class FakeDownloadItem extends NodeEvents.EventEmitter implements EditorDownloadItemLike {
  readonly #url: string;
  readonly #savePath?: string;
  constructor(url: string, savePath?: string) {
    super();
    this.#url = url;
    this.#savePath = savePath;
  }
  getURL() {
    return this.#url;
  }
  getSavePath() {
    return this.#savePath ?? "";
  }
  readonly cancel = vi.fn(() => this.finish("cancelled"));
  finish(state: EditorDownloadState) {
    this.emit("done", {}, state);
  }
}

describe("parseEditorBlobOriginKey", () => {
  it("extracts scheme+host for packaged artcraft editor blob URLs on custom schemes", () => {
    expect(parseEditorBlobOriginKey("blob:t3code://figcraft.artcraft.invalid/1234-5678")).toBe(
      "t3code://figcraft.artcraft.invalid",
    );
    expect(
      parseEditorBlobOriginKey("blob:t3code-dev://photocraft.artcraft.invalid/abcd-efgh"),
    ).toBe("t3code-dev://photocraft.artcraft.invalid");
    expect(parseEditorBlobOriginKey("blob:T3CODE://FigCraft.ArtCraft.Invalid/uuid")).toBe(
      "t3code://figcraft.artcraft.invalid",
    );
  });

  it("ignores non-blob URLs and non-artcraft hosts", () => {
    expect(parseEditorBlobOriginKey("t3code://figcraft.artcraft.invalid/file.fig")).toBeUndefined();
    expect(parseEditorBlobOriginKey("https://figcraft.artcraft.invalid/file.fig")).toBeUndefined();
    expect(parseEditorBlobOriginKey("blob:https://example.com/1234")).toBeUndefined();
    expect(parseEditorBlobOriginKey("blob:t3code://app/1234")).toBeUndefined();
    expect(parseEditorBlobOriginKey("blob:not-a-valid-url")).toBeUndefined();
  });
});

describe("attachEditorDownloadBridge", () => {
  it.each(["completed", "cancelled", "interrupted"] as const)(
    "dispatches agentNative.download (%s) only to the matching FigCraft frame without path or data",
    (state) => {
      const session = new FakeSession();
      const detach = attachEditorDownloadBridge(session, () => undefined);
      try {
        const shellExec = vi.fn().mockResolvedValue(undefined);
        const figExec = vi.fn().mockResolvedValue(undefined);
        const photoExec = vi.fn().mockResolvedValue(undefined);

        const frames: EditorDownloadFrameLike[] = [
          { url: "t3code://app/", executeJavaScript: shellExec },
          { url: "t3code://figcraft.artcraft.invalid/index.html", executeJavaScript: figExec },
          { url: "t3code://photocraft.artcraft.invalid/", executeJavaScript: photoExec },
        ];
        const webContents: EditorDownloadWebContentsLike = {
          isDestroyed: () => false,
          mainFrame: { framesInSubtree: frames },
        };

        const blobUrl = "blob:t3code://figcraft.artcraft.invalid/save-rev-1";
        const item = new FakeDownloadItem(blobUrl);
        session.emit("will-download", {}, item, webContents);

        // Must not dispatch before the OS save dialog finishes.
        expect(figExec).not.toHaveBeenCalled();

        item.finish(state);

        expect(shellExec).not.toHaveBeenCalled();
        expect(photoExec).not.toHaveBeenCalled();
        expect(figExec).toHaveBeenCalledTimes(1);
        const dispatchedScript = figExec.mock.calls[0]?.[0] as string;
        expect(dispatchedScript).toBe(formatEditorDownloadDispatchScript({ url: blobUrl, state }));
        expect(dispatchedScript).toContain('"agentNative.download"');
        expect(dispatchedScript).toContain(JSON.stringify({ url: blobUrl, state }));
        expect(dispatchedScript).not.toContain("savePath");
      } finally {
        detach();
      }
    },
  );

  it("routes PhotoCraft blob downloads to the matching PhotoCraft frame on dev schemes", () => {
    const session = new FakeSession();
    const detach = attachEditorDownloadBridge(session, () => undefined);
    try {
      const figExec = vi.fn().mockResolvedValue(undefined);
      const photoExec = vi.fn().mockResolvedValue(undefined);
      const webContents: EditorDownloadWebContentsLike = {
        mainFrame: {
          framesInSubtree: [
            { url: "t3code-dev://figcraft.artcraft.invalid/", executeJavaScript: figExec },
            { url: "t3code-dev://photocraft.artcraft.invalid/", executeJavaScript: photoExec },
          ],
        },
      };
      const blobUrl = "blob:t3code-dev://photocraft.artcraft.invalid/doc-42";
      const item = new FakeDownloadItem(blobUrl);
      session.emit("will-download", {}, item, webContents);
      item.finish("cancelled");

      expect(figExec).not.toHaveBeenCalled();
      expect(photoExec).toHaveBeenCalledTimes(1);
      expect(photoExec).toHaveBeenCalledWith(
        formatEditorDownloadDispatchScript({ url: blobUrl, state: "cancelled" }),
      );
    } finally {
      detach();
    }
  });

  it("ignores non-editor downloads and skips destroyed webContents or frames safely", () => {
    const session = new FakeSession();
    const detach = attachEditorDownloadBridge(session, () => undefined);
    try {
      const activeExec = vi.fn().mockResolvedValue(undefined);
      const destroyedFrameExec = vi.fn().mockResolvedValue(undefined);
      const webContents: EditorDownloadWebContentsLike = {
        isDestroyed: () => false,
        mainFrame: {
          framesInSubtree: [
            {
              url: "t3code://figcraft.artcraft.invalid/",
              isDestroyed: () => true,
              executeJavaScript: destroyedFrameExec,
            },
            {
              url: "t3code://figcraft.artcraft.invalid/",
              isDestroyed: () => false,
              executeJavaScript: activeExec,
            },
          ],
        },
      };

      const nonEditor = new FakeDownloadItem("blob:https://example.com/123");
      session.emit("will-download", {}, nonEditor, webContents);
      nonEditor.finish("completed");
      expect(activeExec).not.toHaveBeenCalled();

      const editorItem = new FakeDownloadItem("blob:t3code://figcraft.artcraft.invalid/999");
      session.emit("will-download", {}, editorItem, webContents);
      editorItem.finish("completed");
      expect(destroyedFrameExec).not.toHaveBeenCalled();
      expect(activeExec).toHaveBeenCalledTimes(1);

      // Destroyed webContents must not throw or dispatch.
      const deadExec = vi.fn().mockResolvedValue(undefined);
      const deadWebContents: EditorDownloadWebContentsLike = {
        isDestroyed: () => true,
        mainFrame: {
          framesInSubtree: [
            { url: "t3code://figcraft.artcraft.invalid/", executeJavaScript: deadExec },
          ],
        },
      };
      const deadItem = new FakeDownloadItem("blob:t3code://figcraft.artcraft.invalid/dead");
      session.emit("will-download", {}, deadItem, deadWebContents);
      deadItem.finish("interrupted");
      expect(deadExec).not.toHaveBeenCalled();
    } finally {
      detach();
    }
  });

  it("unregisters the session listener when detached", () => {
    const session = new FakeSession();
    const detach = attachEditorDownloadBridge(session, () => undefined);
    expect(session.listenerCount("will-download")).toBe(1);
    detach();
    expect(session.listenerCount("will-download")).toBe(0);
  });

  it("passes only the bare file name on completed saves and only to the initiating frame", () => {
    const session = new FakeSession();
    const detach = attachEditorDownloadBridge(session, () => undefined);
    try {
      const activeExec = vi.fn().mockResolvedValue(undefined);
      const siblingExec = vi.fn().mockResolvedValue(undefined);
      const activeFrame: EditorDownloadFrameLike = {
        url: "t3code://gridcraft.artcraft.invalid/index.html",
        executeJavaScript: activeExec,
      };
      const siblingFrame: EditorDownloadFrameLike = {
        url: "t3code://gridcraft.artcraft.invalid/index.html",
        executeJavaScript: siblingExec,
      };
      const webContents: EditorDownloadWebContentsLike = {
        isDestroyed: () => false,
        focusedFrame: activeFrame,
        mainFrame: { framesInSubtree: [siblingFrame, activeFrame] },
      };

      const posixUrl = "blob:t3code://gridcraft.artcraft.invalid/save-posix";
      const posixItem = new FakeDownloadItem(posixUrl, "/tmp/private/folder/Q4 Budget.xlsx");
      session.emit("will-download", {}, posixItem, webContents);
      posixItem.finish("completed");

      expect(siblingExec).not.toHaveBeenCalled();
      expect(activeExec).toHaveBeenCalledTimes(1);
      const posixScript = activeExec.mock.calls[0]?.[0] as string;
      expect(posixScript).toBe(
        formatEditorDownloadDispatchScript({
          url: posixUrl,
          state: "completed",
          name: "Q4 Budget.xlsx",
        }),
      );
      expect(posixScript).toContain(`"name":"Q4 Budget.xlsx"`);
      expect(posixScript).not.toContain("/tmp/");
      expect(posixScript).not.toContain("private");

      activeExec.mockClear();
      const winUrl = "blob:t3code://gridcraft.artcraft.invalid/save-win";
      const winItem = new FakeDownloadItem(winUrl, "C:\\Users\\example\\Docs\\Report.xlsx");
      session.emit("will-download", {}, winItem, webContents);
      winItem.finish("completed");

      expect(siblingExec).not.toHaveBeenCalled();
      expect(activeExec).toHaveBeenCalledTimes(1);
      const winScript = activeExec.mock.calls[0]?.[0] as string;
      expect(winScript).toContain(`"name":"Report.xlsx"`);
      expect(winScript).not.toContain("C:");
      expect(winScript).not.toContain("Docs");
    } finally {
      detach();
    }
  });

  it.each(["cancelled", "interrupted"] as const)(
    "omits the file name when a save is %s even if getSavePath is set",
    (state) => {
      const session = new FakeSession();
      const detach = attachEditorDownloadBridge(session, () => undefined);
      try {
        const activeExec = vi.fn().mockResolvedValue(undefined);
        const activeFrame: EditorDownloadFrameLike = {
          url: "t3code://gridcraft.artcraft.invalid/",
          executeJavaScript: activeExec,
        };
        const webContents: EditorDownloadWebContentsLike = {
          focusedFrame: activeFrame,
          mainFrame: { framesInSubtree: [activeFrame] },
        };
        const blobUrl = `blob:t3code://gridcraft.artcraft.invalid/save-${state}`;
        const item = new FakeDownloadItem(blobUrl, "/tmp/folder/Budget.xlsx");
        session.emit("will-download", {}, item, webContents);
        item.finish(state);

        expect(activeExec).toHaveBeenCalledTimes(1);
        const script = activeExec.mock.calls[0]?.[0] as string;
        expect(script).toBe(formatEditorDownloadDispatchScript({ url: blobUrl, state }));
        expect(script).not.toContain("Budget.xlsx");
        expect(script).not.toContain(`"name"`);
      } finally {
        detach();
      }
    },
  );

  it("drops the completion if the initiating frame navigates away or is destroyed before done", () => {
    const session = new FakeSession();
    const detach = attachEditorDownloadBridge(session, () => undefined);
    try {
      const activeExec = vi.fn().mockResolvedValue(undefined);
      const siblingExec = vi.fn().mockResolvedValue(undefined);
      let destroyed = false;
      const activeFrame = {
        url: "t3code://gridcraft.artcraft.invalid/",
        isDestroyed: () => destroyed,
        executeJavaScript: activeExec,
      };
      const siblingFrame: EditorDownloadFrameLike = {
        url: "t3code://gridcraft.artcraft.invalid/",
        executeJavaScript: siblingExec,
      };
      const webContents: EditorDownloadWebContentsLike = {
        focusedFrame: activeFrame,
        mainFrame: { framesInSubtree: [siblingFrame, activeFrame] },
      };

      const navItem = new FakeDownloadItem(
        "blob:t3code://gridcraft.artcraft.invalid/nav",
        "/tmp/Nav.xlsx",
      );
      session.emit("will-download", {}, navItem, webContents);
      activeFrame.url = "https://example.com/";
      navItem.finish("completed");
      expect(activeExec).not.toHaveBeenCalled();
      expect(siblingExec).not.toHaveBeenCalled();

      activeFrame.url = "t3code://gridcraft.artcraft.invalid/";
      const deadItem = new FakeDownloadItem(
        "blob:t3code://gridcraft.artcraft.invalid/dead",
        "/tmp/Dead.xlsx",
      );
      session.emit("will-download", {}, deadItem, webContents);
      destroyed = true;
      deadItem.finish("completed");
      expect(activeExec).not.toHaveBeenCalled();
      expect(siblingExec).not.toHaveBeenCalled();
    } finally {
      detach();
    }
  });

  it("never leaks a saved file name across multiple sibling frames when focusedFrame is absent", () => {
    const session = new FakeSession();
    const detach = attachEditorDownloadBridge(session, () => undefined);
    try {
      const execA = vi.fn().mockResolvedValue(undefined);
      const execB = vi.fn().mockResolvedValue(undefined);
      const webContents: EditorDownloadWebContentsLike = {
        mainFrame: {
          framesInSubtree: [
            { url: "t3code://gridcraft.artcraft.invalid/a", executeJavaScript: execA },
            { url: "t3code://gridcraft.artcraft.invalid/b", executeJavaScript: execB },
          ],
        },
      };
      const blobUrl = "blob:t3code://gridcraft.artcraft.invalid/multi";
      const item = new FakeDownloadItem(blobUrl, "/tmp/Secret.xlsx");
      session.emit("will-download", {}, item, webContents);
      item.finish("completed");

      expect(execA).toHaveBeenCalledTimes(1);
      expect(execB).toHaveBeenCalledTimes(1);
      expect(execA.mock.calls[0]?.[0]).toBe(
        formatEditorDownloadDispatchScript({ url: blobUrl, state: "completed" }),
      );
      expect(execB.mock.calls[0]?.[0]).toBe(
        formatEditorDownloadDispatchScript({ url: blobUrl, state: "completed" }),
      );
      expect(execA.mock.calls[0]?.[0]).not.toContain("Secret.xlsx");
    } finally {
      detach();
    }
  });
});

it.each([
  ["https://excalidraw.com/", "image/png", "PNG"],
  ["t3code://excalidraw.artcraft.invalid/", "image/svg+xml", "SVG"],
])(
  "reports actual image export outcomes only to the originating drawing frame %s",
  (url, mime, format) => {
    const session = new FakeSession();
    const detach = attachEditorDownloadBridge(session, () => undefined);
    const frame = { url, executeJavaScript: vi.fn().mockResolvedValue(true) };
    const sibling = { url, executeJavaScript: vi.fn().mockResolvedValue(true) };
    const contents = { focusedFrame: frame, mainFrame: { framesInSubtree: [sibling, frame] } };
    const begin = (source = url) => {
      const item = Object.assign(new FakeDownloadItem("blob:" + source + "export-id"), {
        getMimeType: () => mime,
      });
      session.emit("will-download", {}, item, contents);
      return item;
    };
    for (const state of ["completed", "cancelled", "interrupted"] as const) {
      frame.executeJavaScript.mockClear();
      const item = begin();
      expect(frame.executeJavaScript).not.toHaveBeenCalled();
      item.finish(state);
      const script = frame.executeJavaScript.mock.calls[0]?.[0];
      expect(script).toContain("agentNative.imageExport");
      expect(script).toContain(JSON.stringify({ format, state }));
      expect(script).not.toContain("export-id");
      expect(sibling.executeJavaScript).not.toHaveBeenCalled();
    }
    frame.executeJavaScript.mockClear();
    begin("https://example.com/").finish("completed");
    const pending = begin();
    frame.url = "https://example.com/";
    pending.finish("completed");
    expect(frame.executeJavaScript).not.toHaveBeenCalled();
    detach();
  },
);

describe("downloads from windows kept out of sight", () => {
  const window = (state: { focusable?: boolean; visible?: boolean; minimized?: boolean }) => ({
    isFocusable: () => state.focusable ?? true,
    isVisible: () => state.visible ?? true,
    isMinimized: () => state.minimized ?? false,
  });
  const save = (owner: ReturnType<typeof window>) => {
    const session = new FakeSession();
    const figExec = vi.fn().mockResolvedValue(undefined);
    const webContents: EditorDownloadWebContentsLike = {
      isDestroyed: () => false,
      mainFrame: {
        framesInSubtree: [
          { url: "t3code://figcraft.artcraft.invalid/index.html", executeJavaScript: figExec },
        ],
      },
    };
    const windowFor = vi.fn(() => owner);
    const detach = attachEditorDownloadBridge(session, windowFor);
    const item = new FakeDownloadItem("blob:t3code://figcraft.artcraft.invalid/save-1");
    session.emit("will-download", {}, item, webContents);
    detach();
    expect(windowFor).toHaveBeenCalledWith(webContents);
    return { item, figExec };
  };

  it.each([
    ["hidden and not minimized", window({ visible: false })],
    ["not focusable", window({ focusable: false })],
  ])("cancels a save from a %s window so no Save As sheet brings it on screen", (_name, owner) => {
    const { item, figExec } = save(owner);
    expect(item.cancel).toHaveBeenCalledOnce();
    expect(figExec.mock.calls[0]?.[0]).toContain(`"state":"cancelled"`);
  });

  it.each([
    ["visible", window({})],
    ["minimized and focusable", window({ visible: false, minimized: true })],
  ])("leaves a save from a %s window to the Save As sheet", (_name, owner) => {
    const { item, figExec } = save(owner);
    expect(item.cancel).not.toHaveBeenCalled();
    expect(figExec).not.toHaveBeenCalled();
    item.finish("completed");
    expect(figExec.mock.calls[0]?.[0]).toContain(`"state":"completed"`);
  });
});
