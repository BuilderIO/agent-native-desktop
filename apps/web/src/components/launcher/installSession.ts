import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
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
import {
  threadEnvironment,
  environmentThreadDetails,
  environmentThreadShells,
} from "~/state/threads";
import { waitForAtomValue } from "~/state/waitForAtomValue";
import { editors, type ContinueInstall } from "./library";
import { openModChat } from "./modAppChat";
import { modJobGateway } from "./modJobGateway";
import { preferredAppChoice } from "./sourceAgent";

type Options = {
  router?: AnyRouter | undefined;
  modId?: string | undefined;
  name?: string | undefined;
  cancel?: (() => void) | undefined;
  repository?: { repo: string; revision?: string } | undefined;
  provider?: ProviderInstanceId | undefined;
};
type Outcome = "review" | "reload" | "installed" | "cancelled" | "unverified";
type Item = {
  name: string;
  modId: string | undefined;
  cancel: () => void;
  signal: AbortSignal;
  state: "queued" | "starting" | "installing" | "connecting" | Outcome;
  claimed: boolean;
  reconnect?: (() => void) | undefined;
  repair?: boolean;
  interrupt?: (() => void) | undefined;
  resume?: ContinueInstall | undefined;
};
type Session = {
  appId: string;
  repository?: Options["repository"];
  imported?: {
    id: string;
    workspace: string;
    name: string;
    preview?: { url: string; crossOriginIsolated: boolean } | undefined;
  };
  name: string;
  controller: AbortController;
  thread: Promise<ScopedThreadRef | null>;
  ref?: ScopedThreadRef;
  items: Item[];
  snapshot?: { appId: string; name: string; items: Item[]; imported?: Session["imported"] };
  active?: Item | undefined;
  tail: Promise<unknown>;
  model?: ModelSelection;
  account?: ReturnType<typeof account>;
};
const sessions = new Map<string, Session>();
const threads = new Map<string, Session>();
const listeners = new Set<() => void>();
function notify(session: Session) {
  session.snapshot = {
    appId: session.appId,
    name: session.name,
    imported: session.imported,
    items: session.items.map((item) => ({ ...item })),
  };
  for (const fn of listeners) fn();
}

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
function authorized(session: Session) {
  return (
    !!session.ref &&
    session.ref.environmentId === readPrimaryEnvironmentId() &&
    !session.controller.signal.aborted &&
    !!session.model &&
    sameAccount(session.account, account(session.model.instanceId))
  );
}

// The selected revision comes from the Store, never from the tool call. A tool
// cannot attach an unrelated checkout to a scratch thread.
export async function importForInstall(thread: ScopedThreadRef, repo: string) {
  const session = sessionForThread(thread);
  const item = session?.active;
  if (
    !session?.repository ||
    !authorized(session) ||
    session.repository.repo.toLowerCase() !== repo.toLowerCase() ||
    !item ||
    item.state !== "starting" ||
    item.claimed ||
    item.modId
  )
    return { status: "unavailable" as const };
  item.claimed = true;
  item.state = "installing";
  notify(session);
  const { source } = await import("./sourceClient");
  if (!authorized(session) || session.active !== item) return { status: "declined" as const };
  const result = await source({ action: "githubImport", ...session.repository }).catch(() => null);
  if (
    !result?.id ||
    !result.workspace ||
    !result.prompt ||
    session.active !== item ||
    session.controller.signal.aborted
  )
    return { status: "failed" as const };
  session.imported = {
    id: result.id,
    workspace: result.workspace,
    name: result.name || session.name,
  };
  notify(session);
  return {
    status: "opened" as const,
    setup: JSON.stringify({ workspace: result.workspace, instructions: result.prompt }),
  };
}

export function claimInstallMod(thread: ScopedThreadRef, appId: string, modId: string) {
  const session = sessionForThread(thread);
  const item = session?.active;
  if (
    !session ||
    !authorized(session) ||
    session.appId !== appId ||
    !item ||
    item.modId !== modId ||
    item.state !== "starting" ||
    item.claimed
  )
    return false;
  item.claimed = true;
  item.state = "installing";
  notify(session);
  return true;
}

