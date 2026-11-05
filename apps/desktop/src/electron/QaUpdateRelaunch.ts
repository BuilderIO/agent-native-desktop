// The macOS updater installs by handing the staged bundle to Squirrel's ShipIt and then
// relaunching the app. A relaunched QA copy would otherwise start with no proof arguments and
// open the daily profile, so an isolated install drops a marker beside its own bundle and a
// flagless start of that bundle quarantines itself instead.
// @effect-diagnostics nodeBuiltinImport:off -- Pure string derivation of a marker path beside a bundle; this module performs no I/O.
import * as NodePath from "node:path";

const QA_RELAUNCH_MARKER_FILE = "agent-native-qa-relaunch.marker";

/** The marker path beside the .app that owns this executable, or null for any other layout. */
export function qaRelaunchMarkerPath(execPath: string): string | null {
  const macos = NodePath.dirname(execPath);
  const contents = NodePath.dirname(macos);
  const bundle = NodePath.dirname(contents);
  if (
    NodePath.basename(macos) !== "MacOS" ||
    NodePath.basename(contents) !== "Contents" ||
    !bundle.endsWith(".app")
  )
    return null;
  return NodePath.join(NodePath.dirname(bundle), QA_RELAUNCH_MARKER_FILE);
}

/** True only for a macOS bundle that has the marker its own isolated install wrote. */
export function qaRelaunchMarkerExists(
  execPath: string,
  existsSync: (path: string) => boolean,
): boolean {
  const marker = qaRelaunchMarkerPath(execPath);
  return marker !== null && existsSync(marker);
}

/** Where a relaunched QA copy keeps its userdata: beside its bundle, never the daily profile. */
export function qaRelaunchQuarantineUserData(execPath: string): string | null {
  const marker = qaRelaunchMarkerPath(execPath);
  if (marker === null) return null;
  return NodePath.join(NodePath.dirname(marker), "relaunch-quarantine-userdata");
}

/**
 * Where a relaunched QA copy keeps the rest of its state (`T3CODE_HOME`). Without this the boot
 * would default that to the daily profile under the home directory even with userData redirected.
 */
export function qaRelaunchQuarantineHome(execPath: string): string | null {
  const marker = qaRelaunchMarkerPath(execPath);
  if (marker === null) return null;
  return NodePath.join(NodePath.dirname(marker), "relaunch-quarantine-home");
}

/**
 * The marker is one-shot: the relaunch uses it to quarantine itself and clears it, so a later
 * start is an ordinary one instead of being quarantined again for an update that already landed.
 * Returns true when a marker was there and is now gone.
 */
export function consumeQaRelaunchMarker(
  execPath: string,
  remove: (path: string) => void,
  existsSync: (path: string) => boolean,
): boolean {
  const marker = qaRelaunchMarkerPath(execPath);
  if (marker === null || !existsSync(marker)) return false;
  remove(marker);
  return true;
}
