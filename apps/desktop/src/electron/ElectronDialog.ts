import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as Electron from "electron";

import { withLocalModWork } from "./LocalModActivity.ts";

export class ElectronDialogPickFolderError extends Schema.TaggedError<ElectronDialogPickFolderError>()(
  "ElectronDialogPickFolderError",
  {
    ownerWindowId: Schema.NullOr(Schema.Number),
    defaultPath: Schema.NullOr(Schema.String),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    const owner = this.ownerWindowId === null ? "the application" : `window ${this.ownerWindowId}`;
    const defaultPath = this.defaultPath === null ? "no default path" : this.defaultPath;
    return `Failed to open the Electron folder picker for ${owner} with ${defaultPath}.`;
  }
}

export class ElectronDialogPickFilesError extends Schema.TaggedError<ElectronDialogPickFilesError>()(
  "ElectronDialogPickFilesError",
  {
    ownerWindowId: Schema.NullOr(Schema.Number),
    defaultPath: Schema.NullOr(Schema.String),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    const owner = this.ownerWindowId === null ? "the application" : `window ${this.ownerWindowId}`;
    const defaultPath = this.defaultPath === null ? "no default path" : this.defaultPath;
    return `Failed to open the Electron file picker for ${owner} with ${defaultPath}.`;
  }
}

export class ElectronDialogShowSaveDialogError extends Schema.TaggedError<ElectronDialogShowSaveDialogError>()(
  "ElectronDialogShowSaveDialogError",
  {
    defaultPath: Schema.NullOr(Schema.String),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to open the Electron save dialog with ${this.defaultPath ?? "no default path"}.`;
  }
}

export class ElectronDialogShowMessageBoxError extends Schema.TaggedError<ElectronDialogShowMessageBoxError>()(
  "ElectronDialogShowMessageBoxError",
  {
    type: Schema.NullOr(Schema.Literals(["none", "info", "error", "question", "warning"])),
    titleLength: Schema.NullOr(Schema.Number),
    messageLength: Schema.Number,
    detailLength: Schema.NullOr(Schema.Number),
    buttonCount: Schema.Number,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    const type = this.type === null ? "untyped" : this.type;
    return `Failed to show the Electron ${type} message box with ${this.buttonCount} buttons.`;
  }
}

export class ElectronDialogShowErrorBoxError extends Schema.TaggedError<ElectronDialogShowErrorBoxError>()(
  "ElectronDialogShowErrorBoxError",
  {
    titleLength: Schema.Number,
    contentLength: Schema.Number,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to show the Electron error box with a ${this.titleLength}-character title and ${this.contentLength}-character content.`;
  }
}

export const ElectronDialogError = Schema.Union([
  ElectronDialogPickFolderError,
  ElectronDialogPickFilesError,
  ElectronDialogShowSaveDialogError,
  ElectronDialogShowMessageBoxError,
  ElectronDialogShowErrorBoxError,
]);
export type ElectronDialogError = typeof ElectronDialogError.Type;

export interface ElectronDialogPickFolderInput {
  readonly owner: Option.Option<Electron.BrowserWindow>;
  readonly defaultPath: Option.Option<string>;
}

export interface ElectronDialogPickFilesInput {
  readonly owner: Option.Option<Electron.BrowserWindow>;
  readonly defaultPath: Option.Option<string>;
  readonly filters: readonly Electron.FileFilter[];
  readonly multiple: boolean;
}

export class ElectronDialog extends Context.Service<
  ElectronDialog,
  {
    readonly pickFolder: (
      input: ElectronDialogPickFolderInput,
    ) => Effect.Effect<Option.Option<string>, ElectronDialogPickFolderError>;
    readonly pickFiles: (
      input: ElectronDialogPickFilesInput,
    ) => Effect.Effect<readonly string[], ElectronDialogPickFilesError>;
    /** None when the person cancels. */
    readonly showSaveDialog: (
      options: Electron.SaveDialogOptions,
    ) => Effect.Effect<Option.Option<string>, ElectronDialogShowSaveDialogError>;
    /** Pass `owner` to attach the box to that window so it cannot fall behind it. */
    readonly showMessageBox: (
      options: Electron.MessageBoxOptions,
      owner?: Electron.BrowserWindow,
    ) => Effect.Effect<Electron.MessageBoxReturnValue, ElectronDialogShowMessageBoxError>;
    /** Blocks the main process until answered; only for an answer an Electron event needs before it returns. */
    readonly showMessageBoxSync: (
      options: Electron.MessageBoxSyncOptions,
      owner?: Electron.BrowserWindow,
    ) => Effect.Effect<number, ElectronDialogShowMessageBoxError>;
    readonly showErrorBox: (title: string, content: string) => Effect.Effect<void>;
  }
>()("@t3tools/desktop/electron/ElectronDialog") {}

