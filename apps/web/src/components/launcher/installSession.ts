import type { AnyRouter } from "@tanstack/react-router";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ModelSelection, ProviderInstanceId, ScopedThreadRef } from "@t3tools/contracts";
import { formatComposerContextReference } from "@t3tools/shared/composerContextReferences";
import { msg } from "gt-react";
import { m } from "~/i18n/messages";
import { threadSelection } from "~/launcherThreadTabs";
import { modContext } from "~/lib/appViewContext";
import { exploringWithoutAI, setExploringWithoutAI } from "~/lib/appLauncher";
import {
  closeConnectAi,
  readConnectAi,
  requestConnectAi,
  subscribeConnectAi,
} from "~/lib/connectAi";
import { newMessageId } from "~/lib/utils";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { readPrimaryEnvironmentId } from "~/state/environments";
import { environmentServerConfigsAtom } from "~/state/server";
import { environmentThreadDetails } from "~/state/threads";
import { waitForAtomValue } from "~/state/waitForAtomValue";
import { editors, type ContinueInstall } from "./library";
import { openModChat } from "./modAppChat";
import { modJobGateway } from "./modJobGateway";
import { choices } from "./sourceAgent";

type Options = {
  router?: AnyRouter | undefined;
  modId?: string | undefined;
  name?: string | undefined;
  cancel?: (() => void) | undefined;
};
type Outcome = "installed" | "reload" | "cancelled" | "unverified";
type Item = {
  name: string;
  modId: string | undefined;
  cancel: () => void;
  state: "queued" | "starting" | "installing" | "connecting" | Outcome;
  claimed: boolean;
  resume?: ContinueInstall | undefined;
};
type Session = {
  appId: string;
  name: string;
  controller: AbortController;
  thread: Promise<ScopedThreadRef | null>;
  ref?: ScopedThreadRef;
  items: Item[];
  active?: Item | undefined;
  tail: Promise<unknown>;
  model?: ModelSelection;
  connecting?: Promise<ProviderInstanceId | undefined> | undefined;
};
const sessions = new Map<string, Session>();
const threads = new Map<string, Session>();
const listeners = new Set<() => void>();
let version = 0;
function notify() {
  version++;
  for (const fn of listeners) fn();
}
export const installVersion = () => version;
export function subscribeInstalls(fn: () => void) {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}
export function sessionForThread(thread: ScopedThreadRef) {
  return threads.get(scopedThreadKey(thread));
}
export function isInstallThread(thread: ScopedThreadRef) {
  return !!sessionForThread(thread);
}
export function claimInstallMod(thread: ScopedThreadRef, appId: string, modId: string) {
  const session = sessionForThread(thread);
  const item = session?.active;
  if (
    !session ||
    session.appId !== appId ||
    !item ||
    item.modId !== modId ||
    item.state !== "starting" ||
    item.claimed
  )
    return false;
  item.claimed = true;
  item.state = "installing";
  notify();
  return true;
}

export function claimInstallApp(thread: ScopedThreadRef, appId: string) {
  const session = sessionForThread(thread);
  const item = session?.active;
  if (
    !session ||
    session.appId !== appId ||
    !item ||
    item.modId ||
    !item.resume ||
    item.state !== "starting" ||
    item.claimed
  )
    return;
  item.claimed = true;
  item.state = "installing";
  notify();
  return item.resume;
}

function selection(provider?: ProviderInstanceId) {
  const env = readPrimaryEnvironmentId();
  const config = env && appAtomRegistry.get(environmentServerConfigsAtom).get(env);
  if (!config) return;
  const available = choices(config, "app");
  const preferred = provider ?? config.settings.defaultModelSelection?.instanceId;
  return (
    available.find((c) => c.selection.instanceId === preferred)?.selection ??
    (!provider && available.length === 1 ? available[0]?.selection : undefined)
  );
}

// A connection belongs to the entire pending selection. Closing the dialog withdraws that
// selection before a tool can claim it. Do not replace another app's account picker.
async function prompt(session: Session) {
  const { signal } = session.controller;
  const environmentId = readPrimaryEnvironmentId();
  if (!environmentId || signal.aborted) return;
  while (readConnectAi() && !signal.aborted) {
    await new Promise<void>((resolve) => {
      const done = () => {
        off();
        signal.removeEventListener("abort", done);
        resolve();
      };
      const off = subscribeConnectAi(done);
      signal.addEventListener("abort", done, { once: true });
    });
  }
  if (signal.aborted) return;
  const answer = Promise.withResolvers<ProviderInstanceId | undefined>();
  requestConnectAi({
    environmentId,
    context: m(msg("Connect AI to finish installing {name}"), { name: session.name }),
    onConnected: (_, model, id) =>
      answer.resolve(model?.instanceId ?? id ?? selection()?.instanceId),
  });
  const request = readConnectAi();
  const closed = subscribeConnectAi(() => {
    if (readConnectAi() !== request) queueMicrotask(() => answer.resolve(undefined));
  });
  const abort = () => {
    if (readConnectAi() === request) closeConnectAi();
  };
  signal.addEventListener("abort", abort, { once: true });
  const provider = await answer.promise;
  closed();
  signal.removeEventListener("abort", abort);
  if (!provider || signal.aborted) return;
  await waitForAtomValue({
    registry: appAtomRegistry,
    atom: environmentServerConfigsAtom,
    signal,
    timeoutMs: 30_000,
    predicate: () => !!selection(provider),
  });
  if (signal.aborted || !selection(provider)) return;
  setExploringWithoutAI(false);
  return provider;
}

