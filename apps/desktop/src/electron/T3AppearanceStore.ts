// @effect-diagnostics nodeBuiltinImport:off -- A bounded file in the launcher's private T3 directory.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import { directory, readJson } from "./SourceModStore.ts";
import { flushAppearance, readAppearance, saveAppearance, t3Appearance } from "./T3Appearance.ts";

const limit = 1024;

export function createT3AppearanceStore(root: string) {
  const file = NodePath.join(root, "appearance.json");
  let pending = Promise.resolve();
  let current: string | null | undefined;
  let binding = 0;

  async function write(text: string) {
    await directory(root);
    const temp = file + "." + NodeCrypto.randomUUID();
    await NodeFSP.writeFile(temp, text, { mode: 0o600, flag: "wx" });
    try {
      await NodeFSP.rename(temp, file);
    } finally {
      await NodeFSP.rm(temp, { force: true });
    }
  }
  return {
    async bind(contents: Electron.WebContents, origin: string) {
      const id = ++binding;
      if (current === undefined) {
        const stored = await directory(root)
          .then(() => readJson(file, limit))
          .then(t3Appearance, () => null);
        if (id !== binding || contents.isDestroyed()) return;
        current = stored;
      }
      function trusted(event: Electron.IpcMainEvent) {
        return (
          id === binding &&
          !contents.isDestroyed() &&
          event.senderFrame === contents.mainFrame &&
          event.senderFrame.url.startsWith(origin + "/")
        );
      }
      // This synchronous read serves only the preloaded value, never disk I/O.
      contents.ipc.on(readAppearance, (event) => {
        event.returnValue = trusted(event) ? current : null;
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
        pending = pending.then(() => write(next)).catch(() => undefined);
      });
      // Finishing setup navigates within the page after persisting settings.
      contents.on("did-navigate-in-page", (_e, _url, main) => {
        if (main && id === binding && !contents.isDestroyed()) contents.send(flushAppearance);
      });
    },
    drain: () => pending,
  };
}
