// oxlint-disable effecttsgo/node-builtin-import -- Native desktop app verification and isolated launch run inside Electron main.
// oxlint-disable effecttsgo/global-date -- Imperative Electron install and launch record timestamps.
// oxlint-disable effecttsgo/global-timers -- Launch startup liveness check uses a short bounded grace timer.
import { fetchStoreDownload } from "./StoreDownload.ts";
import * as Schema from "effect/Schema";
import { removeBundleTree, uninstallBundle } from "./NativeBundle.ts";
import {
  anarlogToolListings,
  hexToolListings,
  meetilyToolListings,
} from "@t3tools/shared/storeModListings";
import { BRUNO_NATIVE_MANIFEST } from "./BrunoSupport.ts";
import {
  checkOpenWhisprOwner,
  launchOpenWhispr,
  OPENWHISPR_NATIVE_MANIFEST,
  openWhisprStart,
  runningOpenWhisprPid,
} from "./OpenWhisprSupport.ts";
import { readLibraryClaim } from "./NativeLibrary.ts";
import {
  earlierOpenWhisprData,
  checkOpenWhisprLibrary,
  claimOpenWhisprLibrary,
  openWhisprLibrary,
  type OpenWhisprPlace,
} from "./OpenWhisprLibrary.ts";
import {
  HANDY_NATIVE_MANIFEST,
  checkHandyLibrary,
  handyChanged,
  hasHandyData,
  handyConflict,
  handyEarlier,
  handyPersonal,
  handyQuit,
  handySession,
} from "./HandySupport.ts";
import { createStoreTool, readHexSelection, storeToolPath } from "./StoreTool.ts";
import { disableLiveSnippets, enableLiveSnippets, liveSnippetState } from "./HandyLiveSnippets.ts";
import type { Snippet } from "../../../../agent-native/upstream/packages/mods/desktop/handyTranscript.ts";
import { hexCommand, sameHexProcess, setHexSounds } from "./HexControl.ts";
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeStreamPromises from "node:stream/promises";
import * as NodeUtil from "node:util";
import {
  GHOSTTY_AGENT_MOD_SPECS,
  enabledGhosttyAgentModes,
  syncGhosttyAgentMods,
} from "./GhosttyAgent.ts";
import {
  createGhosttyHud,
  readGhosttySelection,
  type GhosttyHudBackendBridge,
  type GhosttyHudController,
} from "./GhosttyHud.ts";
import { createGhosttyToggleTabs } from "./GhosttyToggleTabs.ts";
import { COMPOSITOR_NATIVE_MANIFEST } from "./CompositorSupport.ts";
import { RUSTYFILES_NATIVE_MANIFEST } from "./RustyFilesSupport.ts";
import { NATIVE_CODE_EDITOR_MANIFESTS } from "./NativeCodeEditorsSupport.ts";
import { AUDACITY_NATIVE_MANIFEST } from "./AudacitySupport.ts";
import { KDENLIVE_NATIVE_MANIFEST } from "./KdenliveSupport.ts";
import { FIREFOX_NATIVE_MANIFEST } from "./FirefoxSupport.ts";
import {
  CATALOG_NATIVE_APP_IDS,
  CATALOG_NATIVE_MANIFESTS,
  type CatalogNativeAppId,
} from "./CatalogNativeSupport.ts";
import {
  PHOTO_DRAWING_APP_IDS,
  PHOTO_DRAWING_MANIFESTS,
  type PhotoDrawingAppId,
} from "./PhotoDrawingSupport.ts";
import {
  OFFICE_CAD_APP_IDS,
  OFFICE_CAD_NATIVE_MANIFESTS,
  type OfficeCadAppId,
} from "./OfficeCadSupport.ts";
import { isMltEditor } from "./MltEditors.ts";
import { SHOTCUT_NATIVE_MANIFEST } from "./ShotcutSupport.ts";
import { ANARLOG_NATIVE_MANIFEST } from "../../../../agent-native/upstream/packages/mods/desktop/AnarlogSupport.ts";
import { HEX_NATIVE_MANIFEST } from "../../../../agent-native/upstream/packages/mods/desktop/HexSupport.ts";
import { HELIO_NATIVE_MANIFEST } from "./HelioSupport.ts";
import {
  meetilyManifest,
  prepareMeetilyModels,
} from "../../../../agent-native/upstream/packages/mods/desktop/MeetilySupport.ts";
import { withDownloadProgress } from "../../../../agent-native/upstream/packages/mods/desktop/DownloadProgress.ts";
import { controlMeeting, meetingStart, type MeetingCommand } from "./MeetilyControl.ts";
import { MIXXX_NATIVE_MANIFEST } from "./MixxxSupport.ts";
import { MUSESCORE_NATIVE_MANIFEST } from "./MuseScoreSupport.ts";
import {
  buildZedWorkspaceScript,
  ZED_OPEN_WORKSPACE_KEYSTROKE,
  ZED_OPEN_WORKSPACE_MOD_ID,
  ZED_OPEN_WORKSPACE_TASK_LABEL,
  zedWorkspaceKeymapEntries,
  zedWorkspaceScriptPath,
  zedWorkspaceTasks,
} from "./ZedWorkspaceSupport.ts";
import {
  buildZedCompareSyntaxScript,
  ZED_COMPARE_SYNTAX_KEYSTROKE,
  ZED_COMPARE_SYNTAX_MOD_ID,
  ZED_COMPARE_SYNTAX_TASK_LABEL,
  zedCompareSyntaxKeymapEntries,
  zedCompareSyntaxScriptPath,
  zedCompareSyntaxTasks,
} from "./ZedCompareSyntaxSupport.ts";
import {
  buildZedCursorThemeJson,
  ZED_CURSOR_MODE_KEYMAP_SPECS,
  ZED_CURSOR_MODE_KEYSTROKES,
  ZED_CURSOR_MODE_MOD_ID,
  ZED_CURSOR_MODE_SETTINGS_PATCH,
  ZED_CURSOR_MODE_THEME_FILENAME,
  zedCursorModeKeymapEntries,
  zedCursorModeThemePath,
} from "./ZedCursorModeSupport.ts";
import {
  NATIVE_BROWSER_APP_IDS,
  NATIVE_BROWSER_MANIFESTS,
  resolveBrowserLaunchOptions,
  supportsLocalWebExtensionLaunch as upstreamSupportsLocalWebExtensionLaunch,
  type NativeBrowserAppId,
} from "./NativeBrowserSupport.ts";

export { NATIVE_BROWSER_APP_IDS, type NativeBrowserAppId };

const execFileAsync = NodeUtil.promisify(NodeChildProcess.execFile);

import type {
  NativeExternalStoredState,
  NativeExternalProfileCleanupResult,
  NativeExternalAppId as UpstreamNativeExternalAppId,
  NativeExternalLaunchOptions,
  NativeExternalModSpec,
  NativeExternalAppStatus as UpstreamNativeExternalAppStatus,
  NativeExternalEditSession as UpstreamNativeExternalEditSession,
  ManagedJsonKeyRecord,
  ManagedJsonParentRecord,
  NativeExternalManifest as UpstreamNativeExternalManifest,
} from "../../../../agent-native/upstream/packages/mods/desktop/nativeTypes.ts";
export type CatalogNativeExternalAppId =
  | PhotoDrawingAppId
  | OfficeCadAppId
  | "firefox"
  | CatalogNativeAppId;
export type NativeExternalAppId = UpstreamNativeExternalAppId | CatalogNativeExternalAppId;
export type NativeExternalAppStatus = Omit<UpstreamNativeExternalAppStatus, "id"> & {
  readonly id: NativeExternalAppId;
};
export type NativeExternalEditSession = Omit<UpstreamNativeExternalEditSession, "status"> & {
  readonly status: NativeExternalAppStatus;
};
export type NativeExternalManifest = Omit<UpstreamNativeExternalManifest, "id"> & {
  readonly id: NativeExternalAppId;
  /** Independent testing builds can share the same short version. */
  readonly bundleVersion?: string;
};
export type {
  NativeExternalLaunchOptions,
  NativeExternalModSpec,
  ManagedJsonKeyRecord,
  ManagedJsonParentRecord,
  NativeExternalStoredState,
  NativeExternalProfileCleanupResult,
} from "../../../../agent-native/upstream/packages/mods/desktop/nativeTypes.ts";

const CATALOG_NATIVE_EXTERNAL_APP_IDS = [
  ...PHOTO_DRAWING_APP_IDS,
  ...OFFICE_CAD_APP_IDS,
  "firefox",
  ...CATALOG_NATIVE_APP_IDS,
] as const satisfies readonly CatalogNativeExternalAppId[];

const CATALOG_NATIVE_EXTERNAL_ID_SET: ReadonlySet<string> = new Set(
  CATALOG_NATIVE_EXTERNAL_APP_IDS,
);

export function isCatalogNativeExternalAppId(id: string): id is CatalogNativeExternalAppId {
  return CATALOG_NATIVE_EXTERNAL_ID_SET.has(id);
}

export function supportsLocalWebExtensionLaunch(id: NativeExternalAppId): boolean {
  return !isCatalogNativeExternalAppId(id) && upstreamSupportsLocalWebExtensionLaunch(id);
}

type DesktopNativeExternalModStatus = NativeExternalModSpec & {
  readonly enabled: boolean;
  readonly unavailable?: string | undefined;
};

type DesktopNativeExternalAppStatus = Omit<NativeExternalAppStatus, "mods"> & {
  readonly mods: readonly DesktopNativeExternalModStatus[];
};

const ZEN_UNAVAILABLE_EXTENSION_MOD_IDS = new Set([
  "agent-split-view",
  "ask-my-tabs",
  "website-redesign",
  "tab-cleanup",
  "smart-history",
  "snooze-tabs",
  "link-scrolling",
]);

const ZEN_UNAVAILABLE_EXTENSION_MOD_MESSAGE = "This mod isn't available in Zen yet.";

function nativeModUnavailableReason(
  manifest: NativeExternalManifest,
  mod: NativeExternalModSpec,
): string | undefined {
  if ("unavailable" in mod && typeof mod.unavailable === "string" && mod.unavailable) {
    return mod.unavailable;
  }
  if (manifest.id === "zen" && ZEN_UNAVAILABLE_EXTENSION_MOD_IDS.has(mod.id)) {
    return ZEN_UNAVAILABLE_EXTENSION_MOD_MESSAGE;
  }
  return undefined;
}
export class MeetilyModelsRequired extends Schema.TaggedError<MeetilyModelsRequired>()(
  "MeetilyModelsRequired",
  { message: Schema.String },
) {}

type StoredState = NativeExternalStoredState;
type ProfileCleanupResult = NativeExternalProfileCleanupResult;
export interface NativeExternalSpawnedProcess {
  readonly pid?: number | undefined;
  readonly exitCode?: number | null | undefined;
  readonly signalCode?: NodeJS.Signals | null | undefined;
  readonly once?: (event: "exit" | "error", listener: (...args: unknown[]) => void) => unknown;
  readonly off?: (event: "exit" | "error", listener: (...args: unknown[]) => void) => unknown;
}

function parseSnippets(text: string): readonly Snippet[] | null {
  try {
    const list: unknown = JSON.parse(text);
    return Array.isArray(list) &&
      list.every((s) => typeof s?.phrase === "string" && typeof s?.value === "string")
      ? (list as Snippet[])
      : null;
  } catch {
    return null;
  }
}

export interface LiveSnippetChange {
  readonly snippets?: readonly Snippet[] | undefined;
  readonly on?: boolean | undefined;
}

export interface NativeExternalRunner {
  readonly storeToolPath?: typeof storeToolPath;
  readonly createStoreTool?: typeof createStoreTool;
  readonly ghosttyTabs?: ReturnType<typeof createGhosttyToggleTabs>;
  readonly ghosttyHud?: GhosttyHudController;
  readonly execFile: (
    file: string,
    args: readonly string[],
  ) => Promise<{ readonly stdout: string; readonly stderr: string }>;
  readonly spawn: (
    file: string,
    args: readonly string[],
    env: NodeJS.ProcessEnv,
  ) => NativeExternalSpawnedProcess;
  readonly fetchImpl: typeof fetch;
  /** Lets `OWN_PERMISSION_APPS` ask macOS for the microphone and camera in their own name. */
  readonly ownPermissions?: boolean;
  /** The signed-in account's real home. Tests replace it. */
  readonly accountHome?: string;
  readonly systemSearchPaths?:
    | Partial<Readonly<Record<NativeExternalAppId, readonly string[]>>>
    | undefined;
  readonly onStage?: ((id: NativeExternalAppId, stage: "downloading" | null) => void) | undefined;
  readonly startupCheckMs?: number | undefined;
}

function execNativeExternalFile(
  file: string,
  args: readonly string[],
): Promise<{ readonly stdout: string; readonly stderr: string }> {
  if (file !== "/usr/bin/hdiutil" || args[0] !== "attach") {
    return execFileAsync(file, [...args], { maxBuffer: 4 * 1024 * 1024, timeout: 120_000 });
  }
  return new Promise((resolve, reject) => {
    const child = NodeChildProcess.execFile(
      file,
      [...args],
      { maxBuffer: 4 * 1024 * 1024, timeout: 120_000, env: { ...process.env, PAGER: "cat" } },
      (error, stdout, stderr) => {
        if (error) reject(error);
        else resolve({ stdout, stderr });
      },
    );
    child.stdin?.on("error", () => {});
    child.stdin?.end("Y\n");
  });
}

const defaultRunner: NativeExternalRunner = {
  execFile: execNativeExternalFile,
  spawn: (file, args, env) => {
    const child = NodeChildProcess.spawn(file, [...args], { detached: true, stdio: "ignore", env });
    child.unref();
    return child;
  },
  fetchImpl: fetchStoreDownload,
};

export function defaultNativeExternalRunner(
  onStage?: NativeExternalRunner["onStage"],
  ghosttyHudBackend?: GhosttyHudBackendBridge,
): NativeExternalRunner {
  return {
    ...defaultRunner,
    ownPermissions: true,
    onStage,
    createStoreTool,
    ghosttyTabs: createGhosttyToggleTabs(),
    ghosttyHud: createGhosttyHud(ghosttyHudBackend),
  };
}

/**
 * These record or use a camera, so macOS has to ask in their own name. Every other app keeps
 * what Agent-Native was already granted, which editors and terminals rely on.
 */
const OWN_PERMISSION_APPS: ReadonlySet<NativeExternalAppId> = new Set([
  "anarlog",
  "audacity",
  "hex",
  "meetily",
  "mixxx",
  "zen",
  "firefox",
  "yogurt",
  "opensky",
  "cap",
  "blood-browser",
]);
const SANDBOX_EXEC = "/usr/bin/sandbox-exec";

const ZED_MOD_PATCHES: Readonly<Record<string, Readonly<Record<string, unknown>>>> = {
  [ZED_CURSOR_MODE_MOD_ID]: ZED_CURSOR_MODE_SETTINGS_PATCH,
  "quiet-defaults": {
    "telemetry.diagnostics": false,
    "telemetry.metrics": false,
    autosave: "on_focus_change",
    format_on_save: "on",
    "minimap.show": "never",
    "tabs.git_status": true,
    "tabs.file_icons": true,
  },
  "minimal-focus": {
    "tab_bar.show": false,
    "git.inline_blame.enabled": false,
    current_line_highlight: "none",
    "indent_guides.enabled": false,
    "title_bar.show_sign_in": false,
    "title_bar.show_user_picture": false,
    "git_panel.button": false,
    "agent.button": false,
    "debugger.button": false,
    "terminal.button": false,
    "toolbar.breadcrumbs": false,
    "toolbar.quick_actions": false,
    "toolbar.selections_menu": false,
    "toolbar.agent_review": false,
    "title_bar.show_branch_icon": false,
    "title_bar.show_onboarding_banner": false,
    "title_bar.show_menus": false,
    "status_bar.active_language_button": false,
    "status_bar.cursor_position_button": true,
    "gutter.folds": false,
    "gutter.runnables": false,
    "scrollbar.show": "never",
    "outline_panel.button": false,
    "collaboration_panel.button": false,
    "notification_panel.button": false,
    "chat_panel.button": "never",
    "inlay_hints.enabled": false,
    "diagnostics.inline.enabled": false,
    show_whitespaces: "none",
    cursor_blink: false,
    ui_font_size: 15,
    buffer_font_size: 15,
    "buffer_line_height.custom": 1.65,
  },
};

const ZED_AGENT_TASKS_PREFIX = "Agent Native: ";

function shellSingleQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function buildRuntimeResolverPrelude(): readonly string[] {
  const pinnedRuntime = shellSingleQuote(process.execPath);
  return [
    "#!/bin/sh",
    "set -eu",
    "resolve_runtime() {",
    "  for candidate in \\",
    '    "${AGENT_NATIVE_NODE_BIN:-}" \\',
    `    ${pinnedRuntime} \\`,
    '    "$(command -v node 2>/dev/null || true)" \\',
    '    "/opt/homebrew/bin/node" \\',
    '    "/usr/local/bin/node" \\',
    '    "/Applications/Agent Native.app/Contents/MacOS/Agent Native"',
    "  do",
    '    if [ -n "$candidate" ] && [ -f "$candidate" ] && [ -x "$candidate" ]; then',
    '      printf "%s\\n" "$candidate"',
    "      return 0",
    "    fi",
    "  done",
    "  return 1",
    "}",
    "runtime=$(resolve_runtime) || {",
    '  printf "%s\\n" "Agent Native handoff helper could not find a Node or Electron runtime." >&2',
    "  exit 1",
    "}",
    "export ELECTRON_RUN_AS_NODE=1",
  ];
}

function zedHandoffScriptPath(profileDir: string): string {
  return NodePath.join(profileDir, "bin", "an-zed-handoff.sh");
}

function buildZedHandoffScript(): string {
  const js = [
    'const fs = require("node:fs");',
    'const path = require("node:path");',
    "const args = process.argv.slice(1);",
    'if (args[0] === "--") args.shift();',
    "const [scriptPath, kind, worktree, file, row, selection] = args;",
    'if (kind === "selection" && !selection?.trim()) { console.error("Select code in Zed first."); process.exit(1); }',
    "const profileDir = path.dirname(path.dirname(fs.realpathSync(scriptPath)));",
    'const out = path.join(profileDir, "assistant-requests.jsonl");',
    "fs.mkdirSync(profileDir, { recursive: true, mode: 0o700 });",
    'const rec = { app: "zed", kind: kind ?? "selection", worktree: worktree ?? "", file: file ?? "", row: row ?? "", selection: selection ?? "", createdAt: new Date().toISOString() };',
    'fs.appendFileSync(out, JSON.stringify(rec) + "\\n", { mode: 0o600 });',
    'console.log("Selection saved for the assistant.");',
  ].join(" ");
  return [
    ...buildRuntimeResolverPrelude(),
    'kind="${1:-selection}"',
    'file="${ZED_FILE:-}"',
    'row="${ZED_ROW:-}"',
    'worktree="${ZED_WORKTREE_ROOT:-}"',
    'selection="${ZED_SELECTED_TEXT:-}"',
    `exec "$runtime" -e '${js}' -- "$0" "$kind" "$worktree" "$file" "$row" "$selection"`,
    "",
  ].join("\n");
}

function zedAgentTasks(profileDir: string) {
  const helper = zedHandoffScriptPath(profileDir);
  return [
    {
      label: `${ZED_AGENT_TASKS_PREFIX}Ask assistant about selection`,
      command: "/bin/sh",
      args: [helper, "selection"],
      cwd: "$ZED_WORKTREE_ROOT",
      use_new_terminal: false,
      allow_concurrent_runs: true,
      reveal: "always",
    },
  ] as const;
}

// Launch Services can select a personal window when the same app has several profiles.
// Prints how many windows are on screen, waiting a moment for one to unhide or change Space.
// No window titles or Screen Recording permission needed. For a PID-addressed reopen,
// hold the NSRunningApplication across activation and delivery.
const activateProfileWindow = `
ObjC.import("AppKit");
ObjC.import("CoreGraphics");
function run([pid, executable, bundle, identifier]) {
  const lookup = () => $.NSRunningApplication.runningApplicationWithProcessIdentifier(Number(pid));
  const app = lookup();
  const resolve = (url) => ObjC.unwrap(url.URLByResolvingSymlinksInPath.path);
  const expected = resolve($.NSURL.fileURLWithPath(executable));
  const directory = bundle && resolve($.NSURL.fileURLWithPath(bundle));
  function verify() {
    if (app.isNil() || !app.isEqual(lookup()) || resolve(app.executableURL) !== expected ||
        (bundle && (resolve(app.bundleURL) !== directory ||
          ObjC.unwrap(app.bundleIdentifier) !== identifier)))
      throw new Error("The running app changed.");
  }
  verify();
  const screens = $.NSScreen.screens;
  if (Number(screens.count) === 0) return "no-display";
  const height = screens.objectAtIndex(0).frame.size.height;
  const displays = Array.from({ length: screens.count }, (_, i) => {
    const { origin, size } = screens.objectAtIndex(i).frame;
    return { x: origin.x, y: height - origin.y - size.height, width: size.width, height: size.height };
  });
  function count() {
    const rows = ObjC.deepUnwrap(ObjC.castRefToObject(
      $.CGWindowListCopyWindowInfo($.kCGWindowListOptionOnScreenOnly, $.kCGNullWindowID)));
    return rows.filter((w) => {
      if (w.kCGWindowOwnerPID !== Number(pid) || w.kCGWindowLayer !== 0 || !(w.kCGWindowAlpha > 0))
        return false;
      const { X, Y, Width, Height } = w.kCGWindowBounds;
      if (!(Width > 1 && Height > 1)) return false;
      return w.kCGWindowIsOnscreen && displays.some((d) =>
        Math.min(X + Width, d.x + d.width) - Math.max(X, d.x) > 1 &&
        Math.min(Y + Height, d.y + d.height) - Math.max(Y, d.y) > 1);
    }).length;
  }
  function restoreExistingWindow() {
    ObjC.import("ApplicationServices");
    if (!$.AXIsProcessTrusted()) return false;
    const owner = $.AXUIElementCreateApplication(Number(pid));
    $.AXUIElementSetMessagingTimeout(owner, 0.4);
    const result = Ref();
    if ($.AXUIElementCopyAttributeValue(owner, $("AXWindows"), result) !== 0) return false;
    const list = ObjC.castRefToObject(result[0]);
    let found = false;
    const deadline = Date.now() + 800;
    for (let i = 0; i < list.count && Date.now() < deadline; i++) {
      const window = list.objectAtIndex(i);
      $.AXUIElementSetMessagingTimeout(window, 0.4);
      const minimized = Ref();
      if ($.AXUIElementCopyAttributeValue(window, $("AXMinimized"), minimized) !== 0) continue;
      const isMinimized = ObjC.unwrap(ObjC.castRefToObject(minimized[0]));
      if (!isMinimized) {
        const role = Ref();
        if ($.AXUIElementCopyAttributeValue(window, $("AXSubrole"), role) !== 0 ||
            ObjC.unwrap(ObjC.castRefToObject(role[0])) !== "AXStandardWindow") continue;
      }
      verify();
      found = true;
      if (isMinimized)
        $.AXUIElementSetAttributeValue(window, $("AXMinimized"), $.kCFBooleanFalse);
      if ($.AXUIElementPerformAction(window, $("AXRaise")) === 0) break;
    }
    return found;
  }
  const tick = () => $.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(0.1));
  function waitForWindow(tries) {
    let windows = count();
    while (!windows && tries-- > 0) {
      tick();
      windows = count();
    }
    return windows;
  }
  function activate() {
    verify();
    return app.activateWithOptions(
      $.NSApplicationActivateIgnoringOtherApps | $.NSApplicationActivateAllWindows);
  }
  let attempts = 20;
  while (!app.isFinishedLaunching && !count() && attempts-- > 0) tick();
  if (bundle && !app.isFinishedLaunching && !count()) return "starting";
  verify();
  if (app.isHidden) app.unhide;
  const activated = activate();
  let windows = waitForWindow(8);
  if (windows && !activated && !activate()) throw new Error("Could not activate the custom app window.");
  // CoreGraphics includes permanent hidden helper windows. Only AX can confirm a user window.
  if (!windows && restoreExistingWindow()) {
    activate();
    windows = waitForWindow(10);
    verify();
    if (!windows) return "offscreen";
    if (!activate()) throw new Error("Could not activate the restored window.");
  }
  if (bundle && !windows) {
    // kCoreEventClass / kAEReopenApplication, never a URL or bundle-id target.
    const descriptor = $.NSAppleEventDescriptor;
    const target = descriptor.descriptorWithProcessIdentifier(Number(pid));
    if (target.descriptorType !== 0x6b706964) throw new Error("Missing process target.");
    const event = descriptor.appleEventWithEventClassEventIDTargetDescriptorReturnIDTransactionID(
      0x61657674, 0x72617070, target, -1, 0);
    if (!count()) {
      verify();
      const error = $();
      const reply = event.sendEventWithOptionsTimeoutError(
        $.NSAppleEventSendWaitForReply | $.NSAppleEventSendCanInteract, 60, error);
      // A successful send can carry a refusal in the reply's keyErrorNumber ('errn').
      let status = error.isNil() ? 0 : Number(error.code);
      if (!reply.isNil()) {
        const number = reply.paramDescriptorForKeyword(0x6572726e);
        if (!number.isNil()) status = Number(number.int32Value);
      }
      if (status === -1712) return "timeout";
      if (status === -1743 || status === -1744) return "denied";
      if (reply.isNil() || status !== 0) throw new Error("Could not send reopen.");
    }
    windows = waitForWindow(15);
    verify();
    if (windows && !activate()) throw new Error("Could not activate the reopened window.");
  }
  verify();
  return String(windows);
}`;

