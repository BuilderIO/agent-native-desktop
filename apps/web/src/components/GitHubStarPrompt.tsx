import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { SourceControlProviderKind } from "@t3tools/contracts/sourceControl";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { threadRuntimeIsActive } from "@t3tools/client-runtime/state/shell";
import * as Equal from "effect/Equal";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as Schema from "effect/Schema";
import { type M, getMessages, msg } from "gt-react";
import { StarIcon } from "lucide-react";

import { environmentCatalog } from "../connection/catalog";
import {
  getLocalStorageItem,
  setLocalStorageItem,
  subscribeLocalStorageKey,
} from "../hooks/useLocalStorage";
import {
  ensureClientSettingsHydrated,
  getClientSettings,
  isClientSettingsHydrated,
  persistClientSettingsUpdate,
  subscribeClientSettings,
  subscribeClientSettingsHydration,
} from "../hooks/useSettings";
import {
  isStarPromptFrictionCoolingDown,
  onStarPromptFriction,
  recordStarPromptFriction,
} from "../lib/starPromptFriction";
import { readLocalApi } from "../localApi";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { readThreadShells } from "../state/entities";
import { serverEnvironment } from "../state/server";
import { environmentSession, sessionHasScope } from "../state/session";
import { sourceControlEnvironment } from "../state/sourceControl";
import { toastManager } from "./ui/toast";

const DISMISSED_KEY = "t3code:github-star-prompt:dismissed";
const STORAGE_PROBE_KEY = "t3code:github-star-prompt:writable";
const WINS_KEY = "t3code:github-star-prompt:clean-wins";
// One clean save is activity; the second is a habit worth asking about.
const WINS_BEFORE_ASKING = 2;
// Late errors from the save's own follow-up checks land inside this window.
export const STAR_PROMPT_SETTLE_MS = 4_000;
const REPOSITORY = "BuilderIO/agent-native";

interface StarPromptServer {
  readonly environmentId: EnvironmentId;
  /** Null while disconnected. */
  readonly generation: number | null;
  /** Null until the server's settings load. */
  readonly dismissed: boolean | null;
  readonly canWriteSettings: boolean;
}

const starPromptServersAtom = Atom.make((get): ReadonlyArray<StarPromptServer> =>
  [...get(environmentCatalog.catalogValueAtom).entries.keys()].map((environmentId) => ({
    environmentId,
    generation: Option.match(AsyncResult.value(get(environmentCatalog.stateAtom(environmentId))), {
      onNone: () => null,
      onSome: (connection) => (connection.phase === "connected" ? connection.generation : null),
    }),
    dismissed:
      get(serverEnvironment.settingsValueAtom(environmentId))?.githubStarPromptDismissed ?? null,
    canWriteSettings: sessionHasScope(
      get(environmentSession.sessionStateAtom(environmentId)),
      AuthSettingsWriteScope,
    ),
  })),
).pipe(Atom.withEquality(Equal.equals), Atom.withLabel("web-github-star-prompt-servers"));

let shownThisSession = false;
let promptCheckInFlight = false;
// Holds the dismissal when no store can save it.
let dismissedThisSession = false;
let activeToastId: string | null = null;
let clientSettingsWriteInFlight = false;
// One write per connection: a server too old to know the field accepts the patch and drops it.
const stampedGenerations = new Map<EnvironmentId, number>();

export { recordStarPromptFriction };

function readLocalStorageDismissed(): boolean {
  try {
    return getLocalStorageItem(DISMISSED_KEY, Schema.Boolean) === true;
  } catch {
    return false;
  }
}

function storageWritable(): boolean {
  try {
    if (getLocalStorageItem(DISMISSED_KEY, Schema.Boolean)) return false;
    window.localStorage.setItem(STORAGE_PROBE_KEY, "1");
    window.localStorage.removeItem?.(STORAGE_PROBE_KEY);
    return true;
  } catch {
    // Storage that cannot be read or written could not keep a dismissal, so never ask.
    return false;
  }
}

function isDismissedAnywhere(): boolean {
  return (
    dismissedThisSession ||
    readLocalStorageDismissed() ||
    getClientSettings().githubStarPromptDismissed ||
    appAtomRegistry.get(starPromptServersAtom).some((server) => server.dismissed === true)
  );
}

// Asking before a connected server reports its settings could repeat a prompt it already dismissed.
function isWaitingForServerSettings(): boolean {
  return appAtomRegistry
    .get(starPromptServersAtom)
    .some((server) => server.generation !== null && server.dismissed === null);
}

