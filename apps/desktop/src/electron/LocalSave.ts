// oxlint-disable effecttsgo/node-builtin-import -- Electron needs the intermediate path synchronously during will-download.
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as Electron from "electron";

type Download = (event: Electron.Event, item: Electron.DownloadItem) => void;

// Electron uses the chosen path as its intermediate file too. Give it a private sibling
// instead, and publish only a complete download with a single rename on the same volume.
export function localSave(check: Download) {
  return (
    event: Electron.Event,
    item: Electron.DownloadItem,
    contents: Electron.WebContents,
    frame: Electron.WebFrameMain | null,
  ) => {
    if (!frame || frame.isDestroyed() || frame !== contents.mainFrame) {
      event.preventDefault();
      return;
    }
    const url = item.getURL();
    if (!url.startsWith("blob:" + frame.origin + "/")) {
      event.preventDefault();
      return;
    }
    check(event, item);
    const finish = (name: string | null) => {
      if (name === null) {
        Electron.dialog.showErrorBox("Could not save the file", "Try saving in another folder.");
      }
      if (!frame.isDestroyed()) frame.send("local-save-result", url, name);
    };
    if (event.defaultPrevented) return finish(null);

    let folder: string | undefined;
    try {
      const options = { defaultPath: NodePath.basename(item.getFilename()) };
      const owner = Electron.BrowserWindow.fromWebContents(contents);
      const target = owner
        ? Electron.dialog.showSaveDialogSync(owner, options)
        : Electron.dialog.showSaveDialogSync(options);
      if (!target) {
        event.preventDefault();
        finish("");
        return;
      }
      folder = NodeFS.mkdtempSync(NodePath.join(NodePath.dirname(target), ".export-"));
      const stage = NodePath.join(folder, "download");
      item.setSavePath(stage);
      item.once("done", async (_, state) => {
        const bytes = item.getReceivedBytes();
        const total = item.getTotalBytes();
        try {
          if (state === "cancelled") return finish("");
          if (
            state !== "completed" ||
            bytes <= 0 ||
            bytes !== total ||
            (await NodeFSP.stat(stage)).size !== bytes
          ) {
            return finish(null);
          }
          const existing = await NodeFSP.lstat(target).catch((error: NodeJS.ErrnoException) => {
            if (error.code !== "ENOENT") throw error;
            return undefined;
          });
          if (existing) {
            if (!existing.isFile()) return finish(null);
            await NodeFSP.access(target, NodeFS.constants.W_OK);
            await NodeFSP.chmod(stage, existing.mode & 0o777);
          }
          await NodeFSP.rename(stage, target);
          finish(NodePath.basename(target));
        } catch {
          finish(null);
        } finally {
          await cleanup(folder);
        }
      });
    } catch {
      event.preventDefault();
      void cleanup(folder);
      finish(null);
    }
  };
}

async function cleanup(folder: string | undefined) {
  if (folder) await NodeFSP.rm(folder, { recursive: true, force: true }).catch(() => {});
}
