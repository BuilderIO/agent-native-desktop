// @effect-diagnostics nodeBuiltinImport:off -- plutil is the only reader that handles both XML and binary Info.plist files.
import * as NodeChildProcess from "node:child_process";
import * as NodeUtil from "node:util";

import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { msg } from "gt-i18n";

import * as ElectronDialog from "../electron/ElectronDialog.ts";
import * as ElectronShell from "../electron/ElectronShell.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import { m } from "../i18n/messages.ts";
import * as DesktopEnvironment from "./DesktopEnvironment.ts";
import { makeComponentLogger } from "./DesktopObservability.ts";

const { logInfo, logWarning } = makeComponentLogger("desktop-legacy-app");

/** The early alpha app. Its bundle outlives a drag-and-drop install of the current one. */
const LEGACY_BUNDLE_ID = "com.agentnative.desktop";
const CURRENT_BUNDLE_ID = "com.agentnative.app";

const CANDIDATE_NAME = /^agent[- ]?native.*\.app$/i;
const DISMISSED_FILE = "legacy-app-prompt.json";
const WINDOW_LOAD_TIMEOUT = "15 seconds";

const DismissedState = Schema.fromJsonString(
  Schema.Struct({ dismissed: Schema.Array(Schema.String) }),
);
const decodeDismissed = Schema.decodeUnknownEffect(DismissedState);
const encodeDismissed = Schema.encodeEffect(DismissedState);

const readBundleIdentifier = async (appPath: string): Promise<string | undefined> => {
  try {
    const { stdout } = await NodeUtil.promisify(NodeChildProcess.execFile)(
      "/usr/bin/plutil",
      [
        "-extract",
        "CFBundleIdentifier",
        "raw",
        "-expect",
        "string",
        "-o",
        "-",
        `${appPath}/Contents/Info.plist`,
      ],
      { timeout: 2000 },
    );
    return stdout.trim() || undefined;
  } catch {
    return undefined;
  }
};

/** The `.app` that holds the running executable, or undefined outside a macOS bundle. */
const bundleOfExecutable = (execPath: string): string | undefined => {
  const marker = ".app/Contents/MacOS/";
  const at = execPath.lastIndexOf(marker);
  return at === -1 ? undefined : execPath.slice(0, at + ".app".length);
};

export interface LegacyAppPromptInput {
  readonly platform: NodeJS.Platform;
  /** False for dev, proof and isolated profiles, which never see the prompt. */
  readonly eligible: boolean;
  readonly execPath: string;
  /** Top-level folders only; nothing inside a bundle or a subfolder is read. */
  readonly applicationDirectories: readonly string[];
  readonly stateDir: string;
  readonly readBundleIdentifier: (appPath: string) => Promise<string | undefined>;
  /** Runs before the first dialog so the prompt can wait for the main window. */
  readonly beforePrompt?: Effect.Effect<void>;
  readonly showMessageBox: (
    options: Electron.MessageBoxOptions,
  ) => Effect.Effect<
    { readonly response: number },
    ElectronDialog.ElectronDialogShowMessageBoxError
  >;
  readonly trashItem: (appPath: string) => Effect.Effect<boolean>;
}

const findLegacyBundles = Effect.fn("DesktopLegacyAppPrompt.findLegacyBundles")(function* (
  input: LegacyAppPromptInput,
  ownBundle: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const found: string[] = [];
  for (const directory of input.applicationDirectories) {
    // A missing ~/Applications is the normal case.
    const names = yield* fs.readDirectory(directory).pipe(Effect.orElseSucceed(() => []));
    for (const name of names.toSorted()) {
      const appPath = path.join(directory, name);
      if (!CANDIDATE_NAME.test(name) || appPath === ownBundle) continue;
      if ((yield* Effect.promise(() => input.readBundleIdentifier(appPath))) === LEGACY_BUNDLE_ID) {
        found.push(appPath);
      }
    }
  }
  return found;
});

/**
 * Offers to Trash a leftover legacy app once per path. Either answer is remembered, so the
 * prompt never repeats; the Trash keeps the move reversible.
 */