/** Copies a dismissal found in any store to local storage, client settings, and every connected server. */
function syncDismissal(): void {
  if (!isDismissedAnywhere()) return;
  dismissedThisSession = true;
  if (!readLocalStorageDismissed()) {
    try {
      setLocalStorageItem(DISMISSED_KEY, true, Schema.Boolean);
    } catch {}
  }
  // A write before hydration would start it, and a failed hydration notifies this listener again.
  if (
    isClientSettingsHydrated() &&
    !getClientSettings().githubStarPromptDismissed &&
    !clientSettingsWriteInFlight
  ) {
    clientSettingsWriteInFlight = true;
    void persistClientSettingsUpdate((current) => ({ ...current, githubStarPromptDismissed: true }))
      .catch(() => undefined)
      .finally(() => {
        clientSettingsWriteInFlight = false;
      });
  }
  for (const { environmentId, generation, dismissed, canWriteSettings } of appAtomRegistry.get(
    starPromptServersAtom,
  )) {
    if (generation === null || dismissed !== false || !canWriteSettings) continue;
    if (stampedGenerations.get(environmentId) === generation) continue;
    stampedGenerations.set(environmentId, generation);
    void runAtomCommand(
      appAtomRegistry,
      serverEnvironment.updateSettings,
      { environmentId, input: { patch: { githubStarPromptDismissed: true } } },
      { label: "dismiss GitHub star prompt", reportFailure: false, reportDefect: false },
    );
  }
  if (activeToastId !== null) {
    const id = activeToastId;
    activeToastId = null;
    toastManager.close(id);
  }
}

function dismiss(): void {
  dismissedThisSession = true;
  syncDismissal();
}

/** Keeps a dismissal from any tab, client, or server in sync with the others while the app runs. */
export function startGitHubStarPromptSync(): () => void {
  const unsubscribes = [
    appAtomRegistry.subscribe(starPromptServersAtom, syncDismissal),
    subscribeClientSettings(syncDismissal),
    subscribeClientSettingsHydration(syncDismissal),
    subscribeLocalStorageKey(DISMISSED_KEY, syncDismissal),
  ];
  syncDismissal();
  return () => {
    for (const unsubscribe of unsubscribes) unsubscribe();
  };
}

function hasVisibleBlocker(): boolean {
  if (typeof document === "undefined" || typeof document.querySelectorAll !== "function") {
    return false;
  }
  const blockers = document.querySelectorAll(
    '[role="alert"], [role="alertdialog"], [role="dialog"], dialog[open]',
  );
  for (const node of blockers) {
    if (node.getAttribute("role") === "alert" && !node.textContent?.trim()) continue;
    if (typeof node.getClientRects === "function" && node.getClientRects().length === 0) continue;
    return true;
  }
  return false;
}

function hasUnfinishedWork(): boolean {
  try {
    return readThreadShells().some(
      (thread) =>
        threadRuntimeIsActive(thread.runtime) ||
        thread.hasPendingApprovals ||
        thread.hasPendingUserInput ||
        thread.pendingSubagentRequest != null ||
        thread.blockedOnThreadWait,
    );
  } catch {
    return true;
  }
}

function canShowPromptNow(): boolean {
  if (typeof document !== "undefined" && !document.hasFocus()) return false;
  if (isStarPromptFrictionCoolingDown()) return false;
  if (hasVisibleBlocker()) return false;
  if (hasUnfinishedWork()) return false;
  return true;
}

