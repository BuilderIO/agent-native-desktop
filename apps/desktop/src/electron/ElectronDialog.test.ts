import { assert, describe, it } from "@effect/vitest";
import type * as Electron from "electron";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";

import * as ElectronDialog from "./ElectronDialog.ts";
import { localModWorkActive } from "./LocalModActivity.ts";

describe("ElectronDialog", () => {
  it.effect(
    "marks local work active while native open and save file dialogs are open and clears on settlement",
    () =>
      Effect.gen(function* () {
        const openReplies: Array<Promise<Electron.OpenDialogReturnValue>> = [];
        const saveReplies: Array<Promise<Electron.SaveDialogReturnValue>> = [];
        const service = ElectronDialog.makeWith(() => ({
          showOpenDialog: (() => openReplies.shift()!) as typeof Electron.dialog.showOpenDialog,
          showSaveDialog: (() => saveReplies.shift()!) as typeof Electron.dialog.showSaveDialog,
          showMessageBox: (() => {
            throw new Error("unexpected showMessageBox");
          }) as typeof Electron.dialog.showMessageBox,
          showMessageBoxSync: (() => {
            throw new Error("unexpected showMessageBoxSync");
          }) as typeof Electron.dialog.showMessageBoxSync,
          showErrorBox: () => {
            throw new Error("unexpected showErrorBox");
          },
        }));

        assert.isFalse(localModWorkActive());

        const folderDialog = Promise.withResolvers<Electron.OpenDialogReturnValue>();
        openReplies.push(folderDialog.promise);
        const pickFolder = yield* service
          .pickFolder({ owner: Option.none(), defaultPath: Option.none() })
          .pipe(Effect.forkChild);
        yield* Effect.yieldNow;
        assert.isTrue(localModWorkActive());
        folderDialog.resolve({ canceled: false, filePaths: ["/tmp/folder"] });
        assert.deepEqual(yield* Fiber.join(pickFolder), Option.some("/tmp/folder"));
        assert.isFalse(localModWorkActive());

        const filesDialog = Promise.withResolvers<Electron.OpenDialogReturnValue>();
        openReplies.push(filesDialog.promise);
        const pickFiles = yield* service
          .pickFiles({
            owner: Option.none(),
            defaultPath: Option.none(),
            multiple: true,
            filters: [],
          })
          .pipe(Effect.forkChild);
        yield* Effect.yieldNow;
        assert.isTrue(localModWorkActive());
        filesDialog.reject(new Error("dialog aborted"));
        assert.equal(
          (yield* Fiber.join(pickFiles).pipe(Effect.flip))._tag,
          "ElectronDialogPickFilesError",
        );
        assert.isFalse(localModWorkActive());

        const saveDialog = Promise.withResolvers<Electron.SaveDialogReturnValue>();
        saveReplies.push(saveDialog.promise);
        const save = yield* service
          .showSaveDialog({ defaultPath: "document.pdf" })
          .pipe(Effect.forkChild);
        yield* Effect.yieldNow;
        assert.isTrue(localModWorkActive());
        saveDialog.resolve({ canceled: true, filePath: "" });
        assert.deepEqual(yield* Fiber.join(save), Option.none());
        assert.isFalse(localModWorkActive());
      }),
  );
});