/**
 * Browsers that open a window in the running copy when started again on the same profile. A
 * macOS reopen event would do it too, but asks the person for permission to control the app.
 */
const reopensWindow = (id: NativeExternalAppId) =>
  id === "brave" || id === "zen" || id === "firefox";

/** Zen's isolation flags make a second start ignore the running copy; the profile still pins it. */
function reopenLaunch(args: readonly string[], env: NodeJS.ProcessEnv) {
  const { MOZ_NO_REMOTE: _, ...rest } = env;
  return {
    args: args.filter((arg) => arg !== "--new-instance" && arg !== "--no-remote"),
    env: rest,
  };
}

function ghosttyHandoffScriptPath(profileDir: string): string {
  return NodePath.join(profileDir, "bin", "an-ghostty-handoff.sh");
}

function buildGhosttyHandoffScript(): string {
  const js = [
    'const fs = require("node:fs");',
    'const path = require("node:path");',
    'const tty = require("node:tty");',
    "const args = process.argv.slice(1);",
    'if (args[0] === "--") args.shift();',
    "const scriptPath = args[0];",
    'const note = args[1] ?? "";',
    "const profileDir = path.dirname(path.dirname(fs.realpathSync(scriptPath)));",
    'const out = path.join(profileDir, "assistant-requests.jsonl");',
    "const MAX = 16000;",
    "async function readTail() {",
    '  if (tty.isatty(0)) return "";',
    '  let buf = "";',
    '  process.stdin.setEncoding("utf8");',
    "  for await (const chunk of process.stdin) {",
    "    buf += chunk;",
    "    if (buf.length > MAX * 2) buf = buf.slice(-MAX);",
    "  }",
    "  return buf.slice(-MAX);",
    "}",
    "readTail().then((excerpt) => {",
    "  fs.mkdirSync(profileDir, { recursive: true, mode: 0o700 });",
    '  const rec = { app: "ghostty", cwd: process.cwd(), note, excerpt, createdAt: new Date().toISOString() };',
    '  fs.appendFileSync(out, JSON.stringify(rec) + "\\n", { mode: 0o600 });',
    '  console.log("Saved Agent Native terminal handoff (" + rec.excerpt.length + " chars) -> " + out);',
    "}, (err) => {",
    "  console.error(err instanceof Error ? err.message : String(err));",
    "  process.exit(1);",
    "});",
  ].join(" ");
  return [
    ...buildRuntimeResolverPrelude(),
    'note="${1:-}"',
    `exec "$runtime" -e '${js}' -- "$0" "$note"`,
    "",
  ].join("\n");
}

function ghosttyModLines(profileDir: string, modId: string): readonly string[] | undefined {
  if (modId === "assistant-handoff") {
    return [
      "# Assistant scrollback & screen handoff (Agent Native mod)",
      "keybind = super+shift+a=write_scrollback_file:copy",
      "keybind = super+alt+a=write_screen_file:copy",
      `env = AGENT_NATIVE_GHOSTTY_HANDOFF=${ghosttyHandoffScriptPath(profileDir)}`,
    ];
  }
  if (modId === "macos-comfort") {
    return [
      "# macOS comfort & quick terminal defaults (Agent Native mod)",
      "macos-option-as-alt = true",
      "copy-on-select = clipboard",
      "window-padding-x = 14",
      "window-padding-y = 12",
      "background-opacity = 0.96",
      "keybind = global:ctrl+grave_accent=toggle_quick_terminal",
      "quick-terminal-position = top",
      "quick-terminal-autohide = true",
      "shell-integration-features = cursor,sudo,title",
    ];
  }
  return undefined;
}

interface JsoncToken {
  readonly kind: "punct" | "string" | "atom";
  readonly value: string;
  readonly start: number;
  readonly end: number;
}

interface JsoncPropNode {
  readonly key: string;
  readonly keyStart: number;
  readonly valueStart: number;
  readonly valueEnd: number;
  readonly trailingCommaIndex: number | null;
  readonly obj?: JsoncObjectNode | undefined;
}

interface JsoncObjectNode {
  readonly start: number;
  readonly end: number;
  readonly props: readonly JsoncPropNode[];
}

function tokenizeJsonc(raw: string): readonly JsoncToken[] {
  const tokens: JsoncToken[] = [];
  let i = 0;
  while (i < raw.length) {
    const ch = raw[i]!;
    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n") {
      i++;
      continue;
    }
    if (ch === "/" && raw[i + 1] === "/") {
      i += 2;
      while (i < raw.length && raw[i] !== "\n") i++;
      continue;
    }
    if (ch === "/" && raw[i + 1] === "*") {
      i += 2;
      while (i < raw.length - 1 && !(raw[i] === "*" && raw[i + 1] === "/")) i++;
      if (i >= raw.length - 1) return [];
      i += 2;
      continue;
    }
    if (ch === '"') {
      const start = i++;
      let escaped = false;
      while (i < raw.length) {
        const c = raw[i++]!;
        if (escaped) escaped = false;
        else if (c === "\\") escaped = true;
        else if (c === '"') break;
      }
      tokens.push({ kind: "string", value: raw.slice(start, i), start, end: i });
      continue;
    }
    if (ch === "{" || ch === "}" || ch === "[" || ch === "]" || ch === ":" || ch === ",") {
      tokens.push({ kind: "punct", value: ch, start: i, end: i + 1 });
      i++;
      continue;
    }
    const start = i;
    while (i < raw.length && !/[\s{}[\]:,"/]/.test(raw[i]!)) i++;
    if (i === start) return [];
    tokens.push({ kind: "atom", value: raw.slice(start, i), start, end: i });
  }
  return tokens;
}

function parseJsoncObjectTree(raw: string): JsoncObjectNode | null {
  const tokens = tokenizeJsonc(raw);
  let pos = 0;

  function skipValue(): { start: number; end: number; obj?: JsoncObjectNode } | null {
    const tok = tokens[pos];
    if (!tok) return null;
    if (tok.kind === "punct" && tok.value === "{") {
      const obj = parseObject();
      return obj ? { start: obj.start, end: obj.end, obj } : null;
    }
    if (tok.kind === "punct" && tok.value === "[") {
      const start = tok.start;
      pos++;
      while (pos < tokens.length) {
        if (tokens[pos]!.kind === "punct" && tokens[pos]!.value === "]") {
          const end = tokens[pos]!.end;
          pos++;
          return { start, end };
        }
        if (!skipValue()) return null;
        if (tokens[pos]?.kind === "punct" && tokens[pos]!.value === ",") pos++;
      }
      return null;
    }
    if (tok.kind === "string" || tok.kind === "atom") {
      pos++;
      return { start: tok.start, end: tok.end };
    }
    return null;
  }

  function parseObject(): JsoncObjectNode | null {
    const open = tokens[pos];
    if (!open || open.kind !== "punct" || open.value !== "{") return null;
    pos++;
    const props: JsoncPropNode[] = [];
    while (pos < tokens.length) {
      const cur = tokens[pos]!;
      if (cur.kind === "punct" && cur.value === "}") {
        pos++;
        return { start: open.start, end: cur.end, props };
      }
      if (cur.kind !== "string") return null;
      const key = JSON.parse(cur.value) as string;
      const keyStart = cur.start;
      pos++;
      const colon = tokens[pos];
      if (!colon || colon.kind !== "punct" || colon.value !== ":") return null;
      pos++;
      const val = skipValue();
      if (!val) return null;
      let trailingCommaIndex: number | null = null;
      if (tokens[pos]?.kind === "punct" && tokens[pos]!.value === ",") {
        trailingCommaIndex = tokens[pos]!.start;
        pos++;
      }
      props.push({
        key,
        keyStart,
        valueStart: val.start,
        valueEnd: val.end,
        trailingCommaIndex,
        obj: val.obj,
      });
    }
    return null;
  }

  const root = parseObject();
  return root && pos === tokens.length ? root : null;
}

function lineIndentAt(raw: string, index: number): string {
  const lineStart = raw.lastIndexOf("\n", index - 1) + 1;
  const prefix = raw.slice(lineStart, index);
  const match = /^([ \t]*)/.exec(prefix);
  return match?.[1] ?? "";
}

function formatIndentedJsonValue(value: unknown, baseIndent: string): string {
  const formatted = JSON.stringify(value, null, 2);
  if (!formatted.includes("\n")) return formatted;
  return formatted
    .split("\n")
    .map((line, idx) => (idx === 0 ? line : `${baseIndent}${line}`))
    .join("\n");
}

function buildNestedObject(parts: readonly string[], value: unknown): unknown {
  let acc: unknown = value;
  for (let i = parts.length - 1; i >= 0; i--) {
    acc = { [parts[i]!]: acc };
  }
  return acc;
}

function findObjectAtPath(
  root: JsoncObjectNode,
  parts: readonly string[],
): { readonly parent: JsoncObjectNode; readonly prop: JsoncPropNode | undefined } | null {
  let current: JsoncObjectNode = root;
  for (let i = 0; i < parts.length - 1; i++) {
    const match = current.props.find((p) => p.key === parts[i]);
    if (!match?.obj) return null;
    current = match.obj;
  }
  const leafKey = parts[parts.length - 1]!;
  return { parent: current, prop: current.props.find((p) => p.key === leafKey) };
}

function setJsoncPath(raw: string, dotPath: string, value: unknown): string {
  const root = parseJsoncObjectTree(raw);
  if (!root) {
    throw new Error("Could not parse Zed's isolated settings.json as a JSONC object.");
  }
  const parts = dotPath.split(".");
  let current: JsoncObjectNode = root;
  let depth = 0;
  while (depth < parts.length - 1) {
    const match = current.props.find((p) => p.key === parts[depth]);
    if (!match) {
      // Insert nested object at this level.
      const nestedValue = buildNestedObject(parts.slice(depth + 1), value);
      return insertJsoncProperty(raw, current, parts[depth]!, nestedValue);
    }
    if (!match.obj) {
      const nestedValue = buildNestedObject(parts.slice(depth + 1), value);
      const indent = lineIndentAt(raw, match.keyStart);
      return (
        raw.slice(0, match.valueStart) +
        formatIndentedJsonValue(nestedValue, indent) +
        raw.slice(match.valueEnd)
      );
    }
    current = match.obj;
    depth++;
  }

  const leafKey = parts[parts.length - 1]!;
  const existing = current.props.find((p) => p.key === leafKey);
  if (existing) {
    const indent = lineIndentAt(raw, existing.keyStart);
    return (
      raw.slice(0, existing.valueStart) +
      formatIndentedJsonValue(value, indent) +
      raw.slice(existing.valueEnd)
    );
  }
  return insertJsoncProperty(raw, current, leafKey, value);
}

function insertJsoncProperty(
  raw: string,
  obj: JsoncObjectNode,
  key: string,
  value: unknown,
): string {
  const closeIndex = obj.end - 1;
  const parentIndent = lineIndentAt(raw, obj.start);
  const lastProp = obj.props[obj.props.length - 1];
  const propIndent = lastProp ? lineIndentAt(raw, lastProp.keyStart) : `${parentIndent}  `;
  const rendered = `${propIndent}${JSON.stringify(key)}: ${formatIndentedJsonValue(value, propIndent)}`;

  if (!lastProp) {
    const inner = raw.slice(obj.start + 1, closeIndex);
    if (inner.trim().length === 0) {
      return `${raw.slice(0, obj.start + 1)}\n${rendered}\n${parentIndent}${raw.slice(closeIndex)}`;
    }
    const needsLeadingNewline = !inner.endsWith("\n");
    return (
      raw.slice(0, closeIndex) +
      (needsLeadingNewline ? "\n" : "") +
      `${rendered}\n${parentIndent}` +
      raw.slice(closeIndex)
    );
  }

  let updated = raw;
  let adjustedClose = closeIndex;
  if (lastProp.trailingCommaIndex === null) {
    updated = `${updated.slice(0, lastProp.valueEnd)},${updated.slice(lastProp.valueEnd)}`;
    adjustedClose += 1;
  }
  const beforeCloseLineStart = updated.lastIndexOf("\n", adjustedClose - 1) + 1;
  const prefixBeforeBrace = updated.slice(beforeCloseLineStart, adjustedClose);
  const insertAt = /^[ \t]*$/.test(prefixBeforeBrace) ? beforeCloseLineStart : adjustedClose;
  const needsLeadingNewline = insertAt > 0 && updated[insertAt - 1] !== "\n";
  const trailing = insertAt === beforeCloseLineStart ? "\n" : `\n${parentIndent}`;
  return (
    updated.slice(0, insertAt) +
    (needsLeadingNewline ? "\n" : "") +
    rendered +
    trailing +
    updated.slice(insertAt)
  );
}

interface JsoncArrayItemNode {
  readonly start: number;
  readonly end: number;
  readonly trailingCommaIndex: number | null;
}

interface JsoncArrayNode {
  readonly start: number;
  readonly end: number;
  readonly items: readonly JsoncArrayItemNode[];
}

function parseJsoncArrayTree(raw: string): JsoncArrayNode | null {
  const tokens = tokenizeJsonc(raw);
  let pos = 0;

  function skipValue(): { start: number; end: number } | null {
    const tok = tokens[pos];
    if (!tok) return null;
    if (tok.kind === "punct" && tok.value === "{") {
      const start = tok.start;
      pos++;
      while (pos < tokens.length) {
        if (tokens[pos]!.kind === "punct" && tokens[pos]!.value === "}") {
          const end = tokens[pos]!.end;
          pos++;
          return { start, end };
        }
        if (tokens[pos]!.kind !== "string") return null;
        pos++;
        if (tokens[pos]?.kind !== "punct" || tokens[pos]!.value !== ":") return null;
        pos++;
        if (!skipValue()) return null;
        if (tokens[pos]?.kind === "punct" && tokens[pos]!.value === ",") pos++;
      }
      return null;
    }
    if (tok.kind === "punct" && tok.value === "[") {
      const start = tok.start;
      pos++;
      while (pos < tokens.length) {
        if (tokens[pos]!.kind === "punct" && tokens[pos]!.value === "]") {
          const end = tokens[pos]!.end;
          pos++;
          return { start, end };
        }
        if (!skipValue()) return null;
        if (tokens[pos]?.kind === "punct" && tokens[pos]!.value === ",") pos++;
      }
      return null;
    }
    if (tok.kind === "string" || tok.kind === "atom") {
      pos++;
      return { start: tok.start, end: tok.end };
    }
    return null;
  }

  const open = tokens[pos];
  if (!open || open.kind !== "punct" || open.value !== "[") return null;
  pos++;
  const items: JsoncArrayItemNode[] = [];
  while (pos < tokens.length) {
    const cur = tokens[pos]!;
    if (cur.kind === "punct" && cur.value === "]") {
      pos++;
      return pos === tokens.length ? { start: open.start, end: cur.end, items } : null;
    }
    const val = skipValue();
    if (!val) return null;
    let trailingCommaIndex: number | null = null;
    if (tokens[pos]?.kind === "punct" && tokens[pos]!.value === ",") {
      trailingCommaIndex = tokens[pos]!.start;
      pos++;
    }
    items.push({ start: val.start, end: val.end, trailingCommaIndex });
  }
  return null;
}

function insertJsoncArrayItem(raw: string, arr: JsoncArrayNode, value: unknown): string {
  const closeIndex = arr.end - 1;
  const parentIndent = lineIndentAt(raw, arr.start);
  const lastItem = arr.items[arr.items.length - 1];
  const itemIndent = lastItem ? lineIndentAt(raw, lastItem.start) : `${parentIndent}  `;
  const rendered = `${itemIndent}${formatIndentedJsonValue(value, itemIndent)}`;

  if (!lastItem) {
    const inner = raw.slice(arr.start + 1, closeIndex);
    if (inner.trim().length === 0) {
      return `${raw.slice(0, arr.start + 1)}\n${rendered}\n${parentIndent}${raw.slice(closeIndex)}`;
    }
    const needsLeadingNewline = !inner.endsWith("\n");
    return (
      raw.slice(0, closeIndex) +
      (needsLeadingNewline ? "\n" : "") +
      `${rendered}\n${parentIndent}` +
      raw.slice(closeIndex)
    );
  }

  let updated = raw;
  let adjustedClose = closeIndex;
  if (lastItem.trailingCommaIndex === null) {
    updated = `${updated.slice(0, lastItem.end)},${updated.slice(lastItem.end)}`;
    adjustedClose += 1;
  }
  const beforeCloseLineStart = updated.lastIndexOf("\n", adjustedClose - 1) + 1;
  const prefixBeforeBracket = updated.slice(beforeCloseLineStart, adjustedClose);
  const insertAt = /^[ \t]*$/.test(prefixBeforeBracket) ? beforeCloseLineStart : adjustedClose;
  const needsLeadingNewline = insertAt > 0 && updated[insertAt - 1] !== "\n";
  const trailing = insertAt === beforeCloseLineStart ? "\n" : `\n${parentIndent}`;
  return (
    updated.slice(0, insertAt) +
    (needsLeadingNewline ? "\n" : "") +
    rendered +
    trailing +
    updated.slice(insertAt)
  );
}

function removeJsoncArrayItem(raw: string, arr: JsoncArrayNode, item: JsoncArrayItemNode): string {
  const index = arr.items.indexOf(item);
  const prev = index > 0 ? arr.items[index - 1] : undefined;
  const isLast = index === arr.items.length - 1;

  let start = item.start;
  const lineStart = raw.lastIndexOf("\n", start - 1) + 1;
  if (/^[ \t]*$/.test(raw.slice(lineStart, start))) {
    start = lineStart;
  }

  let end = item.trailingCommaIndex !== null ? item.trailingCommaIndex + 1 : item.end;
  const nextNewline = raw.indexOf("\n", end);
  if (nextNewline !== -1 && /^[ \t]*$/.test(raw.slice(end, nextNewline))) {
    end = nextNewline + 1;
  }

  let result = raw.slice(0, start) + raw.slice(end);
  if (isLast && prev && prev.trailingCommaIndex !== null && item.trailingCommaIndex === null) {
    result = result.slice(0, prev.trailingCommaIndex) + result.slice(prev.trailingCommaIndex + 1);
  }
  return result;
}

function hasJsoncComments(raw: string): boolean {
  let inString = false;
  let escaped = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!;
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === "/" && (raw[i + 1] === "/" || raw[i + 1] === "*")) {
      return true;
    }
  }
  return false;
}

function deleteJsoncPath(
  raw: string,
  dotPath: string,
  shouldPruneEmptyParent: (parentPath: string) => boolean,
): { readonly text: string; readonly keptEmptyParent?: string | undefined } {
  const parts = dotPath.split(".");
  let next = raw;
  let keptEmptyParent: string | undefined;
  for (let len = parts.length; len >= 1; len--) {
    const root = parseJsoncObjectTree(next);
    if (!root) break;
    const subParts = parts.slice(0, len);
    const found = findObjectAtPath(root, subParts);
    if (!found?.prop) break;
    if (len < parts.length) {
      const parentPath = subParts.join(".");
      // Keep emptied parent objects that already existed before mods or still contain comments.
      const obj = found.prop.obj;
      if (!obj || obj.props.length > 0) break;
      const inner = next.slice(obj.start + 1, obj.end - 1);
      if (!shouldPruneEmptyParent(parentPath) || inner.trim().length > 0) {
        keptEmptyParent = parentPath;
        break;
      }
    }
    next = removeJsoncProperty(next, found.parent, found.prop);
  }
  return { text: next, keptEmptyParent };
}

function removeJsoncProperty(raw: string, obj: JsoncObjectNode, prop: JsoncPropNode): string {
  const index = obj.props.indexOf(prop);
  const prev = index > 0 ? obj.props[index - 1] : undefined;
  const isLast = index === obj.props.length - 1;

  let start = prop.keyStart;
  const lineStart = raw.lastIndexOf("\n", start - 1) + 1;
  if (/^[ \t]*$/.test(raw.slice(lineStart, start))) {
    start = lineStart;
  }

  let end = prop.trailingCommaIndex !== null ? prop.trailingCommaIndex + 1 : prop.valueEnd;
  const nextNewline = raw.indexOf("\n", end);
  if (nextNewline !== -1 && /^[ \t]*$/.test(raw.slice(end, nextNewline))) {
    end = nextNewline + 1;
  }

  let result = raw.slice(0, start) + raw.slice(end);
  if (isLast && prev && prev.trailingCommaIndex !== null && prop.trailingCommaIndex === null) {
    result = result.slice(0, prev.trailingCommaIndex) + result.slice(prev.trailingCommaIndex + 1);
  }
  return result;
}

function stripJsoncCommentsAndTrailingCommas(raw: string): string {
  let out = "";
  let inString = false;
  let escaped = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!;
    const next = raw[i + 1];
    if (inString) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }
    if (ch === "/" && next === "/") {
      while (i < raw.length && raw[i] !== "\n") i++;
      if (i < raw.length) out += "\n";
      continue;
    }
    if (ch === "}" || ch === "]") {
      // Strings end in a quote, so a comma at the end of `out` is always structural here.
      out = out.replace(/,\s*$/, "");
    }
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < raw.length - 1 && !(raw[i] === "*" && raw[i + 1] === "/")) i++;
      if (i >= raw.length - 1) {
        throw new SyntaxError("Unterminated block comment");
      }
      i++;
      continue;
    }
    out += ch;
  }
  return out;
}

function findDuplicateJsoncObjectKey(raw: string): string | null {
  const tokens = tokenizeJsonc(raw);
  let pos = 0;

  function scanValue(): string | null {
    const tok = tokens[pos];
    if (!tok) return null;
    if (tok.kind === "punct" && tok.value === "{") {
      pos++;
      const seen = new Set<string>();
      while (pos < tokens.length) {
        const cur = tokens[pos]!;
        if (cur.kind === "punct" && cur.value === "}") {
          pos++;
          return null;
        }
        if (cur.kind !== "string") return null;
        const key = JSON.parse(cur.value) as string;
        if (seen.has(key)) return key;
        seen.add(key);
        pos++;
        if (tokens[pos]?.kind !== "punct" || tokens[pos]!.value !== ":") return null;
        pos++;
        const nestedDup = scanValue();
        if (nestedDup !== null) return nestedDup;
        if (tokens[pos]?.kind === "punct" && tokens[pos]!.value === ",") pos++;
      }
      return null;
    }
    if (tok.kind === "punct" && tok.value === "[") {
      pos++;
      while (pos < tokens.length) {
        if (tokens[pos]!.kind === "punct" && tokens[pos]!.value === "]") {
          pos++;
          return null;
        }
        const nestedDup = scanValue();
        if (nestedDup !== null) return nestedDup;
        if (tokens[pos]?.kind === "punct" && tokens[pos]!.value === ",") pos++;
      }
      return null;
    }
    pos++;
    return null;
  }

  return scanValue();
}