// Every close path (buttons, swipe, Escape, cross-tab sync) runs `onClose`; `dismiss` is idempotent.
function showStarPrompt(environmentId: EnvironmentId, m: M) {
  let closed = false;
  let withdrawn = false;
  // An error after the request appears pulls it back without recording a dismissal.
  const stopWatching = onStarPromptFriction(() => {
    withdrawn = true;
    toastManager.close(id);
  });
  const close = () => toastManager.close(id);
  const openInBrowser = () => {
    close();
    void readLocalApi()
      ?.shell.openExternal(`https://github.com/${REPOSITORY}`)
      .catch(() => undefined);
  };
  const starInPlace = async () => {
    toastManager.update(id, {
      actionProps: { children: (await getMessages())(msg("Starring…")), disabled: true },
    });
    const starred = await starRepository(environmentId);
    const m = await getMessages();
    if (closed) return;
    if (starred) {
      if (activeToastId === id) activeToastId = null;
      // Thank them in place: a closing and opening toast would slide under the confetti.
      dismiss();
      toastManager.update(id, {
        type: "success",
        title: m(msg("Thanks for the star!")),
        description: m(msg("It really helps Agent-Native grow.")),
        timeout: 5_000,
        actionProps: undefined,
        data: {},
      });
      celebrate();
      return;
    }
    // Browsers block new tabs once the click's activation expires; desktop opens through its bridge.
    if (window.desktopBridge || navigator.userActivation?.isActive !== false)
      return openInBrowser();
    toastManager.update(id, {
      actionProps: { children: m(msg("Open GitHub")), onClick: openInBrowser },
    });
  };
  const id = toastManager.add({
    title: m(msg("Enjoying Agent-Native?")),
    description: m(msg("Give us a star on GitHub to let us know!")),
    timeout: 0,
    onClose: () => {
      closed = true;
      if (activeToastId === id) activeToastId = null;
      stopWatching();
      if (!withdrawn) dismiss();
    },
    actionProps: { children: m(msg("Star on GitHub")), onClick: () => void starInPlace() },
    data: {
      actionLayout: "stacked-end",
      leadingIcon: <StarIcon aria-hidden className="size-4 text-warning-foreground" />,
      secondaryActionProps: { children: m(msg("Dismiss")), onClick: close },
      secondaryActionVariant: "ghost",
    },
  });
  activeToastId = id ?? null;
}

// One burst out of the toast. The library loads only here, and its canvas stops when done.
function celebrate() {
  void import("canvas-confetti")
    .then(({ default: confetti }) =>
      confetti({
        particleCount: 160,
        spread: 360,
        startVelocity: 38,
        gravity: 1.6,
        ticks: 140,
        origin: { x: 0.83, y: 0.15 },
        disableForReducedMotion: true,
      }),
    )
    .catch(() => undefined);
}

// The server's GitHub account stands in for the user's; it may not be theirs on a shared server.
const starInput = (environmentId: EnvironmentId) => ({
  environmentId,
  input: {
    provider: SourceControlProviderKind.make("github"),
    host: "github.com",
    repository: REPOSITORY,
  },
});

async function alreadyStarred(environmentId: EnvironmentId) {
  const result = await runAtomCommand(
    appAtomRegistry,
    sourceControlEnvironment.checkStarred,
    starInput(environmentId),
    { label: "check GitHub star", reportFailure: false, reportDefect: false },
  );
  return result._tag === "Success" ? result.value : undefined;
}

async function starRepository(environmentId: EnvironmentId) {
  const result = await runAtomCommand(
    appAtomRegistry,
    sourceControlEnvironment.star,
    starInput(environmentId),
    { label: "star on GitHub", reportFailure: false, reportDefect: false },
  );
  return result._tag === "Success" && result.value;
}

function readCleanWins(): number {
  try {
    return getLocalStorageItem(WINS_KEY, Schema.Number) ?? 0;
  } catch {
    return 0;
  }
}

// A clean win is an explicit Keep or Save that changed something, with no friction in the
// cooldown before it, nothing running, and no blocker. It never reads chat text or analytics.
function countCleanWin(): boolean {
  const wins = readCleanWins() + 1;
  try {
    setLocalStorageItem(WINS_KEY, wins, Schema.Number);
  } catch {
    return false;
  }
  return wins >= WINS_BEFORE_ASKING;
}

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, STAR_PROMPT_SETTLE_MS));

// Only an explicit Keep or Save qualifies. Background builds can finish mid-recovery.
export async function recordPositiveMoment(
  environmentId: EnvironmentId | null | undefined,
): Promise<void> {
  if (!environmentId || shownThisSession || promptCheckInFlight || isDismissedAnywhere()) return;
  if (!canShowPromptNow() || !storageWritable()) return;
  if (!countCleanWin()) return;
  promptCheckInFlight = true;
  try {
    const canAsk = () => !isDismissedAnywhere() && !isWaitingForServerSettings();
    const hydrated = await ensureClientSettingsHydrated().then(
      () => true,
      () => false,
    );
    if (!hydrated || !canAsk()) return;
    const starred = await alreadyStarred(environmentId);
    if (starred === undefined) return;
    if (starred) {
      shownThisSession = true;
      dismiss();
      return;
    }
    // Let follow-up failures from this same save surface before deciding to ask.
    await settle();
    const m = await getMessages();
    // Another tab or server can dismiss while the check or settle window runs.
    if (shownThisSession || !canAsk() || !canShowPromptNow()) return;
    shownThisSession = true;
    showStarPrompt(environmentId, m);
  } finally {
    promptCheckInFlight = false;
  }
}
