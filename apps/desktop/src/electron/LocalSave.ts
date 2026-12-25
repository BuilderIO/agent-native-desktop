// oxlint-disable effecttsgo/node-builtin-import -- Electron requires a private download path during will-download.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as Electron from "electron";

type Download = (event: Electron.Event, item: Electron.DownloadItem) => void;
const writeError = "Check that you can write to this folder or choose another location.";

const stagedName = /^\.export-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;

async function cleanOldExports(root: string, now: number) {
  const entries = await NodeFSP.readdir(root, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isFile() || !stagedName.test(entry.name)) continue;
    const path = NodePath.join(root, entry.name);
    const info = await NodeFSP.lstat(path).catch(() => undefined);
    if (info?.isFile() && now - info.mtimeMs > 86_400_000) {
      await NodeFSP.unlink(path).catch(() => {});
    }
  }
}

async function copyNewFile(stage: string, target: string) {
  let created: NodeFS.BigIntStats | undefined;
  try {
    await using file = await NodeFSP.open(target, "wx", 0o600);
    created = await file.stat({ bigint: true });
    await NodeFSP.writeFile(file, NodeFS.createReadStream(stage));
    await file.sync();
  } catch (error) {
    // A failed exclusive open or a replacement during the copy leaves someone else's file.
    if (created) {
      const current = await NodeFSP.lstat(target, { bigint: true }).catch(() => undefined);
      if (current?.dev === created.dev && current.ino === created.ino) {
        await NodeFSP.unlink(target).catch(() => {});
      }
    }
    throw error;
  }
}

async function publish(stage: string, target: string) {
  const existing = await NodeFSP.lstat(target).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return undefined;
  });
  if (existing) {
    if (!existing.isFile()) return "Choose a regular file instead of a folder or a link.";
    await NodeFSP.access(target, NodeFSP.constants.W_OK);
    await NodeFSP.chmod(stage, existing.mode & 0o777);
  }
  try {
    await NodeFSP.rename(stage, target);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    // A save panel can authorize creation of the chosen file without granting folder access.
    if (!existing && (code === "EXDEV" || code === "EPERM" || code === "EACCES")) {
      await copyNewFile(stage, target);
      return;
    }
    if (code !== "EXDEV") throw error;
    const copy = NodePath.join(NodePath.dirname(target), NodePath.basename(stage));
    await NodeFSP.copyFile(stage, copy, NodeFSP.constants.COPYFILE_EXCL);
    try {
      await NodeFSP.rename(copy, target);
    } finally {
      await NodeFSP.unlink(copy).catch(() => {});
    }
  }
}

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
    const finish = (name: string | null, message?: string) => {
      if (message) Electron.dialog.showErrorBox("Could not save the file", message);
      if (!frame.isDestroyed()) frame.send("local-save-result", url, name);
    };
    if (event.defaultPrevented) return finish(null, "This app cannot export that file type.");

    const storage = contents.session.storagePath;
    if (!storage) {
      event.preventDefault();
      return finish(null, writeError);
    }
    const root = NodePath.join(storage, "Local Exports");
    const stage = NodePath.join(root, ".export-" + NodeCrypto.randomUUID());
    const defaultPath = NodePath.basename(item.getFilename());
    const extension = NodePath.extname(defaultPath).slice(1).toLowerCase();
    // Electron needs setSavePath synchronously. Download privately first so the native
    // dialog can run asynchronously and never needs permission to create a sibling folder.
    try {
      NodeFS.mkdirSync(root, { recursive: true, mode: 0o700 });
      item.setSavePath(stage);
    } catch {
      event.preventDefault();
      return finish(null, writeError);
    }
    item.once("done", async (_, state) => {
      const bytes = item.getReceivedBytes();
      const total = item.getTotalBytes();
      try {
        if (state === "cancelled" || frame.isDestroyed()) return finish("");
        if (state !== "completed") return finish(null, "The download was interrupted. Try again.");
        const info = await NodeFSP.stat(stage);
        await cleanOldExports(root, info.mtimeMs).catch(() => {});
        if (bytes <= 0 || bytes !== total || info.size !== bytes) {
          return finish(null, "The app produced an empty or incomplete file. Try exporting again.");
        }
        const options = {
          defaultPath,
          filters: [{ name: extension.toUpperCase(), extensions: [extension] }],
        };
        const owner = Electron.BrowserWindow.fromWebContents(contents);
        const result = owner
          ? await Electron.dialog.showSaveDialog(owner, options)
          : await Electron.dialog.showSaveDialog(options);
        if (result.canceled || !result.filePath) return finish("");
        const problem = await publish(stage, result.filePath);
        if (problem) return finish(null, problem);
        finish(NodePath.basename(result.filePath));
      } catch {
        finish(null, writeError);
      } finally {
        await NodeFSP.unlink(stage).catch(() => {});
      }
    });
  };
}