function taskReferencesHelper(entry: unknown, helperPath: string): boolean {
  if (!isPlainRecord(entry)) return false;
  if (typeof entry.command === "string" && entry.command.includes(helperPath)) return true;
  if (Array.isArray(entry.args)) {
    return entry.args.some((arg) => typeof arg === "string" && arg.includes(helperPath));
  }
  return false;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function getNestedValue(
  root: Record<string, unknown>,
  dotPath: string,
): { readonly exists: boolean; readonly value: unknown } {
  const parts = dotPath.split(".");
  let cursor: unknown = root;
  for (let i = 0; i < parts.length; i++) {
    if (!isPlainRecord(cursor)) return { exists: false, value: undefined };
    const key = parts[i]!;
    if (!Object.hasOwn(cursor, key)) return { exists: false, value: undefined };
    cursor = cursor[key];
  }
  return { exists: true, value: cursor };
}

function setNestedValue(root: Record<string, unknown>, dotPath: string, value: unknown): void {
  const parts = dotPath.split(".");
  let cursor: Record<string, unknown> = root;
  for (let i = 0; i < parts.length - 1; i++) {
    const key = parts[i]!;
    const existing = cursor[key];
    if (!isPlainRecord(existing)) {
      cursor[key] = {};
    }
    cursor = cursor[key] as Record<string, unknown>;
  }
  cursor[parts[parts.length - 1]!] = value;
}

function deleteNestedValue(
  root: Record<string, unknown>,
  dotPath: string,
  shouldPruneEmptyParent: (parentPath: string) => boolean = () => true,
): void {
  const parts = dotPath.split(".");
  const trail: Array<{ obj: Record<string, unknown>; key: string; path: string }> = [];
  let cursor: unknown = root;
  for (let i = 0; i < parts.length; i++) {
    if (!isPlainRecord(cursor)) return;
    const key = parts[i]!;
    if (!Object.hasOwn(cursor, key)) return;
    trail.push({ obj: cursor, key, path: parts.slice(0, i + 1).join(".") });
    cursor = cursor[key];
  }
  const leaf = trail.pop();
  if (!leaf) return;
  delete leaf.obj[leaf.key];
  while (trail.length > 0) {
    const parent = trail.pop()!;
    const candidate = parent.obj[parent.key];
    if (
      isPlainRecord(candidate) &&
      Object.keys(candidate).length === 0 &&
      shouldPruneEmptyParent(parent.path)
    ) {
      delete parent.obj[parent.key];
    } else {
      break;
    }
  }
}

function parentPathsOf(dotPath: string): readonly string[] {
  const parts = dotPath.split(".");
  const parents: string[] = [];
  for (let i = 1; i < parts.length; i++) {
    parents.push(parts.slice(0, i).join("."));
  }
  return parents;
}

async function atomicWriteFile(filePath: string, content: string, mode = 0o600): Promise<void> {
  const dir = NodePath.dirname(filePath);
  await NodeFSP.mkdir(dir, { recursive: true, mode: 0o700 });
  const temp = NodePath.join(dir, `.${NodePath.basename(filePath)}-${NodeCrypto.randomUUID()}.tmp`);
  try {
    await NodeFSP.writeFile(temp, content, { flag: "wx", mode });
    await NodeFSP.rename(temp, filePath);
  } catch (error) {
    await NodeFSP.rm(temp, { force: true }).catch(() => {});
    throw error;
  }
}

async function writeFileIfChanged(filePath: string, content: string, mode = 0o600): Promise<void> {
  const existing = await NodeFSP.readFile(filePath, "utf8").catch(() => undefined);
  if (existing === content) return;
  await atomicWriteFile(filePath, content, mode);
}

function validateZedEditableFile(file: string, content: string): void {
  const trimmed = content.trim();
  if (!trimmed) return;
  let stripped: string;
  try {
    stripped = stripJsoncCommentsAndTrailingCommas(trimmed).trim();
  } catch (error) {
    throw new Error(
      `Zed's isolated ${file} contains invalid JSON. Fix the file before continuing.`,
      { cause: error },
    );
  }
  if (!stripped) return;
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripped) as unknown;
  } catch (error) {
    throw new Error(
      `Zed's isolated ${file} contains invalid JSON. Fix the file before continuing.`,
      { cause: error },
    );
  }
  const duplicateKey = findDuplicateJsoncObjectKey(trimmed);
  if (duplicateKey !== null) {
    throw new Error(
      `Zed's isolated ${file} contains duplicate key ${JSON.stringify(duplicateKey)}. Fix the file before continuing.`,
    );
  }
  if (file === "settings.json" && !isPlainRecord(parsed)) {
    throw new Error("Zed's isolated settings.json must have a JSON object at the top level.");
  }
  if ((file === "tasks.json" || file === "keymap.json") && !Array.isArray(parsed)) {
    throw new Error(`Zed's isolated ${file} must have a JSON array at the top level.`);
  }
}

async function syncZedTasksFile(
  profileDir: string,
  configDir: string,
  enabledMods: ReadonlySet<string>,
  state: StoredState,
): Promise<{
  readonly managedTasks?: Record<string, unknown> | undefined;
  readonly tasksFileCreated?: boolean | undefined;
}> {
  const tasksPath = NodePath.join(configDir, "tasks.json");
  const handoffHelperPath = zedHandoffScriptPath(profileDir);
  const workspaceHelperPath = zedWorkspaceScriptPath(profileDir);
  const compareSyntaxHelperPath = zedCompareSyntaxScriptPath(profileDir);
  const agentTasksEnabled = enabledMods.has("agent-tasks");
  const workspaceEnabled = enabledMods.has(ZED_OPEN_WORKSPACE_MOD_ID);
  const compareSyntaxEnabled = enabledMods.has(ZED_COMPARE_SYNTAX_MOD_ID);
  const desiredList: Array<Record<string, unknown> & { readonly label: string }> = [
    ...(agentTasksEnabled ? zedAgentTasks(profileDir) : []),
    ...(workspaceEnabled ? zedWorkspaceTasks(profileDir) : []),
    ...(compareSyntaxEnabled ? zedCompareSyntaxTasks(profileDir) : []),
  ];
  const allKnownManagedTasks: Array<Record<string, unknown> & { readonly label: string }> = [
    ...zedAgentTasks(profileDir),
    ...zedWorkspaceTasks(profileDir),
    ...zedCompareSyntaxTasks(profileDir),
  ];
  const desiredLabels = new Set(desiredList.map((task) => task.label));
  const prevManagedTasks: Record<string, unknown> = { ...state.managedTasks };
  const hadTrackedTasks = Object.keys(prevManagedTasks).length > 0;
  let rawContent: string | undefined;
  let existing: unknown[] = [];
  let existed = false;
  let commentOnly = false;
  try {
    const raw = await NodeFSP.readFile(tasksPath, "utf8");
    rawContent = raw;
    existed = true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException | null)?.code !== "ENOENT") {
      throw new Error("Could not read Zed's isolated tasks.json.", { cause: error });
    }
  }

  // Skip touching tasks.json when no task mod is enabled and no managed entries are present.
  if (
    desiredList.length === 0 &&
    (!existed ||
      (!hadTrackedTasks &&
        !rawContent?.includes(ZED_AGENT_TASKS_PREFIX) &&
        !rawContent?.includes(ZED_OPEN_WORKSPACE_TASK_LABEL) &&
        !rawContent?.includes(ZED_COMPARE_SYNTAX_TASK_LABEL)))
  ) {
    await NodeFSP.rm(handoffHelperPath, { force: true }).catch(() => {});
    await NodeFSP.rm(workspaceHelperPath, { force: true }).catch(() => {});
    await NodeFSP.rm(compareSyntaxHelperPath, { force: true }).catch(() => {});
    return { managedTasks: undefined, tasksFileCreated: undefined };
  }

  if (existed && rawContent !== undefined) {
    const trimmed = rawContent.trim();
    if (trimmed) {
      let stripped: string;
      try {
        stripped = stripJsoncCommentsAndTrailingCommas(trimmed).trim();
      } catch (error) {
        throw new Error(
          "Could not update Zed's isolated tasks.json because it contains invalid JSON. Fix the file before changing mods.",
          { cause: error },
        );
      }
      if (!stripped) {
        commentOnly = true;
      } else {
        let parsed: unknown;
        try {
          parsed = JSON.parse(stripped) as unknown;
        } catch (error) {
          throw new Error(
            "Could not update Zed's isolated tasks.json because it contains invalid JSON. Fix the file before changing mods.",
            { cause: error },
          );
        }
        const duplicateKey = findDuplicateJsoncObjectKey(trimmed);
        if (duplicateKey !== null) {
          throw new Error(
            `Could not update Zed's isolated tasks.json because it contains duplicate key ${JSON.stringify(duplicateKey)}. Fix the file before changing mods.`,
          );
        }
        if (!Array.isArray(parsed)) {
          throw new Error(
            "Could not update Zed's isolated tasks.json because its top-level value is not a JSON array.",
          );
        }
        existing = parsed;
      }
    }
  }

  if (agentTasksEnabled) {
    await writeFileIfChanged(handoffHelperPath, buildZedHandoffScript(), 0o700);
  }
  if (workspaceEnabled) {
    await writeFileIfChanged(
      workspaceHelperPath,
      buildZedWorkspaceScript(buildRuntimeResolverPrelude()),
      0o700,
    );
  }
  if (compareSyntaxEnabled) {
    await writeFileIfChanged(
      compareSyntaxHelperPath,
      buildZedCompareSyntaxScript(buildRuntimeResolverPrelude()),
      0o700,
    );
  }

  const tasksFileCreated =
    desiredList.length > 0 ? (state.tasksFileCreated ?? !existed) : state.tasksFileCreated;
  const nextManagedTasks: Record<string, unknown> = {};
  const labelsToRemove = new Set<string>();
  const tasksToInsert: Array<Record<string, unknown> & { readonly label: string }> = [];

  for (const desiredTask of desiredList) {
    const existingEntry = existing.find(
      (entry) => isPlainRecord(entry) && entry.label === desiredTask.label,
    );
    if (existingEntry === undefined) {
      if (Object.hasOwn(prevManagedTasks, desiredTask.label)) {
        // User explicitly deleted this managed task while the mod stayed on; preserve deletion until re-enable.
        nextManagedTasks[desiredTask.label] = prevManagedTasks[desiredTask.label];
      } else {
        tasksToInsert.push(desiredTask);
        nextManagedTasks[desiredTask.label] = desiredTask;
      }
    } else if (NodeUtil.isDeepStrictEqual(existingEntry, desiredTask)) {
      nextManagedTasks[desiredTask.label] = desiredTask;
    } else if (
      Object.hasOwn(prevManagedTasks, desiredTask.label) &&
      NodeUtil.isDeepStrictEqual(existingEntry, prevManagedTasks[desiredTask.label])
    ) {
      labelsToRemove.add(desiredTask.label);
      tasksToInsert.push(desiredTask);
      nextManagedTasks[desiredTask.label] = desiredTask;
    } else if (Object.hasOwn(prevManagedTasks, desiredTask.label)) {
      // User edited a previously managed task; preserve their edits and keep original metadata.
      nextManagedTasks[desiredTask.label] = prevManagedTasks[desiredTask.label];
    }
  }

  // Remove unmodified managed tasks belonging to mods that are no longer enabled.
  const isRemovableTask = (entry: unknown): boolean => {
    if (!isPlainRecord(entry) || typeof entry.label !== "string") return false;
    if (labelsToRemove.has(entry.label)) {
      return NodeUtil.isDeepStrictEqual(entry, prevManagedTasks[entry.label]);
    }
    if (desiredLabels.has(entry.label)) return false;
    if (Object.hasOwn(prevManagedTasks, entry.label)) {
      return NodeUtil.isDeepStrictEqual(entry, prevManagedTasks[entry.label]);
    }
    if (!hadTrackedTasks && desiredList.length === 0) {
      return allKnownManagedTasks.some((task) => NodeUtil.isDeepStrictEqual(entry, task));
    }
    return false;
  };

  const preserved = existing.filter((entry) => !isRemovableTask(entry));
  const removedAny = preserved.length !== existing.length;
  const expectedNext = [...preserved, ...tasksToInsert];

  if (
    !agentTasksEnabled &&
    !expectedNext.some((entry) => taskReferencesHelper(entry, handoffHelperPath))
  ) {
    await NodeFSP.rm(handoffHelperPath, { force: true }).catch(() => {});
  }
  if (
    !workspaceEnabled &&
    !expectedNext.some((entry) => taskReferencesHelper(entry, workspaceHelperPath))
  ) {
    await NodeFSP.rm(workspaceHelperPath, { force: true }).catch(() => {});
  }
  if (
    !compareSyntaxEnabled &&
    !expectedNext.some((entry) => taskReferencesHelper(entry, compareSyntaxHelperPath))
  ) {
    await NodeFSP.rm(compareSyntaxHelperPath, { force: true }).catch(() => {});
  }

  if (existed && !removedAny && tasksToInsert.length === 0) {
    return {
      managedTasks: Object.keys(nextManagedTasks).length > 0 ? nextManagedTasks : undefined,
      tasksFileCreated: desiredList.length > 0 ? tasksFileCreated : undefined,
    };
  }

  if (!existed && expectedNext.length === 0) {
    return { managedTasks: undefined, tasksFileCreated: undefined };
  }

  let nextRaw =
    rawContent && rawContent.trim()
      ? commentOnly
        ? `${rawContent.replace(/\s*$/, "")}\n[]\n`
        : rawContent
      : "[]\n";
  if (removedAny) {
    while (true) {
      const arr = parseJsoncArrayTree(nextRaw);
      if (!arr) {
        throw new Error("Could not parse Zed's isolated tasks.json as a JSONC array.");
      }
      let removeIndex = -1;
      for (let i = arr.items.length - 1; i >= 0; i--) {
        const item = arr.items[i]!;
        const parsedItem = JSON.parse(
          stripJsoncCommentsAndTrailingCommas(nextRaw.slice(item.start, item.end)),
        ) as unknown;
        if (isRemovableTask(parsedItem)) {
          removeIndex = i;
          break;
        }
      }
      if (removeIndex === -1) break;
      nextRaw = removeJsoncArrayItem(nextRaw, arr, arr.items[removeIndex]!);
    }
  }
  for (const task of tasksToInsert) {
    const arr = parseJsoncArrayTree(nextRaw);
    if (!arr) {
      throw new Error("Could not parse Zed's isolated tasks.json as a JSONC array.");
    }
    nextRaw = insertJsoncArrayItem(nextRaw, arr, task);
  }

  if (
    desiredList.length === 0 &&
    expectedNext.length === 0 &&
    state.tasksFileCreated === true &&
    !hasJsoncComments(nextRaw)
  ) {
    await NodeFSP.rm(tasksPath, { force: true }).catch(() => {});
    return { managedTasks: undefined, tasksFileCreated: undefined };
  }

  const verified = JSON.parse(stripJsoncCommentsAndTrailingCommas(nextRaw)) as unknown;
  if (!Array.isArray(verified) || !NodeUtil.isDeepStrictEqual(verified, expectedNext)) {
    throw new Error("Could not safely update Zed's isolated tasks.json.");
  }
  await atomicWriteFile(tasksPath, nextRaw.endsWith("\n") ? nextRaw : `${nextRaw}\n`);
  return {
    managedTasks: Object.keys(nextManagedTasks).length > 0 ? nextManagedTasks : undefined,
    tasksFileCreated: desiredList.length > 0 ? tasksFileCreated : undefined,
  };
}

function keymapEntryMatchesKeystroke(entry: unknown, keystroke: string): boolean {
  return (
    isPlainRecord(entry) &&
    isPlainRecord(entry.bindings) &&
    Object.hasOwn(entry.bindings, keystroke)
  );
}

async function syncZedKeymapFile(
  configDir: string,
  enabledMods: ReadonlySet<string>,
  state: StoredState,
): Promise<{
  readonly managedKeymaps?: Record<string, unknown> | undefined;
  readonly keymapFileCreated?: boolean | undefined;
}> {
  const keymapPath = NodePath.join(configDir, "keymap.json");
  const workspaceEnabled = enabledMods.has(ZED_OPEN_WORKSPACE_MOD_ID);
  const compareSyntaxEnabled = enabledMods.has(ZED_COMPARE_SYNTAX_MOD_ID);
  const cursorModeEnabled = enabledMods.has(ZED_CURSOR_MODE_MOD_ID);
  const desiredList = [
    ...(workspaceEnabled
      ? zedWorkspaceKeymapEntries().map((entry) => ({
          key: ZED_OPEN_WORKSPACE_KEYSTROKE,
          entry,
        }))
      : []),
    ...(compareSyntaxEnabled
      ? zedCompareSyntaxKeymapEntries().map((entry) => ({
          key: ZED_COMPARE_SYNTAX_KEYSTROKE,
          entry,
        }))
      : []),
    ...(cursorModeEnabled ? ZED_CURSOR_MODE_KEYMAP_SPECS : []),
  ];
  const allKnownManagedKeymaps = [
    ...zedWorkspaceKeymapEntries(),
    ...zedCompareSyntaxKeymapEntries(),
    ...zedCursorModeKeymapEntries(),
  ];
  const desiredKeys = new Set(desiredList.map((item) => item.key));
  const prevManagedKeymaps: Record<string, unknown> = { ...state.managedKeymaps };
  const hadTrackedKeymaps = Object.keys(prevManagedKeymaps).length > 0;
  let rawContent: string | undefined;
  let existing: unknown[] = [];
  let existed = false;
  let commentOnly = false;
  try {
    const raw = await NodeFSP.readFile(keymapPath, "utf8");
    rawContent = raw;
    existed = true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException | null)?.code !== "ENOENT") {
      throw new Error("Could not read Zed's isolated keymap.json.", { cause: error });
    }
  }

  if (
    desiredList.length === 0 &&
    (!existed ||
      (!hadTrackedKeymaps &&
        !rawContent?.includes(ZED_OPEN_WORKSPACE_KEYSTROKE) &&
        !rawContent?.includes(ZED_COMPARE_SYNTAX_KEYSTROKE) &&
        !ZED_CURSOR_MODE_KEYSTROKES.some((keystroke) => rawContent?.includes(keystroke))))
  ) {
    return { managedKeymaps: undefined, keymapFileCreated: undefined };
  }

  if (existed && rawContent !== undefined) {
    const trimmed = rawContent.trim();
    if (trimmed) {
      let stripped: string;
      try {
        stripped = stripJsoncCommentsAndTrailingCommas(trimmed).trim();
      } catch (error) {
        throw new Error(
          "Could not update Zed's isolated keymap.json because it contains invalid JSON. Fix the file before changing mods.",
          { cause: error },
        );
      }
      if (!stripped) {
        commentOnly = true;
      } else {
        let parsed: unknown;
        try {
          parsed = JSON.parse(stripped) as unknown;
        } catch (error) {
          throw new Error(
            "Could not update Zed's isolated keymap.json because it contains invalid JSON. Fix the file before changing mods.",
            { cause: error },
          );
        }
        const duplicateKey = findDuplicateJsoncObjectKey(trimmed);
        if (duplicateKey !== null) {
          throw new Error(
            `Could not update Zed's isolated keymap.json because it contains duplicate key ${JSON.stringify(duplicateKey)}. Fix the file before changing mods.`,
          );
        }
        if (!Array.isArray(parsed)) {
          throw new Error(
            "Could not update Zed's isolated keymap.json because its top-level value is not a JSON array.",
          );
        }
        existing = parsed;
      }
    }
  }

  const keymapFileCreated =
    desiredList.length > 0 ? (state.keymapFileCreated ?? !existed) : state.keymapFileCreated;
  const nextManagedKeymaps: Record<string, unknown> = {};
  const keysToReplace = new Set<string>();
  const entriesToInsert: unknown[] = [];

  for (const { key, entry: desiredEntry } of desiredList) {
    const existingEntry = existing.find((item) => keymapEntryMatchesKeystroke(item, key));
    if (existingEntry === undefined) {
      if (Object.hasOwn(prevManagedKeymaps, key)) {
        nextManagedKeymaps[key] = prevManagedKeymaps[key];
      } else {
        entriesToInsert.push(desiredEntry);
        nextManagedKeymaps[key] = desiredEntry;
      }
    } else if (NodeUtil.isDeepStrictEqual(existingEntry, desiredEntry)) {
      nextManagedKeymaps[key] = desiredEntry;
    } else if (
      Object.hasOwn(prevManagedKeymaps, key) &&
      NodeUtil.isDeepStrictEqual(existingEntry, prevManagedKeymaps[key])
    ) {
      keysToReplace.add(key);
      entriesToInsert.push(desiredEntry);
      nextManagedKeymaps[key] = desiredEntry;
    } else if (Object.hasOwn(prevManagedKeymaps, key)) {
      nextManagedKeymaps[key] = prevManagedKeymaps[key];
    }
  }

  const isRemovableKeymap = (item: unknown): boolean => {
    for (const [key, prev] of Object.entries(prevManagedKeymaps)) {
      if (keysToReplace.has(key) && NodeUtil.isDeepStrictEqual(item, prev)) return true;
      if (!desiredKeys.has(key) && NodeUtil.isDeepStrictEqual(item, prev)) return true;
    }
    if (!hadTrackedKeymaps && desiredList.length === 0) {
      return allKnownManagedKeymaps.some((known) => NodeUtil.isDeepStrictEqual(item, known));
    }
    return false;
  };

  const preserved = existing.filter((item) => !isRemovableKeymap(item));
  const removedAny = preserved.length !== existing.length;
  const expectedNext = [...preserved, ...entriesToInsert];

  if (existed && !removedAny && entriesToInsert.length === 0) {
    return {
      managedKeymaps: Object.keys(nextManagedKeymaps).length > 0 ? nextManagedKeymaps : undefined,
      keymapFileCreated: desiredList.length > 0 ? keymapFileCreated : undefined,
    };
  }
  if (!existed && expectedNext.length === 0) {
    return { managedKeymaps: undefined, keymapFileCreated: undefined };
  }

  let nextRaw =
    rawContent && rawContent.trim()
      ? commentOnly
        ? `${rawContent.replace(/\s*$/, "")}\n[]\n`
        : rawContent
      : "[]\n";
  if (removedAny) {
    while (true) {
      const arr = parseJsoncArrayTree(nextRaw);
      if (!arr) {
        throw new Error("Could not parse Zed's isolated keymap.json as a JSONC array.");
      }
      let removeIndex = -1;
      for (let i = arr.items.length - 1; i >= 0; i--) {
        const item = arr.items[i]!;
        const parsedItem = JSON.parse(
          stripJsoncCommentsAndTrailingCommas(nextRaw.slice(item.start, item.end)),
        ) as unknown;
        if (isRemovableKeymap(parsedItem)) {
          removeIndex = i;
          break;
        }
      }
      if (removeIndex === -1) break;
      nextRaw = removeJsoncArrayItem(nextRaw, arr, arr.items[removeIndex]!);
    }
  }
  for (const entry of entriesToInsert) {
    const arr = parseJsoncArrayTree(nextRaw);
    if (!arr) {
      throw new Error("Could not parse Zed's isolated keymap.json as a JSONC array.");
    }
    nextRaw = insertJsoncArrayItem(nextRaw, arr, entry);
  }

  if (
    desiredList.length === 0 &&
    expectedNext.length === 0 &&
    state.keymapFileCreated === true &&
    !hasJsoncComments(nextRaw)
  ) {
    await NodeFSP.rm(keymapPath, { force: true }).catch(() => {});
    return { managedKeymaps: undefined, keymapFileCreated: undefined };
  }

  const verified = JSON.parse(stripJsoncCommentsAndTrailingCommas(nextRaw)) as unknown;
  if (!Array.isArray(verified) || !NodeUtil.isDeepStrictEqual(verified, expectedNext)) {
    throw new Error("Could not safely update Zed's isolated keymap.json.");
  }
  await atomicWriteFile(keymapPath, nextRaw.endsWith("\n") ? nextRaw : `${nextRaw}\n`);
  return {
    managedKeymaps: Object.keys(nextManagedKeymaps).length > 0 ? nextManagedKeymaps : undefined,
    keymapFileCreated: desiredList.length > 0 ? keymapFileCreated : undefined,
  };
}

