import "~/index.css";
import { CHECK_INSTALLS_EVENT, QUITTING_EVENT } from "@agent-native/shell/unsavedEditors";
import { EnvironmentId, ThreadId, type MessageId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { type ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Effect from "effect/Effect";
import * as Atom from "effect/reactivity/Atom";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { APP_VERSION } from "~/branding";
import { threadSelection } from "~/launcherThreadTabs";
import { completeConnectAi, readConnectAi } from "~/lib/connectAi";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { primaryEnvironmentIdAtom } from "~/state/primaryEnvironment";
import { environmentServerConfigsAtom, serverEnvironment } from "~/state/server";
import {
  environmentThreadDetails,
  environmentThreadShells,
  threadEnvironment,
} from "~/state/threads";
import { render } from "../../../test/render";
import { TooltipProvider } from "../ui/tooltip";
import { PendingInstalls, useHasPendingInstalls } from "./InstallStatus";
import { acquireFromChat } from "./installChat";
import {
  claimInstallMod,
  installFailureShown,
  matchesInstallRun,
  sessionForThread,
  startAppInstall,
  startCatalogInstall,
} from "./installSession";
import { localWebModListings } from "./developerToolsCatalog";
import { acquire, editors, isAppInstalled } from "./library";
import { claimModTool } from "./modInstall";
import { modJobGateway } from "./modJobGateway";
import { resumeInstalls } from "./resumeInstalls";
import { hasPendingGets } from "./reviewedGetQueue";
import { savedInstalls, stillChosen, writeSavedInstall, type SavedInstall } from "./savedInstalls";
import { reviewedModsForAgent } from "./useReviewedMods";

// The desktop's own bridge, in place before the launcher reads it.
const source = vi.hoisted(() => {
  const answer = vi.fn();
  const desktop = (request: { action: string; id: string; ids?: string[] }) =>
    request.action === "installRevision" ? pinned.answer(request) : answer(request);
  Object.assign(globalThis, { launcherPackages: { source: desktop } });
  return answer;
});
// What the desktop would install now for an app, or for a mod in it.
const pinned = vi.hoisted(() => {
  const answer = vi.fn<(request: { id: string; ids?: string[] }) => Promise<object>>();
  return { answer };
});
const cancelRun = vi.spyOn(threadEnvironment.cancelQueuedRun, "run");
const refresh = vi.spyOn(serverEnvironment.refreshProviders, "run");
const pin = (id: string, mod?: string) => [id, mod, "patch 1"].join(" ");
const revision = (id: string, mod?: string) => JSON.stringify([APP_VERSION, pin(id, mod)]);
const createThread = vi.spyOn(modJobGateway, "createThread");
const sendTurn = vi.spyOn(modJobGateway, "sendTurn");

const local = EnvironmentId.make("local");
const model = { instanceId: ProviderInstanceId.make("codex"), model: "test" };
type Turn = {
  messageId: string;
  status: string;
  context: unknown;
  queueHeld?: boolean;
  /** What the agent wrote. */
  said?: string;
  /** Why the provider refused it. */
  error?: string;
};
type Detail = {
  projection: { runs: object[]; messages: object[]; turnItems: object[]; runtimeRequests: [] };
};
const empty: Detail = {
  projection: { runs: [], messages: [], turnItems: [], runtimeRequests: [] },
};
const read = appAtomRegistry.get.bind(appAtomRegistry);
let made = 0;
let signedIn = true;
let email = "one@example.com";
let now = Date.UTC(2026, 0, 1);

function setup() {
  vi.clearAllMocks();
  localStorage.clear();
  signedIn = true;
  email = "one@example.com";
  quitting(false);
  pinned.answer.mockImplementation(async ({ id, ids }) => ({ installRevision: pin(id, ids?.[0]) }));
  cancelRun.mockReturnValue(Effect.succeed({ sequence: 1 } as never));
  vi.setSystemTime((now += 10 * 60_000));
  const details = new Map<string, Atom.Atom<Detail | null>>();
  const readers = new Map<string, () => void>();
  const turns = new Map<string, Turn[]>();
  const liveAtSend: string[][] = [];
  const shell = Atom.make({ source: { activeRunId: null, latestRunStopRequested: false } });
  const snapshot = (id: string): Detail => ({
    projection: {
      ...empty.projection,
      runs: (turns.get(id) ?? []).map((turn) => ({
        id: "run-" + turn.messageId,
        userMessageId: turn.messageId,
        status: turn.status,
        ...(turn.queueHeld && { queueHeld: true }),
      })),
      messages: (turns.get(id) ?? []).map((turn) => ({
        id: turn.messageId,
        runId: "run-" + turn.messageId,
        role: "user",
        context: turn.context,
      })),
      turnItems: (turns.get(id) ?? []).flatMap((turn) => {
        const runId = "run-" + turn.messageId;
        return [
          ...(turn.said ? [{ runId, type: "assistant_message", text: turn.said }] : []),
          ...(turn.error
            ? [{ runId, type: "error", failure: { class: "provider_error", code: turn.error } }]
            : []),
        ];
      }),
    },
  });
  // Like the app: a chat loads after its first reader and is dropped with its last one.
  const detail = (id: string) => {
    if (!details.has(id))
      details.set(
        id,
        Atom.make<Detail | null>((get) => {
          const load = () => get.setSelf(snapshot(id));
          const timer = setTimeout(load);
          readers.set(id, load);
          get.addFinalizer(() => {
            clearTimeout(timer);
            if (readers.get(id) === load) readers.delete(id);
          });
          return null;
        }).pipe(Atom.setIdleTTL(0)),
      );
    return details.get(id)!;
  };
  const publish = (id: string) => readers.get(id)?.();
  vi.spyOn(appAtomRegistry, "get").mockImplementation((atom) => {
    if (atom === primaryEnvironmentIdAtom) return local;
    if (atom === environmentServerConfigsAtom)
      return new Map([
        [
          local,
          {
            settings: {
              defaultModelSelection: model,
              providerInstances: { codex: { driver: "codex", enabled: true, config: {} } },
              projectSettingsOverrides: {},
            },
            providers: [
              {
                instanceId: model.instanceId,
                driver: "codex",
                enabled: true,
                installed: true,
                status: signedIn ? "ready" : "error",
                auth: signedIn ? { status: "authenticated", email } : { status: "unauthenticated" },
                models: [{ slug: "test", name: "Test", isCustom: false }],
                slashCommands: [],
                skills: [],
              },
            ],
          },
        ],
      ]);
    return read(atom);
  });
  vi.spyOn(environmentThreadDetails, "quietThreadAtom").mockImplementation(
    (ref) => detail(ref.threadId) as never,
  );
  vi.spyOn(environmentThreadShells, "quietThreadShellAtom").mockReturnValue(shell as never);
  createThread.mockImplementation(async () => ({
    environmentId: local,
    threadId: ThreadId.make("saved-" + ++made),
  }));
  sendTurn.mockImplementation(async (ref, _text, context, install) => {
    const messageId = install!.messageId;
    const live = (turns.get(ref.threadId) ?? []).filter((turn) =>
      ["queued", "running"].includes(turn.status),
    );
    liveAtSend.push(live.map((turn) => turn.messageId));
    turns.set(ref.threadId, [
      ...(turns.get(ref.threadId) ?? []).filter((turn) => turn.messageId !== messageId),
      { messageId, status: "running", context },
    ]);
    publish(ref.threadId);
  });
  return {
    /** The turns still going in a chat each time a new one was sent to it. */
    liveAtSend,
    /** What the server shows for a chat, sent by an earlier window. */
    show(id: string, ...next: Turn[]) {
      turns.set(id, next);
      publish(id);
    },
    end(id: string, status = "completed") {
      turns.set(
        id,
        turns.get(id)!.map((turn) => (turn.status === "running" ? { ...turn, status } : turn)),
      );
      publish(id);
    },
    [Symbol.dispose]() {
      threadSelection.current = null;
      vi.useRealTimers();
      localStorage.clear();
    },
  };
}

function get(id: string) {
  const app = editors.find((entry) => entry.id === id)!;
  const install = startCatalogInstall(id, () => false, {});
  const done = acquire(app, { current: () => false, install });
  return { install, done };
}

/** The desktop asks this before a quit, and also before a close or a reload. */
function runningInstalls() {
  const names: string[] = [];
  window.dispatchEvent(new CustomEvent(CHECK_INSTALLS_EVENT, { detail: { names } }));
  return names;
}
function quitting(next: boolean) {
  window.dispatchEvent(new CustomEvent(QUITTING_EVENT, { detail: { quitting: next } }));
}
/** What the desktop does on Quit: it asks for running installs, then says the quit goes ahead. */
function quit() {
  const names = runningInstalls();
  quitting(true);
  return names;
}
const launcher = () => ({ router: {} as never, host: { currentConfig: () => null } as never });
const reopen = () => {
  quitting(false);
  return resumeInstalls(local, launcher);
};
/** The desktop's answers for an app that is not there yet and then finishes its download. */
function downloads(id: string, first?: Promise<object>) {
  let asked = 0;
  source.mockImplementation(async (request) => {
    if (request.action !== "editorInstall" || request.id !== id) return {};
    if (first && !asked++) return first;
    return { saved: true, editionUrl: `t3code://${id}.artcraft.invalid/`, activeVersion: "1.0" };
  });
}
function sent(index: number) {
  const [thread, , context, install] = sendTurn.mock.calls[index]!;
  return {
    thread: thread as ScopedThreadRef,
    record: context!.records[0]!,
    messageId: install!.messageId,
  };
}
const sentTo = () => sendTurn.mock.calls.map(([ref]) => ref.threadId);

function Notices({ id }: { id: string }) {
  const thread = { environmentId: local, threadId: ThreadId.make(id) };
  const shown = useHasPendingInstalls(thread);
  return (
    <GTProvider translations={{ en: {} }} locale="en">
      <TooltipProvider>{shown ? <PendingInstalls thread={thread} /> : <p>None</p>}</TooltipProvider>
    </GTProvider>
  );
}

it("continues an app in its own chat after quitting mid-download, without another choice", async () => {
  using agent = setup();
  const held = Promise.withResolvers<object>();
  downloads("opendaw", held.promise);
  const { done } = get("opendaw");
  await vi.waitFor(() => expect(savedInstalls()[0]?.messageId).toBeTruthy());
  const thread = sent(0).thread;
  const claimed = acquireFromChat(thread, "opendaw", "get", () => false);
  await vi.waitFor(() =>
    expect(source).toHaveBeenCalledWith(expect.objectContaining({ action: "editorInstall" })),
  );
  expect(quit()).toEqual(["openDAW"]);
  agent.end(thread.threadId, "cancelled");
  held.resolve({ setupIssue: "cancelled" });
  await Promise.all([claimed, done]);
  expect(savedInstalls()).toHaveLength(1);
  expect(isAppInstalled("opendaw")).toBe(false);

  await reopen();
  await vi.waitFor(() => expect(sendTurn).toHaveBeenCalledTimes(2));
  expect(createThread).toHaveBeenCalledOnce();
  expect(sentTo()).toEqual([thread.threadId, thread.threadId]);
  // The server reads the same choice from this turn, so it has nothing left to ask.
  expect(sent(1).record).toMatchObject({
    payload: {
      installAppId: "opendaw",
      installTool: "agent_native_app_get",
    },
  });
  const run = "run-" + sent(1).messageId;
  expect(await matchesInstallRun(thread, run)).toBe(true);
  expect(await acquireFromChat(thread, "excalidraw", "get", () => false)).toMatchObject({
    status: "unavailable",
  });
  expect(await acquireFromChat(thread, "opendaw", "get", () => false)).toMatchObject({
    installed: true,
  });
  expect(await acquireFromChat(thread, "opendaw", "get", () => false)).toMatchObject({
    status: "unavailable",
  });
  agent.end(thread.threadId);
  await vi.waitFor(() => expect(savedInstalls()).toEqual([]));
  await reopen();
  expect(sendTurn).toHaveBeenCalledTimes(2);
});

it("continues exactly the chosen mod after quitting mid-build", async () => {
  using agent = setup();
  const build = Promise.withResolvers<void>();
  const installed = new Set<string>();
  let hold = true;
  source.mockImplementation(async ({ action, ids }) => {
    if (action === "editorInstall")
      return { editionUrl: "t3code://excalidraw.artcraft.invalid/", activeVersion: "1.0" };
    if (action === "reviewedInstall") {
      if (hold) await build.promise;
      else installed.add(ids[0]);
    }
    if (!action.startsWith("reviewed")) return {};
    const items = ["one", "two"].map((name) => ({
      id: "excalidraw:" + name,
      appId: "excalidraw",
      name,
      description: name,
      installed: installed.has("excalidraw:" + name),
      canUndo: false,
      phase: installed.has("excalidraw:" + name) ? "installed" : "idle",
    }));
    return { reviewedStatus: { items, busy: false, canRetry: false, hostRecovery: true } };
  });
  const thread = { environmentId: local, threadId: ThreadId.make("mod-chat") };
  writeSavedInstall({
    ...thread,
    id: "mod",
    appId: "excalidraw",
    modId: "excalidraw:one",
    name: "one",
    revision: revision("excalidraw", "excalidraw:one"),
    createdAt: now,
    resumes: 0,
  });
  const install = (mod: string) =>
    claimModTool(thread, {
      operation: "appControl",
      action: "installMod",
      app: "excalidraw",
      mods: ["excalidraw:" + mod],
    });
  await reviewedModsForAgent.read();
  await reopen();
  await vi.waitFor(() => expect(sendTurn).toHaveBeenCalledOnce());
  expect(quit()).toEqual(["one"]);
  const first = install("one");
  await vi.waitFor(() =>
    expect(source).toHaveBeenCalledWith(expect.objectContaining({ action: "reviewedInstall" })),
  );
  agent.end(thread.threadId, "cancelled");
  build.resolve();
  await first;
  await vi.waitFor(() => expect(savedInstalls()[0]?.resumes).toBe(1));

  hold = false;
  await vi.waitFor(() => expect(hasPendingGets("excalidraw")).toBe(false));
  await reopen();
  await vi.waitFor(() => expect(sendTurn).toHaveBeenCalledTimes(2));
  expect(sent(1).record).toMatchObject({
    payload: {
      installAppId: "excalidraw",
      installTool: "app_install_mod",
      installMods: ["excalidraw:one"],
    },
  });
  expect(await install("two")).toMatchObject({ status: "unavailable" });
  expect(await install("one")).toMatchObject({ status: "ok" });
  agent.end(thread.threadId);
  await vi.waitFor(() => expect(savedInstalls()).toEqual([]));
  expect([...installed]).toEqual(["excalidraw:one"]);
});

function save(id: string, change: Partial<ReturnType<typeof savedInstalls>[number]> = {}) {
  writeSavedInstall({
    id: "row-" + id,
    environmentId: local,
    threadId: ThreadId.make("chat-" + id),
    appId: id,
    name: editors.find((app) => app.id === id)!.name,
    revision: revision(id),
    createdAt: now,
    resumes: 0,
    ...change,
  });
}

it("only reports an install that finished just before the end", async () => {
  using agent = setup();
  downloads("opendaw");
  if (!isAppInstalled("opendaw")) {
    const { done } = get("opendaw");
    await vi.waitFor(() => expect(savedInstalls()[0]?.messageId).toBeTruthy());
    const thread = sent(0).thread;
    await acquireFromChat(thread, "opendaw", "get", () => false);
    agent.end(thread.threadId);
    await done;
    await vi.waitFor(() => expect(savedInstalls()).toEqual([]));
    sendTurn.mockClear();
  }
  expect(isAppInstalled("opendaw")).toBe(true);
  save("opendaw");
  await reopen();
  expect(sendTurn).not.toHaveBeenCalled();
  await using screen = await render(<Notices id="chat-opendaw" />);
  await expect.element(screen.getByText("openDAW is installed.")).toBeVisible();
  await screen.getByRole("button", { name: "Dismiss" }).click();
  await expect.element(screen.getByText("None")).toBeVisible();
  expect(savedInstalls()).toEqual([]);
});

it("continues two installs at once, each in its own chat", async () => {
  using agent = setup();
  source.mockImplementation(async ({ action, id }) =>
    action === "editorInstall"
      ? { editionUrl: `t3code://${id}.artcraft.invalid/`, activeVersion: "1.0" }
      : {},
  );
  save("openpencil");
  save("opendesign");
  await reopen();
  await vi.waitFor(() => expect(sendTurn).toHaveBeenCalledTimes(2));
  expect(sentTo().toSorted()).toEqual(["chat-opendesign", "chat-openpencil"]);
  for (const id of ["opendesign", "openpencil"]) {
    const thread = { environmentId: local, threadId: ThreadId.make("chat-" + id) };
    expect(await acquireFromChat(thread, id, "get", () => false)).toMatchObject({
      installed: true,
    });
    agent.end("chat-" + id);
  }
  await vi.waitFor(() => expect(savedInstalls()).toEqual([]));
});

it.each([
  ["expired", { createdAt: 0 }, "because too much time passed"],
  ["changed", { revision: "another version" }, "because it changed since you chose Get"],
  ["not known exactly", { revision: undefined }, "because Agent-Native closed"],
  ["resumed too often", { resumes: 3 }, "because Agent-Native closed"],
])("does not continue a choice that is %s, and says why", async (_case, change, reason) => {
  using _agent = setup();
  save("posthog", change);
  await reopen();
  expect(sendTurn).not.toHaveBeenCalled();
  expect(source).not.toHaveBeenCalled();
  await using screen = await render(<Notices id="chat-posthog" />);
  await expect.element(screen.getByText(reason, { exact: false })).toBeVisible();
  await reopen();
  expect(sendTurn).not.toHaveBeenCalled();
});

it("keeps a Get cancelled that the person cancelled before quitting", async () => {
  using _agent = setup();
  downloads("posthog");
  const { install, done } = get("posthog");
  await vi.waitFor(() => expect(savedInstalls()[0]?.messageId).toBeTruthy());
  install.cancel();
  await done;
  quit();
  expect(savedInstalls()).toEqual([]);
  await reopen();
  expect(sendTurn).toHaveBeenCalledOnce();
});

it("follows a turn that outlived its window instead of sending a second one", async () => {
  using agent = setup();
  downloads("posthog");
  const { done } = get("posthog");
  await vi.waitFor(() => expect(savedInstalls()[0]?.messageId).toBeTruthy());
  const [row] = savedInstalls();
  const thread = { environmentId: local, threadId: row!.threadId };
  const [first] = sendTurn.mock.calls;
  // Drop this window's session, as a reload does, and leave the server's run alone.
  quit();
  agent.end(thread.threadId, "cancelled");
  await done;
  await sendTurn.getMockImplementation()!(...first!);
  sendTurn.mockClear();
  // Its lock comes free a moment after the window lets go.
  await vi.waitFor(async () => expect((await navigator.locks.query()).held).toEqual([]));
  await reopen();
  expect(savedInstalls()[0]).toMatchObject({ messageId: row!.messageId, resumes: 1 });
  expect(await matchesInstallRun(thread, "run-" + row!.messageId)).toBe(true);
  expect(await acquireFromChat(thread, "posthog", "get", () => false)).toMatchObject({
    installed: true,
  });
  agent.end(thread.threadId);
  await vi.waitFor(() => expect(savedInstalls()).toEqual([]));
  expect(sendTurn).not.toHaveBeenCalled();
});

const chat = (id: string) => ({ environmentId: local, threadId: ThreadId.make("chat-" + id) });
const outcome = (id: string) => savedInstalls().find((row) => row.id === "row-" + id)?.ended;

it("saves the exact build and patch the desktop names at Get", async () => {
  using _agent = setup();
  downloads("squoosh");
  const { install, done } = get("squoosh");
  await vi.waitFor(() => expect(savedInstalls()[0]?.revision).toBe(revision("squoosh")));
  install.cancel();
  await done;
});

it("does not continue the same mod with a new patch", async () => {
  using _agent = setup();
  save("excalidraw", {
    modId: "excalidraw:one",
    revision: revision("excalidraw", "excalidraw:one"),
  });
  pinned.answer.mockResolvedValue({ installRevision: "excalidraw excalidraw:one patch 2" });
  await reopen();
  expect(pinned.answer).toHaveBeenCalledWith(
    expect.objectContaining({ id: "excalidraw", ids: ["excalidraw:one"] }),
  );
  expect(sendTurn).not.toHaveBeenCalled();
  expect(outcome("excalidraw")).toBe("changed");
});

it("stops when the desktop cannot say what it would install", async () => {
  using _agent = setup();
  save("squoosh");
  pinned.answer.mockRejectedValue(new Error("Unknown action."));
  await reopen();
  expect(sendTurn).not.toHaveBeenCalled();
  expect(outcome("squoosh")).toBe("stopped");
});

it("checks the build again when the continued install starts", async () => {
  using _agent = setup();
  downloads("squoosh");
  save("squoosh");
  await reopen();
  await vi.waitFor(() => expect(sendTurn).toHaveBeenCalledOnce());
  pinned.answer.mockResolvedValue({ installRevision: "squoosh  patch 2" });
  expect(await acquireFromChat(chat("squoosh"), "squoosh", "get", () => false)).not.toMatchObject({
    installed: true,
  });
  await vi.waitFor(() => expect(outcome("squoosh")).toBe("changed"));
  expect(source).not.toHaveBeenCalledWith(expect.objectContaining({ action: "editorInstall" }));
});

/** A second window of the app, with its own copy of the module and the same storage and locks. */
async function secondWindow() {
  const frame = document.createElement("iframe");
  document.body.append(frame);
  const view = frame.contentWindow as Window & typeof globalThis;
  const load = new view.Function("url", "return import(url)") as (
    url: string,
  ) => Promise<typeof import("./savedInstalls")>;
  const installs = await load(new URL("./savedInstalls.ts", import.meta.url).href);
  return { installs, [Symbol.dispose]: () => frame.remove() };
}

it.each(["finished", "cancelled", "ended with a notice"])(
  "does not continue a Get another window has just %s",
  async (how) => {
    using agent = setup();
    using other = await secondWindow();
    expect(other.installs).not.toBe(await import("./savedInstalls"));
    const held = (await other.installs.saveInstall(
      { appId: "squoosh", modId: undefined, name: "Squoosh" },
      chat("squoosh"),
    ))!;
    held.record = {
      ...held.record,
      messageId: "earlier" as MessageId,
      revision: revision("squoosh"),
    };
    other.installs.writeSavedInstall(held.record);
    agent.show("chat-squoosh", {
      messageId: "earlier",
      status: how === "finished" ? "completed" : "interrupted",
      context: undefined,
    });
    await vi.waitFor(() => expect(savedInstalls()[0]?.messageId).toBe("earlier"));
    // This window has read the Get and is on its way to the lock when the other one lets go.
    const resumed = reopen();
    if (how === "ended with a notice")
      other.installs.writeSavedInstall({ ...held.record, ended: "stopped" });
    else other.installs.forgetSavedInstall(held.record.id);
    held.release();
    await resumed;
    await reopen();
    expect(sendTurn).not.toHaveBeenCalled();
    // And its list follows without a restart.
    await vi.waitFor(() =>
      expect(savedInstalls().map((row) => row.ended)).toEqual(
        how === "ended with a notice" ? ["stopped"] : [],
      ),
    );
  },
);

/** Ends a continued install, so the next test does not join it. */
async function stop(agent: ReturnType<typeof setup>, id: string) {
  agent.end("chat-" + id, "interrupted");
  await vi.waitFor(() => expect(runningInstalls()).toEqual([]));
  expect(savedInstalls()).toEqual([]);
}

const carried = (id: string, mods?: string[]): Turn["context"] => ({
  version: 1,
  records: [
    {
      version: 1,
      id: "context",
      kind: "app-view",
      label: id,
      payload: {
        mod: true,
        installAppId: id,
        installTool: mods ? "app_install_mod" : "agent_native_app_get",
        ...(mods && { installMods: mods }),
      },
    },
  ],
});

it("keeps a Get that waits for AI, without holding up a quit", async () => {
  using agent = setup();
  downloads("squoosh");
  const { install, done } = get("squoosh");
  await vi.waitFor(() => expect(savedInstalls()[0]?.messageId).toBeTruthy());
  await vi.waitFor(() => expect(sendTurn).toHaveBeenCalledOnce());
  expect(runningInstalls()).toHaveLength(1);
  signedIn = false;
  agent.end(sentTo()[0]!, "failed");
  await vi.waitFor(() => expect(runningInstalls()).toEqual([]));
  expect(quit()).toEqual([]);
  expect(savedInstalls()).toMatchObject([{ needsAI: true }]);
  install.cancel();
  await done;
});

it("asks for AI again after a restart and then continues the same Get", async () => {
  using agent = setup();
  signedIn = false;
  agent.show("chat-squoosh", {
    messageId: "refused",
    status: "failed",
    context: carried("squoosh"),
  });
  save("squoosh", { messageId: "refused" as MessageId });
  // The refused turn's raw error stays out of the chat.
  const refused = { type: "user_message", messageId: "refused" } as Parameters<
    typeof installFailureShown
  >[2];
  const errorShown = () =>
    installFailureShown(
      sessionForThread(chat("squoosh"))?.snapshot,
      savedInstalls(),
      refused,
      () => true,
    );
  expect(errorShown()).toBe(false);
  await reopen();
  await using screen = await render(<Notices id="chat-squoosh" />);
  const connect = screen.getByRole("button", { name: "Connect AI" });
  await expect.element(connect).toBeVisible();
  expect(sendTurn).not.toHaveBeenCalled();
  expect(runningInstalls()).toEqual([]);
  signedIn = true;
  await connect.click();
  await vi.waitFor(() => expect(sentTo()).toEqual(["chat-squoosh"]));
  // Nor does it come back once the saved Get names the new turn.
  expect(savedInstalls()[0]?.messageId).toBe(sent(0).messageId);
  expect(errorShown()).toBe(false);
  await stop(agent, "squoosh");
});

it("still asks before a quit that would lose a Get waiting for AI", async () => {
  using _agent = setup();
  signedIn = false;
  save("squoosh", { resumes: 2 });
  await reopen();
  await using screen = await render(<Notices id="chat-squoosh" />);
  await expect.element(screen.getByRole("button", { name: "Connect AI" })).toBeVisible();
  // This was its last restart.
  expect(runningInstalls()).toEqual(["Squoosh"]);
  await screen.getByRole("button", { name: "Cancel Squoosh" }).click();
  await vi.waitFor(() => expect(savedInstalls()).toEqual([]));
});

it("leaves the account to the person if the Get already waited for that choice", async () => {
  using _agent = setup();
  save("squoosh", { needsAI: true });
  await reopen();
  await using screen = await render(<Notices id="chat-squoosh" />);
  await expect.element(screen.getByRole("button", { name: "Connect AI" })).toBeVisible();
  // A Get added now waits for the same choice.
  const added = startAppInstall("squoosh", () => false, { modId: "added", name: "Added" });
  await vi.waitFor(() => expect(savedInstalls().map((row) => row.needsAI)).toEqual([true, true]));
  await screen.getByRole("button", { name: "Cancel Squoosh" }).click();
  expect(sendTurn).not.toHaveBeenCalled();
  added.cancel();
  await vi.waitFor(() => expect(savedInstalls()).toEqual([]));
});

it("ends a Get that waits for AI when its hour is over, and lets go of it", async () => {
  using _agent = setup();
  signedIn = false;
  save("squoosh", { createdAt: now - 60 * 60_000 + 1_000 });
  await reopen();
  // Neither an open picker nor a newer Get behind it keeps the old one.
  await using screen = await render(<Notices id="chat-squoosh" />);
  await screen.getByRole("button", { name: "Connect AI" }).click();
  await vi.waitFor(() => expect(savedInstalls()[0]?.needsAI).toBe(true));
  const newer = startAppInstall("squoosh", () => false, { modId: "newer", name: "Newer" });
  vi.setSystemTime(now + 2_000);
  await vi.waitFor(() => expect(outcome("squoosh")).toBe("expired"), { timeout: 5_000 });
  expect(newer.signal.aborted).toBe(false);
  newer.cancel();
  await vi.waitFor(async () => expect((await navigator.locks.query()).held).toEqual([]));
  expect(sendTurn).not.toHaveBeenCalled();
});

it("replaces a held turn only once the server has withdrawn it", async () => {
  using agent = setup();
  const turn = { messageId: "held", context: carried("squoosh"), queueHeld: true };
  agent.show("chat-squoosh", { ...turn, status: "queued" });
  save("squoosh", { messageId: "held" as MessageId });
  await reopen();
  await vi.waitFor(() =>
    expect(cancelRun).toHaveBeenCalledWith(expect.anything(), {
      environmentId: local,
      input: { threadId: "chat-squoosh", runId: "run-held" },
    }),
  );
  // The command was accepted, but the chat still shows the turn.
  expect(sendTurn).not.toHaveBeenCalled();
  agent.show("chat-squoosh", { ...turn, status: "cancelled" });
  await vi.waitFor(() => expect(sendTurn).toHaveBeenCalledOnce());
  expect(agent.liveAtSend).toEqual([[]]);
  await stop(agent, "squoosh");
});

it("sends nothing when the held turn cannot be withdrawn, and says it stopped", async () => {
  using agent = setup();
  cancelRun.mockReturnValue(Effect.fail(new Error("refused") as never));
  agent.show("chat-squoosh", {
    messageId: "held",
    status: "queued",
    context: carried("squoosh"),
    queueHeld: true,
  });
  save("squoosh", { messageId: "held" as MessageId });
  await reopen();
  await vi.waitFor(() => expect(outcome("squoosh")).toBe("stopped"), { timeout: 8_000 });
  expect(sendTurn).not.toHaveBeenCalled();
});

it("lets a running turn for more than this mod end before it sends another", async () => {
  using agent = setup();
  source.mockImplementation(async ({ action }) =>
    action.startsWith("reviewed")
      ? {
          reviewedStatus: {
            items: ["one", "two"].map((name) => ({
              id: "excalidraw:" + name,
              appId: "excalidraw",
              name,
              description: name,
              installed: name === "two",
              canUndo: false,
              phase: name === "two" ? "installed" : "idle",
            })),
            busy: false,
            canRetry: false,
            hostRecovery: true,
          },
        }
      : {},
  );
  const turn = {
    messageId: "both",
    context: carried("excalidraw", ["excalidraw:one", "excalidraw:two"]),
  };
  agent.show("chat-excalidraw", { ...turn, status: "running" });
  save("excalidraw", {
    modId: "excalidraw:one",
    name: "one",
    revision: revision("excalidraw", "excalidraw:one"),
    messageId: "both" as MessageId,
  });
  await reopen();
  await vi.waitFor(() => expect(runningInstalls()).toEqual(["one"]));
  expect(sendTurn).not.toHaveBeenCalled();
  agent.show("chat-excalidraw", { ...turn, status: "completed" });
  await vi.waitFor(() => expect(sendTurn).toHaveBeenCalledOnce());
  expect(agent.liveAtSend).toEqual([[]]);
  expect(sent(0).record).toMatchObject({ payload: { installMods: ["excalidraw:one"] } });
  await stop(agent, "excalidraw");
});

const HOUR = 60 * 60_000;
/** Which app downloads the desktop was asked for since `mods`. */
const downloading: string[] = [];

/**
 * Mods the desktop lists for an app. `install` runs once for each install it is asked for, and the
 * app's own download ends with `download`.
 */
function mods(
  names: string[],
  install: (id: string) => Promise<void>,
  app = "excalidraw",
  download = Promise.resolve(),
) {
  const installed = new Set<string>();
  const asked: string[] = [];
  downloading.length = 0;
  source.mockImplementation(async ({ action, ids }) => {
    if (["editorStock", "editorInstall", "open"].includes(action)) {
      downloading.push(action);
      await download;
      const editionUrl = `t3code://${app}.artcraft.invalid/`;
      return { saved: true, editionUrl, activeVersion: "1.0", version: "1.0" };
    }
    if (action === "reviewedInstall")
      for (const id of ids) {
        asked.push(id);
        await install(id);
        installed.add(id);
      }
    if (!action.startsWith("reviewed")) return {};
    const items = names.map((name) => ({
      id: `${app}:${name}`,
      appId: app,
      name,
      description: name,
      installed: installed.has(`${app}:${name}`),
      canUndo: false,
      canBatch: app !== "excalidraw",
      phase: installed.has(`${app}:${name}`) ? "installed" : "idle",
    }));
    return { reviewedStatus: { items, busy: false, canRetry: false, hostRecovery: true } };
  });
  return asked;
}
const savedMod = (name: string, change: Partial<SavedInstall> = {}, app = "excalidraw") =>
  save(app, {
    id: "row-" + name,
    modId: `${app}:${name}`,
    name,
    revision: revision(app, `${app}:${name}`),
    ...change,
  });
const askFor = (app: string, ...names: string[]) =>
  claimModTool(chat(app), {
    operation: "appControl",
    action: "installMod",
    app,
    mods: names.map((name) => `${app}:${name}`),
  });
/** The next test must not queue behind this one's turns or find a lock taken. */
async function settled() {
  await vi.waitFor(() => expect(runningInstalls()).toEqual([]));
  await vi.waitFor(async () => expect((await navigator.locks.query()).held).toEqual([]));
}

it("sends nothing when the hour ends while it waits for an earlier turn", async () => {
  using agent = setup();
  const asked = mods(["three", "four"], async () => {});
  const turn = {
    messageId: "both",
    context: carried("excalidraw", ["excalidraw:three", "excalidraw:four"]),
  };
  agent.show("chat-excalidraw", { ...turn, status: "running" });
  savedMod("three", { messageId: "both" as MessageId, createdAt: now - HOUR + 1_000 });
  await reviewedModsForAgent.read();
  await reopen();
  await vi.waitFor(() => expect(runningInstalls()).toEqual(["three"]));
  vi.setSystemTime(now + 2_000);
  agent.show("chat-excalidraw", { ...turn, status: "completed" });
  await vi.waitFor(() => expect(outcome("three")).toBe("expired"));
  expect(sendTurn).not.toHaveBeenCalled();
  expect(asked).toEqual([]);
  await using screen = await render(<Notices id="chat-excalidraw" />);
  await expect
    .element(screen.getByText("because too much time passed", { exact: false }))
    .toBeVisible();
});

it("lets a running mod finish when the hour ends, but does not start the next one", async () => {
  using agent = setup();
  const build = Promise.withResolvers<void>();
  const asked = mods(["five", "six"], () => build.promise);
  savedMod("five", { createdAt: now - HOUR + 1_000 });
  savedMod("six", { createdAt: now - HOUR + 1_001 });
  await reviewedModsForAgent.read();
  const resumed = reopen();
  await vi.waitFor(() => expect(sendTurn).toHaveBeenCalledOnce());
  const first = askFor("excalidraw", "five");
  await vi.waitFor(() => expect(asked).toEqual(["excalidraw:five"]));
  await resumed;
  vi.setSystemTime(now + 2_000);
  build.resolve();
  expect(await first).toMatchObject({ status: "ok" });
  agent.end("chat-excalidraw");
  await vi.waitFor(() => expect(outcome("six")).toBe("expired"));
  expect(outcome("five")).toBeUndefined();
  expect(asked).toEqual(["excalidraw:five"]);
  expect(sendTurn).toHaveBeenCalledOnce();
});

it("does not start an install the chat asks for after the hour", async () => {
  using agent = setup();
  downloads("squoosh");
  save("squoosh", { createdAt: now - HOUR + 1_000 });
  await reopen();
  await vi.waitFor(() => expect(sendTurn).toHaveBeenCalledOnce());
  vi.setSystemTime(now + 2_000);
  expect(await acquireFromChat(chat("squoosh"), "squoosh", "get", () => false)).not.toMatchObject({
    installed: true,
  });
  await vi.waitFor(() => expect(outcome("squoosh")).toBe("expired"));
  expect(source).not.toHaveBeenCalledWith(expect.objectContaining({ action: "editorInstall" }));
  agent.end("chat-squoosh", "interrupted");
  await settled();
});

it("does not add a mod when the hour ends while its app downloads", async () => {
  using agent = setup();
  const download = Promise.withResolvers<void>();
  const asked = mods(["seven"], async () => {}, "univer", download.promise);
  savedMod("seven", { createdAt: now - HOUR + 1_000 }, "univer");
  await reviewedModsForAgent.read();
  await reopen();
  await vi.waitFor(() => expect(sendTurn).toHaveBeenCalledOnce());
  const claimed = askFor("univer", "seven");
  await vi.waitFor(() => expect(downloading).not.toEqual([]));
  vi.setSystemTime(now + 2_000);
  download.resolve();
  expect(await claimed).not.toMatchObject({ status: "ok" });
  agent.end("chat-univer", "interrupted");
  await vi.waitFor(() => expect(outcome("seven")).toBe("expired"));
  expect(isAppInstalled("univer")).toBe(true);
  expect(asked).toEqual([]);
  await using screen = await render(<Notices id="chat-univer" />);
  await expect
    .element(screen.getByText("because too much time passed", { exact: false }))
    .toBeVisible();
  await settled();
});

it("does not switch on an app's own mod when the hour ends while the app downloads", async () => {
  using agent = setup();
  const download = Promise.withResolvers<void>();
  mods([], async () => {}, "open-webui", download.promise);
  save("open-webui", {
    modId: "compare-answers",
    name: "Compare answers",
    revision: revision("open-webui", "compare-answers"),
    createdAt: now - HOUR + 1_000,
  });
  await reopen();
  await vi.waitFor(() => expect(sendTurn).toHaveBeenCalledOnce());
  const claimed = claimModTool(chat("open-webui"), {
    operation: "appControl",
    action: "installMod",
    app: "open-webui",
    mods: ["compare-answers"],
  });
  await vi.waitFor(() => expect(downloading).not.toEqual([]));
  vi.setSystemTime(now + 2_000);
  download.resolve();
  expect(await claimed).not.toMatchObject({ status: "ok" });
  agent.end("chat-open-webui", "interrupted");
  await vi.waitFor(() => expect(outcome("open-webui")).toBe("expired"));
  expect(source).not.toHaveBeenCalledWith(expect.objectContaining({ action: "localWebSetMod" }));
  await settled();
});

it("sends no second request after the hour when the first reply did not install it", async () => {
  using agent = setup();
  downloads("squoosh");
  save("squoosh", { createdAt: now - HOUR + 1_000 });
  await reopen();
  await vi.waitFor(() => expect(sendTurn).toHaveBeenCalledOnce());
  vi.setSystemTime(now + 2_000);
  const { messageId } = sent(0);
  agent.show("chat-squoosh", {
    messageId,
    status: "completed",
    context: carried("squoosh"),
    said: "I could not find that app.",
  });
  await vi.waitFor(() => expect(outcome("squoosh")).toBe("expired"));
  expect(sendTurn).toHaveBeenCalledOnce();
  await settled();
});

it("still installs the mods in time when another one's hour ends while they wait", async () => {
  using agent = setup();
  const asked = mods(["eight", "nine", "ten"], async () => {}, "pireel");
  save("pireel");
  await reviewedModsForAgent.read();
  await reopen();
  await vi.waitFor(() => expect(sendTurn).toHaveBeenCalledOnce());
  // All three wait for the app, so one request will ask for them together.
  savedMod("eight", { createdAt: now - HOUR + 1_000 }, "pireel");
  savedMod("nine", { createdAt: now - 2 }, "pireel");
  savedMod("ten", { createdAt: now - 1 }, "pireel");
  await reopen();
  await vi.waitFor(() => expect(runningInstalls()).toHaveLength(4));
  vi.setSystemTime(now + 2_000);
  expect(await acquireFromChat(chat("pireel"), "pireel", "get", () => false)).toMatchObject({
    installed: true,
  });
  agent.end("chat-pireel");
  await vi.waitFor(() => expect(sendTurn).toHaveBeenCalledTimes(2));
  expect(sent(1).record).toMatchObject({
    payload: { installMods: ["pireel:nine", "pireel:ten"] },
  });
  await vi.waitFor(() => expect(outcome("eight")).toBe("expired"));
  expect(await askFor("pireel", "nine", "ten")).toMatchObject({ status: "ok" });
  agent.end("chat-pireel");
  await settled();
  expect(asked.toSorted()).toEqual(["pireel:nine", "pireel:ten"]);
  expect(sendTurn).toHaveBeenCalledTimes(2);
});

it.each([
  ["a close or reload that only asked", () => void runningInstalls()],
  [
    "a quit that did not go through",
    () => {
      quit();
      quitting(false);
    },
  ],
])("forgets a Get the person stops after %s", async (_case, before) => {
  using agent = setup();
  downloads("squoosh");
  const { done } = get("squoosh");
  await vi.waitFor(() => expect(savedInstalls()[0]?.messageId).toBeTruthy());
  await vi.waitFor(() => expect(sendTurn).toHaveBeenCalledOnce());
  before();
  agent.end(sent(0).thread.threadId, "interrupted");
  await done;
  expect(savedInstalls()).toEqual([]);
  await reopen();
  expect(sendTurn).toHaveBeenCalledOnce();
});

it("still runs the third and last attempt just inside the hour", async () => {
  using agent = setup();
  downloads("squoosh");
  save("squoosh", { resumes: 2, createdAt: now - HOUR + 1_000 });
  await reopen();
  await vi.waitFor(() => expect(sendTurn).toHaveBeenCalledOnce());
  expect(savedInstalls()[0]?.resumes).toBe(3);
  const [record] = savedInstalls();
  expect(await stillChosen({ record: record!, release: () => {} })).toBe(true);
  expect(await acquireFromChat(chat("squoosh"), "squoosh", "get", () => false)).toMatchObject({
    installed: true,
  });
  agent.end("chat-squoosh");
  await vi.waitFor(() => expect(savedInstalls()).toEqual([]));
});

/** The server's queue: one turn runs, and once one is held every later install waits behind it. */
function queue(agent: ReturnType<typeof setup>, id: string, ...first: Turn[]) {
  let turns = first;
  const update = (next: Turn[]) => agent.show(id, ...(turns = next));
  const change = (messageId: string, next: Partial<Turn>) =>
    update(turns.map((turn) => (turn.messageId === messageId ? { ...turn, ...next } : turn)));
  const running = () => turns.find((turn) => turn.status === "running")!;
  update(first);
  sendTurn.mockImplementation(async (_ref, _text, context, install) => {
    const live = turns.filter((turn) => ["queued", "running"].includes(turn.status));
    update([
      ...turns,
      {
        messageId: install!.messageId,
        status: live.length ? "queued" : "running",
        queueHeld: live.some((turn) => turn.queueHeld),
        context,
      },
    ]);
  });
  // Like the server, it only takes back a turn that is still queued.
  const cancel = (runId: string) =>
    Effect.suspend(() => {
      const turn = turns.find((entry) => "run-" + entry.messageId === runId);
      if (turn?.status !== "queued") return Effect.fail(new Error("not queued") as never);
      change(turn.messageId, { status: "cancelled" });
      return Effect.succeed({ sequence: 1 } as never);
    });
  cancelRun.mockImplementation((_registry, { input }) => cancel(input.runId));
  return {
    change,
    cancel,
    /** The running turn is refused for its sign-in, which holds the ones behind it. */
    refuse: () =>
      update(
        turns.map((turn) =>
          turn.status === "running"
            ? { ...turn, status: "failed", error: "api_error_401" }
            : { ...turn, queueHeld: turn.status === "queued" },
        ),
      ),
    /** The running turn ends, and the next one that is not held starts. */
    finish() {
      change(running().messageId, { status: "completed" });
      const next = turns.find((turn) => turn.status === "queued" && !turn.queueHeld);
      if (next) change(next.messageId, { status: "running" });
    },
    /** The mods each turn still going carries, in order. */
    live: () =>
      turns
        .filter((turn) => ["queued", "running"].includes(turn.status))
        .map(({ status, queueHeld, context }) => [
          (context as ReturnType<typeof carriedMods>).records[0]!.payload.installMods!.join(),
          queueHeld ? "held" : status,
        ]),
  };
}
const carriedMods = (mod: string) =>
  carried("squoosh", [mod]) as { records: { payload: { installMods?: string[] } }[] };

/** Two mods picked together, for a sign-in that is refused while it still looks connected. */
async function refusedPair(agent: ReturnType<typeof setup>, recheckFindsIt = true) {
  const thread = { environmentId: local, threadId: ThreadId.make("saved-" + (made + 1)) };
  const server = queue(agent, thread.threadId);
  refresh.mockImplementation(() =>
    Effect.sync(() => {
      if (recheckFindsIt) signedIn = false;
      return { providers: [] } as never;
    }),
  );
  const installs = ["first", "second"].map((modId) =>
    startAppInstall("squoosh", () => false, { modId, name: modId, nativeMod: true }),
  );
  const turns = installs.map((install) => install.run());
  await vi.waitFor(() =>
    expect(server.live()).toEqual([
      ["first", "running"],
      ["second", "queued"],
    ]),
  );
  await vi.waitFor(() => expect(savedInstalls().every((entry) => entry.revision)).toBe(true));
  const item = (modId: string) =>
    sessionForThread(thread)!.items.find((entry) => entry.modId === modId)!;
  return {
    server,
    thread,
    installs,
    turns,
    item,
    async connect(modId: string) {
      await vi.waitFor(() => expect(item(modId).proceed).toBeTruthy());
      item(modId).proceed!();
      await vi.waitFor(() => expect(readConnectAi()).toBeTruthy());
      signedIn = true;
      completeConnectAi("chatgpt", model);
    },
    async [Symbol.asyncDispose]() {
      for (const install of installs) install.cancel();
      await Promise.all(turns);
    },
  };
}

it.each(["first", "second"])(
  "installs a refused mod and the one queued behind it in click order, connecting through the %s",
  async (row) => {
    using agent = setup();
    await using pair = await refusedPair(agent);
    const { server, thread, installs, turns, item } = pair;
    server.refuse();
    // Both offer Connect AI, and neither holds up a quit.
    await vi.waitFor(() => expect(item("first").proceed && item("second").proceed).toBeTruthy());
    expect(runningInstalls()).toEqual([]);
    await pair.connect(row);
    await vi.waitFor(() =>
      expect(server.live()).toEqual([
        ["first", "running"],
        ["second", "queued"],
      ]),
    );
    expect(claimInstallMod(thread, "squoosh", "second")).toBe(false);
    for (const [index, modId] of ["first", "second"].entries()) {
      expect(claimInstallMod(thread, "squoosh", modId)).toBe(true);
      server.finish();
      expect(await turns[index]).toBe(true);
      installs[index]!.finish("installed");
    }
    expect(server.live()).toEqual([]);
    expect(sendTurn).toHaveBeenCalledTimes(4);
    expect(savedInstalls()).toEqual([]);
  },
);

it("asks for AI when a refused account still counts as connected after a check", async () => {
  using agent = setup();
  await using pair = await refusedPair(agent, false);
  const { server, item } = pair;
  server.refuse();
  await vi.waitFor(() => expect(item("first").proceed && item("second").proceed).toBeTruthy(), {
    timeout: 5_000,
  });
  expect(sendTurn).toHaveBeenCalledTimes(2);
  await pair.connect("second");
  await vi.waitFor(() =>
    expect(server.live()).toEqual([
      ["first", "running"],
      ["second", "queued"],
    ]),
  );
});

it("does not send a mod again that the person took out of the queue first", async () => {
  using agent = setup();
  await using pair = await refusedPair(agent);
  const { server, turns, item } = pair;
  cancelRun.mockImplementation((_registry, { input }) =>
    // The person's cancel shows in the chat before ours is refused.
    Effect.andThen(server.cancel(input.runId), server.cancel(input.runId)),
  );
  server.refuse();
  expect(await turns[1]).toBe(false);
  expect(item("second").state).toBe("cancelled");
  await pair.connect("first");
  await vi.waitFor(() => expect(server.live()).toEqual([["first", "running"]]));
  expect(sendTurn).toHaveBeenCalledTimes(3);
});

it.each([
  { name: "installs a queued mod that Send now starts before it is taken back", turn: "installs" },
  { name: "sends it again in click order after a turn for the previous account", turn: "ends" },
  { name: "sends both again when the previous account is refused once more", turn: "is refused" },
])("$name", async ({ turn }) => {
  const same = turn === "installs";
  using agent = setup();
  await using pair = await refusedPair(agent);
  const { server, thread, item } = pair;
  cancelRun.mockReturnValueOnce(Effect.fail(new Error("offline") as never));
  const answer = Promise.withResolvers<void>();
  cancelRun.mockImplementationOnce((_registry, { input }) =>
    Effect.suspend(() => {
      server.change(input.runId.slice("run-".length), { status: "running", queueHeld: false });
      return Effect.andThen(
        Effect.promise(() => answer.promise),
        server.cancel(input.runId),
      );
    }),
  );
  server.refuse();
  if (!same) email = "two@example.com";
  await pair.connect("first");
  await vi.waitFor(() => expect(server.live()).toEqual([["second", "running"]]));
  expect(claimInstallMod(thread, "squoosh", "second")).toBe(same);
  // The first one still waits for the server's answer here, and must keep its place.
  if (turn === "ends") server.finish();
  answer.resolve();
  if (turn !== "ends")
    await vi.waitFor(() =>
      expect(server.live()).toEqual([
        ["second", "running"],
        ["first", "queued"],
      ]),
    );
  if (same) return expect(item("second").state).toBe("installing");
  if (turn === "is refused") server.refuse();
  await vi.waitFor(() =>
    expect(server.live()).toEqual([
      ["first", "running"],
      ["second", "queued"],
    ]),
  );
  // The account chosen a moment ago is not asked for again.
  expect(readConnectAi()).toBeNull();
  expect(refresh).toHaveBeenCalledOnce();
});

it.each([
  { name: "keeps a third mod behind one Send now started for the previous account", late: false },
  { name: "keeps a mod picked after the account change behind that one too", late: true },
])("$name", async ({ late }) => {
  using agent = setup();
  await using pair = await refusedPair(agent);
  const { server } = pair;
  let third: ReturnType<typeof startAppInstall> | undefined;
  let turn: Promise<boolean> | undefined;
  const pick = () => {
    third = startAppInstall("squoosh", () => false, {
      modId: "third",
      name: "third",
      nativeMod: true,
    });
    turn = third.run();
  };
  try {
    if (!late) {
      pick();
      await vi.waitFor(() => expect(server.live()).toHaveLength(3));
    }
    const [, second] = sendTurn.mock.calls.map((call) => call[3]!.messageId);
    let tries = 0;
    cancelRun.mockImplementation((_registry, { input: { runId } }) =>
      Effect.suspend(() => {
        if (runId !== "run-" + second) return server.cancel(runId);
        if (tries++) server.change(second!, { status: "running", queueHeld: false });
        return Effect.fail(new Error("offline") as never);
      }),
    );
    server.refuse();
    email = "two@example.com";
    await pair.connect("first");
    await vi.waitFor(() =>
      expect(server.live()).toEqual([
        ["second", "running"],
        ["first", "queued"],
      ]),
    );
    if (late) {
      pick();
      await vi.waitFor(() => expect(savedInstalls().filter((row) => row.revision)).toHaveLength(3));
    }
    server.finish();
    await vi.waitFor(() =>
      expect(server.live()).toEqual([
        ["first", "running"],
        ["second", "queued"],
        ["third", "queued"],
      ]),
    );
  } finally {
    third?.cancel();
    await turn;
  }
});

it("says a refused mod stopped when the queue behind it cannot be cleared", async () => {
  using agent = setup();
  await using pair = await refusedPair(agent);
  const { server, turns } = pair;
  cancelRun.mockImplementation(() => Effect.fail(new Error("offline") as never));
  server.refuse();
  await pair.connect("first");
  expect(await turns[0]).toBe(false);
  // A restart reads this, so it does not start the mod again on its own.
  expect(savedInstalls().find((row) => row.modId === "first")?.ended).toBe("stopped");
  expect(server.live()).toEqual([["second", "held"]]);
  expect(sendTurn).toHaveBeenCalledTimes(2);
});

it.each([
  { name: "continues every mod a restart finds held in the queue, in click order", taken: false },
  { name: "leaves out a held mod the person cancels as a restart continues it", taken: true },
])("$name", async ({ taken }) => {
  using agent = setup();
  const mods = localWebModListings
    .filter((mod) => mod.appId === "mermaid")
    .slice(0, 2)
    .map((mod) => mod.id);
  expect(mods).toHaveLength(2);
  // The second one's turn was queued first, and the first one's retry was held behind it.
  const server = queue(
    agent,
    "chat-mermaid",
    ...[mods[1]!, mods[0]!].map((mod) => ({
      messageId: mod,
      status: "queued",
      queueHeld: true,
      context: carriedMods(mod),
    })),
  );
  for (const [index, mod] of mods.entries())
    save("mermaid", {
      id: "row-" + mod,
      modId: mod,
      name: mod,
      revision: revision("mermaid", mod),
      messageId: mod as MessageId,
      createdAt: now + index,
    });
  vi.setSystemTime(now + 10);
  if (taken)
    cancelRun.mockImplementation((_registry, { input: { runId } }) =>
      runId === "run-" + mods[1]
        ? Effect.andThen(server.cancel(runId), server.cancel(runId))
        : server.cancel(runId),
    );
  await reopen();
  await vi.waitFor(() =>
    expect(server.live()).toEqual([[mods[0], "running"], ...(taken ? [] : [[mods[1], "queued"]])]),
  );
  expect(sendTurn).toHaveBeenCalledTimes(taken ? 1 : 2);
  expect(savedInstalls()).toHaveLength(taken ? 1 : 2);
  sessionForThread(chat("mermaid"))!.items.forEach((item) => item.cancel());
  await settled();
});
