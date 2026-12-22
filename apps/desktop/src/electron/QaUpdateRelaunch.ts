// The macOS updater installs by handing the staged bundle to Squirrel's ShipIt and then
// relaunching the app. A relaunched QA copy would otherwise start with no proof arguments and
// open the daily profile, so an isolated install drops a marker beside its own bundle and a
// flagless start of that bundle quarantines itself instead.
// oxlint-disable effecttsgo/node-builtin-import -- Pure string derivation of a marker path beside a bundle; this module performs no I/O.
import * as NodePath from "node:path";

const QA_RELAUNCH_MARKER_FILE = "agent-native-qa-relaunch.marker";
/**
 * Written by the first relaunch that quarantined itself, so the classification is DURABLE: the
 * relaunch marker is one-shot by design, and without this a second flagless launch of the same
 * bundle would take neither quarantine path and could fall back to the daily profile.
 */
const QA_QUARANTINE_STATE_FILE = "agent-native-qa-quarantine.state";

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

/** The durable classification marker beside the bundle (see QA_QUARANTINE_STATE_FILE). */
export function qaQuarantineStatePath(execPath: string): string | null {
  const marker = qaRelaunchMarkerPath(execPath);
  if (marker === null) return null;
  return NodePath.join(NodePath.dirname(marker), QA_QUARANTINE_STATE_FILE);
}

/**
 * Whether this bundle must run on its own quarantined state: true for the pending relaunch marker
 * and, durably, for every launch after the first one took it. A bundle with neither is ordinary.
 */
/** The person's own install lives here; a QA copy never does. */
const SYSTEM_APPLICATIONS = ["/Applications", "/System/Applications"];

export function isSystemApplicationsBundle(execPath: string): boolean {
  const bundle = NodePath.dirname(NodePath.dirname(NodePath.dirname(execPath)));
  return SYSTEM_APPLICATIONS.some((folder) => NodePath.dirname(bundle) === folder);
}

export function qaQuarantineRequired(
  execPath: string,
  existsSync: (path: string) => boolean,
): boolean {
  // An app in a system applications folder is the person's own install: a leftover classification
  // file must not hold it on an empty profile (Steve saw "No chats" and every app at sign-in after
  // an in-place update). QA copies live under the home or a temp root, where durability stays.
  if (isSystemApplicationsBundle(execPath)) return false;
  const state = qaQuarantineStatePath(execPath);
  if (state !== null && existsSync(state)) return true;
  return qaRelaunchMarkerExists(execPath, existsSync);
}

export type QaQuarantineRoots =
  | {
      readonly kind: "bundle";
      readonly userData: string;
      readonly home: string;
      readonly profileRoot: string;
    }
  | {
      readonly kind: "temp";
      readonly userData: string;
      readonly home: string;
      readonly profileRoot: string;
      readonly reason: string;
    };

/**
 * Where a quarantined bundle keeps its state. Beside the bundle is right under the user's home and
 * refused under /Applications for a standard user, which used to throw inside boot and read as
 * "failed to start"; the temp fallback keeps the same promise (never the daily profile).
 */
export function resolveQaQuarantineRoots(
  execPath: string,
  io: {
    readonly mkdir: (path: string) => void;
    readonly mkdtemp: (prefix: string) => string;
    readonly tmpdir: () => string;
    readonly join: (...parts: string[]) => string;
  },
): QaQuarantineRoots | null {
  const userData = qaRelaunchQuarantineUserData(execPath);
  const home = qaRelaunchQuarantineHome(execPath);
  if (userData === null || home === null) return null;
  try {
    io.mkdir(userData);
    io.mkdir(home);
    return { kind: "bundle", userData, home, profileRoot: io.join(userData, "..") };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    const root = io.mkdtemp(io.join(io.tmpdir(), "agent-native-quarantine-"));
    const tempUserData = io.join(root, "relaunch-quarantine-userdata");
    const tempHome = io.join(root, "relaunch-quarantine-home");
    io.mkdir(tempUserData);
    io.mkdir(tempHome);
    return { kind: "temp", userData: tempUserData, home: tempHome, profileRoot: root, reason };
  }
}

/**
 * Take the one-shot marker into durable state: write the classification, then clear the marker so
 * it is not acted on twice. Idempotent - a second call writes the same file again.
 */
export function markQaQuarantineTaken(
  execPath: string,
  write: (path: string, contents: string) => void,
  remove: (path: string) => void,
  existsSync: (path: string) => boolean,
): boolean {
  const state = qaQuarantineStatePath(execPath);
  if (state === null) return false;
  write(state, "qa-quarantine\n");
  consumeQaRelaunchMarker(execPath, remove, existsSync);
  return true;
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
