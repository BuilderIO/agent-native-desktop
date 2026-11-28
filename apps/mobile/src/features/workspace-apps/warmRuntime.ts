import * as Device from "expo-device";
import * as Network from "expo-network";
import { AppState } from "react-native";

import { readToken } from "../agent-native-chat/session";
import { connectedWorkspacesStore } from "./connectedWorkspacesStore";
import { lastAppUrlStore } from "./lastAppUrlStore";
import { getPhoneApps } from "./mobileApps";
import { pinnedAppsStore } from "./pinnedAppsStore";
import { createSnapshotCache } from "./snapshotCache";
import { diskSnapshotStorage, ensureSnapshotDirectory } from "./snapshotStorage";
import { createAppViewPool, liveCapForMemory, WARM_ORDER, warmDepth } from "./warmPool";

/** Pictures of each app's last screen, shown the instant the app opens. */
export const workspaceAppSnapshots = createSnapshotCache({ storage: diskSnapshotStorage });

/** The live app pages the app view host keeps mounted, warmed ahead of the person asking for them. */
export const appViewPool = createAppViewPool({
  liveCap: liveCapForMemory(Device.totalMemory),
  resolveInitialUrl: (baseUrl, requestedUrl) =>
    lastAppUrlStore.resolveInitialUrl(baseUrl, requestedUrl),
});

// Wait out the app's own start-up work before loading anything extra.
const IDLE_DELAY_MS = 4000;

const rank = (id: string) => {
  const pinnedIndex = pinnedAppsStore.getPinnedIds().indexOf(id);
  if (pinnedIndex >= 0) return pinnedIndex;
  const warmIndex = (WARM_ORDER as ReadonlyArray<string>).indexOf(id);
  return 100 + (warmIndex < 0 ? WARM_ORDER.length : warmIndex);
};
/** Apps in warming order (user's pinned apps first, then default warm order), as the addresses they load. */
const warmUrls = () =>
  [...getPhoneApps()].sort((a, b) => rank(a.app) - rank(b.app)).map((app) => app.baseUrl);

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

/** Development only: which pages are hosted right now. */
const logHosted = (step: string) => {
  if (!__DEV__) return;
  const { apps, active, phase } = appViewPool.getState();
  console.debug(
    `[launch] ${step}: phase=${phase} active=${active === null ? "-" : new URL(active).pathname} hosted=[${apps.map((app) => new URL(app.baseUrl).pathname).join(",")}]`,
  );
};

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
  appViewPool.reset();
  const run = ++primeRun;
  appViewPool.start(warmUrls(), depth);
  logHosted("warm-up started");
  if (depth === "all") {
    // Record the prime once the walk finishes, so an interrupted first run tries again.
    const stop = appViewPool.subscribe(() => {
      const state = appViewPool.getState();
      if (run !== primeRun || state.phase === "released") return stop();
      if (
        state.walking === null &&
        state.queue.length === 0 &&
        state.apps.every((app) => app.loadedId >= app.loadId || app.failedId >= app.loadId)
      ) {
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
  lastAppUrlStore.clear();
  primeRun += 1;
  appViewPool.clear();
  void writePrimedAt(null);
  requestWarmUp("signed-in", 1000);
}

/** Signing out: another person's screens must not be shown as posters, and no page keeps the session. */
export function onAgentNativeSignedOut() {
  workspaceAppSnapshots.invalidate();
  lastAppUrlStore.clear();
  primeRun += 1;
  appViewPool.clear();
  void writePrimedAt(null);
}

/** Starts warming after launch, releases the pages not on screen when the app backgrounds or memory runs low. */
export function installWorkspaceAppWarmUp(): () => void {
  void connectedWorkspacesStore.hydrate().then(() => pinnedAppsStore.hydrate());
  void workspaceAppSnapshots.hydrate();
  void lastAppUrlStore.hydrate();
  requestWarmUp("launch");
  const state = AppState.addEventListener("change", (next) => {
    if (next === "background") {
      if (pending !== null) clearTimeout(pending);
      pending = null;
      primeRun += 1;
      appViewPool.release();
      logHosted("released on background");
    } else if (next === "active") requestWarmUp("foreground");
  });
  const memory = AppState.addEventListener("memoryWarning", () => {
    primeRun += 1;
    appViewPool.release();
    logHosted("released on memory warning");
  });
  return () => {
    state.remove();
    memory.remove();
    if (pending !== null) clearTimeout(pending);
  };
}