export const promptForLegacyApps = Effect.fn("DesktopLegacyAppPrompt.promptForLegacyApps")(
  function* (input: LegacyAppPromptInput) {
    if (input.platform !== "darwin" || !input.eligible) return;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const ownBundle = bundleOfExecutable(input.execPath);
    if (
      ownBundle === undefined ||
      (yield* Effect.promise(() => input.readBundleIdentifier(ownBundle))) !== CURRENT_BUNDLE_ID
    ) {
      return;
    }

    const dismissedFile = path.join(input.stateDir, DISMISSED_FILE);
    const dismissed = new Set(
      yield* fs.readFileString(dismissedFile).pipe(
        Effect.flatMap(decodeDismissed),
        Effect.map((state) => state.dismissed),
        Effect.orElseSucceed(() => []),
      ),
    );
    const pending = (yield* findLegacyBundles(input, ownBundle)).filter(
      (appPath) => !dismissed.has(appPath),
    );
    if (pending.length === 0) return;

    yield* input.beforePrompt ?? Effect.void;
    for (const appPath of pending) {
      const { response } = yield* input.showMessageBox({
        type: "question",
        message: m(msg("Older version of Agent-Native found")),
        detail: m(
          msg(
            "An older Agent-Native app is still installed at {path} and can conflict with sign-in and links. Move it to Trash?",
          ),
          { path: appPath },
        ),
        buttons: [m(msg("Move to Trash")), m(msg("Keep Both"))],
        defaultId: 0,
        cancelId: 1,
      });
      dismissed.add(appPath);
      yield* fs.makeDirectory(input.stateDir, { recursive: true }).pipe(
        Effect.andThen(encodeDismissed({ dismissed: [...dismissed] })),
        Effect.flatMap((text) => fs.writeFileString(dismissedFile, text)),
        Effect.catch((error) => logWarning("could not remember the choice", { error })),
      );
      if (response !== 0) continue;
      if (yield* input.trashItem(appPath)) {
        yield* logInfo("moved the legacy app to Trash", { appPath });
        continue;
      }
      yield* input
        .showMessageBox({
          type: "warning",
          message: m(msg("Couldn't move the older Agent-Native to Trash")),
          detail: m(msg("Drag {path} to the Trash in Finder instead."), { path: appPath }),
          buttons: [m(msg("OK"))],
        })
        .pipe(Effect.ignore);
    }
  },
);

/** Runs the prompt for the live app, after the main window has finished loading. */
export const run = Effect.gen(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const dialog = yield* ElectronDialog.ElectronDialog;
  const shell = yield* ElectronShell.ElectronShell;
  const electronWindow = yield* ElectronWindow.ElectronWindow;
  const mainWindow = electronWindow.currentMainOrFirst;
  const [isolated, proof] = yield* Config.all([
    Config.String("AGENT_NATIVE_ISOLATED").pipe(Config.withDefault("")),
    Config.String("AGENT_NATIVE_PROOF_MODE").pipe(Config.withDefault("")),
  ]);

  yield* promptForLegacyApps({
    platform: environment.platform,
    eligible:
      environment.isPackaged &&
      !environment.isDevelopment &&
      environment.isolatedProfile !== true &&
      isolated !== "1" &&
      proof !== "1",
    execPath: process.execPath,
    applicationDirectories: [
      "/Applications",
      environment.path.join(environment.homeDirectory, "Applications"),
    ],
    stateDir: environment.stateDir,
    readBundleIdentifier,
    beforePrompt: mainWindow.pipe(
      Effect.flatMap(
        Option.match({
          onNone: () => Effect.void,
          onSome: (window) =>
            window.webContents.isLoading()
              ? Effect.callback<void>((resume) => {
                  window.webContents.once("did-finish-load", () => resume(Effect.void));
                }).pipe(Effect.timeout(WINDOW_LOAD_TIMEOUT), Effect.ignore)
              : Effect.void,
        }),
      ),
    ),
    showMessageBox: (options) =>
      mainWindow.pipe(
        Effect.flatMap((window) => dialog.showMessageBox(options, Option.getOrUndefined(window))),
      ),
    trashItem: shell.trashItem,
  });
}).pipe(Effect.catchCause((cause) => logWarning("legacy app check failed", { cause })));
