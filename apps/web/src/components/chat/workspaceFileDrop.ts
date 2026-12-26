interface WorkspaceFileDragEvent {
  readonly target?: unknown;
  readonly dataTransfer: {
    readonly types: ReadonlyArray<string>;
    readonly files: Iterable<File>;
    readonly items?: Iterable<{
      readonly kind: string;
      readonly type?: string;
      getAsFile(): File | null;
      webkitGetAsEntry(): { readonly isDirectory: boolean } | null;
    }>;
    getData?(format: string): string;
    dropEffect: string;
  };
  readonly relatedTarget: EventTarget | null;
  readonly currentTarget: {
    contains(target: Node | null): boolean;
  };
  preventDefault(): void;
}

interface WorkspaceFileDropHost {
  setDragActive(active: boolean): void;
  addFiles(files: File[]): void;
  addFolders(folders: File[]): void;
  onUriDrop?(uriList: string, plainText: string): boolean;
  onUnreadyImages?: (count: number) => void;
}

function isFileDrag(event: WorkspaceFileDragEvent): boolean {
  return event.dataTransfer.types.includes("Files");
}

function isUriDrag(event: WorkspaceFileDragEvent, host: WorkspaceFileDropHost): boolean {
  return host.onUriDrop !== undefined && event.dataTransfer.types.includes("text/uri-list");
}

function movedWithinDropTarget(event: WorkspaceFileDragEvent): boolean {
  return event.relatedTarget !== null && event.currentTarget.contains(event.relatedTarget as Node);
}

export function splitTransferredFiles(
  dataTransfer: Pick<WorkspaceFileDragEvent["dataTransfer"], "files" | "items">,
): {
  files: File[];
  folders: File[];
  /** Image items with no file yet, as Chromium offers a Universal Clipboard photo still on its way. */
  unreadyImages: number;
} {
  if (dataTransfer.items === undefined)
    return { files: Array.from(dataTransfer.files), folders: [], unreadyImages: 0 };

  const files: File[] = [];
  const folders: File[] = [];
  let unreadyImages = 0;
  for (const item of dataTransfer.items) {
    if (item.kind !== "file") continue;
    const file = item.getAsFile();
    if (file === null) {
      if (item.type?.toLowerCase().startsWith("image/")) unreadyImages += 1;
      continue;
    }
    if (item.webkitGetAsEntry()?.isDirectory === true) {
      folders.push(file);
    } else {
      files.push(file);
    }
  }
  return { files, folders, unreadyImages };
}

export function makeWorkspaceFileDropHandlers(host: WorkspaceFileDropHost) {
  return {
    onDragEnter(event: WorkspaceFileDragEvent) {
      if (isFileDrag(event)) {
        event.preventDefault();
        if (movedWithinDropTarget(event)) return;
        host.setDragActive(true);
        return;
      }
      if (isUriDrag(event, host)) {
        event.preventDefault();
      }
    },
    onDragOver(event: WorkspaceFileDragEvent) {
      if (isFileDrag(event)) {
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
        host.setDragActive(true);
        return;
      }
      if (isUriDrag(event, host)) {
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
      }
    },
    onDragLeave(event: WorkspaceFileDragEvent) {
      if (!isFileDrag(event)) return;
      event.preventDefault();
      if (movedWithinDropTarget(event)) return;
      host.setDragActive(false);
    },
    onDrop(event: WorkspaceFileDragEvent) {
      if (isFileDrag(event)) {
        event.preventDefault();
        host.setDragActive(false);
        const { files, folders, unreadyImages } = splitTransferredFiles(event.dataTransfer);
        if (files.length > 0) host.addFiles(files);
        if (folders.length > 0) host.addFolders(folders);
        if (unreadyImages > 0) host.onUnreadyImages?.(unreadyImages);
        return;
      }
      if (isUriDrag(event, host)) {
        const uriList = event.dataTransfer.getData?.("text/uri-list") ?? "";
        const plainText = event.dataTransfer.getData?.("text/plain") ?? "";
        // A URL that isn't an app item still drops as link text into an editable field; anywhere
        // else drag-over accepted it, so the browser must not navigate away from the draft.
        const consumed = host.onUriDrop?.(uriList, plainText) ?? false;
        const target = event.target;
        const intoEditable =
          typeof target === "object" &&
          target !== null &&
          "closest" in target &&
          typeof target.closest === "function" &&
          target.closest('[contenteditable="true"], textarea, input') != null;
        if (consumed || !intoEditable) event.preventDefault();
      }
    },
  };
}
