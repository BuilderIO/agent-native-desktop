// oxlint-disable effecttsgo/node-builtin-import -- Electron requires a private download path during will-download.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as Electron from "electron";
import { msg } from "gt-i18n";
import { m } from "../i18n/messages.ts";
import { watchPendingSave } from "../window/UnsavedEditors.ts";
import type { ServerDownload } from "./LocalWebManifest.ts";
import { openSaveWindow } from "./SaveWindow.ts";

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

// An isolated page can trigger downloads without a click. Never queue warnings.
let refusalOpen = false;

export function showDownloadRefusal(contents: Electron.WebContents | null) {
  if (refusalOpen) return;
  const owner = contents && Electron.BrowserWindow.fromWebContents(contents);
  const options: Electron.MessageBoxOptions = {
    type: "warning",
    message: m(msg("This app can’t save this file in Agent-Native yet.")),
  };
  const sheet = owner
    ? Electron.dialog.showMessageBox(owner, options)
    : Electron.dialog.showMessageBox(options);
  refusalOpen = true;
  const closed = () => {
    refusalOpen = false;
  };
  void sheet.then(closed, closed);
}

export interface DataDownloads {
  readonly origin: string;
  readonly prefixes: Readonly<Record<string, string>>;
}

function allowedData(item: Electron.DownloadItem, url: string, data: DataDownloads) {
  const extension = NodePath.extname(item.getFilename()).slice(1).toLowerCase();
  const prefix = data.prefixes[extension];
  return typeof prefix === "string" && prefix.startsWith("data:") && url.startsWith(prefix);
}

export interface ServerDownloads {
  readonly origin: string;
  readonly rule: ServerDownload;
  readonly headers: Readonly<Record<string, string>>;
}

function allowedServerFile(item: Electron.DownloadItem, url: string, server: ServerDownloads) {
  const { origin, rule } = server;
  if (!url.startsWith(origin + rule.path + "?")) return false;
  const target = URL.parse(url);
  if (
    !target ||
    target.origin !== origin ||
    target.pathname !== rule.path ||
    target.hash ||
    item.getURLChain().length !== 1
  )
    return false;
  const name = rule.filename(target.searchParams);
  return (
    !!name &&
    /^[\p{L}\p{M}\p{N}_ -]+\.[a-z0-9]+$/u.test(name) &&
    NodePath.extname(name) === "." + rule.extension &&
    !Object.values(server.headers).some((value) => value && name.includes(value)) &&
    item.getFilename() === name &&
    item.getContentDisposition() === 'filename="' + name + '"' &&
    item.getMimeType() === rule.contentType
  );
}

export function localSave(check: Download, data?: DataDownloads, server?: ServerDownloads) {
  return (
    event: Electron.Event,
    item: Electron.DownloadItem,
    contents: Electron.WebContents,
    frame: Electron.WebFrameMain | null,
  ) => {
    if (!frame || frame.isDestroyed() || frame !== contents.mainFrame) {
      event.preventDefault();
      return showDownloadRefusal(contents);
    }
    const url = item.getURL();
    const blob = url.startsWith("blob:" + frame.origin + "/");
    if (data && (frame.origin !== data.origin || item.getURLChain().length !== 1)) {
      event.preventDefault();
      return showDownloadRefusal(contents);
    }
    let expected: number | undefined;
    if (blob) check(event, item);
    else if (server && frame.origin === server.origin && allowedServerFile(item, url, server)) {
      // Keep the original length even if Chromium revises the total when the stream ends.
      expected = item.getTotalBytes();
      if (!Number.isSafeInteger(expected) || expected <= 0) event.preventDefault();
    } else if (!data || !allowedData(item, url, data)) {
      event.preventDefault();
      return showDownloadRefusal(contents);
    }
    const finish = (name: string | null, message?: string) => {
      if (message) Electron.dialog.showErrorBox("Could not save the file", message);
      // Only blob downloads can have a waiting picker. Keep file data out of IPC.
      if (blob && !frame.isDestroyed()) frame.send("local-save-result", url, name);
    };
    if (event.defaultPrevented) {
      showDownloadRefusal(contents);
      return finish(null);
    }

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
      let stopWatching: (() => void) | undefined;
      try {
        if (state === "cancelled" || frame.isDestroyed()) return finish("");
        if (state !== "completed") return finish(null, "The download was interrupted. Try again.");
        const info = await NodeFSP.stat(stage);
        await cleanOldExports(root, info.mtimeMs).catch(() => {});
        if (
          bytes <= 0 ||
          bytes !== total ||
          info.size !== bytes ||
          (expected !== undefined && bytes !== expected)
        ) {
          return finish(null, "The app produced an empty or incomplete file. Try exporting again.");
        }
        const options = {
          defaultPath,
          filters: [{ name: extension.toUpperCase(), extensions: [extension] }],
        };
        const owner = Electron.BrowserWindow.fromWebContents(contents) ?? undefined;
        const discarded = new AbortController();
        if (owner) stopWatching = watchPendingSave(owner, defaultPath, () => discarded.abort());
        const result = await openSaveWindow(
          owner,
          contents,
          () =>
            owner
              ? Electron.dialog.showSaveDialog(owner, options)
              : Electron.dialog.showSaveDialog(options),
          { discarded: discarded.signal },
        );
        if (result === "closed" || result.canceled || !result.filePath) return finish("");
        const problem = await publish(stage, result.filePath);
        if (problem) return finish(null, problem);
        finish(NodePath.basename(result.filePath));
      } catch {
        finish(null, writeError);
      } finally {
        stopWatching?.();
        await NodeFSP.unlink(stage).catch(() => {});
      }
    });
  };
}
