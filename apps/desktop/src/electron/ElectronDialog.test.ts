import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import { vi } from "vite-plus/test";

const { dialog } = vi.hoisted(() => ({
  dialog: {
    showOpenDialog: vi.fn(),
    showSaveDialog: vi.fn(),
    showMessageBox: vi.fn(),
    showMessageBoxSync: vi.fn(),
  },
}));

vi.mock("electron", () => ({ dialog }));

import * as ElectronDialog from "./ElectronDialog.ts";
import { localModWorkActive } from "./LocalModActivity.ts";

describe("ElectronDialog", () => {
  it.effect(
    "marks local work active while native open and save file dialogs are open and clears on settlement",
    () =>
      Effect.gen(function* () {
        assert.isFalse(localModWorkActive());

        const folderDialog = Promise.withResolvers<{ canceled: boolean; filePaths: string[] }>();
        dialog.showOpenDialog.mockReturnValueOnce(folderDialog.promise);
        const pickFolder = yield* ElectronDialog.make
          .pickFolder({ owner: Option.none(), defaultPath: Option.none() })
          .pipe(Effect.forkChild);
        yield* Effect.yieldNow;
        assert.isTrue(localModWorkActive());
        folderDialog.resolve({ canceled: false, filePaths: ["/tmp/folder"] });
        assert.deepEqual(yield* Fiber.join(pickFolder), Option.some("/tmp/folder"));
        assert.isFalse(localModWorkActive());

        const filesDialog = Promise.withResolvers<{ canceled: boolean; filePaths: string[] }>();
        dialog.showOpenDialog.mockReturnValueOnce(filesDialog.promise);
        const pickFiles = yield* ElectronDialog.make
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

        const saveDialog = Promise.withResolvers<{ canceled: boolean; filePath?: string }>();
        dialog.showSaveDialog.mockReturnValueOnce(saveDialog.promise);
        const save = yield* ElectronDialog.make
          .showSaveDialog({ defaultPath: "document.pdf" })
          .pipe(Effect.forkChild);
        yield* Effect.yieldNow;
        assert.isTrue(localModWorkActive());
        saveDialog.resolve({ canceled: true });
        assert.deepEqual(yield* Fiber.join(save), Option.none());
        assert.isFalse(localModWorkActive());
      }),
  );
});
