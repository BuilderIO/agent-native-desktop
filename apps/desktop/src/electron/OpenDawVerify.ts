// oxlint-disable effecttsgo/node-builtin-import -- The opt-in Electron verifier must always use its own disposable profile.
import * as Electron from "electron";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import type { EditorActiveDist } from "./EditorSourceEditions.ts";
import { createOpenDaw } from "./OpenDawApp.ts";
import { openDawOrigin } from "./OpenDawSource.ts";

const dashboard = `(async () => {
  if (window !== top || !crossOriginIsolated || typeof SharedArrayBuffer !== "function" ||
      typeof AudioWorkletNode !== "function") throw Error("Studio is not isolated");
  const policy = document.featurePolicy;
  if (!policy || !policy.allowsFeature("microphone") || policy.allowsFeature("midi") ||
      policy.allowsFeature("camera") || policy.allowsFeature("display-capture")) {
    throw Error("Unexpected Studio device policy");
  }
  const root = document.documentElement;
  const waitFor = (key) => new Promise((resolve, reject) => {
    if (root.dataset[key]) return resolve(root.dataset[key]);
    const observer = new MutationObserver(() => {
      if (!root.dataset[key]) return;
      clearTimeout(timer);
      observer.disconnect();
      resolve(root.dataset[key]);
    });
    const timer = setTimeout(() => {
      observer.disconnect();
      reject(Error("Studio did not report " + key));
    }, 30000);
    observer.observe(root, { attributes: true });
  });
  await waitFor("openDawReady");
  const storage = await navigator.storage.getDirectory();
  const filename = "desktop-storage-check";
`;

async function check(contents: Electron.WebContents, code: string, gesture = false) {
  if (contents.getURL() !== openDawOrigin + "/") throw new Error("Unexpected Studio location.");
  const result: unknown = await contents.executeJavaScriptInIsolatedWorld(
    1003,
    [{ code }],
    gesture,
  );
  if (result !== true) throw new Error("Studio verification failed.");
}

// Call from the Electron main process with a verified Desktop edition, never a user's tab.
export async function verifyOpenDaw(edition: EditorActiveDist) {
  await using profile = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "opendaw-"));
  const window = new Electron.BrowserWindow({ show: false, width: 1280, height: 800 });
  const owner = window.webContents;
  const tab = createOpenDaw({ root: profile.path, activeDist: async () => edition });
  async function open() {
    await tab.open(owner);
    tab.bounds(owner, { x: 0, y: 0, width: 1200, height: 720 });
    const contents = tab.capture(owner);
    if (!contents) throw new Error("Studio view was not attached.");
    return contents;
  }
  try {
    const first = await open();
    await check(
      first,
      dashboard +
        `
      const writer = await (await storage.getFileHandle(filename, { create: true })).createWritable();
      await writer.write("openDAW");
      await writer.close();
      return true;
    })()`,
    );
    await tab.close();
    const second = await open();
    await check(
      second,
      dashboard +
        `
      const file = await (await storage.getFileHandle(filename)).getFile();
      if (await file.text() !== "openDAW") throw Error("Lost studio storage");
      await storage.removeEntry(filename);
      return true;
    })()`,
    );
    await check(
      second,
      dashboard +
        `
      const button = [...document.querySelectorAll("button.action")].find(button =>
        button.querySelector("span")?.textContent.trim() === "New Project" &&
        button.getClientRects().length);
      if (!button || root.dataset.openDawWorklet) throw Error("Expected a fresh dashboard");
      button.click();
      return await waitFor("openDawWorklet") === "48000";
    })()`,
      true,
    );
    return { isolated: true, storagePersisted: true, workletSampleRate: 48_000 };
  } finally {
    await tab.close();
    window.destroy();
  }
}