async function syncZedSettingsFile(
  configDir: string,
  enabledMods: ReadonlySet<string>,
  state: StoredState,
  onSettingsValidated?: () => Promise<void>,
): Promise<StoredState> {
  const settingsPath = NodePath.join(configDir, "settings.json");
  await NodeFSP.mkdir(configDir, { recursive: true, mode: 0o700 });
  await ensureFileIfMissing(settingsPath, "{}\n");

  const desired = new Map<string, unknown>();
  for (const modId of enabledMods) {
    const patch = ZED_MOD_PATCHES[modId];
    if (!patch) continue;
    for (const [key, value] of Object.entries(patch)) {
      desired.set(key, value);
    }
  }

  const prevManaged: Record<string, ManagedJsonKeyRecord> = { ...state.managedKeys };
  const prevParents: Record<string, ManagedJsonParentRecord> = { ...state.managedParents };
  const hadManagedKeys = Object.keys(prevManaged).length > 0;
  if (desired.size === 0 && !hadManagedKeys) {
    if (onSettingsValidated) await onSettingsValidated();
    return { ...state, managedKeys: undefined, managedParents: undefined };
  }

  let settingsRaw = "{}\n";
  let settings: Record<string, unknown> = {};
  try {
    const raw = await NodeFSP.readFile(settingsPath, "utf8");
    const trimmed = raw.trim();
    if (trimmed) {
      const stripped = stripJsoncCommentsAndTrailingCommas(trimmed).trim();
      if (!stripped) {
        // Comment-only settings.json: keep comments intact when appending object keys.
        settingsRaw = `${raw.replace(/\s*$/, "")}\n{}\n`;
      } else {
        const parsed = JSON.parse(stripped) as unknown;
        const duplicateKey = findDuplicateJsoncObjectKey(trimmed);
        if (duplicateKey !== null) {
          throw new Error(
            `Could not update Zed's isolated settings.json because it contains duplicate key ${JSON.stringify(duplicateKey)}. Fix the file before changing mods.`,
          );
        }
        if (!isPlainRecord(parsed)) {
          throw new Error(
            "Could not update Zed's isolated settings.json because its top-level value is not a JSON object.",
          );
        }
        settingsRaw = raw;
        settings = parsed;
      }
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException | null)?.code !== "ENOENT") {
      if (error instanceof Error && error.message.includes("duplicate key")) throw error;
      throw new Error(
        "Could not update Zed's isolated settings.json because it contains invalid JSON. Fix the file before changing mods.",
        { cause: error },
      );
    }
  }

  if (onSettingsValidated) await onSettingsValidated();

  const nextManaged: Record<string, ManagedJsonKeyRecord> = {};
  const trackedParents: Record<string, ManagedJsonParentRecord> = { ...prevParents };
  const ops: Array<
    | { readonly kind: "set"; readonly key: string; readonly value: unknown }
    | { readonly kind: "delete"; readonly key: string }
  > = [];

  // Record original parent container state before applying dotted keys (e.g. minimap:false, telemetry:null, tabs:{}).
  for (const key of desired.keys()) {
    for (const parentPath of parentPathsOf(key)) {
      if (Object.hasOwn(trackedParents, parentPath)) continue;
      const parentCurrent = getNestedValue(settings, parentPath);
      if (!parentCurrent.exists) {
        trackedParents[parentPath] = { existed: false, wasNonRecord: false };
      } else if (!isPlainRecord(parentCurrent.value)) {
        trackedParents[parentPath] = {
          existed: true,
          wasNonRecord: true,
          previous: parentCurrent.value,
        };
      } else {
        trackedParents[parentPath] = { existed: true, wasNonRecord: false };
      }
    }
  }

  const shouldPruneEmptyParent = (parentPath: string): boolean => {
    const parentRecord = trackedParents[parentPath];
    if (!parentRecord) return true;
    return !parentRecord.existed;
  };

  // Revert managed keys whose mod is no longer enabled, preserving any manual user override.
  const touchedParents = new Set<string>();
  for (const [key, record] of Object.entries(prevManaged)) {
    if (desired.has(key)) continue;
    const current = getNestedValue(settings, key);
    if (current.exists && NodeUtil.isDeepStrictEqual(current.value, record.value)) {
      if (record.hadPrevious) {
        setNestedValue(settings, key, record.previous);
        ops.push({ kind: "set", key, value: record.previous });
      } else {
        deleteNestedValue(settings, key, shouldPruneEmptyParent);
        ops.push({ kind: "delete", key });
        for (const parentPath of parentPathsOf(key)) {
          touchedParents.add(parentPath);
        }
      }
    }
  }

  // Restore non-record parents (e.g. minimap:false, telemetry:null) if all their managed keys reverted cleanly.
  const activeDesiredParents = new Set<string>();
  for (const key of desired.keys()) {
    for (const parentPath of parentPathsOf(key)) activeDesiredParents.add(parentPath);
  }
  const sortedTouchedParents = [...touchedParents].sort(
    (a, b) => b.split(".").length - a.split(".").length,
  );
  for (const parentPath of sortedTouchedParents) {
    if (activeDesiredParents.has(parentPath)) continue;
    const parentRecord = trackedParents[parentPath];
    if (!parentRecord?.wasNonRecord) continue;
    const currentParent = getNestedValue(settings, parentPath);
    if (
      currentParent.exists &&
      isPlainRecord(currentParent.value) &&
      Object.keys(currentParent.value).length === 0
    ) {
      setNestedValue(settings, parentPath, parentRecord.previous);
      ops.push({ kind: "set", key: parentPath, value: parentRecord.previous });
    }
  }

  // Apply enabled mod keys while recording the user's prior value so disabling is reversible.
  for (const [key, value] of desired) {
    const existingRecord = prevManaged[key];
    const current = getNestedValue(settings, key);
    if (existingRecord) {
      if (current.exists && NodeUtil.isDeepStrictEqual(current.value, value)) {
        nextManaged[key] = existingRecord;
        continue;
      }
      if (current.exists && NodeUtil.isDeepStrictEqual(current.value, existingRecord.value)) {
        setNestedValue(settings, key, value);
        ops.push({ kind: "set", key, value });
        nextManaged[key] = { ...existingRecord, value };
      } else {
        // User edited this key directly; preserve their setting and keep prior rollback metadata.
        nextManaged[key] = existingRecord;
      }
    } else {
      setNestedValue(settings, key, value);
      ops.push({ kind: "set", key, value });
      nextManaged[key] = current.exists
        ? { value, hadPrevious: true, previous: current.value }
        : { value, hadPrevious: false };
    }
  }

  if (ops.length > 0) {
    let nextRaw = settingsRaw;
    for (const op of ops) {
      if (op.kind === "set") {
        nextRaw = setJsoncPath(nextRaw, op.key, op.value);
      } else {
        const deleted = deleteJsoncPath(nextRaw, op.key, shouldPruneEmptyParent);
        nextRaw = deleted.text;
        if (deleted.keptEmptyParent && !getNestedValue(settings, deleted.keptEmptyParent).exists) {
          setNestedValue(settings, deleted.keptEmptyParent, {});
        }
      }
    }
    const verified = JSON.parse(stripJsoncCommentsAndTrailingCommas(nextRaw)) as unknown;
    if (!isPlainRecord(verified) || !NodeUtil.isDeepStrictEqual(verified, settings)) {
      throw new Error("Could not safely update Zed's isolated settings.json.");
    }
    await atomicWriteFile(settingsPath, nextRaw.endsWith("\n") ? nextRaw : `${nextRaw}\n`);
  }

  const nextManagedParents: Record<string, ManagedJsonParentRecord> = {};
  for (const key of Object.keys(nextManaged)) {
    for (const parentPath of parentPathsOf(key)) {
      const record = trackedParents[parentPath];
      if (record) nextManagedParents[parentPath] = record;
    }
  }

  return {
    ...state,
    managedKeys: Object.keys(nextManaged).length > 0 ? nextManaged : undefined,
    managedParents: Object.keys(nextManagedParents).length > 0 ? nextManagedParents : undefined,
  };
}

async function syncZedThemeFiles(
  configDir: string,
  enabledMods: ReadonlySet<string>,
  state: StoredState,
): Promise<{
  readonly managedThemes?: Record<string, string> | undefined;
  readonly themesDirCreated?: boolean | undefined;
}> {
  const themesDir = NodePath.join(configDir, "themes");
  const cursorModeEnabled = enabledMods.has(ZED_CURSOR_MODE_MOD_ID);
  const prevManagedThemes: Record<string, string> = { ...state.managedThemes };
  const themePath = zedCursorModeThemePath(configDir);
  const expectedContent = buildZedCursorThemeJson();
  const expectedHash = NodeCrypto.createHash("sha256").update(expectedContent).digest("hex");
  const prevHash = prevManagedThemes[ZED_CURSOR_MODE_THEME_FILENAME];

  const existingContent = await NodeFSP.readFile(themePath, "utf8").catch((error) => {
    if ((error as NodeJS.ErrnoException | null)?.code === "ENOENT") return undefined;
    throw new Error("Could not read Zed's isolated Cursor theme file.", { cause: error });
  });
  const existingHash =
    existingContent !== undefined
      ? NodeCrypto.createHash("sha256").update(existingContent).digest("hex")
      : undefined;

  if (cursorModeEnabled) {
    const dirExisted = await NodeFSP.stat(themesDir)
      .then((stat) => stat.isDirectory())
      .catch(() => false);
    if (existingContent === undefined) {
      if (prevHash === undefined) {
        await writeFileIfChanged(themePath, expectedContent, 0o600);
      }
      return {
        managedThemes: { [ZED_CURSOR_MODE_THEME_FILENAME]: prevHash ?? expectedHash },
        themesDirCreated: state.themesDirCreated ?? !dirExisted,
      };
    }
    if (existingHash === expectedHash) {
      return {
        managedThemes: { [ZED_CURSOR_MODE_THEME_FILENAME]: expectedHash },
        themesDirCreated: state.themesDirCreated ?? !dirExisted,
      };
    }
    if (prevHash !== undefined && existingHash === prevHash) {
      await writeFileIfChanged(themePath, expectedContent, 0o600);
      return {
        managedThemes: { [ZED_CURSOR_MODE_THEME_FILENAME]: expectedHash },
        themesDirCreated: state.themesDirCreated ?? !dirExisted,
      };
    }
    // Preserve custom user edits to cursor-modern.json while keeping tracking intact.
    return {
      managedThemes: { [ZED_CURSOR_MODE_THEME_FILENAME]: prevHash ?? expectedHash },
      themesDirCreated: state.themesDirCreated ?? !dirExisted,
    };
  }

  // Mod disabled: remove cursor-modern.json only when unmodified from our managed theme.
  if (
    existingContent !== undefined &&
    (existingHash === expectedHash || (prevHash !== undefined && existingHash === prevHash))
  ) {
    await NodeFSP.rm(themePath, { force: true }).catch(() => {});
  }
  if (state.themesDirCreated === true) {
    const remaining = await NodeFSP.readdir(themesDir).catch(() => undefined);
    if (remaining && remaining.length === 0) {
      await NodeFSP.rmdir(themesDir).catch(() => {});
    }
  }
  return { managedThemes: undefined, themesDirCreated: undefined };
}

async function syncZedProfile(
  profileDir: string,
  enabledMods: ReadonlySet<string>,
  state: StoredState,
): Promise<StoredState> {
  const configDir = NodePath.join(profileDir, "config");
  let taskMeta: {
    readonly managedTasks?: Record<string, unknown> | undefined;
    readonly tasksFileCreated?: boolean | undefined;
  } = { managedTasks: state.managedTasks, tasksFileCreated: state.tasksFileCreated };
  let keymapMeta: {
    readonly managedKeymaps?: Record<string, unknown> | undefined;
    readonly keymapFileCreated?: boolean | undefined;
  } = { managedKeymaps: state.managedKeymaps, keymapFileCreated: state.keymapFileCreated };
  let themeMeta: {
    readonly managedThemes?: Record<string, string> | undefined;
    readonly themesDirCreated?: boolean | undefined;
  } = { managedThemes: state.managedThemes, themesDirCreated: state.themesDirCreated };
  const nextSettingsState = await syncZedSettingsFile(configDir, enabledMods, state, async () => {
    const keymapRaw = await NodeFSP.readFile(NodePath.join(configDir, "keymap.json"), "utf8").catch(
      (error) => {
        if ((error as NodeJS.ErrnoException | null)?.code === "ENOENT") return undefined;
        throw new Error("Could not read Zed's isolated keymap.json.", { cause: error });
      },
    );
    if (
      keymapRaw !== undefined &&
      (enabledMods.has(ZED_OPEN_WORKSPACE_MOD_ID) ||
        enabledMods.has(ZED_COMPARE_SYNTAX_MOD_ID) ||
        enabledMods.has(ZED_CURSOR_MODE_MOD_ID) ||
        state.managedKeymaps)
    ) {
      validateZedEditableFile("keymap.json", keymapRaw);
    }
    taskMeta = await syncZedTasksFile(profileDir, configDir, enabledMods, state);
    keymapMeta = await syncZedKeymapFile(configDir, enabledMods, state);
    themeMeta = await syncZedThemeFiles(configDir, enabledMods, state);
  });
  return {
    ...nextSettingsState,
    managedTasks: taskMeta.managedTasks,
    tasksFileCreated: taskMeta.tasksFileCreated,
    managedKeymaps: keymapMeta.managedKeymaps,
    keymapFileCreated: keymapMeta.keymapFileCreated,
    managedThemes: themeMeta.managedThemes,
    themesDirCreated: themeMeta.themesDirCreated,
  };
}

async function cleanupZedProfile(
  profileDir: string,
  state: StoredState,
): Promise<ProfileCleanupResult> {
  const configDir = NodePath.join(profileDir, "config");
  const errors: string[] = [];
  const remainingMods = new Set<string>();
  let remainingManagedKeys = state.managedKeys;
  let remainingManagedParents = state.managedParents;
  let remainingManagedTasks = state.managedTasks;
  let remainingTasksFileCreated = state.tasksFileCreated;
  let remainingManagedKeymaps = state.managedKeymaps;
  let remainingKeymapFileCreated = state.keymapFileCreated;
  let remainingManagedThemes = state.managedThemes;
  let remainingThemesDirCreated = state.themesDirCreated;

  // Clean up tasks.json, keymap.json and settings.json independently so one invalid file does not block others.
  try {
    const cleanedTasks = await syncZedTasksFile(profileDir, configDir, new Set(), state);
    remainingManagedTasks = cleanedTasks.managedTasks;
    remainingTasksFileCreated = cleanedTasks.tasksFileCreated;
  } catch (error) {
    if (state.enabledMods.includes("agent-tasks")) remainingMods.add("agent-tasks");
    if (state.enabledMods.includes(ZED_OPEN_WORKSPACE_MOD_ID)) {
      remainingMods.add(ZED_OPEN_WORKSPACE_MOD_ID);
    }
    if (state.enabledMods.includes(ZED_COMPARE_SYNTAX_MOD_ID)) {
      remainingMods.add(ZED_COMPARE_SYNTAX_MOD_ID);
    }
    if (
      !remainingMods.has("agent-tasks") &&
      !remainingMods.has(ZED_OPEN_WORKSPACE_MOD_ID) &&
      !remainingMods.has(ZED_COMPARE_SYNTAX_MOD_ID)
    ) {
      remainingMods.add("agent-tasks");
    }
    errors.push(error instanceof Error ? error.message : "Could not clean up Zed tasks.json.");
  }

  try {
    const cleanedKeymaps = await syncZedKeymapFile(configDir, new Set(), state);
    remainingManagedKeymaps = cleanedKeymaps.managedKeymaps;
    remainingKeymapFileCreated = cleanedKeymaps.keymapFileCreated;
  } catch (error) {
    if (state.enabledMods.includes(ZED_OPEN_WORKSPACE_MOD_ID)) {
      remainingMods.add(ZED_OPEN_WORKSPACE_MOD_ID);
    }
    if (state.enabledMods.includes(ZED_COMPARE_SYNTAX_MOD_ID)) {
      remainingMods.add(ZED_COMPARE_SYNTAX_MOD_ID);
    }
    if (state.enabledMods.includes(ZED_CURSOR_MODE_MOD_ID)) {
      remainingMods.add(ZED_CURSOR_MODE_MOD_ID);
    }
    if (
      !remainingMods.has(ZED_OPEN_WORKSPACE_MOD_ID) &&
      !remainingMods.has(ZED_COMPARE_SYNTAX_MOD_ID) &&
      !remainingMods.has(ZED_CURSOR_MODE_MOD_ID)
    ) {
      remainingMods.add(ZED_OPEN_WORKSPACE_MOD_ID);
    }
    errors.push(error instanceof Error ? error.message : "Could not clean up Zed keymap.json.");
  }

  try {
    const cleanedThemes = await syncZedThemeFiles(configDir, new Set(), state);
    remainingManagedThemes = cleanedThemes.managedThemes;
    remainingThemesDirCreated = cleanedThemes.themesDirCreated;
  } catch (error) {
    if (state.enabledMods.includes(ZED_CURSOR_MODE_MOD_ID)) {
      remainingMods.add(ZED_CURSOR_MODE_MOD_ID);
    }
    errors.push(error instanceof Error ? error.message : "Could not clean up Zed themes.");
  }

  try {
    const cleaned = await syncZedSettingsFile(configDir, new Set(), state);
    remainingManagedKeys = cleaned.managedKeys;
    remainingManagedParents = cleaned.managedParents;
  } catch (error) {
    const settingsMods = Object.keys(ZED_MOD_PATCHES);
    for (const modId of state.enabledMods) {
      if (settingsMods.includes(modId)) remainingMods.add(modId);
    }
    if (state.managedKeys && !settingsMods.some((modId) => remainingMods.has(modId))) {
      remainingMods.add("quiet-defaults");
    }
    errors.push(error instanceof Error ? error.message : "Could not clean up Zed settings.json.");
  }

  return {
    state: {
      enabledMods: [...remainingMods],
      managedKeys:
        remainingManagedKeys && Object.keys(remainingManagedKeys).length > 0
          ? remainingManagedKeys
          : undefined,
      managedParents:
        remainingManagedParents && Object.keys(remainingManagedParents).length > 0
          ? remainingManagedParents
          : undefined,
      managedTasks:
        remainingManagedTasks && Object.keys(remainingManagedTasks).length > 0
          ? remainingManagedTasks
          : undefined,
      tasksFileCreated: remainingTasksFileCreated,
      managedKeymaps:
        remainingManagedKeymaps && Object.keys(remainingManagedKeymaps).length > 0
          ? remainingManagedKeymaps
          : undefined,
      keymapFileCreated: remainingKeymapFileCreated,
      managedThemes:
        remainingManagedThemes && Object.keys(remainingManagedThemes).length > 0
          ? remainingManagedThemes
          : undefined,
      themesDirCreated: remainingThemesDirCreated,
    },
    errors,
  };
}

async function ensureFileIfMissing(filePath: string, content: string): Promise<void> {
  await NodeFSP.mkdir(NodePath.dirname(filePath), { recursive: true, mode: 0o700 });
  try {
    const handle = await NodeFSP.open(
      filePath,
      NodeFS.constants.O_WRONLY |
        NodeFS.constants.O_CREAT |
        NodeFS.constants.O_EXCL |
        NodeFS.constants.O_NOFOLLOW,
      0o600,
    );
    try {
      await handle.writeFile(content, "utf8");
    } finally {
      await handle.close();
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException | null)?.code !== "EEXIST") throw error;
  }
}

async function syncGhosttyProfile(
  profileDir: string,
  enabledMods: ReadonlySet<string>,
  state: StoredState,
): Promise<StoredState> {
  // Ghostty checks $XDG_CONFIG_HOME/ghostty/config.ghostty before deciding whether to create a
  // default template in ~/Library/Application Support/com.mitchellh.ghostty. Pre-creating the XDG
  // marker keeps personal Ghostty directories untouched even when --config-default-files=false.
  const xdgConfigFile = NodePath.join(profileDir, "xdg", "ghostty", "config.ghostty");
  const userConfigPath = NodePath.join(profileDir, "user.ghostty");
  const modsConfigPath = NodePath.join(profileDir, "mods.ghostty");
  const entryConfigPath = NodePath.join(profileDir, "config.ghostty");

  await Promise.all([
    NodeFSP.mkdir(NodePath.join(profileDir, "data"), { recursive: true, mode: 0o700 }),
    NodeFSP.mkdir(NodePath.join(profileDir, "state"), { recursive: true, mode: 0o700 }),
    NodeFSP.mkdir(NodePath.join(profileDir, "cache"), { recursive: true, mode: 0o700 }),
    ensureFileIfMissing(
      xdgConfigFile,
      "# Managed isolation marker for Agent Native Ghostty profile.\n",
    ),
    ensureFileIfMissing(
      userConfigPath,
      "# Personal overrides for your isolated Agent Native Ghostty profile.\n",
    ),
  ]);

  await syncGhosttyAgentMods(profileDir, enabledMods);
  const helperPath = ghosttyHandoffScriptPath(profileDir);
  if (enabledMods.has("assistant-handoff")) {
    await writeFileIfChanged(helperPath, buildGhosttyHandoffScript(), 0o700);
  } else {
    await NodeFSP.rm(helperPath, { force: true }).catch(() => {});
  }

  const sections: string[] = [];
  for (const modId of enabledMods) {
    const lines = ghosttyModLines(profileDir, modId);
    if (lines?.length) sections.push(lines.join("\n"));
  }
  if (sections.length > 0) {
    await writeFileIfChanged(
      modsConfigPath,
      `# Managed by Agent Native. Turn mods off in Apps & Mods to revert.\n\n${sections.join("\n\n")}\n`,
    );
  } else {
    await NodeFSP.rm(modsConfigPath, { force: true }).catch(() => {});
  }

  await writeFileIfChanged(
    entryConfigPath,
    [
      "# Managed by Agent Native. Put personal settings in user.ghostty.",
      "config-file = ?mods.ghostty",
      "config-file = ?user.ghostty",
      "",
    ].join("\n"),
  );

  return state;
}

export const NATIVE_EXTERNAL_APP_MANIFESTS: Readonly<
  Record<NativeExternalAppId, NativeExternalManifest>
> = {
  zed: {
    id: "zed",
    name: "Zed",
    version: "1.33.0",
    minCompatibleVersion: "1.33.0",
    sha256: "5d80497d046a802b9b9f418a35a3ff6ff31ccb691bcbba4328a8f0168e626938",
    bytes: 96_082_832,
    maxDownloadBytes: 180 * 1024 * 1024,
    urls: ["https://github.com/zed-industries/zed/releases/download/v1.33.0/Zed-aarch64.dmg"],
    bundleName: "Zed.app",
    executableName: "zed",
    bundleId: "dev.zed.Zed",
    teamId: "MQ55VZLNZQ",
    license: "GPL-3.0-or-later / Apache-2.0",
    sourceUrl: "https://github.com/zed-industries/zed",
    systemAppNames: ["Zed.app"],
    editableRelativeDir: "config",
    editableFiles: ["settings.json", "keymap.json", "tasks.json"],
    editableDirs: ["themes"],
    validateEditableFile: validateZedEditableFile,
    editPrompt: (workspaceDir) =>
      `Zed · Isolated profile customization\n\nEdit only files inside this isolated Agent Native Zed profile (${workspaceDir}): settings.json, keymap.json, tasks.json or themes/. Never touch ~/.config/zed, ~/Library/Application Support/Zed or global system settings. Keep changes valid JSON and easy to revert.`,
    mods: [
      {
        id: ZED_CURSOR_MODE_MOD_ID,
        name: "Cursor mode",
        summary:
          "Style Zed in matte Cursor Dark Midnight and Light with VS Code and Cursor keybindings.",
      },
      {
        id: ZED_COMPARE_SYNTAX_MOD_ID,
        name: "Compare syntax",
        summary: "See the one expression that changed inside a file full of formatting edits.",
      },
      {
        id: ZED_OPEN_WORKSPACE_MOD_ID,
        name: "Open workspace",
        summary:
          "Open a VS Code workspace file and watch every local project folder appear together in Zed.",
      },
      {
        id: "agent-tasks",
        name: "Ask from Zed",
        summary: "Save selected code with its file name and line number from Zed’s task runner.",
      },
      {
        id: "quiet-defaults",
        name: "Focused editor defaults",
        summary:
          "Disables telemetry, hides the minimap and enables autosave, format on save and Git status on tabs in your isolated Zed profile.",
      },
      {
        id: "minimal-focus",
        name: "Minimal focus workspace",
        summary:
          "Strips the breadcrumbs, toolbar buttons, scrollbars, gutter icons, inline diagnostics and extra panel buttons, keeps a lean status bar and opens up text spacing in your isolated Zed profile.",
      },
    ],
    syncProfile: syncZedProfile,
    cleanupProfile: cleanupZedProfile,
    buildLaunch: (profileDir, baseEnv) => ({
      args: ["--user-data-dir", profileDir],
      env: { ...baseEnv },
    }),
  },
  ghostty: {
    id: "ghostty",
    name: "Ghostty",
    version: "1.4.0",
    minCompatibleVersion: "1.4.0",
    sha256: "3a02075dbd24318d778426af41dee5507d53ecc4578ede96912ec9ce6d18d3e8",
    bytes: 34_084_491,
    maxDownloadBytes: 100 * 1024 * 1024,
    urls: ["https://release.files.ghostty.org/1.4.0/Ghostty.dmg"],
    bundleName: "Ghostty.app",
    executableName: "ghostty",
    bundleId: "com.mitchellh.ghostty",
    teamId: "24VZTF6M5V",
    license: "MIT",
    sourceUrl: "https://github.com/ghostty-org/ghostty",
    // A personal Ghostty is not the Store edition. Get must provision a separate bundle.
    systemAppNames: [],
    editableRelativeDir: ".",
    editableFiles: ["user.ghostty"],
    editPrompt: (workspaceDir) =>
      `Ghostty · Isolated config customization\n\nEdit user.ghostty inside this isolated Agent Native Ghostty profile (${workspaceDir}). Do not edit config.ghostty or mods.ghostty (managed by Apps & Mods toggles), and never touch ~/.config/ghostty or ~/Library/Application Support/com.mitchellh.ghostty. Use valid Ghostty 1.4 key=value syntax.`,
    mods: [
      ...GHOSTTY_AGENT_MOD_SPECS,
      {
        id: "toggle-tabs",
        name: "Toggle tabs",
        summary:
          "Jump straight between logs and a shell even when six other tabs sit between them.",
      },
      {
        id: "assistant-handoff",
        name: "Assistant scrollback & screen handoff",
        summary:
          "Binds Cmd+Shift+A (scrollback) and Cmd+Option+A (screen) to capture terminal output for an assistant and installs an isolated handoff helper.",
      },
      {
        id: "macos-comfort",
        name: "macOS comfort & quick terminal",
        summary:
          "Sets Option as Alt, copy-on-select, balanced padding, subtle opacity and the Ctrl+` quick drop-down terminal in your isolated Ghostty config.",
      },
    ],
    syncProfile: syncGhosttyProfile,
    buildLaunch: (profileDir, baseEnv) => ({
      args: [
        "--config-default-files=false",
        `--config-file=${NodePath.join(profileDir, "config.ghostty")}`,
      ],
      env: {
        ...baseEnv,
        XDG_CONFIG_HOME: NodePath.join(profileDir, "xdg"),
        XDG_DATA_HOME: NodePath.join(profileDir, "data"),
        XDG_STATE_HOME: NodePath.join(profileDir, "state"),
        XDG_CACHE_HOME: NodePath.join(profileDir, "cache"),
      },
    }),
  },
  drawio: {
    id: "drawio",
    name: "draw.io Desktop",
    version: "32.8.8",
    minCompatibleVersion: "32.8.8",
    minDarwinMajor: 22,
    sha256: "a805769fcf5bf8a219dc2b042b960f12c7beef1f5c0f8ff9ed28c67d28698260",
    bytes: 155_607_509,
    maxDownloadBytes: 155_607_509,
    urls: [
      "https://github.com/jgraph/drawio-desktop/releases/download/v32.8.8/draw.io-arm64-32.8.8.dmg",
    ],
    bundleName: "draw.io.app",
    executableName: "draw.io",
    bundleId: "com.jgraph.drawio.desktop",
    teamId: "UZEUFB4N53",
    license: "GPL-3.0-only",
    sourceUrl: "https://github.com/jgraph/drawio-desktop",
    systemAppNames: [],
    guardWhileRunning: true,
    verifyGatekeeper: true,
    stripCopyMetadataPreserveQuarantine: true,
    editableRelativeDir: "data",
    editableFiles: [],
    mods: [
      {
        id: "loose-connectors",
        name: "Check loose connectors",
        summary: "Find loose ends near shapes in a saved diagram.",
        menuBar: true,
      },
      {
        id: "compare-revisions",
        name: "Compare revisions",
        summary: "Review changes to labels and connections across two saved diagrams.",
        menuBar: true,
      },
    ],
    syncProfile: async (_, __, state) => state,
    buildLaunch: (profile, env) => ({
      args: ["--user-data-dir=" + NodePath.join(profile, "data"), "--disable-update"],
      env,
    }),
  },
  compositor: COMPOSITOR_NATIVE_MANIFEST,
  bruno: BRUNO_NATIVE_MANIFEST,
  rustyfiles: RUSTYFILES_NATIVE_MANIFEST,
  ...NATIVE_CODE_EDITOR_MANIFESTS,
  audacity: AUDACITY_NATIVE_MANIFEST,
  kdenlive: KDENLIVE_NATIVE_MANIFEST,
  ...PHOTO_DRAWING_MANIFESTS,
  shotcut: SHOTCUT_NATIVE_MANIFEST,
  anarlog: {
    ...ANARLOG_NATIVE_MANIFEST,
    mods: anarlogToolListings.map(({ id, name, summary }) => ({
      id,
      name,
      summary,
      menuBar: true,
    })),
  },
  mixxx: MIXXX_NATIVE_MANIFEST,
  musescore: MUSESCORE_NATIVE_MANIFEST,
  helio: HELIO_NATIVE_MANIFEST,
  handy: HANDY_NATIVE_MANIFEST,
  openwhispr: OPENWHISPR_NATIVE_MANIFEST,
  hex: {
    ...HEX_NATIVE_MANIFEST,
    mods: hexToolListings.map(({ id, name, summary }) => ({ id, name, summary, menuBar: true })),
  },
  meetily: meetilyManifest(meetilyToolListings),
  ...NATIVE_BROWSER_MANIFESTS,
  ...OFFICE_CAD_NATIVE_MANIFESTS,
  firefox: FIREFOX_NATIVE_MANIFEST,
  ...CATALOG_NATIVE_MANIFESTS,
};

