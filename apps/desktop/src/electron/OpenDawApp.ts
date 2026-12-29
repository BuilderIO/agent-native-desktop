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
  let dialogs = Promise.resolve();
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
    !contents.isDestroyed() &&
    tab.isVisible() &&
    contents.mainFrame?.origin === openDawOrigin &&
    openDawNavigation(contents.getURL()) &&
    url !== undefined &&
    openDawNavigation(url);

  const onMac = HostProcess.Platform.defaultValue() === "darwin";
  function hasAccess(device: "media" | "midi") {
    if (!granted.has(device)) return false;
    if (
      device === "media" &&
      onMac &&
      Electron.systemPreferences.getMediaAccessStatus("microphone") !== "granted"
    ) {
      granted.delete(device);
      return false;
    }
    return true;
  }

  async function ask(
    device: "media" | "midi",
    document: AbortSignal,
    answer: (allowed: boolean) => void,
  ) {
    const visible = () =>
      !document.aborted && !contents.isDestroyed() && current(contents, contents.getURL());
    if (!visible()) return answer(false);
    const owner = Electron.BrowserWindow.getAllWindows().find((window) => tab.isVisible(window));
    if (!owner) return answer(false);
    const prompt = (options: Electron.MessageBoxOptions) =>
      Electron.dialog.showMessageBox(owner, options);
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
    if (response !== 0 || !visible()) return answer(false);
    if (
      device === "media" &&
      onMac &&
      !(await Electron.systemPreferences.askForMediaAccess("microphone"))
    ) {
      answer(false);
      if (visible()) {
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
      return;
    }
    if (device === "midi") {
      const attempt = new AbortController();
      const lifetime = AbortSignal.any([document, attempt.signal]);
      const ready = await startOpenDawMidi(contents, lifetime, visible, () => {
        granted.delete("midi");
        attempt.abort();
      });
      if (!ready || lifetime.aborted || !visible()) {
        attempt.abort();
        return answer(false);
      }
    } else if (!visible()) return answer(false);
    granted.add(device);
    answer(true);
  }

  function consent(device: "media" | "midi") {
    if (hasAccess(device)) return Promise.resolve(true);
    const existing = pending.get(device);
    if (existing) return existing;
    const document = page.signal;
    const decision = new Promise<boolean>((resolve) => {
      const answer = (allowed: boolean) => {
        if (!document.aborted) pending.delete(device);
        resolve(allowed && !document.aborted);
      };
      dialogs = dialogs.then(() => ask(device, document, answer)).catch(() => answer(false));
    });
    pending.set(device, decision);
    return decision;
  }

  contents.ipc.handle(
    "opendaw-midi-input",
    (event) =>
      onMac &&
      event.senderFrame != null &&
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
      hasAccess("media"),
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
