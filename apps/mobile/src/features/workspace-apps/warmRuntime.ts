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
import { createAppViewPool, liveCapForMemory, warmDepth, workspaceAppWarmOrder } from "./warmPool";

/** Pictures of each app's last screen, shown the instant the app opens. */
export const workspaceAppSnapshots = createSnapshotCache({ storage: diskSnapshotStorage });

const liveCap = liveCapForMemory(Device.totalMemory);
/** The live app pages the app view host keeps mounted, warmed ahead of the person asking for them. */
export const appViewPool = createAppViewPool({
  liveCap,
  resolveInitialUrl: (baseUrl, requestedUrl) =>
    lastAppUrlStore.resolveInitialUrl(baseUrl, requestedUrl),
});

// Yield the first frame, then mount the pinned/launch apps as soon as session and catalog hydration finish.
const IDLE_DELAY_MS = 1;
// Give memory pressure time to subside before re-warming background apps.
const MEMORY_REWARM_DELAY_MS = 15_000;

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
let hydration: Promise<unknown> | undefined;
let webViewAuthenticated = false;

async function warmNow(reason: string) {
  if (AppState.currentState !== "active" || appViewPool.getState().phase === "running") return;
  const run = primeRun;
  // Warming only helps once someone is signed in (either via Agent Native chat token or a live WebView session).
  const hasSession = webViewAuthenticated || Boolean(await readToken().catch(() => null));
  if (!hasSession) return;
  const [network, primedAt] = await Promise.all([
    Network.getNetworkStateAsync().catch(() => null),
    readPrimedAt(),
    hydration,
  ]);
  if (run !== primeRun || AppState.currentState !== "active") return;
  const type = network?.type;
  const depth = warmDepth({
    connected: network?.isConnected === true && network.isInternetReachable !== false,
    cheap: type === Network.NetworkStateType.WIFI || type === Network.NetworkStateType.ETHERNET,
    primedAt,
    now: Date.now(),
  });
  if (__DEV__) console.debug(`[launch] warm-up ${reason}: depth=${depth} primedAt=${primedAt}`);
  appViewPool.reset();
  const { pins } = workspaceAppWarmOrder(getPhoneApps(), pinnedAppsStore.getPinnedIds(), liveCap);
  if (!appViewPool.start(pins, depth, pins)) return;
  logHosted("warm-up started");
  if (depth === "all") {
    // Record the prime once the walk finishes, so an interrupted first run tries again.
    const recordPrime = () => {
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
    };
    const stop = appViewPool.subscribe(recordPrime);
    recordPrime();
  }
}

function cancelWarmUp() {
  if (pending !== null) clearTimeout(pending);
  pending = null;
  primeRun += 1;
}

/** Warms the apps once the phone is idle; repeated requests collapse into one. */
function requestWarmUp(reason: string, delayMs = IDLE_DELAY_MS) {
  if (pending !== null) clearTimeout(pending);
  pending = setTimeout(() => {
    pending = null;
    void warmNow(reason);
  }, delayMs);
}

/**
 * Called when a hosted workspace app loads an authenticated page (for example after WebView
 * Google sign-in or when using your own server instead of hosted chat), so the remaining launch
 * apps warm-preload in the background.
 */
export function onWorkspaceAppAuthenticated() {
  if (webViewAuthenticated) return;
  webViewAuthenticated = true;
  if (appViewPool.getState().phase !== "running") {
    requestWarmUp("webview-session");
  }
}

/** A new sign-in can mean a different account: forget the old pictures and prime again. */
export function onAgentNativeSignedIn() {
  webViewAuthenticated = true;
  workspaceAppSnapshots.invalidate();
  lastAppUrlStore.clear();
  cancelWarmUp();
  appViewPool.clear();
  void writePrimedAt(null);
  requestWarmUp("signed-in");
}

/** Signing out: another person's screens must not be shown as posters, and no page keeps the session. */
export function onAgentNativeSignedOut() {
  webViewAuthenticated = false;
  workspaceAppSnapshots.invalidate();
  lastAppUrlStore.clear();
  cancelWarmUp();
  appViewPool.clear();
  void writePrimedAt(null);
}

/** Starts warming after launch and releases pages only when iOS reports memory pressure. */
export function installWorkspaceAppWarmUp(): () => void {
  hydration ??= Promise.all([
    connectedWorkspacesStore.hydrate().then(() => pinnedAppsStore.hydrate()),
    workspaceAppSnapshots.hydrate(),
    lastAppUrlStore.hydrate(),
  ]);
  requestWarmUp("launch");
  const state = AppState.addEventListener("change", (next) => {
    if (next === "background") {
      cancelWarmUp();
    } else if (next === "active") requestWarmUp("foreground");
  });
  const memory = AppState.addEventListener("memoryWarning", () => {
    cancelWarmUp();
    appViewPool.release();
    logHosted("released on memory warning");
    requestWarmUp("post-memory-warning", MEMORY_REWARM_DELAY_MS);
  });
  return () => {
    state.remove();
    memory.remove();
    cancelWarmUp();
  };
}
