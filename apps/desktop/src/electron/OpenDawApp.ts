import * as HostProcess from "@t3tools/shared/HostProcess";
import { startOpenDawMidi } from "./OpenDawMidi.ts";
import * as Electron from "electron";
import { msg } from "gt-i18n";
import { m } from "../i18n/messages.ts";
import { createIsolatedEditorTab } from "./IsolatedEditorTab.ts";
import type { isolatedView } from "./LocalTab.ts";
import type { EditorActiveDist } from "./EditorSourceEditions.ts";
import {
  openDawExport,
  openDawNavigation,
  openDawOrigin,
  openDawRequest,
  serveOpenDaw,
} from "./OpenDawSource.ts";

interface OpenDawOptions {
  readonly root: string;
  readonly activeDist: () => Promise<EditorActiveDist | undefined>;
}

function download(event: Electron.Event, item: Electron.DownloadItem) {
  if (!openDawExport(item.getURL(), item.getFilename())) event.preventDefault();
}

function enableInputs(tab: ReturnType<typeof isolatedView>, signal: AbortSignal) {
  const contents = tab.view.webContents;
  const { session } = contents;
  let page = new AbortController();
  const granted = new Set<string>();
  const pending = new Map<string, Promise<boolean>>();
  function reset() {
    page.abort();
    granted.clear();
    pending.clear();
  }
  contents.on("did-start-navigation", (event) => {
    if (!event.isMainFrame || event.isSameDocument) return;
    reset();
    page = new AbortController();
  });
  signal.addEventListener("abort", reset, { once: true });

  const current = (sender: Electron.WebContents | null, url: string | undefined) =>
    sender === contents &&
    !signal.aborted &&
    tab.isVisible() &&
    contents.mainFrame.origin === openDawOrigin &&
    openDawNavigation(contents.getURL()) &&
    url !== undefined &&
    openDawNavigation(url);

  async function ask(device: "media" | "midi", document: AbortSignal) {
    const owner = Electron.BrowserWindow.fromWebContents(contents);
    const prompt = (options: Electron.MessageBoxOptions) =>
      owner
        ? Electron.dialog.showMessageBox(owner, options)
        : Electron.dialog.showMessageBox(options);
    const { response } = await prompt({
      message:
        device === "media"
          ? m(msg`${{ origin: "openDAW" }} wants to use your microphone`)
          : m(msg("openDAW wants to use your MIDI keyboard")),
      buttons: [
        m(msg({ context: "button, grants a site permission" })`Allow`),
        m(msg({ context: "button, denies a site permission" })`Block`),
      ],
      defaultId: 1,
      cancelId: 1,
      signal: document,
    });
    if (response !== 0 || document.aborted || !tab.isVisible()) return false;
    if (
      device === "media" &&
      HostProcess.Platform.defaultValue() === "darwin" &&
      !(await Electron.systemPreferences.askForMediaAccess("microphone"))
    ) {
      if (!document.aborted && tab.isVisible()) {
        await prompt({
          message: m(msg("macOS blocked Agent-Native from using your microphone")),
          detail: m(
            msg(
              "Allow Agent-Native in System Settings › Privacy & Security, then restart Agent-Native.",
            ),
          ),
          signal: document,
        });
      }
      return false;
    }
    if (device === "midi") return startOpenDawMidi(contents, document);
    return !document.aborted && tab.isVisible();
  }

  async function consent(device: "media" | "midi") {
    if (granted.has(device)) return true;
    const document = page.signal;
    let decision = pending.get(device);
    if (!decision) {
      decision = ask(device, document).catch(() => false);
      pending.set(device, decision);
    }
    const allowed = await decision;
    if (document.aborted) return false;
    pending.delete(device);
    if (!allowed || !current(contents, contents.getURL())) return false;
    granted.add(device);
    return true;
  }

  contents.ipc.handle(
    "opendaw-midi-input",
    (event) =>
      HostProcess.Platform.defaultValue() === "darwin" &&
      event.senderFrame === contents.mainFrame &&
      current(event.sender, event.senderFrame.url) &&
      consent("midi"),
  );
  session.setPermissionCheckHandler(
    (sender, permission, origin, details) =>
      permission === "media" &&
      details?.mediaType === "audio" &&
      details.isMainFrame === true &&
      current(sender, details.requestingUrl) &&
      openDawNavigation(origin) &&
      (details.embeddingOrigin === undefined || openDawNavigation(details.embeddingOrigin)) &&
      (details.securityOrigin === undefined || openDawNavigation(details.securityOrigin)) &&
      granted.has("media"),
  );
  session.setPermissionRequestHandler((sender, permission, answer, details) => {
    if (
      permission !== "media" ||
      details?.isMainFrame !== true ||
      !current(sender, details.requestingUrl) ||
      !(
        "securityOrigin" in details &&
        details.securityOrigin &&
        openDawNavigation(details.securityOrigin)
      ) ||
      !(
        "mediaTypes" in details &&
        details.mediaTypes?.length === 1 &&
        details.mediaTypes[0] === "audio"
      )
    )
      return answer(false);
    void consent("media").then(answer, () => answer(false));
  });
}

export function createOpenDaw({ root, activeDist }: OpenDawOptions) {
  return createIsolatedEditorTab({
    id: "opendaw",
    name: "openDAW",
    root,
    activeDist,
    origin: openDawOrigin,
    navigate: openDawNavigation,
    request: openDawRequest,
    download,
    enableInputs,
    serve: serveOpenDaw,
  });
}
