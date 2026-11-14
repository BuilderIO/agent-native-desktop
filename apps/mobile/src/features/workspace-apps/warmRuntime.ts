import * as Device from "expo-device";
import * as Network from "expo-network";
import { AppState } from "react-native";

import { readToken } from "../agent-native-chat/session";
import { phoneApps } from "./mobileApps";
import { createSnapshotCache } from "./snapshotCache";
import { diskSnapshotStorage, ensureSnapshotDirectory } from "./snapshotStorage";
import { createWarmPool, liveCapForMemory, WARM_ORDER, warmDepth } from "./warmPool";

/** Pictures of each app's last screen, shown the instant the app opens. */
export const workspaceAppSnapshots = createSnapshotCache({ storage: diskSnapshotStorage });

/** Hidden pages that load the apps ahead of the person asking for them. */
export const workspaceAppWarmPool = createWarmPool({
  liveCap: liveCapForMemory(Device.totalMemory),
});

// Wait out the app's own start-up work before loading anything extra.
const IDLE_DELAY_MS = 4000;

const rank = (id: string) => {
  const index = (WARM_ORDER as ReadonlyArray<string>).indexOf(id);
  return index < 0 ? WARM_ORDER.length : index;
};
/** Apps in warming order, as the addresses they load. */
const warmUrls = () =>
  [...phoneApps].sort((a, b) => rank(a.app) - rank(b.app)).map((app) => app.baseUrl);

// The marker lives with the pictures: if the system clears the cache folder, both are primed again.
const markerFile = async () => {
  const { File } = await import("expo-file-system");
  return new File(ensureSnapshotDirectory(), "primed-at.json");
};
async function readPrimedAt(): Promise<number | null> {
  try {
    const file = await markerFile();
    if (!file.exists) return null;
    const value = (JSON.parse(await file.text()) as { primedAt?: unknown }).primedAt;
    return typeof value === "number" ? value : null;
  } catch {
    return null;
  }
}
async function writePrimedAt(at: number | null) {
  try {
    const file = await markerFile();
    if (at === null) {
      if (file.exists) file.delete();
      return;
    }
    if (!file.exists) file.create();
    file.write(JSON.stringify({ primedAt: at }));
  } catch {
    // Without the marker the next launch just primes again.
  }
}

let pending: ReturnType<typeof setTimeout> | null = null;
let primeRun = 0;

async function warmNow(reason: string) {
  if (AppState.currentState !== "active") return;
  // Warming only helps once someone is signed in; before that the apps show their sign-in page.
  if (!(await readToken().catch(() => null))) return;
  const [network, primedAt] = await Promise.all([
    Network.getNetworkStateAsync().catch(() => null),
    readPrimedAt(),
  ]);
  const type = network?.type;
  const depth = warmDepth({
    connected: network?.isConnected === true && network.isInternetReachable !== false,
    cheap: type === Network.NetworkStateType.WIFI || type === Network.NetworkStateType.ETHERNET,
    primedAt,
    now: Date.now(),
  });
  if (__DEV__) console.debug(`[launch] warm-up ${reason}: depth=${depth} primedAt=${primedAt}`);
  workspaceAppWarmPool.reset();
  const run = ++primeRun;
  workspaceAppWarmPool.start(warmUrls(), depth);
  if (depth === "all") {
    // Record the prime once the walk finishes, so an interrupted first run tries again.
    const stop = workspaceAppWarmPool.subscribe(() => {
      const state = workspaceAppWarmPool.getState();
      if (run !== primeRun || state.phase === "released") return stop();
      if (state.walking === null && state.queue.length === 0 && state.live.every((s) => s.loaded)) {
        stop();
        void writePrimedAt(Date.now());
      }
    });
  }
}

/** Warms the apps once the phone is idle; repeated requests collapse into one. */
export function requestWarmUp(reason: string, delayMs = IDLE_DELAY_MS) {
  if (pending !== null) clearTimeout(pending);
  pending = setTimeout(() => {
    pending = null;
    void warmNow(reason);
  }, delayMs);
}

/** A new sign-in can mean a different account: forget the old pictures and prime again. */
export function onAgentNativeSignedIn() {
  workspaceAppSnapshots.invalidate();
  primeRun += 1;
  workspaceAppWarmPool.release();
  void writePrimedAt(null);
  requestWarmUp("signed-in", 1000);
}

/** Signing out: another person's screens must not be shown as posters, and nothing stays warm. */
export function onAgentNativeSignedOut() {
  workspaceAppSnapshots.invalidate();
  primeRun += 1;
  workspaceAppWarmPool.release();
  void writePrimedAt(null);
}

/** Starts warming after launch, releases hidden pages when the app backgrounds or memory runs low. */
export function installWorkspaceAppWarmUp(): () => void {
  void workspaceAppSnapshots.hydrate();
  requestWarmUp("launch");
  const state = AppState.addEventListener("change", (next) => {
    if (next === "background") {
      if (pending !== null) clearTimeout(pending);
      pending = null;
      primeRun += 1;
      workspaceAppWarmPool.release();
    } else if (next === "active") requestWarmUp("foreground");
  });
  const memory = AppState.addEventListener("memoryWarning", () => {
    primeRun += 1;
    workspaceAppWarmPool.release();
  });
  return () => {
    state.remove();
    memory.remove();
    if (pending !== null) clearTimeout(pending);
  };
}
