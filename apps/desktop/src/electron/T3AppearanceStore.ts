// oxlint-disable effecttsgo/node-builtin-import -- A bounded file in the launcher's private T3 directory.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import { directory, readJson } from "./SourceModStore.ts";
import { flushAppearance, readAppearance, saveAppearance, t3Appearance } from "./T3Appearance.ts";
import { draftLimit, readDrafts, saveDrafts, t3Drafts } from "./T3Drafts.ts";
import { withLocalModWork } from "./LocalModActivity.ts";

import { bindBanners, readMacBanners } from "./T3BannerSettings.ts";

const limit = 1024;
const writes = new Set<Promise<void>>();

// An updater-controlled quit skips normal launcher disposal. Include writes
// accepted while an earlier rename was still in flight.
export async function drainT3Writes() {
  while (writes.size) await Promise.all(writes);
}

export function createT3AppearanceStore(root: string) {
  const file = NodePath.join(root, "appearance.json");
  const draftFile = NodePath.join(root, "profile", "launcher-drafts.json");
  let pending = Promise.resolve();
  let current: string | null | undefined;
  let drafts: string | null = null;
  let binding = 0;

  function enqueue(destination: string, text: string | null) {
    const next = withLocalModWork(() => pending.then(() => write(destination, text)))
      .catch(() => undefined)
      .finally(() => {
        writes.delete(next);
      });
    writes.add(next);
    pending = next;
  }

  async function write(destination: string, text: string | null) {
    await directory(NodePath.dirname(destination));
    if (text === null) {
      await NodeFSP.rm(destination, { force: true });
      return;
    }
    const temp = destination + "." + NodeCrypto.randomUUID();
    const handle = await NodeFSP.open(temp, "wx", 0o600);
    try {
      await using output = handle;
      await output.writeFile(text);
      await NodeFSP.rename(temp, destination);
    } finally {
      await NodeFSP.rm(temp, { force: true });
    }
  }
  return {
    async bind(contents: Electron.WebContents, origin: string) {
      const id = ++binding;
      if (current === undefined) {
        const [stored, savedDrafts] = await Promise.all([
          directory(root)
            .then(() => readJson(file, limit))
            .then(t3Appearance, () => null),
          directory(NodePath.dirname(draftFile))
            .then(() => readJson(draftFile, draftLimit))
            .then(t3Drafts, () => null),
        ]);
        if (id !== binding || contents.isDestroyed()) return;
        current = stored;
        drafts = savedDrafts ?? null;
      }
      function trusted(event: Electron.IpcMainEvent) {
        return (
          id === binding &&
          !contents.isDestroyed() &&
          event.senderFrame === contents.mainFrame &&
          event.senderFrame.url.startsWith(origin + "/")
        );
      }
      // oxlint-disable-next-line t3code/no-global-process-runtime -- UserNotifications is specific to the running macOS host.
      if (process.platform === "darwin") {
        bindBanners(contents, trusted, readMacBanners, async () => {
          const { shell } = await import("electron");
          return shell.openExternal(
            "x-apple.systempreferences:com.apple.Notifications-Settings.extension?id=com.agentnative.app",
          );
        });
      }
      // This synchronous read serves only the preloaded value, never disk I/O.
      contents.ipc.on(readAppearance, (event) => {
        event.returnValue = trusted(event) ? current : null;
      });
      contents.ipc.on(readDrafts, (event) => {
        event.returnValue = trusted(event) ? drafts : null;
      });
      contents.ipc.on(saveDrafts, (event, input: unknown) => {
        if (!trusted(event) || typeof input !== "string" || input.length > draftLimit) return;
        let next;
        try {
          next = t3Drafts(JSON.parse(input));
        } catch {
          return;
        }
        if (next === undefined || next === drafts || (next && Buffer.byteLength(next) > draftLimit))
          return;
        drafts = next;
        enqueue(draftFile, next);
      });
      contents.ipc.on(saveAppearance, (event, input: unknown) => {
        if (!trusted(event) || typeof input !== "string" || input.length > limit) return;
        let next: string | null;
        try {
          next = t3Appearance(JSON.parse(input));
        } catch {
          return;
        }
        if (!next || next === current) return;
        current = next;
        enqueue(file, next);
      });
      // Finishing setup navigates within the page after persisting settings.
      contents.on("did-navigate-in-page", (_e, _url, main) => {
        if (main && id === binding && !contents.isDestroyed()) contents.send(flushAppearance);
      });
    },
    async drain() {
      let last;
      do {
        last = pending;
        await last;
      } while (last !== pending);
    },
  };
}