export function isNativeExternalAppId(id: string): id is NativeExternalAppId {
  return Object.hasOwn(NATIVE_EXTERNAL_APP_MANIFESTS, id);
}

function parsePlistValue(plist: string, key: string): string | null {
  const match = new RegExp(`<key>${key}<\\/key>\\s*<string>([^<]+)<\\/string>`).exec(plist);
  return match?.[1]?.trim() ?? null;
}

async function readAppMetadata(appPath: string, executableName: string) {
  const execPath = NodePath.join(appPath, "Contents", "MacOS", executableName);
  const plistPath = NodePath.join(appPath, "Contents", "Info.plist");
  const [execStat, plist] = await Promise.all([
    NodeFSP.stat(execPath).catch(() => undefined),
    NodeFSP.readFile(plistPath, "utf8").catch(() => undefined),
  ]);
  if (!execStat?.isFile() || !plist) return null;
  return {
    execPath,
    bundleId: parsePlistValue(plist, "CFBundleIdentifier"),
    version: parsePlistValue(plist, "CFBundleShortVersionString"),
    bundleVersion: parsePlistValue(plist, "CFBundleVersion"),
    mtimeMs: execStat.mtimeMs,
  };
}

async function verifyCodeSignature(
  appPath: string,
  manifest: NativeExternalManifest,
  runner: NativeExternalRunner,
  cleanMetadata = false,
) {
  try {
    const detail = await runner.execFile("/usr/bin/codesign", ["-dv", "--verbose=2", appPath]);
    const combined = `${detail.stdout}\n${detail.stderr}`;
    const id = /^Identifier=(.+)$/m.exec(combined)?.[1]?.trim() ?? null;
    const teamId = /^TeamIdentifier=(.+)$/m.exec(combined)?.[1]?.trim() ?? null;
    if (id !== manifest.bundleId || teamId !== manifest.teamId) {
      return { verified: false, teamId };
    }
    if (manifest.bundleVersion !== undefined) {
      const metadata = await readAppMetadata(appPath, manifest.executableName);
      if (
        !metadata ||
        metadata.bundleVersion !== manifest.bundleVersion ||
        metadata.version !== manifest.version ||
        metadata.bundleId !== manifest.bundleId
      )
        return { verified: false, teamId };
    }
    const verify = () =>
      runner.execFile("/usr/bin/codesign", ["--verify", "--deep", "--strict", appPath]);
    await verify().catch(async (error: unknown) => {
      if (!cleanMetadata) throw error;
      // Brave's updater leaves Finder metadata inside the app, which a strict check always
      // refuses. Installing strips it too; the same check then decides.
      for (const name of ["com.apple.FinderInfo", "com.apple.ResourceFork"]) {
        await runner.execFile("/usr/bin/xattr", ["-r", "-d", name, appPath]).catch(() => {});
      }
      await verify();
    });
    if (
      manifest.id === "openwhispr" ||
      manifest.id === "anarlog" ||
      manifest.id === "blood-browser"
    ) {
      await runner.execFile("/usr/bin/codesign", [
        "--verify",
        "--check-notarization",
        "-R=notarized",
        appPath,
      ]);
    }
    if (manifest.verifyGatekeeper) {
      await runner.execFile("/usr/sbin/spctl", ["--assess", "--type", "execute", appPath]);
    }
    return { verified: true, teamId };
  } catch {
    return { verified: false, teamId: null };
  }
}

async function sha256File(filePath: string) {
  const hash = NodeCrypto.createHash("sha256");
  await NodeStreamPromises.pipeline(NodeFS.createReadStream(filePath), hash);
  return hash.digest("hex");
}

function parseSemver(version: string | null): {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
  readonly prerelease: string | null;
} | null {
  if (!version) return null;
  const match = /^v?(\d+)\.(\d+)(?:\.(\d+))?(?:(?:-([0-9A-Za-z.-]+))|([a-zA-Z]+(?:\d+)?))?$/.exec(
    version.trim(),
  );
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: match[3] ? Number(match[3]) : 0,
    prerelease: match[4] ?? match[5] ?? null,
  };
}

function isVersionAtLeast(actual: string | null, minimum: string): boolean {
  const a = parseSemver(actual);
  const b = parseSemver(minimum);
  if (!a || !b) return false;
  if (a.major !== b.major) return a.major > b.major;
  if (a.minor !== b.minor) return a.minor > b.minor;
  if (a.patch !== b.patch) return a.patch > b.patch;
  if (!a.prerelease) return true;
  if (!b.prerelease) return false;
  return a.prerelease.toLowerCase() >= b.prerelease.toLowerCase();
}

type StartupOutcome =
  | { readonly kind: "alive" }
  | {
      readonly kind: "exited";
      readonly code: number | null;
      readonly signal: NodeJS.Signals | null;
    }
  | { readonly kind: "error"; readonly error: unknown };

async function observeStartupOutcome(
  child: NativeExternalSpawnedProcess,
  graceMs: number,
): Promise<StartupOutcome> {
  if (
    (child.exitCode !== undefined && child.exitCode !== null) ||
    (child.signalCode !== undefined && child.signalCode !== null)
  ) {
    return {
      kind: "exited",
      code: child.exitCode ?? null,
      signal: child.signalCode ?? null,
    };
  }
  if (!child.once) {
    return child.pid && isProcessAlive(child.pid)
      ? { kind: "alive" }
      : { kind: "exited", code: null, signal: null };
  }

  return new Promise<StartupOutcome>((resolve) => {
    let settled = false;
    const finish = (outcome: StartupOutcome) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.off?.("exit", onExit);
      child.off?.("error", onError);
      resolve(outcome);
    };
    const onExit = (code: unknown, signal: unknown) => {
      finish({
        kind: "exited",
        code: typeof code === "number" ? code : null,
        signal: typeof signal === "string" ? (signal as NodeJS.Signals) : null,
      });
    };
    const onError = (error: unknown) => {
      finish({ kind: "error", error });
    };
    child.once?.("exit", onExit);
    child.once?.("error", onError);
    const timer = setTimeout(() => {
      if (
        (child.exitCode !== undefined && child.exitCode !== null) ||
        (child.signalCode !== undefined && child.signalCode !== null)
      ) {
        finish({
          kind: "exited",
          code: child.exitCode ?? null,
          signal: child.signalCode ?? null,
        });
        return;
      }
      finish(
        child.pid && isProcessAlive(child.pid)
          ? { kind: "alive" }
          : { kind: "exited", code: null, signal: null },
      );
    }, graceMs);
    timer.unref?.();
  });
}

function isProcessAlive(pid: number) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function inspectDirectoryRoot(dirPath: string, label: string): Promise<"dir" | "missing"> {
  let stat: NodeFS.Stats;
  try {
    stat = await NodeFSP.lstat(dirPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException | null)?.code === "ENOENT") return "missing";
    throw new Error(`Could not inspect ${label} directory.`, { cause: error });
  }
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new Error(`${label} must be a real directory, not a file or symlink.`);
  }
  return "dir";
}

async function profileEntryChanged(live: string, saved: string): Promise<boolean> {
  const stat = (path: string) =>
    NodeFSP.lstat(path).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return undefined;
      throw error;
    });
  const [a, b] = await Promise.all([stat(live), stat(saved)]);
  if (!a || !b) return a !== b;
  if (a.isDirectory() && b.isDirectory()) {
    const [before, after] = await Promise.all([NodeFSP.readdir(saved), NodeFSP.readdir(live)]);
    if (before.length !== after.length) return true;
    for (const name of before) {
      if (await profileEntryChanged(NodePath.join(live, name), NodePath.join(saved, name)))
        return true;
    }
    return false;
  }
  if (a.isSymbolicLink() && b.isSymbolicLink())
    return (await NodeFSP.readlink(live)) !== (await NodeFSP.readlink(saved));
  if (!a.isFile() || !b.isFile() || a.size !== b.size) return true;
  return (await sha256File(live)) !== (await sha256File(saved));
}

function defaultSystemSearchPaths(manifest: NativeExternalManifest): readonly string[] {
  const paths: string[] = [];
  for (const name of manifest.systemAppNames) {
    paths.push(NodePath.join("/Applications", name));
    paths.push(NodePath.join(NodeOS.homedir(), "Applications", name));
  }
  return paths;
}

