import { type EnvironmentId, SourceControlProviderKind } from "@t3tools/contracts";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { threadRuntimeIsActive } from "@t3tools/client-runtime/state/shell";
import * as Schema from "effect/Schema";
import { msg } from "gt-react";
import { StarIcon } from "lucide-react";

import { m } from "../i18n/messages";
import { getLocalStorageItem, setLocalStorageItem } from "../hooks/useLocalStorage";
import {
  isStarPromptFrictionCoolingDown,
  onStarPromptFriction,
  recordStarPromptFriction,
} from "../lib/starPromptFriction";
import { readLocalApi } from "../localApi";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { readThreadShells } from "../state/entities";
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

let shownThisSession = false;
let checkInFlight = false;

export { recordStarPromptFriction };

function dismiss() {
  try {
    setLocalStorageItem(DISMISSED_KEY, true, Schema.Boolean);
  } catch {}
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

// Every close path, including both buttons, runs `onClose`, which saves the dismissal.
function showStarPrompt(environmentId: EnvironmentId) {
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
    toastManager.update(id, { actionProps: { children: m(msg("Starring…")), disabled: true } });
    if (await starRepository(environmentId)) {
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
  if (!environmentId || shownThisSession || checkInFlight) return;
  if (!canShowPromptNow() || !storageWritable()) return;
  if (!countCleanWin()) return;
  checkInFlight = true;
  try {
    const starred = await alreadyStarred(environmentId);
    if (starred === undefined) return;
    if (starred) {
      shownThisSession = true;
      dismiss();
      return;
    }
    // Let follow-up failures from this same save surface before deciding to ask.
    await settle();
    try {
      // Another tab can dismiss while the star check runs.
      if (getLocalStorageItem(DISMISSED_KEY, Schema.Boolean)) return;
    } catch {
      return;
    }
    if (shownThisSession || !canShowPromptNow()) return;
    shownThisSession = true;
    showStarPrompt(environmentId);
  } finally {
    checkInFlight = false;
  }
}
