import { describe, expect, it, vi } from "vite-plus/test";
import { makeWorkspaceFileDropHandlers, splitTransferredFiles } from "./workspaceFileDrop";

describe("splitTransferredFiles", () => {
  it("separates copied folders from files before attachment validation", () => {
    const folder = new File([], "photos.png");
    const emptyFile = new File([], "empty.txt");
    const image = new File(["image"], "photo.png", { type: "image/png" });

    expect(
      splitTransferredFiles({
        files: [folder, emptyFile, image],
        items: [
          {
            kind: "string",
            getAsFile: () => null,
            webkitGetAsEntry: () => null,
          },
          {
            kind: "file",
            getAsFile: () => folder,
            webkitGetAsEntry: () => ({ isDirectory: true }),
          },
          {
            kind: "file",
            getAsFile: () => emptyFile,
            webkitGetAsEntry: () => ({ isDirectory: false }),
          },
          {
            kind: "file",
            getAsFile: () => image,
            webkitGetAsEntry: () => null,
          },
        ],
      }),
    ).toEqual({ files: [emptyFile, image], folders: [folder], unreadyImages: 0 });
  });

  it("ignores clipboard file items that cannot provide a file", () => {
    expect(
      splitTransferredFiles({
        files: [],
        items: [
          {
            kind: "file",
            getAsFile: () => null,
            webkitGetAsEntry: () => ({ isDirectory: true }),
          },
          {
            kind: "file",
            type: "image/png",
            getAsFile: () => null,
            webkitGetAsEntry: () => null,
          },
        ],
      }),
    ).toEqual({ files: [], folders: [], unreadyImages: 1 });
  });
});

describe("makeWorkspaceFileDropHandlers", () => {
  const makeEvent = (overrides: {
    types: string[];
    data?: Record<string, string>;
    files?: File[];
    editable?: boolean;
  }) => {
    const preventDefault = vi.fn();
    const dataTransfer = {
      types: overrides.types,
      files: overrides.files ?? [],
      dropEffect: "none",
      getData: (format: string) => overrides.data?.[format] ?? "",
    };
    return {
      dataTransfer,
      relatedTarget: null,
      target: { closest: () => (overrides.editable ? {} : null) },
      currentTarget: { contains: () => false },
      preventDefault,
    };
  };

  it("forwards dropped text/uri-list payloads to onUriDrop without activating the file overlay", () => {
    const setDragActive = vi.fn();
    const addFiles = vi.fn();
    const addFolders = vi.fn();
    const onUriDrop = vi.fn(() => true);
    const handlers = makeWorkspaceFileDropHandlers({
      setDragActive,
      addFiles,
      addFolders,
      onUriDrop,
    });

    const dragOver = makeEvent({ types: ["text/uri-list", "text/plain"] });
    handlers.onDragOver(dragOver);
    expect(dragOver.preventDefault).toHaveBeenCalledTimes(1);
    expect(dragOver.dataTransfer.dropEffect).toBe("copy");
    expect(setDragActive).not.toHaveBeenCalled();

    const drop = makeEvent({
      types: ["text/uri-list", "text/plain"],
      data: {
        "text/uri-list": "https://labs.agent-native.com/mail-2/home?thread=t1",
        "text/plain": "Subject line",
      },
    });
    handlers.onDrop(drop);
    expect(onUriDrop).toHaveBeenCalledWith(
      "https://labs.agent-native.com/mail-2/home?thread=t1",
      "Subject line",
    );
    expect(drop.preventDefault).toHaveBeenCalledTimes(1);
    expect(addFiles).not.toHaveBeenCalled();
  });

  it("still cancels the browser's navigation when onUriDrop declines a non-app URL", () => {
    const handlers = makeWorkspaceFileDropHandlers({
      setDragActive: vi.fn(),
      addFiles: vi.fn(),
      addFolders: vi.fn(),
      onUriDrop: () => false,
    });
    const drop = makeEvent({
      types: ["text/uri-list"],
      data: { "text/uri-list": "https://example.com/unrelated" },
    });
    handlers.onDrop(drop);
    expect(drop.preventDefault).toHaveBeenCalled();

    // Dropped on the editor, an ordinary link still inserts as text.
    const intoEditor = makeEvent({
      types: ["text/uri-list"],
      data: { "text/uri-list": "https://example.com/unrelated" },
      editable: true,
    });
    handlers.onDrop(intoEditor);
    expect(intoEditor.preventDefault).not.toHaveBeenCalled();
  });
});