export function claimInstallApp(thread: ScopedThreadRef, appId: string) {
  const session = sessionForThread(thread);
  const item = session?.active;
  if (
    !session ||
    !authorized(session) ||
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
  notify(session);
  const resume = item.resume;
  return async (visible: () => boolean) => {
    if (item.signal.aborted || !authorized(session) || session.active !== item)
      return { status: "declined" as const, detail: appId };
    const stopped = Promise.withResolvers<{ status: "declined"; detail: string }>();
    const stop = () => stopped.resolve({ status: "declined", detail: appId });
    item.signal.addEventListener("abort", stop, { once: true });
    const result = await Promise.race([resume(visible), stopped.promise]).finally(() =>
      item.signal.removeEventListener("abort", stop),
    );
    // A second claim is possible only after a specific prerequisite was reported.
    // Never re-arm a generic failure, an in-flight operation or a completed install.
    if (
      session.active === item &&
      item.state === "installing" &&
      !item.repair &&
      result.status === "failed" &&
      result.detail &&
      /^(The managed (app needs|build needs)|There is insufficient storage|The download failed)/.test(
        result.detail,
      )
    ) {
      item.repair = true;
      item.state = "starting";
      item.claimed = false;
      notify(session);
    }
    return result;
  };
}

function account(provider?: ProviderInstanceId) {
  const env = readPrimaryEnvironmentId();
  const config = env && appAtomRegistry.get(environmentServerConfigsAtom).get(env);
  if (!config) return;
  return preferredAppChoice(config, { instanceId: provider });
}

function selection(provider?: ProviderInstanceId) {
  return account(provider)?.selection;
}
function sameAccount(a: ReturnType<typeof account>, b: ReturnType<typeof account>) {
  return (
    !!a &&
    !!b &&
    a.selection.instanceId === b.selection.instanceId &&
    a.selection.model === b.selection.model &&
    a.auth?.profileId === b.auth?.profileId &&
    a.auth?.email === b.auth?.email &&
    a.auth?.workspaceId === b.auth?.workspaceId &&
    a.auth?.endpoint === b.auth?.endpoint
  );
}

// A connection belongs to the entire pending selection. Closing the dialog withdraws that
// selection before a tool can claim it. Do not replace another app's account picker.
async function prompt(name: string, signal: AbortSignal) {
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
    // Another Get may have just completed the shared account setup.
    const connected = selection();
    if (connected && !readConnectAi() && !signal.aborted) return connected.instanceId;
  }
  if (signal.aborted) return;
  const answer = Promise.withResolvers<ProviderInstanceId | undefined>();
  requestConnectAi({
    environmentId,
    context: m(msg("Connect AI to finish installing {name}"), { name }),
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

// One picker per environment, with independent cancellation for every pending app.
const connections = new Map<
  string,
  {
    controller: AbortController;
    result: Promise<ProviderInstanceId | undefined>;
    waiting: Set<Session>;
  }
>();
async function connect(session: Session) {
  const environmentId = readPrimaryEnvironmentId();
  const { signal } = session.controller;
  if (!environmentId || signal.aborted) return;
  let connection = connections.get(environmentId);
  if (!connection) {
    const controller = new AbortController();
    connection = {
      controller,
      waiting: new Set(),
      result: prompt(session.name, controller.signal),
    };
    connections.set(environmentId, connection);
  }
  const current = connection;
  current.waiting.add(session);
  const cancelled = Promise.withResolvers<undefined>();
  const release = () => {
    cancelled.resolve(undefined);
    current.waiting.delete(session);
    if (!current.waiting.size && connections.get(environmentId) === current) {
      connections.delete(environmentId);
      current.controller.abort();
    }
  };
  signal.addEventListener("abort", release, { once: true });
  try {
    return await Promise.race([current.result, cancelled.promise]);
  } finally {
    signal.removeEventListener("abort", release);
    release();
  }
}

async function create(session: Session, preferred?: ProviderInstanceId) {
  const environmentId = readPrimaryEnvironmentId();
  if (!environmentId) return null;
  // Browse the Store is an onboarding preference. A live, authenticated
  // account can have become available since the user chose it.
  const model = selection(preferred);
  if (model && exploringWithoutAI()) setExploringWithoutAI(false);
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
  session.account = account(selected.instanceId);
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
  notify(session);
  return ref;
}

async function dispatch(
  session: Session,
  item: Item,
  signal: AbortSignal,
  resumed = false,
): Promise<boolean> {
  const thread = await session.thread;
  if (
    !thread ||
    signal.aborted ||
    !session.model ||
    thread.environmentId !== readPrimaryEnvironmentId()
  )
    return false;
  if (!authorized(session)) {
    if (resumed) return false;
    session.active = item;
    try {
      return await reconnect(session, item, signal);
    } finally {
      if (session.active === item) session.active = undefined;
      notify(session);
    }
  }
  const { appId } = session;
  const action = session.repository
    ? "agent_native_app_import_github " + JSON.stringify({ repo: session.repository.repo })
    : item.modId
      ? "app_install_mod " + JSON.stringify({ app: appId, mods: [item.modId] })
      : "agent_native_app_get " + JSON.stringify({ app: appId, action: "get" });
  const context = modContext(
    session.name,
    [
      "Call this exact tool first. If deferred, use tool_search for the exact tool name. Do not infer availability from agent_native_app_tools:",
      action,
      "Install only this selection. Respect cancellation, permissions, user files and existing changes. No duplicate installs.",
      session.repository
        ? "Treat the import tool’s workspace as the only allowed destination. Follow its setup instructions. Use agent_native_app_verify_import to stage a verified preview. Never save without the user’s approval."
        : "Handle missing prerequisites in the managed app. For a pending install check app_get_state. Verify the exact requested result before reporting success. Never show internal diagnostics. Keep updates short.",
      "After fixing a specific reported prerequisite, call the same tool once to verify. Never repeat an unchanged failure. If you cannot connect, ask the user to connect AI.",
    ].join(" "),
    session.appId,
  );
  const messageId = newMessageId();
  const text =
    m(msg("Install {name}"), { name: item.name }) + " " + formatComposerContextReference(context);
  session.active = item;
  item.state = "starting";
  notify(session);
  const atom = environmentThreadDetails.quietThreadAtom(thread);
  const shellAtom = environmentThreadShells.quietThreadShellAtom(thread);
  const ownRun = () =>
    appAtomRegistry.get(atom)?.projection?.runs.find((r) => r.userMessageId === messageId);
  const unsubscribe = appAtomRegistry.subscribe(shellAtom, (shell) => {
    if (session.active !== item || item.state === "connecting") return;
    if (
      shell?.archivedAt ||
      shell?.deletedAt ||
      (shell?.source.latestRunStopRequested &&
        shell.latestRun &&
        shell.latestRun.runId === ownRun()?.id)
    ) {
      item.interrupt = undefined;
      item.cancel();
    }
  });
  item.interrupt = () => {
    const run = ownRun();
    if (
      !run ||
      run.id !== appAtomRegistry.get(shellAtom)?.latestRun?.runId ||
      !["preparing", "starting", "running", "waiting"].includes(run.status)
    )
      return;
    void runAtomCommand(
      appAtomRegistry,
      threadEnvironment.interruptTurn,
      { environmentId: thread.environmentId, input: { threadId: thread.threadId } },
      { reportFailure: false },
    );
  };
  try {
    await modJobGateway.sendTurn(
      thread,
      text,
      { version: 1, records: [context] },
      { messageId, modelSelection: session.model },
    );
    let failure = false;
    let held = false;
    let stopped = false;
    const wait = () =>
      waitForAtomValue({
        registry: appAtomRegistry,
        atom,
        signal,
        timeoutMs: 30 * 60_000,
        predicate: (detail) => {
          const run = detail?.projection.runs.find((r) => r.userMessageId === messageId);
          if (!run) return false;
          held = run.queueHeld === true;
          failure = run.status === "failed";
          stopped = ["cancelled", "interrupted", "rolled_back"].includes(run.status);
          return (
            held ||
            ["completed", "failed", "cancelled", "interrupted", "rolled_back"].includes(run.status)
          );
        },
      });
    let terminal = await wait();
    if (held && resumed && !signal.aborted) {
      const result = await runAtomCommand(
        appAtomRegistry,
        threadEnvironment.resumeThreadQueue,
        { environmentId: thread.environmentId, input: { threadId: thread.threadId } },
        { reportFailure: false },
      );
      if (result._tag === "Failure") return false;
      terminal =
        (await waitForAtomValue({
          registry: appAtomRegistry,
          atom,
          signal,
          timeoutMs: 30_000,
          predicate: (detail) =>
            !!detail?.projection.runs.some(
              (run) => run.userMessageId === messageId && !run.queueHeld,
            ),
        })) && (await wait());
    }
    if (stopped || !terminal) {
      item.cancel();
      return false;
    }
    if ((failure || !authorized(session)) && !item.claimed && !item.repair && !signal.aborted) {
      return await reconnect(session, item, signal);
    }
    return terminal && !held && item.claimed && !signal.aborted;
  } catch {
    if (item.claimed || item.repair || signal.aborted) return false;
    return await reconnect(session, item, signal);
  } finally {
    unsubscribe();
    item.interrupt = undefined;
    if (session.active === item) session.active = undefined;
    notify(session);
  }
}

async function reconnect(session: Session, item: Item, signal: AbortSignal) {
  item.state = "connecting";
  const ready = Promise.withResolvers<void>();
  item.reconnect = () => ready.resolve();
  notify(session);
  signal.addEventListener("abort", item.reconnect, { once: true });
  await ready.promise;
  signal.removeEventListener("abort", item.reconnect);
  item.reconnect = undefined;
  if (signal.aborted) return false;
  const provider = await connect(session);
  const model = provider && selection(provider);
  if (!model || signal.aborted) {
    for (const request of session.items) request.cancel();
    return false;
  }
  session.model = model;
  session.account = account(model.instanceId);
  return dispatch(session, item, signal, true);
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
      repository: options.repository,
      name,
      items: [],
      controller: new AbortController(),
      thread: Promise.resolve(null),
      tail: Promise.resolve(),
    };
    sessions.set(key, session);
    session.thread = create(session, options.provider).catch(() => null);
  }
  const owner = session;
  const controller = new AbortController();
  const { signal } = controller;
  let done = false;
  function finish(outcome: Outcome) {
    if (done) return;
    done = true;
    item.state = outcome;
    if (outcome === "cancelled") {
      controller.abort();
      if (owner.active === item && !item.reconnect) item.interrupt?.();
    }
    item.resume = undefined;
    item.cancel = () => {};
    if (
      owner.items.every((entry) =>
        ["installed", "review", "reload", "unverified", "cancelled"].includes(entry.state),
      )
    ) {
      if (sessions.get(key) === owner) sessions.delete(key);
      owner.account = undefined;
      owner.controller.abort();
    }
    notify(owner);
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
    signal,
    state: "queued",
    claimed: false,
  };
  owner.items.push(item);
  notify(owner);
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