function createSingleNativeExternalApp(
  manifest: NativeExternalManifest,
  appRoot: string,
  platformSupported: boolean,
  runner: NativeExternalRunner,
) {
  const [major = 0, minor = 0] = NodeOS.release().split(".").map(Number);
  const supported =
    platformSupported &&
    (manifest.minDarwinMajor === undefined ||
      major > manifest.minDarwinMajor ||
      (major === manifest.minDarwinMajor && minor >= (manifest.minDarwinMinor ?? 0)));
  const base = NodePath.resolve(appRoot);
  const managedAppPath = NodePath.join(base, manifest.bundleName);
  const statePath = NodePath.join(base, "state.json");
  const profileDir = NodePath.join(base, "profile");
  const editableWorkspace = NodePath.resolve(profileDir, manifest.editableRelativeDir);
  const backupDir = NodePath.join(base, "edit-backup");
  const backupManifestPath = NodePath.join(backupDir, "manifest.json");
  const runtimeDir = NodePath.join(base, "runtime");
  const launchedFilePath = NodePath.join(runtimeDir, "launched.json");
  const ghosttyTabs = manifest.id === "ghostty" ? runner.ghosttyTabs : undefined;
  const ghosttyHud = manifest.id === "ghostty" ? runner.ghosttyHud : undefined;
  const menuTools = new Map(
    manifest.mods
      .filter((mod) => mod.menuBar)
      .map(
        (mod) => [mod.id, runner.createStoreTool?.(manifest.bundleId, profileDir, mod.id)] as const,
      ),
  );
  const validModIds = new Set(manifest.mods.map((mod) => mod.id));
  const unavailableMods = new Map<string, string>(
    manifest.mods.flatMap((mod) => {
      const reason = nativeModUnavailableReason(manifest, mod);
      return reason ? [[mod.id, reason] as const] : [];
    }),
  );
  const activeModsForSync = (mods: readonly string[]) =>
    new Set(mods.filter((id) => !unavailableMods.has(id)));
  const systemSearchPaths = manifest.systemAppNames.length
    ? (runner.systemSearchPaths?.[manifest.id] ?? defaultSystemSearchPaths(manifest))
    : [];
  const signatureCache = new Map<
    string,
    { mtimeMs: number; verified: boolean; teamId: string | null }
  >();
  let busy: Promise<unknown> | null = null;

  async function serialize<T>(work: () => Promise<T>): Promise<T> {
    const task = (busy ?? Promise.resolve()).catch(() => {}).then(work);
    busy = task;
    try {
      return await task;
    } finally {
      if (busy === task) busy = null;
    }
  }

  const accountHome = runner.accountHome ?? NodeOS.userInfo().homedir;
  // Keep discoveries separate from profile-version: the latter also identifies
  // a legacy private install, while a refused first Get has no install at all.
  const observedVersion = NodePath.join(base, "observed-version");
  const openWhisprPlace: OpenWhisprPlace = {
    async observeCopy(path) {
      const before = await readAppMetadata(path, manifest.executableName);
      const version = manifest.normalizeVersion?.(before?.version ?? null);
      if (
        !version ||
        before?.bundleId !== manifest.bundleId ||
        isVersionAtLeast(manifest.version, version)
      )
        return;
      const prior = await readLibraryClaim(observedVersion);
      if (prior && isVersionAtLeast(prior, version)) return;
      if (!(await verifyCodeSignature(path, manifest, runner)).verified) return;
      const after = await readAppMetadata(path, manifest.executableName);
      if (
        after?.bundleId === before.bundleId &&
        after.version === before.version &&
        after.mtimeMs === before.mtimeMs
      )
        await atomicWriteFile(observedVersion, version);
    },
    execFile: (file, args) => runner.execFile(file, args),
    bundleId: manifest.bundleId,
    base,
    accountHome,
    applications: runner.systemSearchPaths?.openwhispr ?? [
      NodePath.join("/Applications", manifest.bundleName),
      NodePath.join(accountHome, "Applications", manifest.bundleName),
    ],
  };

  async function readState(): Promise<StoredState> {
    try {
      const parsed = JSON.parse(await NodeFSP.readFile(statePath, "utf8")) as Partial<StoredState>;
      const enabledMods = Array.isArray(parsed.enabledMods)
        ? parsed.enabledMods.filter(
            (item): item is string => typeof item === "string" && validModIds.has(item),
          )
        : [];
      return {
        enabledMods: [...new Set(enabledMods)],
        managedKeys: isPlainRecord(parsed.managedKeys)
          ? (parsed.managedKeys as Record<string, ManagedJsonKeyRecord>)
          : undefined,
        managedParents: isPlainRecord(parsed.managedParents)
          ? (parsed.managedParents as Record<string, ManagedJsonParentRecord>)
          : undefined,
        managedTasks: isPlainRecord(parsed.managedTasks)
          ? (parsed.managedTasks as Record<string, unknown>)
          : undefined,
        tasksFileCreated:
          typeof parsed.tasksFileCreated === "boolean" ? parsed.tasksFileCreated : undefined,
        managedKeymaps: isPlainRecord(parsed.managedKeymaps)
          ? (parsed.managedKeymaps as Record<string, unknown>)
          : undefined,
        keymapFileCreated:
          typeof parsed.keymapFileCreated === "boolean" ? parsed.keymapFileCreated : undefined,
        managedThemes: isPlainRecord(parsed.managedThemes)
          ? (parsed.managedThemes as Record<string, string>)
          : undefined,
        themesDirCreated:
          typeof parsed.themesDirCreated === "boolean" ? parsed.themesDirCreated : undefined,
        managedFileCreated:
          typeof parsed.managedFileCreated === "boolean" ? parsed.managedFileCreated : undefined,
        canRollbackEdit: parsed.canRollbackEdit === true,
        profileEditId: typeof parsed.profileEditId === "string" ? parsed.profileEditId : undefined,
        restoredEditId:
          typeof parsed.restoredEditId === "string" ? parsed.restoredEditId : undefined,
        installedAt: typeof parsed.installedAt === "number" ? parsed.installedAt : undefined,
        source:
          parsed.source === "managed" || parsed.source === "system" ? parsed.source : undefined,
        version: typeof parsed.version === "string" ? parsed.version : undefined,
      };
    } catch {
      return { enabledMods: [] };
    }
  }

  async function writeState(next: StoredState) {
    await atomicWriteFile(statePath, JSON.stringify(next));
  }

  async function verifyCached(appPath: string, mtimeMs: number) {
    // An external updater can replace signed resources without changing executable mtime.
    // Checking an existing OpenWhispr bundle must never "repair" its metadata.
    if (
      manifest.id === "openwhispr" ||
      manifest.id === "handy" ||
      manifest.bundleVersion !== undefined
    )
      return verifyCodeSignature(appPath, manifest, runner);
    const cached = signatureCache.get(appPath);
    if (cached && cached.mtimeMs === mtimeMs) return cached;
    const result = await verifyCodeSignature(
      appPath,
      manifest,
      runner,
      appPath === managedAppPath && manifest.stripCopyMetadataPreserveQuarantine,
    );
    const entry = { mtimeMs, ...result };
    // A failed check can be momentary, so only a pass is worth remembering.
    if (result.verified) signatureCache.set(appPath, entry);
    return entry;
  }

  // 2.2.1 saves projects that 1.9.5 cannot read. Keep Open and Get on the
  // existing signed copy until the owner explicitly chooses this upgrade.
  function canUpdateCompositor(version: string | null | undefined) {
    return manifest.id === "compositor" && manifest.version === "2.2.1" && version === "1.9.5";
  }

  async function detectInstall(onUnverified?: () => void, includeOlder = false) {
    if (manifest.id === "openwhispr" || manifest.id === "handy") {
      const contents = NodePath.join(managedAppPath, "Contents");
      for (const dir of [base, managedAppPath, contents, NodePath.join(contents, "MacOS")]) {
        if ((await inspectDirectoryRoot(dir, manifest.name)) === "missing") return null;
      }
    }
    const candidates: Array<{ source: "managed" | "system"; path: string }> = [
      { source: "managed", path: managedAppPath },
      ...systemSearchPaths.map((path) => ({ source: "system" as const, path })),
    ];
    for (const candidate of candidates) {
      const meta = await readAppMetadata(candidate.path, manifest.executableName);
      if (!meta || meta.bundleId !== manifest.bundleId) continue;
      // A crash after the swap can leave both receipts at 1.9.5. Recognize the
      // signed replacement even with the prior pin, so the bundle wins.
      const knownCompositor =
        candidate.source === "managed" &&
        (canUpdateCompositor(meta.version) ||
          (manifest.id === "compositor" &&
            manifest.version === "1.9.5" &&
            meta.version === "2.2.1"));
      const normalizedVersion =
        !knownCompositor && manifest.normalizeVersion
          ? manifest.normalizeVersion(meta.version)
          : meta.version;
      if (
        !normalizedVersion ||
        (!knownCompositor &&
          !(includeOlder && manifest.id === "handy") &&
          !isVersionAtLeast(normalizedVersion, manifest.minCompatibleVersion))
      )
        continue;
      const sig = await verifyCached(candidate.path, meta.mtimeMs);
      if ((manifest.id === "openwhispr" || manifest.id === "handy") && sig.verified) {
        const after = await readAppMetadata(candidate.path, manifest.executableName);
        if (
          !after ||
          after.bundleId !== meta.bundleId ||
          after.version !== meta.version ||
          after.mtimeMs !== meta.mtimeMs
        )
          return null;
      }
      if (sig.verified) {
        return {
          source: candidate.source,
          appPath: candidate.path,
          execPath: meta.execPath,
          version: normalizedVersion,
          verified: true,
          teamId: sig.teamId,
        };
      }
      onUnverified?.();
    }
    return null;
  }

  /**
   * Zen restarts itself to update, under a new process ID and without our arguments. Starting
   * another copy then blocks on its updater, so find it by the profile its helpers still use.
   */
  async function findRestartedZen() {
    const { stdout } = await runner.execFile("/bin/ps", [
      "-axww",
      "-o",
      "pid=,ppid=,stat=,command=",
    ]);
    const processes = stdout.split("\n").flatMap((line) => {
      const match = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line);
      return match && !match[3]!.startsWith("Z")
        ? [{ pid: Number(match[1]), parent: Number(match[2]), command: match[4]! }]
        : [];
    });
    const executable = NodePath.join(managedAppPath, "Contents", "MacOS", manifest.executableName);
    const zen = processes.find(
      ({ pid, command }) =>
        (command === executable || command.startsWith(`${executable} `)) &&
        processes.some((child) => {
          if (child.parent !== pid) return false;
          if (manifest.id !== "zen") return child.command.includes(profileDir);
          const profile = NodePath.join(profileDir, "zen-profile");
          return ` ${child.command} `.includes(` -profile ${profile} `);
        }),
    );
    return zen ? { pid: zen.pid, source: "managed" as const, appPath: managedAppPath } : null;
  }

  async function readRunningLaunch(): ReturnType<typeof readRecordedLaunch> {
    return (
      (await readRecordedLaunch()) ??
      (manifest.id === "zen" || manifest.id === "firefox"
        ? await findRestartedZen().catch(() => null)
        : null)
    );
  }

  // Only a previously recorded managed launch can be replaced after a guest restart.
  async function findRestartedOpenWhispr(previousPid: number) {
    if ((await inspectDirectoryRoot(managedAppPath, "OpenWhispr")) === "missing") return null;
    const pid = await runningOpenWhisprPid(runner);
    if (pid === undefined || pid === previousPid) return null;
    const started = await openWhisprStart(
      runner,
      pid,
      managedAppPath,
      profileDir,
      await openWhisprLibrary(base, accountHome),
    );
    const found = { pid, started, source: "managed" as const, appPath: managedAppPath };
    await atomicWriteFile(launchedFilePath, JSON.stringify(found));
    return found;
  }

  // Read the launch receipt before checking the live process. Never infer
  // ownership from the bundle path, which a login item can start independently.
  const handyLibrary = () =>
    checkHandyLibrary(profileDir, runner.accountHome ?? NodeOS.userInfo().homedir);

  async function protectHandy(version: string, save: boolean) {
    const saved = await handyLibrary();
    const previous = (await readState()).version;
    for (const floor of [saved, previous]) {
      if (floor && !isVersionAtLeast(version, floor))
        throw new Error(
          "A newer Handy used this library. Update Agent-Native or install the latest Handy from its publisher.",
        );
    }
    if (save && saved !== version) {
      await atomicWriteFile(NodePath.join(base, "handy-library"), version).catch(
        (cause: unknown) => {
          throw new Error(handyChanged, { cause });
        },
      );
    }
  }

  async function checkHandy(staged?: string) {
    const recorded = await readRecordedLaunch();
    const current = await handySession(
      runner,
      managedAppPath,
      "check",
      ...(staged ? [staged] : []),
    );
    if (current?.pid !== recorded?.pid || current?.started !== recorded?.started)
      throw new Error(handyQuit);
    await handyLibrary();
    return recorded;
  }

  async function hexStart(pid: number, mode: "start" | "status") {
    const tool = await (runner.storeToolPath ?? storeToolPath)();
    const { stdout } = await runner.execFile(tool, [`--hex-${mode}`, String(pid), managedAppPath]);
    const stamp = stdout.trim();
    if (!/^\d{9,12}\.\d{6}$/.test(stamp)) throw new Error("Could not verify the Hex process.");
    return stamp;
  }

  async function anarlogStart(pid: number, mode: "start" | "status") {
    try {
      const tool = await (runner.storeToolPath ?? storeToolPath)();
      const { stdout } = await runner.execFile(tool, [
        `--anarlog-${mode}`,
        String(pid),
        managedAppPath,
        profileDir,
      ]);
      const match = /^(pending )?([0-9]{9,12}[.][0-9]{6})$/.exec(stdout.trim());
      if (match?.[2]) return { started: match[2], pending: Boolean(match[1]) };
    } catch {
      // The helper error contains the full command, including the private home.
    }
    throw new Error("Could not verify Anarlog. Open Anarlog from Agent-Native.");
  }

  async function requireClosed(action = "opening this one") {
    const { stdout } = await runner.execFile("/usr/bin/osascript", [
      "-l",
      "JavaScript",
      "-e",
      `ObjC.import("AppKit");
function run([id]) {
  return String($.NSRunningApplication.runningApplicationsWithBundleIdentifier(id).count);
}`,
      manifest.bundleId,
    ]);
    if (stdout.trim() !== "0")
      throw new Error(`Quit the other copy of ${manifest.name} before ${action}.`);
  }

  async function requireAnarlogClosed(action: "opening" | "removing" | "reinstalling") {
    await requireClosed(action + " this one");
    // A process can be alive before Launch Services registers the bundle.
    // Check the kernel paths too, since a helper can start with a relative argv[0].
    let busy: boolean;
    try {
      const tool = await (runner.storeToolPath ?? storeToolPath)();
      const { stdout, stderr } = await runner.execFile(tool, ["--anarlog-in-use", managedAppPath]);
      if (stderr.trim() || !/^[01]$/.test(stdout.trim())) throw new Error();
      busy = stdout.trim() === "1";
    } catch {
      throw new Error("Could not check whether Anarlog is running.");
    }
    if (!busy) return;
    if (action === "opening") throw new Error("Anarlog is still starting. Try Open again.");
    throw new Error(`Quit Anarlog before ${action} it.`);
  }

  async function readRecordedLaunch(): Promise<{
    readonly handyNeedsAccessibility?: boolean;
    readonly pid: number;
    readonly started?: string | undefined;
    readonly source: "managed" | "system";
    readonly appPath: string;
  } | null> {
    try {
      const parsed = JSON.parse(await NodeFSP.readFile(launchedFilePath, "utf8")) as {
        pid?: unknown;
        started?: unknown;
        source?: unknown;
        appPath?: unknown;
      };
      if (
        typeof parsed.pid !== "number" ||
        typeof parsed.appPath !== "string" ||
        (parsed.source !== "managed" && parsed.source !== "system")
      ) {
        return null;
      }
      if (!isProcessAlive(parsed.pid)) {
        if (
          manifest.id === "openwhispr" &&
          parsed.source === "managed" &&
          parsed.appPath === managedAppPath &&
          Number.isSafeInteger(parsed.pid) &&
          parsed.pid > 1 &&
          typeof parsed.started === "string" &&
          parsed.started
        ) {
          const restarted = await findRestartedOpenWhispr(parsed.pid);
          if (restarted) return restarted;
        }
        await NodeFSP.rm(launchedFilePath, { force: true }).catch(() => {});
        return null;
      }
      const { stdout } = await runner.execFile("/bin/ps", [
        "-p",
        String(parsed.pid),
        "-o",
        "stat=,command=",
      ]);
      const line = stdout.trim();
      if (!line) {
        await NodeFSP.rm(launchedFilePath, { force: true }).catch(() => {});
        return null;
      }
      const firstSpace = line.search(/\s/);
      const firstToken = firstSpace === -1 ? line : line.slice(0, firstSpace);
      if (/^[DRSTUWZ][+<>LNls]*$/.test(firstToken) && firstToken.startsWith("Z")) {
        await NodeFSP.rm(launchedFilePath, { force: true }).catch(() => {});
        return null;
      }
      if (
        manifest.id === "meetily" &&
        (parsed.source !== "managed" ||
          parsed.appPath !== managedAppPath ||
          typeof parsed.started !== "string" ||
          !parsed.started ||
          parsed.started !== (await meetingStart(parsed.pid, managedAppPath)))
      )
        return null;
      if (manifest.id === "openwhispr") {
        if (
          parsed.source !== "managed" ||
          parsed.appPath !== managedAppPath ||
          typeof parsed.started !== "string" ||
          parsed.started !==
            (await openWhisprStart(
              runner,
              parsed.pid,
              managedAppPath,
              profileDir,
              await openWhisprLibrary(base, accountHome),
            ))
        )
          return null;
      } else if (manifest.id === "handy") {
        if (
          parsed.source !== "managed" ||
          parsed.appPath !== managedAppPath ||
          typeof parsed.started !== "string"
        )
          return null;
        const live = await handySession(runner, managedAppPath, "status");
        if (live?.pid !== parsed.pid || live.started !== parsed.started) return null;
        return {
          pid: live.pid,
          started: live.started,
          appPath: managedAppPath,
          source: "managed",
          handyNeedsAccessibility: live.needsAccessibility,
        };
      } else if (manifest.id === "anarlog") {
        const executable = NodePath.join(managedAppPath, "Contents/MacOS", manifest.executableName);
        if (
          parsed.source !== "managed" ||
          parsed.appPath !== managedAppPath ||
          typeof parsed.started !== "string" ||
          line.slice(firstToken.length).trimStart() !== `${executable} --profile ${profileDir}`
        )
          return null;
        const owner = await anarlogStart(parsed.pid, "status");
        if (owner.pending || parsed.started !== owner.started) return null;
      } else if (manifest.id === "meetily") {
        const executable = NodePath.join(managedAppPath, "Contents/MacOS", manifest.executableName);
        if (
          parsed.source !== "managed" ||
          parsed.appPath !== managedAppPath ||
          line.slice(firstToken.length).trimStart() !== executable
        )
          return null;
      } else if (
        manifest.id === "musescore" ||
        manifest.id === "helio" ||
        isMltEditor(manifest.id) ||
        manifest.id === "hex" ||
        isCatalogNativeExternalAppId(manifest.id)
      ) {
        const executable = NodePath.join(
          managedAppPath,
          "Contents",
          "MacOS",
          manifest.executableName,
        );
        const command = line.slice(firstToken.length).trimStart();
        if (
          parsed.source !== "managed" ||
          parsed.appPath !== managedAppPath ||
          (manifest.id === "hex"
            ? command !== executable + " app" ||
              (parsed.started !== undefined &&
                parsed.started !== (await hexStart(parsed.pid, "status")))
            : command !== executable && !command.startsWith(executable + " "))
        ) {
          return null;
        }
      } else if (manifest.id === "ghostty") {
        if (parsed.source !== "managed" || parsed.appPath !== managedAppPath) return null;
        const executable = NodePath.join(managedAppPath, "Contents/MacOS/ghostty");
        const config = NodePath.join(profileDir, "config.ghostty");
        if (
          line.slice(firstSpace + 1).trimStart() !==
          `${executable} --config-default-files=false --config-file=${config}`
        )
          return null;
      } else if (manifest.id === "brave" || manifest.id === "zen") {
        // A relaunch can keep the cache directory while dropping the isolated profile.
        const executable = NodePath.join(
          parsed.appPath,
          "Contents",
          "MacOS",
          manifest.executableName,
        );
        const command = line.slice(firstSpace + 1).trimStart();
        if (!command.startsWith(executable + " ")) return null;
        const args = command.slice(executable.length + 1);
        if (manifest.id === "brave") {
          const profile = "--user-data-dir=" + NodePath.join(profileDir, "user-data");
          if (args !== profile && !args.startsWith(profile + " --disk-cache-dir=")) return null;
        } else {
          const profile = "--profile " + NodePath.join(profileDir, "zen-profile");
          if (args !== profile && args !== "--new-instance --no-remote " + profile) return null;
        }
      } else if (!line.includes(profileDir)) return null;
      return {
        pid: parsed.pid,
        source: parsed.source,
        appPath: parsed.appPath,
        started: typeof parsed.started === "string" ? parsed.started : undefined,
      };
    } catch {
      return null;
    }
  }

  async function hexTarget() {
    if (!supported || manifest.id !== "hex" || busy) return null;
    const launch = await readRunningLaunch();
    if (!launch || launch.source !== "managed") return null;
    const installed = await detectInstall();
    if (installed?.source !== "managed" || installed.appPath !== launch.appPath) return null;
    const run = await hexCommand(launch.appPath, profileDir);
    const current = async () =>
      !busy &&
      (await sameHexProcess(run, launch.pid)) &&
      (await readRunningLaunch())?.pid === launch.pid;
    return (await current()) ? { ...launch, run, current } : null;
  }

  async function hasBackup(): Promise<boolean> {
    return NodeFSP.stat(backupManifestPath).then(
      (stat) => stat.isFile(),
      () => false,
    );
  }

  // Preparing a chat takes a backup even when the user only asks a question.
  async function profileChanged() {
    for (const name of [...manifest.editableFiles, ...(manifest.editableDirs ?? [])]) {
      if (
        await profileEntryChanged(
          NodePath.join(editableWorkspace, name),
          NodePath.join(backupDir, name),
        )
      )
        return true;
    }
    return false;
  }

  async function enforceOpenWhisprToolVersion(version: string | null | undefined) {
    if (version === manifest.version && ((await readProfileVersion()) ?? version) === version)
      return true;
    for (const tool of menuTools.values()) tool?.stop();
    return false;
  }

  // The private profile survives Remove. Keep its highest verified version outside
  // the guest's data and the disposable installation receipt.
  const profileVersion = NodePath.join(base, "profile-version");
  async function readProfileVersion() {
    return NodeFSP.readFile(profileVersion, "utf8").catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
  }

  const compositorSpace = "Compositor needs 40 MB of free disk space. Free up space and try again.";
  const compositorNewer = "Update Agent-Native. Your projects need a newer version of Compositor.";

  // The install receipt disappears on Uninstall. Keep the project format floor
  // beside the retained profile, including when Finder removes the app.
  async function protectCompositor(version: string, save: boolean) {
    const saved = await readProfileVersion();
    for (const floor of [saved, (await readState()).version]) {
      if (floor != null && !isVersionAtLeast(version, floor)) throw new Error(compositorNewer);
    }
    if (save && version !== saved) await atomicWriteFile(profileVersion, version);
  }

  async function requireCompositorClosed() {
    if (await readRunningLaunch()) throw new Error("Quit Compositor before updating.");
    await requireClosed("updating");
  }

  // A crash between the two bundle renames leaves exactly one previous
  // version. Only restore a verified bundle while holding the install lock.
  async function recoverCompositor() {
    if (
      !supported ||
      manifest.id !== "compositor" ||
      (await inspectDirectoryRoot(base, manifest.name)) !== "dir" ||
      (await inspectDirectoryRoot(managedAppPath, manifest.name)) !== "missing"
    )
      return;
    // A signed managed app can be updated even if its receipt was lost.
    // Apply the same identity and version checks to the sole backup.
    const prefix = manifest.bundleName + ".prev-";
    const backups = (await NodeFSP.readdir(base)).filter(
      (name) => name.startsWith(prefix) && /^[a-f0-9-]{36}$/.test(name.slice(prefix.length)),
    );
    if (!backups.length) return;
    const backup = NodePath.join(base, backups[0]!);
    if (backups.length !== 1 || (await inspectDirectoryRoot(backup, manifest.name)) !== "dir")
      throw new Error("Could not identify the previous Compositor installation.");
    const meta = await readAppMetadata(backup, manifest.executableName);
    if (
      meta?.bundleId !== manifest.bundleId ||
      meta.version !== "1.9.5" ||
      !(await verifyCodeSignature(backup, manifest, runner)).verified
    )
      throw new Error("Could not verify the previous Compositor installation.");
    await protectCompositor(meta.version, false);
    if ((await inspectDirectoryRoot(managedAppPath, manifest.name)) === "missing") {
      await NodeFSP.rename(backup, managedAppPath);
      signatureCache.delete(managedAppPath);
    }
  }

  async function protectOpenWhisprProfile(version: string | null) {
    const saved = await readProfileVersion();
    if (!version && saved === null && (await inspectDirectoryRoot(profileDir, "profile")) === "dir")
      throw new Error("Keep the existing OpenWhispr profile. Its version could not be verified.");
    const candidate = version ?? manifest.version;
    const receipt = (await readState()).version;
    for (const floor of [saved, receipt]) {
      if (floor == null) continue;
      if (!manifest.normalizeVersion?.(floor) || !isVersionAtLeast(candidate, floor)) {
        await enforceOpenWhisprToolVersion(null);
        throw new Error("This profile needs a newer version of OpenWhispr. Both tools are off.");
      }
    }
    if (version && version !== saved) await atomicWriteFile(profileVersion, version);
  }

  async function checkOpenWhisprInstall(
    detected: Awaited<ReturnType<typeof detectInstall>>,
    running: Awaited<ReturnType<typeof readRunningLaunch>>,
  ) {
    await enforceOpenWhisprToolVersion(detected?.version);
    if (
      !detected &&
      (running || (await inspectDirectoryRoot(managedAppPath, "OpenWhispr")) !== "missing")
    )
      throw new Error(
        "Could not verify OpenWhispr. Both tools are off. Check the app before continuing.",
      );
    const library = await checkOpenWhisprLibrary(openWhisprPlace, !detected);
    if (library) {
      const seen = await readLibraryClaim(observedVersion).catch(() => {
        throw new Error("Could not check for other copies of OpenWhispr.");
      });
      if (seen && !isVersionAtLeast(detected?.version ?? manifest.version, seen)) {
        await enforceOpenWhisprToolVersion(null);
        throw new Error("This profile needs a newer version of OpenWhispr. Both tools are off.");
      }
    }
    await checkOpenWhisprOwner(runner, running?.pid, undefined, Boolean(library));
    await protectOpenWhisprProfile(detected?.version ?? null);
  }

  async function statusImpl(): Promise<
    DesktopNativeExternalAppStatus & {
      hasProfileChanges: boolean;
      earlierLibrary?: boolean;
      handyNeedsAccessibility?: boolean;
    }
  > {
    const [state, detected, running, backupExists] = await Promise.all([
      readState(),
      supported ? detectInstall() : Promise.resolve(null),
      supported ? readRunningLaunch() : Promise.resolve(null),
      hasBackup(),
    ]);
    if (manifest.id === "handy" && detected?.version && detected.version !== manifest.version) {
      const saved = await handyLibrary().catch(() => null);
      if (saved && saved !== detected.version && isVersionAtLeast(detected.version, saved))
        await protectHandy(detected.version, true);
    }
    // Finder can update the signed bundle without a Desktop launch. Remember
    // that version even if the user later removes the bundle in Finder.
    if (
      manifest.id === "openwhispr" &&
      detected?.source === "managed" &&
      detected.version &&
      detected.version !== manifest.version
    ) {
      const saved = await readProfileVersion();
      if (saved && saved !== detected.version && isVersionAtLeast(detected.version, saved)) {
        await protectOpenWhisprProfile(detected.version);
      }
    }
    const compatible =
      manifest.id !== "openwhispr" || (await enforceOpenWhisprToolVersion(detected?.version));
    const enabledMods = compatible ? state.enabledMods : [];
    const enabledSet = new Set(enabledMods);
    const canRollbackEdit = Boolean(manifest.editPrompt && state.canRollbackEdit && backupExists);
    return {
      id: manifest.id,
      supported,
      installed: Boolean(detected),
      source: detected?.source ?? null,
      appPath: detected?.appPath ?? null,
      version: detected?.version ?? null,
      pinnedVersion: manifest.version,
      verified: detected?.verified ?? false,
      teamId: detected?.teamId ?? null,
      running: Boolean(running),
      ...(running &&
        "handyNeedsAccessibility" in running &&
        running.handyNeedsAccessibility && { handyNeedsAccessibility: true }),
      profileDir,
      editableWorkspace: manifest.editPrompt ? editableWorkspace : "",
      canRollbackEdit,
      ...(manifest.id === "handy" &&
        detected &&
        (await handyLibrary().catch(() => null)) &&
        (await hasHandyData(profileDir).catch(() => false)) && { earlierLibrary: true }),
      ...(manifest.id === "openwhispr" &&
        detected &&
        (await earlierOpenWhisprData(base, accountHome).catch(() => false)) && {
          earlierLibrary: true,
        }),
      hasProfileChanges: canRollbackEdit && (await profileChanged().catch(() => false)),
      ...(state.profileEditId && { profileEditId: state.profileEditId }),
      ...(state.restoredEditId && { restoredEditId: state.restoredEditId }),
      enabledMods: enabledMods.filter((id) => !unavailableMods.has(id)),
      mods: manifest.mods.map((mod) => {
        const unavailable = unavailableMods.get(mod.id);
        return {
          ...mod,
          enabled: enabledSet.has(mod.id),
          ...(unavailable ? { unavailable } : {}),
        };
      }),
    };
  }

  async function downloadVerifiedDmg(tempDmgPath: string, parent?: AbortSignal) {
    let lastError: unknown;
    runner.onStage?.(manifest.id, "downloading");
    try {
      for (const url of manifest.urls) {
        try {
          parent?.throwIfAborted();
          await NodeFSP.rm(tempDmgPath, { force: true });
          await withDownloadProgress(parent, async (signal, progress) => {
            const response = await runner.fetchImpl(url, {
              credentials: "omit",
              signal,
            });
            if (!response.ok || !response.body) {
              throw new Error(`${manifest.name} download returned HTTP ${response.status}`);
            }
            let downloaded = 0;
            await NodeStreamPromises.pipeline(
              response.body,
              async function* (stream) {
                for await (const chunk of stream) {
                  if (chunk.byteLength) progress();
                  downloaded += chunk.byteLength;
                  if (downloaded > manifest.maxDownloadBytes) {
                    throw new Error(`${manifest.name} installer exceeds size limit.`);
                  }
                  yield chunk;
                }
              },
              NodeFS.createWriteStream(tempDmgPath, { flags: "wx", mode: 0o600 }),
              { signal },
            );
          });
          parent?.throwIfAborted();
          const digest = await sha256File(tempDmgPath);
          if (digest !== manifest.sha256) {
            throw new Error(
              `${manifest.name} SHA-256 mismatch (expected ${manifest.sha256}, got ${digest}).`,
            );
          }
          return;
        } catch (error) {
          lastError = error;
        }
      }
      throw lastError instanceof Error
        ? lastError
        : new Error(`Could not download verified ${manifest.name} installer.`);
    } finally {
      runner.onStage?.(manifest.id, null);
    }
  }

  async function install({
    withModels = false,
    signal,
    beforePublish,
    repairOnly = false,
    update,
  }: {
    withModels?: boolean;
    signal?: AbortSignal | undefined;
    beforePublish?: (() => void) | undefined;
    repairOnly?: boolean;
    update?: "compositor";
  } = {}): Promise<NativeExternalAppStatus> {
    async function provisionModels(plan: Awaited<ReturnType<typeof prepareMeetilyModels>>) {
      if (!plan.requiredBytes) return;
      runner.onStage?.(manifest.id, "downloading");
      try {
        await plan.provision(runner.fetchImpl);
      } finally {
        runner.onStage?.(manifest.id, null);
      }
    }
    if (!supported) {
      if (platformSupported && manifest.minDarwinMajor) {
        const minimum =
          manifest.minDarwinMajor >= 25 ? manifest.minDarwinMajor + 1 : manifest.minDarwinMajor - 9;
        throw new Error(
          `${manifest.name} requires macOS ${minimum}${manifest.minDarwinMinor ? "." + manifest.minDarwinMinor : ""} or later.`,
        );
      }
      throw new Error(`${manifest.name} desktop installation requires an Apple silicon Mac.`);
    }
    return serialize(async () => {
      signal?.throwIfAborted();
      const state = await readState();
      await recoverCompositor();
      const installed = await detectInstall(undefined, true);
      const changed = "Compositor changed. Reopen the Store to check the installed version.";
      if (update && (installed?.source !== "managed" || !canUpdateCompositor(installed.version)))
        throw new Error(changed);
      if (update) await requireCompositorClosed();
      if (
        manifest.id === "compositor" &&
        !installed &&
        (await inspectDirectoryRoot(managedAppPath, manifest.name)) !== "missing"
      )
        throw new Error(changed);
      if (manifest.id === "compositor") {
        if (installed?.version) {
          await protectCompositor(installed.version, true);
          if (!isVersionAtLeast(manifest.version, installed.version)) throw new Error(changed);
        } else await protectCompositor(manifest.version, false);
      }
      const upgrade =
        update ||
        (manifest.id === "handy" &&
          installed &&
          !isVersionAtLeast(installed.version, manifest.version));
      const existing = upgrade ? null : installed;
      if (manifest.id === "openwhispr")
        await checkOpenWhisprInstall(existing, await readRunningLaunch());
      if (repairOnly && (!existing || manifest.id !== "meetily" || !withModels))
        throw new Error("Reinstall Meetily before repairing its models.");
      if (manifest.id === "handy" && (await checkHandy())) {
        if (!existing) throw new Error(handyQuit);
        return statusImpl();
      }
      if (manifest.id === "handy") {
        if (!installed && (await inspectDirectoryRoot(managedAppPath, "Handy")) !== "missing")
          throw new Error(handyChanged);
        await protectHandy(existing?.version ?? manifest.version, !!existing);
      }
      const needsModels = manifest.id === "meetily" && withModels;
      if (existing) {
        if ((manifest.guardWhileRunning || needsModels) && (await readRunningLaunch())) {
          if (repairOnly) throw new Error("Quit Meetily before repairing its models.");
          return statusImpl();
        }
        const synced = await manifest.syncProfile(
          profileDir,
          activeModsForSync(state.enabledMods),
          state,
        );
        if (needsModels) await provisionModels(await prepareMeetilyModels(profileDir, signal));
        signal?.throwIfAborted();
        beforePublish?.();
        await writeState({
          ...synced,
          source: existing.source,
          version: existing.version ?? manifest.version,
          installedAt: state.installedAt ?? Date.now(),
        });
        return statusImpl();
      }

      await NodeFSP.mkdir(base, { recursive: true, mode: 0o700 });
      if (needsModels)
        await manifest.syncProfile(profileDir, activeModsForSync(state.enabledMods), state);
      const models = needsModels ? await prepareMeetilyModels(profileDir, signal) : undefined;
      if (
        manifest.id === "meetily" ||
        manifest.id === "openwhispr" ||
        manifest.id === "handy" ||
        manifest.id === "yogurt" ||
        manifest.id === "compositor"
      ) {
        const free = await NodeFS.promises.statfs(base);
        // Allow room for the mounted image, expanded application and all missing models.
        let required = manifest.maxDownloadBytes * 4 + (models?.requiredBytes ?? 0);
        if (manifest.id === "compositor") required = 40_000_000;
        // Yogurt starts downloading models on first launch. Keep its 10 GB reserve
        // in addition to the app and models (about 7.5 GB on Apple silicon).
        if (manifest.id === "yogurt") required = 18_000_000_000;
        if (free.bavail * free.bsize < required) {
          if (manifest.id === "compositor") throw new Error(compositorSpace);
          if (manifest.id === "yogurt")
            throw new Error("Yogurt needs 18 GB free before setup. Free up space and try again.");
          throw new Error(
            "Not enough space to install " + manifest.name + ". Free up disk space and try again.",
          );
        }
      }
      signal?.throwIfAborted();
      const workDir = await NodeFSP.mkdtemp(NodePath.join(base, ".install-"));
      const dmgPath = NodePath.join(workDir, `${manifest.id}-${manifest.version}.dmg`);
      const mountPoint = NodePath.join(workDir, "mount");
      const stagedApp = NodePath.join(workDir, manifest.bundleName);
      let mounted = false;
      try {
        await downloadVerifiedDmg(dmgPath, signal);
        signal?.throwIfAborted();
        await NodeFSP.mkdir(mountPoint, { recursive: true, mode: 0o700 });
        await runner.execFile("/usr/bin/hdiutil", [
          "attach",
          "-nobrowse",
          "-readonly",
          "-mountpoint",
          mountPoint,
          dmgPath,
        ]);
        mounted = true;
        const dittoArgs = manifest.stripCopyMetadataPreserveQuarantine
          ? [
              "--norsrc",
              "--noextattr",
              "--qtn",
              NodePath.join(mountPoint, manifest.bundleName),
              stagedApp,
            ]
          : [NodePath.join(mountPoint, manifest.bundleName), stagedApp];
        await runner.execFile("/usr/bin/ditto", dittoArgs);
        await runner.execFile("/usr/bin/hdiutil", ["detach", mountPoint]);
        mounted = false;

        const sig = await verifyCodeSignature(stagedApp, manifest, runner);
        if (!sig.verified) {
          throw new Error(`Downloaded ${manifest.name} failed Apple Developer ID verification.`);
        }

        signal?.throwIfAborted();
        if (models) {
          const staged = await readAppMetadata(stagedApp, manifest.executableName);
          if (staged?.version !== manifest.version || staged.bundleId !== manifest.bundleId)
            throw new Error("Unexpected Meetily release.");
          await provisionModels(models);
        }
        if (manifest.id === "openwhispr") {
          const staged = await readAppMetadata(stagedApp, manifest.executableName);
          if (staged?.version !== manifest.version || staged.bundleId !== manifest.bundleId)
            throw new Error("Unexpected OpenWhispr release.");
          // A download may outlive a login launch or an external update.
          await checkOpenWhisprInstall(null, null);
        }
        const backup = `${managedAppPath}.prev-${NodeCrypto.randomUUID()}`;
        const hadPrev = await NodeFSP.stat(managedAppPath).then(
          () => true,
          () => false,
        );
        if (manifest.id === "handy" && (await checkHandy(stagedApp))) throw new Error(handyQuit);
        if (hadPrev && manifest.id === "anarlog") await requireAnarlogClosed("reinstalling");
        if (manifest.id === "openwhispr" && hadPrev)
          throw new Error("OpenWhispr changed during installation. Keep the existing copy.");
        signal?.throwIfAborted();
        beforePublish?.();
        if (manifest.id === "handy") {
          const staged = await readAppMetadata(stagedApp, manifest.executableName);
          if (staged?.version !== manifest.version || staged.bundleId !== manifest.bundleId)
            throw new Error(handyChanged);
          // A Finder update or a second install can finish during the download.
          if (upgrade) {
            if (!hadPrev || (await detectInstall(undefined, true))?.version !== installed?.version)
              throw new Error(handyChanged);
          } else if (hadPrev || (await inspectDirectoryRoot(managedAppPath, "Handy")) !== "missing")
            throw new Error(handyChanged);
          await protectHandy(manifest.version, true);
        }
        if (manifest.id === "openwhispr")
          await claimOpenWhisprLibrary(openWhisprPlace, manifest.version);
        if (manifest.id === "compositor") {
          const staged = await readAppMetadata(stagedApp, manifest.executableName);
          if (staged?.version !== manifest.version || staged.bundleId !== manifest.bundleId)
            throw new Error("Unexpected Compositor release.");
          await protectCompositor(manifest.version, false);
          // Recheck after the download, including changes made in Finder.
          const present = (await inspectDirectoryRoot(managedAppPath, manifest.name)) === "dir";
          if (present !== !!update || present !== hadPrev) throw new Error(changed);
          if (update) {
            signatureCache.delete(managedAppPath);
            const current = await detectInstall();
            if (current?.source !== "managed" || !canUpdateCompositor(current.version))
              throw new Error(changed);
            await requireCompositorClosed();
          }
        }
        if (hadPrev) await NodeFSP.rename(managedAppPath, backup);
        try {
          await NodeFSP.rename(stagedApp, managedAppPath);
        } catch (error) {
          if (hadPrev) await NodeFSP.rename(backup, managedAppPath).catch(() => {});
          throw error;
        }
        if (hadPrev) await removeBundleTree(backup).catch(() => {});

        signatureCache.delete(managedAppPath);
        // Only mark the profile after publishing the verified pin. This also covers
        // removal outside Desktop before the first launch.
        if (manifest.id === "openwhispr") await protectOpenWhisprProfile(manifest.version);
        if (manifest.id === "compositor") await protectCompositor(manifest.version, true);
        const synced = await manifest.syncProfile(
          profileDir,
          activeModsForSync(state.enabledMods),
          state,
        );
        await writeState({
          ...synced,
          source: "managed",
          version: manifest.version,
          installedAt: Date.now(),
        });
        return statusImpl();
      } finally {
        if (mounted) {
          await runner
            .execFile("/usr/bin/hdiutil", ["detach", mountPoint, "-force"])
            .catch(() => {});
        }
        await removeBundleTree(workDir).catch(() => {});
      }
    }).catch((error: unknown) => {
      if (
        manifest.id === "compositor" &&
        ((error as NodeJS.ErrnoException | null)?.code === "ENOSPC" ||
          (error instanceof Error && /ENOSPC|no space left on device/i.test(error.message)))
      )
        throw new Error(compositorSpace);
      throw error;
    });
  }

  // prepare() can prompt for macOS Accessibility. Only ask when attaching to a managed
  // process, never while saving a preference for a closed Ghostty.
  async function attachLaunchTools(
    pid: number,
    appPath: string,
    mods: readonly string[],
    changedMod?: string,
  ) {
    if (manifest.id === "openwhispr" && mods.length) {
      const current = await detectInstall();
      if (!(await enforceOpenWhisprToolVersion(current?.version))) return;
      const guest = await readRecordedLaunch();
      if (guest?.pid !== pid) throw new Error("OpenWhispr closed or changed while opening.");
      await checkOpenWhisprOwner(
        runner,
        pid,
        undefined,
        Boolean(await openWhisprLibrary(base, accountHome)),
      );
    }
    for (const [id, menuTool] of menuTools) {
      if (!mods.includes(id)) continue;
      if (!menuTool) throw new Error("Menu bar tools require Agent Native Desktop.");
      await menuTool.start(pid, appPath);
    }
    if (
      ghosttyTabs &&
      (changedMod === undefined || changedMod === "toggle-tabs") &&
      mods.includes("toggle-tabs")
    ) {
      await ghosttyTabs.prepare();
      await ghosttyTabs.start(pid, appPath);
    }
    if (ghosttyHud && changedMod !== "toggle-tabs") {
      const modes = enabledGhosttyAgentModes(mods);
      if (modes.length > 0) {
        await ghosttyHud.prepare();
        await ghosttyHud.sync(pid, appPath, modes, profileDir);
      }
    }
  }

  // Handy keeps its data in the account library, shared with copies opened from Finder.
  const handyData = NodePath.join(accountHome, "Library", "Application Support", "com.pais.handy");

  // Our own copy of the list, beside the profile: it outlives Turn off, the mod and Handy.
  const savedSnippetsPath = NodePath.join(base, "snippets.json");

  /** The stored list. A damaged file is moved aside first, so that a save never writes over it. */
  async function savedSnippets() {
    const text = await NodeFSP.readFile(savedSnippetsPath, "utf8").catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return "[]";
        throw error;
      },
    );
    const list = parseSnippets(text);
    if (list) return { snippets: list, damaged: false };
    await NodeFSP.rename(
      savedSnippetsPath,
      NodePath.join(base, `snippets.damaged-${Date.now()}.json`),
    );
    return { snippets: [], damaged: true };
  }

  /** Why Handy cannot be changed right now, or null when it can. */
  async function handyBusy() {
    try {
      await checkHandy();
      return null;
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "";
      if (message === handyQuit) return "running";
      if (message === handyPersonal) return "personal";
      // The panel words these refusals itself.
      if (message === handyConflict || message === handyEarlier) return message;
      throw cause;
    }
  }

  async function changeHook(on: boolean, snippets: readonly Snippet[]) {
    if (on) {
      const { enabledMods } = await readState();
      if (!enabledMods.includes("voice-snippets") || (await detectInstall())?.source !== "managed")
        throw new Error("Add Voice snippets to Handy first.");
    }
    const busy = await handyBusy();
    if (busy) return busy;
    if (!on) {
      const result = await disableLiveSnippets(handyData);
      return result === "edited-snippets" ? "off-edited" : result;
    }
    // Handy creates its data folder the first time it opens.
    if (!(await NodeFSP.stat(handyData).catch(() => null))?.isDirectory()) return "no-data";
    return enableLiveSnippets(handyData, snippets);
  }

  /**
   * Replace a whole dictation with its snippet, through Handy's own transcription hook.
   * Saves `snippets` when given, turns the hook on or off when `on` is given, and reports both.
   * `snippets` is null while the list cannot be read. Turning off works even then.
   */
  async function liveSnippets(change?: LiveSnippetChange) {
    return serialize(async () => {
      let stored = await savedSnippets().catch(() => null);
      if (change?.snippets) {
        if (!stored) throw new Error("Could not read the saved snippets.");
        await atomicWriteFile(savedSnippetsPath, JSON.stringify(change.snippets));
        stored = { ...stored, snippets: change.snippets };
      }
      let result: string | undefined;
      if (change?.on === false) result = await changeHook(false, []);
      else if (change?.on && stored) result = await changeHook(true, stored.snippets);
      const problem =
        result && result !== "on" && result !== "off"
          ? result
          : !stored
            ? "unread"
            : stored.damaged
              ? "damaged"
              : undefined;
      return {
        state: await liveSnippetState(handyData),
        ...(problem ? { problem } : {}),
        snippets: stored?.snippets ?? null,
      };
    });
  }

  async function setMod(modId: string, enabled: boolean): Promise<DesktopNativeExternalAppStatus> {
    if (!supported) {
      throw new Error(`${manifest.name} mods require an Apple silicon Mac.`);
    }
    if (!validModIds.has(modId)) {
      throw new Error(`Unknown ${manifest.name} mod.`);
    }
    if (enabled) {
      const reason = unavailableMods.get(modId);
      if (reason) throw new Error(reason);
    }
    return serialize(async () => {
      const state = await readState();
      const snippetsOff = manifest.id === "handy" && modId === "voice-snippets" && !enabled;
      if (manifest.id === "handy" && (enabled || snippetsOff)) await checkHandy();
      if (snippetsOff) await disableLiveSnippets(handyData);
      const nextMods = enabled
        ? [...new Set([...state.enabledMods, modId])]
        : state.enabledMods.filter((id) => id !== modId);
      if (menuTools.has(modId)) {
        const menuTool = menuTools.get(modId);
        if (!menuTool) throw new Error("Menu bar tools require Agent Native Desktop.");
        if (enabled) {
          const installed = await detectInstall();
          if (manifest.id === "openwhispr") {
            await checkOpenWhisprInstall(installed, await readRunningLaunch());
            if (installed && installed.version !== manifest.version)
              throw new Error(
                "Both tools are off for this version of OpenWhispr. Wait for a compatible Desktop update.",
              );
          }
          if (!installed) throw new Error(`Install ${manifest.name} before enabling this tool.`);
          await menuTool.prepare();
          const running = await readRunningLaunch();
          if (manifest.id === "openwhispr") {
            const current = await detectInstall();
            await checkOpenWhisprInstall(current, running);
            if (current?.version !== manifest.version)
              throw new Error("OpenWhispr changed. Both tools are off.");
          }
          if (running && running.appPath === installed.appPath) {
            await menuTool.start(running.pid, running.appPath);
          }
        }
        try {
          await writeState({ ...state, enabledMods: nextMods });
        } catch (cause) {
          if (!state.enabledMods.includes(modId)) menuTool.stop();
          throw cause;
        }
        if (!enabled) menuTool.stop();
        return statusImpl();
      }
      // The video editors never load their mods' scripts, so those can change while they are open.
      const loadsMods = manifest.id !== "handy" && !isMltEditor(manifest.id);
      if (loadsMods && manifest.guardWhileRunning && (await readRunningLaunch())) {
        throw new Error(
          `Quit the running isolated ${manifest.name} instance before changing layout settings.`,
        );
      }
      const isGhosttyHudMod = GHOSTTY_AGENT_MOD_SPECS.some((mod) => mod.id === modId);
      const activateShortcut =
        manifest.id === "ghostty" && enabled && (modId === "toggle-tabs" || isGhosttyHudMod);
      const installed = activateShortcut ? await detectInstall() : null;
      if (activateShortcut && !installed) {
        throw new Error("Install Ghostty before enabling shortcuts.");
      }
      const synced = await manifest.syncProfile(profileDir, activeModsForSync(nextMods), {
        ...state,
        enabledMods: nextMods,
      });
      if (installed) {
        const running = await readRunningLaunch();
        if (running && running.appPath === installed.appPath) {
          await attachLaunchTools(running.pid, running.appPath, nextMods, modId);
        }
      }
      try {
        await writeState({ ...synced, enabledMods: nextMods });
      } catch (error) {
        if (modId === "toggle-tabs" && !state.enabledMods.includes(modId)) ghosttyTabs?.stop();
        if (isGhosttyHudMod && enabled && ghosttyHud) {
          const prevModes = enabledGhosttyAgentModes(state.enabledMods);
          if (prevModes.length === 0) ghosttyHud.stop();
        }
        throw error;
      }
      if (modId === "toggle-tabs" && !enabled) ghosttyTabs?.stop();
      if (isGhosttyHudMod && !enabled && ghosttyHud) {
        const remainingModes = enabledGhosttyAgentModes(nextMods);
        if (remainingModes.length === 0) {
          ghosttyHud.stop();
        } else {
          const running = await readRunningLaunch();
          if (running && running.appPath === (await detectInstall())?.appPath) {
            await ghosttyHud
              .sync(running.pid, running.appPath, remainingModes, profileDir)
              .catch(() => {});
          }
        }
      }
      return statusImpl();
    });
  }

  async function prepareEdit(): Promise<NativeExternalEditSession> {
    const { editPrompt } = manifest;
    if (!editPrompt) throw new Error(`${manifest.name} has no editable profile settings.`);
    if (!supported) {
      throw new Error(`${manifest.name} customization requires an Apple silicon Mac.`);
    }
    return serialize(async () => {
      const state = await readState();
      if (manifest.preserveLiveManagedStateOnRollback) {
        await inspectDirectoryRoot(editableWorkspace, `${manifest.name} layout`);
      }
      // Validate all existing editable snapshots and directory roots before any mutation.
      const preflightFiles: Array<{ readonly file: string; readonly content: string | undefined }> =
        [];
      for (const file of manifest.editableFiles) {
        const src = NodePath.join(editableWorkspace, file);
        if (manifest.preserveLiveManagedStateOnRollback) {
          const fileStat = await NodeFSP.lstat(src).catch((error) => {
            if ((error as NodeJS.ErrnoException | null)?.code === "ENOENT") return undefined;
            throw error;
          });
          if (fileStat && (fileStat.isSymbolicLink() || !fileStat.isFile())) {
            throw new Error(`${manifest.name} ${file} must be a regular file, not a symlink.`);
          }
        }
        const content = await NodeFSP.readFile(src, "utf8").catch((error) => {
          if ((error as NodeJS.ErrnoException | null)?.code === "ENOENT") return undefined;
          throw error;
        });
        if (content !== undefined) {
          manifest.validateEditableFile?.(file, content);
        }
        preflightFiles.push({ file, content });
      }
      for (const name of manifest.editableDirs ?? []) {
        const src = NodePath.join(editableWorkspace, name);
        await inspectDirectoryRoot(src, `${manifest.name} ${name}`);
      }

      const running = manifest.guardWhileRunning ? await readRunningLaunch() : null;
      const synced = running
        ? state
        : await manifest.syncProfile(profileDir, activeModsForSync(state.enabledMods), state);
      await NodeFSP.mkdir(editableWorkspace, { recursive: true, mode: 0o700 });
      const dirKinds: Array<{ readonly name: string; readonly kind: "dir" | "missing" }> = [];
      for (const name of manifest.editableDirs ?? []) {
        const src = NodePath.join(editableWorkspace, name);
        dirKinds.push({ name, kind: await inspectDirectoryRoot(src, `${manifest.name} ${name}`) });
      }

      const fileSnapshots: Array<{ readonly file: string; readonly content: string | undefined }> =
        [];
      for (const { file } of preflightFiles) {
        const src = NodePath.join(editableWorkspace, file);
        const content = await NodeFSP.readFile(src, "utf8").catch((error) => {
          if ((error as NodeJS.ErrnoException | null)?.code === "ENOENT") return undefined;
          throw error;
        });
        if (content !== undefined) {
          manifest.validateEditableFile?.(file, content);
        }
        fileSnapshots.push({ file, content });
      }

      const profileEditId = NodeCrypto.randomUUID();
      const stagedBackup = NodePath.join(base, `.edit-backup-${profileEditId}`);
      await NodeFSP.mkdir(stagedBackup, { recursive: true, mode: 0o700 });
      try {
        const entries: Array<{ readonly file: string; readonly existed: boolean }> = [];
        for (const { file, content } of fileSnapshots) {
          if (content !== undefined) {
            await atomicWriteFile(NodePath.join(stagedBackup, file), content);
            entries.push({ file, existed: true });
          } else {
            entries.push({ file, existed: false });
          }
        }
        const directories: Array<{ readonly name: string; readonly existed: boolean }> = [];
        for (const { name, kind } of dirKinds) {
          if (kind === "dir") {
            const src = NodePath.join(editableWorkspace, name);
            await NodeFSP.cp(src, NodePath.join(stagedBackup, name), {
              recursive: true,
              verbatimSymlinks: true,
            });
          }
          directories.push({ name, existed: kind === "dir" });
        }
        await atomicWriteFile(
          NodePath.join(stagedBackup, "manifest.json"),
          JSON.stringify({
            profileEditId,
            files: entries,
            directories,
            managedKeys: synced.managedKeys,
            managedParents: synced.managedParents,
            managedTasks: synced.managedTasks,
            tasksFileCreated: synced.tasksFileCreated,
            managedKeymaps: synced.managedKeymaps,
            keymapFileCreated: synced.keymapFileCreated,
            managedThemes: synced.managedThemes,
            themesDirCreated: synced.themesDirCreated,
          }),
        );
        const prevBackupDir = `${backupDir}.prev-${NodeCrypto.randomUUID()}`;
        const hadPrevBackup = await NodeFSP.lstat(backupDir).then(
          () => true,
          (error) => {
            if ((error as NodeJS.ErrnoException | null)?.code === "ENOENT") return false;
            throw error;
          },
        );
        if (hadPrevBackup) await NodeFSP.rename(backupDir, prevBackupDir);
        try {
          await NodeFSP.rename(stagedBackup, backupDir);
        } catch (error) {
          if (hadPrevBackup) await NodeFSP.rename(prevBackupDir, backupDir).catch(() => {});
          throw error;
        }
        if (hadPrevBackup) {
          await NodeFSP.rm(prevBackupDir, { recursive: true, force: true }).catch(() => {});
        }
      } catch (error) {
        await NodeFSP.rm(stagedBackup, { recursive: true, force: true }).catch(() => {});
        throw error;
      }
      await writeState({
        ...synced,
        canRollbackEdit: true,
        profileEditId,
        restoredEditId: undefined,
      });

      return {
        status: await statusImpl(),
        workspace: editableWorkspace,
        prompt: editPrompt(editableWorkspace),
      };
    });
  }

  async function rollbackEdit(expectedEditId?: string): Promise<NativeExternalAppStatus> {
    if (!manifest.editPrompt) throw new Error(`${manifest.name} has no editable profile settings.`);
    if (!supported) {
      throw new Error(`${manifest.name} customization requires an Apple silicon Mac.`);
    }
    return serialize(async () => {
      if (manifest.id !== "handy" && manifest.guardWhileRunning && (await readRunningLaunch())) {
        throw new Error(
          `Quit the running isolated ${manifest.name} instance before undoing layout edits.`,
        );
      }
      const raw = await NodeFSP.readFile(backupManifestPath, "utf8").catch(() => undefined);
      if (!raw) throw new Error(`No saved ${manifest.name} snapshot to restore.`);
      const parsed = JSON.parse(raw) as {
        profileEditId?: string;
        files?: ReadonlyArray<{ readonly file: string; readonly existed: boolean }>;
        directories?: ReadonlyArray<{ readonly name: string; readonly existed: boolean }>;
        managedKeys?: Record<string, ManagedJsonKeyRecord>;
        managedParents?: Record<string, ManagedJsonParentRecord>;
        managedTasks?: Record<string, unknown>;
        tasksFileCreated?: boolean;
        managedKeymaps?: Record<string, unknown>;
        keymapFileCreated?: boolean;
        managedThemes?: Record<string, string>;
        themesDirCreated?: boolean;
      };
      const state = await readState();
      if (
        !state.canRollbackEdit ||
        state.profileEditId !== parsed.profileEditId ||
        (expectedEditId !== undefined && expectedEditId !== (state.profileEditId ?? "legacy"))
      ) {
        throw new Error("The saved profile changed. Review the current backup before restoring.");
      }
      if (manifest.preserveLiveManagedStateOnRollback) {
        await inspectDirectoryRoot(editableWorkspace, `${manifest.name} layout`);
      }
      const files = Array.isArray(parsed.files) ? parsed.files : [];
      const directories = parsed.directories ?? [];
      const editableDirs = manifest.editableDirs ?? [];
      if (
        files.length !== manifest.editableFiles.length ||
        !manifest.editableFiles.every((file) =>
          files.some((entry) => entry.file === file && typeof entry.existed === "boolean"),
        ) ||
        directories.length !== editableDirs.length ||
        !editableDirs.every((name) =>
          directories.some((entry) => entry.name === name && typeof entry.existed === "boolean"),
        )
      ) {
        throw new Error("The saved profile is incomplete.");
      }
      const fileRestores: Array<{
        readonly target: string;
        readonly content: string | null;
      }> = [];
      for (const entry of files) {
        if (!manifest.editableFiles.includes(entry.file)) continue;
        const target = NodePath.join(editableWorkspace, entry.file);
        if (entry.existed) {
          const saved = await NodeFSP.readFile(NodePath.join(backupDir, entry.file), "utf8");
          manifest.validateEditableFile?.(entry.file, saved);
          fileRestores.push({ target, content: saved });
        } else {
          fileRestores.push({ target, content: null });
        }
      }

      // Validate and stage all editable directory backups before modifying live files or directories.
      const dirRestores: Array<{
        readonly target: string;
        readonly targetKind: "dir" | "missing";
        readonly staged: string | null;
      }> = [];
      try {
        for (const entry of directories) {
          if (!manifest.editableDirs?.includes(entry.name)) continue;
          const target = NodePath.join(editableWorkspace, entry.name);
          const targetKind = await inspectDirectoryRoot(target, `${manifest.name} ${entry.name}`);
          if (entry.existed) {
            const backupSrc = NodePath.join(backupDir, entry.name);
            const backupKind = await inspectDirectoryRoot(
              backupSrc,
              `${manifest.name} backup ${entry.name}`,
            );
            if (backupKind !== "dir") {
              throw new Error(`Saved ${manifest.name} ${entry.name} backup is missing.`);
            }
            const staged = NodePath.join(
              editableWorkspace,
              `.${entry.name}.restore-${NodeCrypto.randomUUID()}`,
            );
            try {
              await NodeFSP.cp(backupSrc, staged, { recursive: true, verbatimSymlinks: true });
            } catch (error) {
              await NodeFSP.rm(staged, { recursive: true, force: true }).catch(() => {});
              throw error;
            }
            dirRestores.push({ target, targetKind, staged });
          } else {
            dirRestores.push({ target, targetKind, staged: null });
          }
        }
      } catch (error) {
        for (const item of dirRestores) {
          if (item.staged) {
            await NodeFSP.rm(item.staged, { recursive: true, force: true }).catch(() => {});
          }
        }
        throw error;
      }

      // Snapshot pre-rollback live files so a failed restore or sync reverts cleanly without losing live data or backup.
      const prevLiveFiles: Array<{ readonly target: string; readonly content: string | null }> = [];
      for (const file of manifest.editableFiles) {
        const target = NodePath.join(editableWorkspace, file);
        const content = await NodeFSP.readFile(target, "utf8").catch((error) => {
          if ((error as NodeJS.ErrnoException | null)?.code === "ENOENT") return null;
          throw error;
        });
        prevLiveFiles.push({ target, content });
      }

      const swappedDirs: Array<{
        readonly target: string;
        readonly prevBackup: string | null;
        readonly replaced: boolean;
      }> = [];
      try {
        for (const item of fileRestores) {
          if (item.content !== null) {
            await atomicWriteFile(item.target, item.content);
          } else {
            await NodeFSP.rm(item.target, { force: true });
          }
        }
        for (const item of dirRestores) {
          if (item.staged) {
            const prevBackup =
              item.targetKind === "dir" ? `${item.target}.prev-${NodeCrypto.randomUUID()}` : null;
            if (prevBackup) {
              await NodeFSP.rename(item.target, prevBackup);
            }
            swappedDirs.push({ target: item.target, prevBackup, replaced: false });
            await NodeFSP.rename(item.staged, item.target);
            swappedDirs[swappedDirs.length - 1] = {
              target: item.target,
              prevBackup,
              replaced: true,
            };
          } else if (item.targetKind === "dir") {
            const prevBackup = `${item.target}.prev-${NodeCrypto.randomUUID()}`;
            await NodeFSP.rename(item.target, prevBackup);
            swappedDirs.push({ target: item.target, prevBackup, replaced: false });
          }
        }
        const synced = await manifest.syncProfile(
          profileDir,
          activeModsForSync(state.enabledMods),
          manifest.preserveLiveManagedStateOnRollback
            ? {
                ...state,
                canRollbackEdit: false,
              }
            : {
                ...state,
                managedKeys: parsed.managedKeys,
                managedParents: parsed.managedParents,
                managedTasks: parsed.managedTasks,
                tasksFileCreated: parsed.tasksFileCreated,
                managedKeymaps: parsed.managedKeymaps,
                keymapFileCreated: parsed.keymapFileCreated,
                managedThemes: parsed.managedThemes,
                themesDirCreated: parsed.themesDirCreated,
                canRollbackEdit: false,
              },
        );
        await writeState({
          ...synced,
          canRollbackEdit: false,
          profileEditId: undefined,
          restoredEditId: state.profileEditId,
        });
      } catch (error) {
        for (const live of prevLiveFiles) {
          if (live.content !== null) {
            await atomicWriteFile(live.target, live.content).catch(() => {});
          } else {
            await NodeFSP.rm(live.target, { force: true }).catch(() => {});
          }
        }
        for (const dir of [...swappedDirs].reverse()) {
          if (dir.replaced) {
            await NodeFSP.rm(dir.target, { recursive: true, force: true }).catch(() => {});
          }
          if (dir.prevBackup) {
            await NodeFSP.rename(dir.prevBackup, dir.target).catch(() => {});
          }
        }
        for (const item of dirRestores) {
          if (item.staged) {
            await NodeFSP.rm(item.staged, { recursive: true, force: true }).catch(() => {});
          }
        }
        throw error;
      }

      for (const dir of swappedDirs) {
        if (dir.prevBackup) {
          await NodeFSP.rm(dir.prevBackup, { recursive: true, force: true }).catch(() => {});
        }
      }
      // Delete backup only after restore, syncProfile and state save all succeed.
      await NodeFSP.rm(backupDir, { recursive: true, force: true }).catch(() => {});
      return statusImpl();
    });
  }

  async function recordLaunch(
    pid: number,
    detected: { readonly source: "managed" | "system"; readonly appPath: string },
    mods: readonly string[],
    started?: string,
  ) {
    const anarlog = manifest.id === "anarlog" ? await anarlogStart(pid, "start") : undefined;
    await atomicWriteFile(
      launchedFilePath,
      JSON.stringify({
        pid,
        source: detected.source,
        appPath: detected.appPath,
        ...(started ? { started } : {}),
        ...(manifest.id === "meetily" ? { started: await meetingStart(pid, managedAppPath) } : {}),
        ...(manifest.id === "hex" ? { started: await hexStart(pid, "start") } : {}),
        ...(anarlog ? { started: anarlog.started } : {}),
      }),
    );
    // Retain only our child's PID and kernel birth for the next Open. A pending
    // launch must pass every path, argument and identity check before attachment.
    if (anarlog?.pending) throw new Error("Anarlog is still starting. Try Open again.");
    await attachLaunchTools(pid, detected.appPath, mods);
  }

  /** The helper that starts an app under its own name, or null to start it directly. */
  async function ownPermissionsTool(source: "managed" | "system") {
    if (!runner.ownPermissions || source !== "managed" || !OWN_PERMISSION_APPS.has(manifest.id))
      return null;
    try {
      const tool = await (runner.storeToolPath ?? storeToolPath)();
      // A missing, broken or older helper must never cost the start.
      const { stdout } = await runner.execFile(tool, ["--own-permissions-check"]);
      return stdout.trim() === "own-permissions" ? tool : null;
    } catch {
      return null;
    }
  }

  /** The helper and the sandbox become the app in the same process. Wait until they have. */
  async function waitForAppProcess(
    child: NativeExternalSpawnedProcess,
    pid: number,
    starters: readonly string[],
  ) {
    const deadline = Date.now() + 10_000;
    while (child.exitCode == null && child.signalCode == null && Date.now() < deadline) {
      const { stdout } = await runner
        .execFile("/bin/ps", ["-ww", "-p", String(pid), "-o", "command="])
        .catch(() => ({ stdout: "" }));
      if (!starters.some((starter) => stdout.startsWith(starter + " "))) return;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }

  async function startApp(
    source: "managed" | "system",
    file: string,
    args: readonly string[],
    env: NodeJS.ProcessEnv,
  ) {
    const start = async (tool: string | null) => {
      const child = tool
        ? runner.spawn(tool, ["--own-permissions", file, ...args], env)
        : runner.spawn(file, args, env);
      const starters = [...(tool ? [tool] : []), ...(file === SANDBOX_EXEC ? [file] : [])];
      // Without a PID the spawn failed, and its error must be heard before anything is awaited.
      if (child.pid && starters.length) await waitForAppProcess(child, child.pid, starters);
      return {
        child,
        startup: await observeStartupOutcome(child, runner.startupCheckMs ?? 250),
      };
    };
    const tool = await ownPermissionsTool(source);
    const started = await start(tool);
    // The helper exits 126 when it cannot start the app. A direct start works or says why.
    const helperFailed =
      started.startup.kind === "error" ||
      (started.startup.kind === "exited" && started.startup.code === 126);
    return tool && helperFailed ? start(null) : started;
  }

  /** The browser is running with no window: start it again on the same profile to open one. */
  async function reopenWindow(
    runningPid: number,
    detected: {
      readonly source: "managed" | "system";
      readonly appPath: string;
      readonly execPath: string;
    },
    options: NativeExternalLaunchOptions | undefined,
    mods: readonly string[],
  ) {
    const built = manifest.buildLaunch(profileDir, process.env, options, mods);
    const { args, env } = reopenLaunch(built.args, built.env);
    const child = runner.spawn(detected.execPath, args, env);
    // It normally hands over and exits in under half a second.
    for (let tries = 0; tries < 40; tries++) {
      const outcome = await observeStartupOutcome(child, runner.startupCheckMs ?? 250);
      if (outcome.kind === "exited" && outcome.code === 0) return;
      if (outcome.kind !== "alive") break;
      // The browser quit in the meantime, so this start is now the browser.
      if (child.pid && !isProcessAlive(runningPid)) return recordLaunch(child.pid, detected, mods);
    }
    // Never leave a second copy waiting on the profile.
    if (child.pid && child.pid !== runningPid && isProcessAlive(child.pid)) {
      process.kill(child.pid);
    }
    throw new Error(`Could not open a ${manifest.name} window. Quit it and try again.`);
  }

  async function launch(options?: NativeExternalLaunchOptions): Promise<NativeExternalAppStatus> {
    if (!supported) {
      throw new Error(`${manifest.name} requires an Apple silicon Mac.`);
    }
    // Use the regular installer with its own serialization and final ownership
    // checks. Re-read the signed bundle inside the launch lock after upgrading.
    if (manifest.id === "handy") {
      const current = await detectInstall(undefined, true);
      if (current?.source === "managed" && !isVersionAtLeast(current.version, manifest.version))
        await install();
    }
    return serialize(async () => {
      const resolvedOptions = isCatalogNativeExternalAppId(manifest.id)
        ? options?.localExtensionDirs?.length
          ? (() => {
              throw new Error(
                manifest.id === "firefox"
                  ? "Firefox does not support loading unpacked local WebExtensions via CLI flags without modifying its signed bundle."
                  : `${manifest.name} does not support local WebExtension launch options.`,
              );
            })()
          : {}
        : await resolveBrowserLaunchOptions(manifest.id, manifest.name, options);
      await recoverCompositor();
      let unverified = false;
      const detected = await detectInstall(() => {
        unverified = true;
      });
      const running =
        manifest.id === "handy"
          ? await checkHandy()
          : detected || manifest.id === "openwhispr"
            ? await readRunningLaunch()
            : null;
      if (manifest.id === "openwhispr") await checkOpenWhisprInstall(detected, running);
      if (manifest.id === "compositor" && detected?.version)
        await protectCompositor(detected.version, true);
      if (!detected) {
        if (
          manifest.id === "handy" &&
          (await inspectDirectoryRoot(managedAppPath, "Handy")) !== "missing"
        )
          throw new Error(handyChanged);
        throw new Error(
          unverified
            ? `Could not verify ${manifest.name}. Try again or reinstall it.`
            : `Install ${manifest.name} before opening it.`,
        );
      }

      // Check running state before syncing profile so live browser writes never race a running
      // instance, and a second Open on a system browser never spawns a duplicate profile run.
      if (
        running &&
        resolvedOptions.localExtensionDirs &&
        resolvedOptions.localExtensionDirs.length > 0
      ) {
        throw new Error(
          `Quit the running isolated ${manifest.name} instance before launching with opt-in local WebExtensions.`,
        );
      }
      const isolatedProfile =
        [
          "ghostty",
          "zed",
          "zen",
          "brave",
          "bruno",
          "hex",
          "handy",
          "meetily",
          "openwhispr",
          "anarlog",
          "kdenlive",
          "shotcut",
        ].includes(manifest.id) || isCatalogNativeExternalAppId(manifest.id);
      if (
        running &&
        (running.source === "managed" || isolatedProfile) &&
        running.appPath === detected.appPath
      ) {
        const currentState = await readState();
        await attachLaunchTools(running.pid, running.appPath, currentState.enabledMods);
        // A bare Launch Services retry can race process exit and reopen the personal profile.
        if (isolatedProfile) {
          const tray = ["handy", "meetily", "openwhispr", "anarlog"].includes(manifest.id);
          const verifyTrayProcess = async () => {
            const current = await readRecordedLaunch();
            if (
              !running.started ||
              !current ||
              current.pid !== running.pid ||
              current.started !== running.started ||
              current.source !== "managed" ||
              current.appPath !== detected.appPath
            )
              throw new Error(`${manifest.name} closed or changed while opening.`);
          };
          if (tray) await verifyTrayProcess();
          const recovery = `Open ${manifest.name} from the menu bar, or quit it and try again.`;
          const showError = () =>
            new Error(`Could not show the running ${manifest.name} window. ${recovery}`);
          // Shotcut draws its window in a child of the process Desktop started.
          let windowPid = running.pid;
          if (manifest.id === "shotcut") {
            const table = await runner.execFile("/bin/ps", ["-axww", "-o", "pid=,ppid=,command="]);
            for (const line of table.stdout.split("\n")) {
              const [, pid, parent, command] = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line) ?? [];
              if (Number(parent) === running.pid && command?.startsWith(`${detected.execPath} `))
                windowPid = Number(pid);
            }
          }
          let stdout: string;
          try {
            if (manifest.id === "hex") {
              const run = await hexCommand(running.appPath, profileDir);
              if (!(await sameHexProcess(run, running.pid))) throw showError();
              await run(["window", "show"]);
              if (!(await sameHexProcess(run, running.pid))) throw showError();
            }
            ({ stdout } = await runner.execFile("/usr/bin/osascript", [
              "-l",
              "JavaScript",
              "-e",
              activateProfileWindow,
              String(windowPid),
              detected.execPath,
              ...(tray ? [detected.appPath, manifest.bundleId] : []),
            ]));
          } catch (error) {
            if (!tray && manifest.id !== "hex") throw error;
            // The command contains the private executable and bundle paths.
            throw showError();
          }
          if (stdout.trim() === "no-display")
            throw new Error(`Connect a display, then click Show ${manifest.name}.`);
          if (stdout.trim() === "offscreen") {
            if (tray) await verifyTrayProcess();
            throw new Error(
              `Restore the minimized ${manifest.name} window or switch to its Space, then click Show ${manifest.name}.`,
            );
          }
          if (manifest.id === "hex" && !/^[1-9]\d*$/.test(stdout.trim())) throw showError();
          if (tray) {
            const status = await statusImpl();
            await verifyTrayProcess();
            if (stdout.trim() === "timeout")
              throw new Error(
                "macOS may be asking for permission. Answer it, then click Show again.",
              );
            if (stdout.trim() === "denied")
              throw new Error(
                `macOS refused to reopen ${manifest.name}. Check System Settings → Privacy & Security → Automation. ${recovery}`,
              );
            if (stdout.trim() === "starting")
              throw new Error(`${manifest.name} is still starting. Try Show again in a moment.`);
            if (!status.verified || !status.running || !/^[1-9]\d*$/.test(stdout.trim()))
              throw showError();
            return status;
          }
          if (stdout.trim() === "0" && reopensWindow(manifest.id)) {
            await reopenWindow(running.pid, detected, resolvedOptions, currentState.enabledMods);
          }
        }
        return statusImpl();
      }
      if (running && manifest.guardWhileRunning) {
        return statusImpl();
      }

      const state = await readState();
      const synced = await manifest.syncProfile(
        profileDir,
        activeModsForSync(state.enabledMods),
        state,
      );
      if (synced !== state) {
        await writeState(synced);
      }

      await NodeFSP.mkdir(profileDir, { recursive: true, mode: 0o700 });
      await NodeFSP.mkdir(runtimeDir, { recursive: true, mode: 0o700 });

      // Only the recorded process above is safe to activate. Never hand off to another profile.
      if (manifest.id === "meetily") {
        if ((await prepareMeetilyModels(profileDir)).requiredBytes > 0)
          throw new MeetilyModelsRequired({
            message: "Meetily needs verified Parakeet and Qwen models in its private profile.",
          });
      }
      if (manifest.id === "anarlog") {
        await requireAnarlogClosed("opening");
      } else if (manifest.id === "hex" || manifest.id === "meetily") {
        await requireClosed();
      }

      if (manifest.id === "openwhispr") {
        if (detected.source !== "managed" || detected.appPath !== managedAppPath)
          throw new Error("Open OpenWhispr from Agent-Native.");
        const guest = await launchOpenWhispr(
          runner,
          managedAppPath,
          profileDir,
          accountHome,
          await openWhisprLibrary(base, accountHome),
        );
        await recordLaunch(guest.pid, detected, synced.enabledMods, guest.started);
        return statusImpl();
      }

      if (
        manifest.id === "anarlog" &&
        (detected.source !== "managed" || detected.appPath !== managedAppPath)
      )
        throw new Error("Open Anarlog from Agent-Native.");
      const { args, env, sandboxProfile } = manifest.buildLaunch(
        profileDir,
        manifest.id === "zed"
          ? { ...process.env, AGENT_NATIVE_ZED_APP: detected.appPath }
          : process.env,
        resolvedOptions,
        synced.enabledMods,
      );
      if (manifest.id === "handy") {
        if (detected.source !== "managed" || detected.appPath !== managedAppPath)
          throw new Error("Open the managed copy of Handy.");
        await protectHandy(detected.version ?? manifest.version, true);
        const guest = await handySession(
          runner,
          managedAppPath,
          "open",
          ...Object.entries(env).map(([key, value]) => key + "=" + value),
        );
        if (!guest) throw new Error("Could not open Handy.");
        await recordLaunch(guest.pid, detected, synced.enabledMods, guest.started);
        return statusImpl();
      }
      if (manifest.id === "anarlog" && !sandboxProfile)
        throw new Error("Could not start Anarlog safely. Open Anarlog from Agent-Native.");
      const { child, startup } =
        sandboxProfile === undefined
          ? await startApp(detected.source, detected.execPath, args, env)
          : await startApp(
              detected.source,
              SANDBOX_EXEC,
              ["-p", sandboxProfile, detected.execPath, ...args],
              env,
            );
      if (startup.kind === "error") {
        await NodeFSP.rm(launchedFilePath, { force: true }).catch(() => {});
        throw new Error(
          `Could not launch ${manifest.name}: ${
            startup.error instanceof Error ? startup.error.message : String(startup.error)
          }`,
          { cause: startup.error },
        );
      }
      if (startup.kind === "exited") {
        await NodeFSP.rm(launchedFilePath, { force: true }).catch(() => {});
        if (
          manifest.id === "ghostty" ||
          manifest.id === "anarlog" ||
          manifest.id === "hex" ||
          manifest.id === "meetily" ||
          startup.code !== 0 ||
          startup.signal !== null
        ) {
          const reason =
            startup.signal !== null
              ? `signal ${startup.signal}`
              : `code ${startup.code ?? "unknown"}`;
          throw new Error(
            `${manifest.name} exited immediately (${reason}). Try opening it again from Agent-Native.`,
          );
        }
        return statusImpl();
      }
      if (child.pid) {
        await recordLaunch(child.pid, detected, synced.enabledMods);
      }
      return statusImpl();
    });
  }

  /** Raise the app someone just opened, once its window is up. `wanted` stops it when they move on. */
  async function bringToFront(wanted: () => boolean) {
    const [running, detected] = await Promise.all([readRunningLaunch(), detectInstall()]);
    if (!running || !detected || running.appPath !== detected.appPath) return;
    for (let tries = 0; tries < 5 && wanted(); tries++) {
      const { stdout } = await runner.execFile("/usr/bin/osascript", [
        "-l",
        "JavaScript",
        "-e",
        activateProfileWindow,
        String(running.pid),
        detected.execPath,
      ]);
      if (stdout.trim() !== "0") return;
    }
  }

  async function remove(): Promise<NativeExternalAppStatus> {
    return serialize(async () => {
      if (manifest.id === "handy" && (await handySession(runner, managedAppPath, "remove")))
        throw new Error(handyQuit);
      if (manifest.guardWhileRunning && (await readRunningLaunch())) {
        if (manifest.id === "anarlog") throw new Error("Quit Anarlog before removing it.");
        throw new Error(`Quit the running isolated ${manifest.name} instance before removing it.`);
      }
      if (manifest.id === "anarlog") await requireAnarlogClosed("removing");
      const state = await readState();
      if (manifest.id === "compositor") {
        await recoverCompositor();
        const existing = await detectInstall();
        if (!existing && (await inspectDirectoryRoot(managedAppPath, manifest.name)) !== "missing")
          throw new Error("Could not identify the managed Compositor installation.");
        const version = existing?.version ?? state.version;
        if (version) await protectCompositor(version, true);
      }
      const ordinary =
        manifest.id === "openwhispr" &&
        Boolean(await openWhisprLibrary(base, accountHome).catch(() => undefined));
      if (manifest.id === "openwhispr") {
        await checkOpenWhisprOwner(runner, undefined, managedAppPath, ordinary);
        const existing = await detectInstall();
        // A failed signature check blocks use, but a receipt still identifies the
        // managed installation. Never infer a profile version from an untrusted plist.
        if (
          !existing &&
          state.source !== "managed" &&
          (await inspectDirectoryRoot(managedAppPath, "OpenWhispr")) !== "missing"
        )
          throw new Error("Could not identify the managed OpenWhispr installation.");
        const saved = await readProfileVersion();
        let highest = saved;
        for (const version of [state.version, existing?.version]) {
          if (!version) continue;
          if (!manifest.normalizeVersion?.(version))
            throw new Error("Could not verify the OpenWhispr profile version.");
          if (!highest || isVersionAtLeast(version, highest)) highest = version;
        }
        if (highest && highest !== saved) await atomicWriteFile(profileVersion, highest);
      }
      // Handy's data outlives the app, so its hook has to go first.
      if (manifest.id === "handy") await disableLiveSnippets(handyData);
      ghosttyTabs?.stop();
      ghosttyHud?.stop();
      for (const tool of menuTools.values()) tool?.stop();
      let cleanupErrors: readonly string[] = [];
      let remainingState: StoredState = { enabledMods: [] };
      if (
        state.enabledMods.length > 0 ||
        state.managedKeys ||
        state.managedParents ||
        state.managedTasks ||
        state.managedKeymaps ||
        state.managedThemes ||
        state.managedFileCreated
      ) {
        if (manifest.cleanupProfile) {
          const result = await manifest.cleanupProfile(profileDir, state);
          remainingState = result.state;
          cleanupErrors = result.errors;
        } else {
          try {
            await manifest.syncProfile(profileDir, new Set(), { ...state, enabledMods: [] });
          } catch (error) {
            remainingState = {
              enabledMods: state.enabledMods,
              managedKeys: state.managedKeys,
              managedParents: state.managedParents,
              managedTasks: state.managedTasks,
              tasksFileCreated: state.tasksFileCreated,
              managedKeymaps: state.managedKeymaps,
              keymapFileCreated: state.keymapFileCreated,
              managedThemes: state.managedThemes,
              themesDirCreated: state.themesDirCreated,
            };
            cleanupErrors = [
              error instanceof Error
                ? error.message
                : `Could not clean up ${manifest.name} profile settings.`,
            ];
          }
        }
      }
      // Preserve profileDir so user workspaces, extensions and personal overrides survive removal.
      if (manifest.id === "openwhispr")
        await checkOpenWhisprOwner(runner, undefined, managedAppPath, ordinary);
      await NodeFSP.rm(backupDir, { recursive: true, force: true }).catch(() => {});
      await NodeFSP.rm(runtimeDir, { recursive: true, force: true }).catch(() => {});
      if (manifest.id === "anarlog") await requireAnarlogClosed("removing");
      // Keep the version floor and both data locations through removal.
      if (manifest.id === "handy") {
        const seen = (await detectInstall(undefined, true))?.version;
        const saved = await handyLibrary().catch(() => null);
        if (seen && saved && seen !== saved && isVersionAtLeast(seen, saved))
          await protectHandy(seen, true);
      }
      if (manifest.id === "handy" && (await handySession(runner, managedAppPath, "remove")))
        throw new Error(handyQuit);
      await uninstallBundle(managedAppPath);
      signatureCache.clear();
      if (cleanupErrors.length > 0) {
        // Persist recoverable state so a follow-up remove finishes reverting once invalid files are fixed.
        await writeState(remainingState);
        throw new Error(
          `Removed ${manifest.name}, but could not revert all isolated profile mods: ${cleanupErrors.join(" ")} Fix the file and remove again to finish cleanup.`,
        );
      }
      await NodeFSP.rm(statePath, { force: true }).catch(() => {});
      return statusImpl();
    });
  }

  return {
    status:
      manifest.id === "compositor"
        ? () =>
            serialize(async () => {
              await recoverCompositor();
              const status = await statusImpl();
              // Status reports the signed bundle even if disk pressure prevents
              // repairing its floor. Install, launch and removal still enforce it.
              if (status.verified && status.version)
                await protectCompositor(status.version, true).catch(() => {});
              return status;
            })
        : statusImpl,
    install,
    launch,
    bringToFront,
    setMod,
    prepareEdit,
    rollbackEdit,
    remove,
    profileDir,
    readRunningLaunch,
    hexTarget,
    liveSnippets,
    async meeting(command: MeetingCommand) {
      return serialize(async () => {
        const guest = await readRunningLaunch();
        if (
          manifest.id !== "meetily" ||
          !supported ||
          !guest ||
          guest.source !== "managed" ||
          guest.appPath !== managedAppPath ||
          !(await detectInstall())?.verified
        ) {
          throw new Error("Open the verified Meetily app from this workspace.");
        }
        const started = await meetingStart(guest.pid, managedAppPath);
        if ((await readRunningLaunch())?.pid !== guest.pid) throw new Error("Meetily changed.");
        const result = await controlMeeting(guest.pid, managedAppPath, started, command);
        if ((await readRunningLaunch())?.pid !== guest.pid) throw new Error("Meetily closed.");
        return result;
      });
    },
    /** Changes when a mod or an editable profile file changes, which a running instance has not loaded. */
    reloadFingerprint: async () => {
      // The video editors load none of their mods' scripts, so a change is never waiting to apply.
      if (isMltEditor(manifest.id)) return "";
      const parts = (await readState()).enabledMods
        .filter((id) => !menuTools.has(id) && !unavailableMods.has(id))
        .sort();
      for (const file of manifest.editableFiles) {
        const content = await NodeFSP.readFile(NodePath.join(editableWorkspace, file)).catch(
          () => undefined,
        );
        parts.push(
          `${file}:${content ? NodeCrypto.createHash("sha1").update(content).digest("hex") : "-"}`,
        );
      }
      return parts.join("|");
    },
  };
}