const showMessageBoxError = (options: Electron.MessageBoxSyncOptions, cause: unknown) =>
  new ElectronDialogShowMessageBoxError({
    type: options.type ?? null,
    titleLength: options.title?.length ?? null,
    messageLength: options.message.length,
    detailLength: options.detail?.length ?? null,
    buttonCount: options.buttons?.length ?? 0,
    cause,
  });

type NativeDialog = Pick<
  typeof Electron.dialog,
  "showOpenDialog" | "showSaveDialog" | "showMessageBox" | "showMessageBoxSync" | "showErrorBox"
>;

/** @public */
export function makeWith(getDialog: () => NativeDialog) {
  return ElectronDialog.of({
    pickFolder: Effect.fn("desktop.electron.dialog.pickFolder")(function* (input) {
      const ownerWindowId = Option.match(input.owner, {
        onNone: () => null,
        onSome: (owner) => owner.id,
      });
      const defaultPath = Option.getOrNull(input.defaultPath);
      const openDialogOptions: Electron.OpenDialogOptions = Option.match(input.defaultPath, {
        onNone: () => ({
          properties: ["openDirectory", "createDirectory"],
        }),
        onSome: (defaultPath) => ({
          properties: ["openDirectory", "createDirectory"],
          defaultPath,
        }),
      });
      const result = yield* Effect.tryPromise({
        try: () =>
          withLocalModWork(() =>
            Option.match(input.owner, {
              onNone: () => getDialog().showOpenDialog(openDialogOptions),
              onSome: (owner) => getDialog().showOpenDialog(owner, openDialogOptions),
            }),
          ),
        catch: (cause) =>
          new ElectronDialogPickFolderError({
            ownerWindowId,
            defaultPath,
            cause,
          }),
      });

      if (result.canceled) {
        return Option.none();
      }
      return Option.fromNullishOr(result.filePaths[0]);
    }),
    pickFiles: Effect.fn("desktop.electron.dialog.pickFiles")(function* (input) {
      const ownerWindowId = Option.match(input.owner, {
        onNone: () => null,
        onSome: (owner) => owner.id,
      });
      const defaultPath = Option.getOrNull(input.defaultPath);
      const openDialogOptions: Electron.OpenDialogOptions = {
        properties: input.multiple ? ["openFile", "multiSelections"] : ["openFile"],
        filters: [...input.filters],
        ...(defaultPath === null ? {} : { defaultPath }),
      };
      const result = yield* Effect.tryPromise({
        try: () =>
          withLocalModWork(() =>
            Option.match(input.owner, {
              onNone: () => getDialog().showOpenDialog(openDialogOptions),
              onSome: (owner) => getDialog().showOpenDialog(owner, openDialogOptions),
            }),
          ),
        catch: (cause) =>
          new ElectronDialogPickFilesError({
            ownerWindowId,
            defaultPath,
            cause,
          }),
      });
      return result.canceled ? [] : result.filePaths;
    }),
    showSaveDialog: Effect.fn("ElectronDialog.showSaveDialog")(function* (options) {
      const result = yield* Effect.tryPromise({
        try: () => withLocalModWork(() => getDialog().showSaveDialog(options)),
        catch: (cause) =>
          new ElectronDialogShowSaveDialogError({
            defaultPath: options.defaultPath ?? null,
            cause,
          }),
      });
      return result.canceled ? Option.none() : Option.fromNullishOr(result.filePath);
    }),
    showMessageBox: Effect.fn("ElectronDialog.showMessageBox")(function (options, owner) {
      return Effect.tryPromise({
        try: () =>
          owner === undefined
            ? getDialog().showMessageBox(options)
            : getDialog().showMessageBox(owner, options),
        catch: (cause) => showMessageBoxError(options, cause),
      });
    }),
    showMessageBoxSync: Effect.fn("ElectronDialog.showMessageBoxSync")(function (options, owner) {
      return Effect.try({
        try: () =>
          owner === undefined
            ? getDialog().showMessageBoxSync(options)
            : getDialog().showMessageBoxSync(owner, options),
        catch: (cause) => showMessageBoxError(options, cause),
      });
    }),
    showErrorBox: Effect.fn("ElectronDialog.showErrorBox")(function (title, content) {
      if (process.env.AGENT_NATIVE_ISOLATED === "1") {
        return Effect.logError("[proof-fatal-dialog-suppressed]", title);
      }
      return Effect.try({
        try: () => getDialog().showErrorBox(title, content),
        catch: (cause) =>
          new ElectronDialogShowErrorBoxError({
            titleLength: title.length,
            contentLength: content.length,
            cause,
          }),
      }).pipe(Effect.orDie);
    }),
  });
}

/** @public */
export const make = makeWith(() => Electron.dialog);

export const layer = Layer.succeed(ElectronDialog, make);
