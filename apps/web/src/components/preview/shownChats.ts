import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { PreviewAutomationStreamEvent } from "@t3tools/contracts/previewAutomation";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import type * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { readThreadShell } from "~/state/entities";
import { environmentServerConfigsAtom } from "~/state/server";
import { environmentThreadShells } from "~/state/threads";
import { editorScene, leaveCanvasChat } from "../launcher/editorBridge";

const HOLD_LIMIT_MS = 10 * 60_000;
/** Time left for the action itself; a request with no more than this is never held. */
const ACTION_MS = 65_000;
// Only these wait long enough on a tool call. Elsewhere a held action could land after the agent gave up.
const PATIENT_DRIVERS = new Set<string>(["codex", "claudeAgent"]);

/** Which chat is on screen, and how far each chat had got when the person left it. */
export function createShownChats() {
  let shown: ScopedThreadRef | null = null;
  const left = new Map<
    string,
    { asked: string | null; runId: string | null; scene: symbol | undefined }
  >();
  const listeners = new Set<() => void>();
  return {
    show(next: ScopedThreadRef | null) {
      if (shown) {
        const key = scopedThreadKey(shown);
        if (!next || scopedThreadKey(next) !== key) leaveCanvasChat(shown.threadId);
        const shell = readThreadShell(shown);
        left.set(key, {
          asked: shell?.latestUserMessageAt ?? null,
          runId: shell?.runtime?.activeRunId ?? null,
          scene: editorScene(key),
        });
      }
      shown = next;
      for (const listener of listeners) listener();
    },
    whenLeft: (thread: ScopedThreadRef) => left.get(scopedThreadKey(thread)),
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}

/**
 * Holds an untouched request until the person returns to the chat they left during this turn.
 * Null means there is nothing to wait for. False means the request must not act.
 */
export function holdForShownChat(options: {
  chats: ReturnType<typeof createShownChats>;
  registry: AtomRegistry.AtomRegistry;
  thread: ScopedThreadRef;
  isShown: () => boolean;
  timeoutMs: number;
  connection: Atom.Atom<AsyncResult.AsyncResult<PreviewAutomationStreamEvent, unknown>>;
  connectionId: string;
  signal: AbortSignal;
}): Promise<boolean> | null {
  const { chats, registry, thread, isShown, connection, connectionId, signal } = options;
  const budget = Math.min(HOLD_LIMIT_MS, options.timeoutMs - ACTION_MS);
  const start = readThreadShell(thread);
  const runId = start?.runtime?.activeRunId;
  if (isShown() || budget <= 0 || !start || !runId) return null;
  const asked = start.latestUserMessageAt;
  // Only a chat the person was on for this request; background and child chats answer at once.
  const left = chats.whenLeft(thread);
  if (!left || left.asked !== asked || (left.runId && left.runId !== runId)) return null;
  const driver = registry
    .get(environmentServerConfigsAtom)
    .get(thread.environmentId)
    ?.providers.find(
      (provider) => provider.instanceId === start.runtime?.providerInstanceId,
    )?.driver;
  if (!driver || !PATIENT_DRIVERS.has(driver)) return null;
  const stillWanted = () => {
    const shell = readThreadShell(thread);
    const stream = registry.get(connection);
    return (
      !signal.aborted &&
      shell?.runtime?.activeRunId === runId &&
      shell.latestUserMessageAt === asked &&
      !shell.source.latestRunStopRequested &&
      !AsyncResult.isFailure(stream) &&
      (!AsyncResult.isSuccess(stream) || stream.value.connectionId === connectionId)
    );
  };
  if (!stillWanted()) return null;
  return new Promise((resolve) => {
    let frame = 0;
    let settled = false;
    const finish = (resume: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      cancelAnimationFrame(frame);
      signal.removeEventListener("abort", check);
      for (const stop of stops) stop();
      resolve(resume);
    };
    const check = () => {
      if (!stillWanted()) return finish(false);
      cancelAnimationFrame(frame);
      // The returning chat paints its restored pane before anything acts on it.
      if (isShown())
        frame = requestAnimationFrame(() => {
          if (isShown()) finish(stillWanted());
        });
    };
    const timer = setTimeout(() => finish(false), budget);
    const stops = [
      chats.subscribe(check),
      registry.subscribe(environmentThreadShells.threadShellAtom(thread), check),
      registry.subscribe(connection, check),
    ];
    signal.addEventListener("abort", check);
  });
}