function connect(session: Session) {
  return (session.connecting ??= prompt(session).finally(() => {
    session.connecting = undefined;
  }));
}

async function create(session: Session) {
  const environmentId = readPrimaryEnvironmentId();
  if (!environmentId) return null;
  const model = !exploringWithoutAI() && selection();
  const provider = model ? model.instanceId : await connect(session);
  const selected = provider && selection(provider);
  if (
    !selected ||
    session.controller.signal.aborted ||
    environmentId !== readPrimaryEnvironmentId()
  ) {
    for (const item of session.items) item.cancel();
    return null;
  }
  session.model = selected;
  const ref = (await modJobGateway.createThread(
    m(msg("Install {name}"), { name: session.name }),
    null,
    {
      environmentId,
      modelSelection: selected,
      signal: session.controller.signal,
    },
  )) as ScopedThreadRef | null;
  if (!ref || ref.environmentId !== environmentId || session.controller.signal.aborted) return null;
  session.ref = ref;
  threads.set(scopedThreadKey(ref), session);
  notify();
  return ref;
}

async function dispatch(session: Session, item: Item, signal: AbortSignal) {
  const thread = await session.thread;
  if (
    !thread ||
    signal.aborted ||
    !session.model ||
    thread.environmentId !== readPrimaryEnvironmentId()
  )
    return false;
  const { appId } = session;
  const action = item.modId
    ? "app_install_mod " + JSON.stringify({ app: appId, mods: [item.modId] })
    : "agent_native_app_get " + JSON.stringify({ app: appId, action: "get" });
  const context = modContext(
    session.name,
    [
      "Use the following tool as your first action in this conversation. Search if deferred:",
      action,
      "Install only this selection. Respect cancellation, permissions, user files and existing changes. No duplicate installs.",
      "Handle missing prerequisites in the managed app. For a pending install check app_get_state. Verify the exact requested result before reporting success. Never show internal diagnostics. Keep updates short.",
    ].join(" "),
  );
  const messageId = newMessageId();
  const text =
    m(msg("Install {name}"), { name: item.name }) + " " + formatComposerContextReference(context);
  session.active = item;
  item.state = "starting";
  notify();
  try {
    await modJobGateway.sendTurn(
      thread,
      text,
      { version: 1, records: [context] },
      { messageId, modelSelection: session.model },
    );
    const terminal = await waitForAtomValue({
      registry: appAtomRegistry,
      atom: environmentThreadDetails.quietThreadAtom(thread),
      signal,
      timeoutMs: 30 * 60_000,
      predicate: (detail) => {
        const run = detail?.projection.runs.find((r) => r.userMessageId === messageId);
        return (
          !!run &&
          (run.queueHeld === true ||
            ["completed", "failed", "cancelled", "interrupted", "rolled_back"].includes(run.status))
        );
      },
    });
    return terminal && item.claimed && !signal.aborted;
  } finally {
    if (session.active === item) session.active = undefined;
    notify();
  }
}

export function startAppInstall(appId: string, current: () => boolean, options: Options = {}) {
  const key = JSON.stringify([readPrimaryEnvironmentId(), appId]);
  let session = sessions.get(key);
  if (!session) {
    const name =
      editors.find((app) => app.id === appId)?.name ??
      (options.modId ? appId : (options.name ?? appId));
    session = {
      appId,
      name,
      items: [],
      controller: new AbortController(),
      thread: Promise.resolve(null),
      tail: Promise.resolve(),
    };
    sessions.set(key, session);
    session.thread = create(session).catch(() => null);
  }
  const owner = session;
  const controller = new AbortController();
  const { signal } = controller;
  let done = false;
  function finish(outcome: Outcome) {
    if (done) return;
    done = true;
    item.state = outcome;
    if (outcome === "cancelled") controller.abort();
    if (
      owner.items.every((entry) =>
        ["installed", "reload", "unverified", "cancelled"].includes(entry.state),
      )
    ) {
      if (sessions.get(key) === owner) sessions.delete(key);
      owner.controller.abort();
    }
    notify();
  }
  function cancel() {
    if (done) return;
    finish("cancelled");
    options.cancel?.();
  }
  const item: Item = {
    name: options.name ?? owner.name,
    modId: options.modId,
    cancel,
    state: "queued",
    claimed: false,
  };
  owner.items.push(item);
  notify();
  const router = options.router;
  if (router)
    void owner.thread
      .then(async (ref) => {
        if (!ref || done || !current() || threadSelection.current === scopedThreadKey(ref)) return;
        await openModChat(router, ref);
      })
      .catch(() => {});
  let result: Promise<boolean> | undefined;
  return {
    thread: owner.thread,
    signal,
    finish,
    cancel,
    current: () =>
      !signal.aborted &&
      (owner.ref ? threadSelection.current === scopedThreadKey(owner.ref) : current()),
    connect: () => connect(owner),
    run(resume?: ContinueInstall) {
      if (!result) {
        item.resume = resume;
        result = owner.tail.then(() => dispatch(owner, item, signal)).catch(() => false);
        owner.tail = result;
      }
      return result;
    },
  };
}
export type AppInstall = ReturnType<typeof startAppInstall>;