export function createNativeExternalApps(
  root: string,
  supported: boolean,
  runner: NativeExternalRunner = defaultNativeExternalRunner(),
  manifests: Readonly<
    Record<NativeExternalAppId, NativeExternalManifest>
  > = NATIVE_EXTERNAL_APP_MANIFESTS,
) {
  const apps = new Map<NativeExternalAppId, ReturnType<typeof createSingleNativeExternalApp>>();
  for (const manifest of Object.values(manifests)) {
    apps.set(
      manifest.id,
      createSingleNativeExternalApp(manifest, NodePath.join(root, manifest.id), supported, runner),
    );
  }

  function resolve(id: string) {
    if (!isNativeExternalAppId(id)) {
      throw new Error(`Unsupported native app: ${id}`);
    }
    return apps.get(id)!;
  }

  return {
    status: (id: NativeExternalAppId) => resolve(id).status(),
    updateCompositor: () => resolve("compositor").install({ update: "compositor" }),
    install: (
      id: NativeExternalAppId,
      withModels = false,
      signal?: AbortSignal,
      beforePublish?: () => void,
      repairOnly = false,
    ) => resolve(id).install({ withModels, signal, beforePublish, repairOnly }),
    launch: (id: NativeExternalAppId, options?: NativeExternalLaunchOptions) =>
      resolve(id).launch(options),
    bringToFront: (id: NativeExternalAppId, wanted: () => boolean) =>
      resolve(id).bringToFront(wanted),
    setMod: (id: NativeExternalAppId, modId: string, enabled: boolean) =>
      resolve(id).setMod(modId, enabled),
    prepareEdit: (id: NativeExternalAppId) => resolve(id).prepareEdit(),
    rollbackEdit: (id: NativeExternalAppId, expectedEditId?: string) =>
      resolve(id).rollbackEdit(expectedEditId),
    remove: (id: NativeExternalAppId) => resolve(id).remove(),
    profileDir: (id: NativeExternalAppId) => resolve(id).profileDir,
    runningPid: async (id: NativeExternalAppId) => (await resolve(id).readRunningLaunch())?.pid,
    meeting: (command: MeetingCommand) => resolve("meetily").meeting(command),
    handyLiveSnippets: (change?: LiveSnippetChange) => resolve("handy").liveSnippets(change),
    async setHexSounds(value: boolean, verifyTurn: () => Promise<boolean>) {
      try {
        const target = await resolve("hex").hexTarget();
        if (!target) return false;
        return await setHexSounds(
          target.run,
          value,
          async () =>
            (await target.current()) && (await verifyTurn()) && isProcessAlive(target.pid),
        );
      } catch {
        return false;
      }
    },
    async hexSelection(read = readHexSelection) {
      try {
        const target = await resolve("hex").hexTarget();
        if (!target) return null;
        const text = await read(target.pid, target.appPath);
        return text && (await target.current()) ? { text, pid: target.pid } : null;
      } catch {
        return null;
      }
    },
    async ghosttySelection(read = readGhosttySelection) {
      const ghostty = resolve("ghostty");
      const running = supported && (await ghostty.readRunningLaunch());
      if (!running) return "";
      const text = await read(running.pid, running.appPath).catch(() => "");
      return text && (await ghostty.readRunningLaunch())?.pid === running.pid ? text : "";
    },
    reloadFingerprint: (id: NativeExternalAppId) => resolve(id).reloadFingerprint(),
  };
}
