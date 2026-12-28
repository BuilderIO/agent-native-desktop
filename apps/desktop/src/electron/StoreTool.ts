// oxlint-disable effecttsgo/node-builtin-import -- Electron launches a bundled Swift helper, compiled locally only in development.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import { cleanSelectedText } from "./NativeSelectedText.ts";
import { createNativeModHelper } from "./NativeModHelper.ts";

async function resolveTool() {
  const { app } = await import("electron");
  if (app.isPackaged) {
    const binary = NodePath.join(process.resourcesPath, "native", "agent-native-store-tools");
    await NodeFSP.access(binary, NodeFSP.constants.X_OK);
    return binary;
  }
  const dir = await NodeFSP.mkdtemp(NodePath.join(app.getPath("temp"), "store-tools-"));
  const binary = NodePath.join(dir, "agent-native-store-tools");
  app.once(
    "will-quit",
    () => void NodeFSP.rm(dir, { recursive: true, force: true }).catch(() => {}),
  );
  const root = NodePath.resolve(
    import.meta.dirname,
    NodePath.basename(import.meta.dirname) === "dist-electron" ? "../../.." : "../../../..",
    "native/StoreTools",
  );
  await NodeUtil.promisify(NodeChildProcess.execFile)("/usr/bin/swiftc", [
    ...[
      "main",
      "Bruno",
      "CompareEdits",
      "CompareFolders",
      "ReviewChanges",
      "DiagramReview",
      "Handy",
      "Hex",
      "MeetingReview",
      "MeetingReviewPanel",
      "NativeGuestWindow",
      "Meetily",
      "OpenWhispr",
    ].map((file) => NodePath.join(root, file + ".swift")),
    NodePath.join(
      root,
      "../../agent-native/upstream/mods/openwhispr/mods/transcript-corrections/TranscriptCorrections.swift",
    ),
    NodePath.join(
      root,
      "../../agent-native/upstream/mods/openwhispr/mods/caption-check/CaptionCheck.swift",
    ),
    "-o",
    binary,
  ]);
  return binary;
}

let tool: Promise<string> | undefined;

export function storeToolPath() {
  tool ??= resolveTool().catch((cause: unknown) => {
    tool = undefined;
    throw cause;
  });
  return tool;
}

export async function readHexSelection(pid: number, appPath: string) {
  const { stdout } = await NodeUtil.promisify(NodeChildProcess.execFile)(
    await storeToolPath(),
    ["--hex-selection", String(pid), appPath],
    { timeout: 2500, maxBuffer: 8192 },
  );
  return cleanSelectedText(stdout).trim();
}

export function createStoreTool(bundleId: string, profileDir: string, modId: string) {
  return {
    prepare: storeToolPath,
    ...createNativeModHelper(
      async (pid, appPath) => ({
        file: await storeToolPath(),
        args: [String(pid), appPath, bundleId, profileDir, modId],
      }),
      "Could not open the menu bar tool. Reopen the app to try again.",
    ),
  };
}
