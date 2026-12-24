import "~/index.css";
import { CHECK_INSTALLS_EVENT } from "@agent-native/shell/unsavedEditors";
import {
  EnvironmentId,
  ProviderInstanceId,
  ThreadId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { threadSelection } from "~/launcherThreadTabs";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { primaryEnvironmentIdAtom } from "~/state/primaryEnvironment";
import { environmentServerConfigsAtom } from "~/state/server";
import { environmentThreadDetails, environmentThreadShells } from "~/state/threads";
import { render } from "../../../test/render";
import { TooltipProvider } from "../ui/tooltip";
import { PendingInstalls, useHasPendingInstalls } from "./InstallStatus";
import { acquireFromChat } from "./installChat";
import { installRevision, matchesInstallRun, startCatalogInstall } from "./installSession";
import { acquire, editors, isAppInstalled } from "./library";
import { claimModTool } from "./modInstall";
import { modJobGateway } from "./modJobGateway";
import { resumeInstalls } from "./resumeInstalls";
import { hasPendingGets } from "./reviewedGetQueue";
import { savedInstalls, writeSavedInstall } from "./savedInstalls";
import { reviewedModsForAgent } from "./useReviewedMods";

// The desktop's own bridge, in place before the launcher reads it.
const source = vi.hoisted(() => {
  const answer = vi.fn();
  Object.assign(globalThis, { launcherPackages: { source: answer } });
  return answer;
});
const createThread = vi.spyOn(modJobGateway, "createThread");
const sendTurn = vi.spyOn(modJobGateway, "sendTurn");

const local = EnvironmentId.make("local");
const model = { instanceId: ProviderInstanceId.make("codex"), model: "test" };
type Turn = { messageId: string; status: string; context: unknown };
type Detail = {
  projection: { runs: object[]; messages: object[]; turnItems: object[]; runtimeRequests: [] };
};
const empty: Detail = {
  projection: { runs: [], messages: [], turnItems: [], runtimeRequests: [] },
};
const read = appAtomRegistry.get.bind(appAtomRegistry);
let made = 0;
let now = Date.UTC(2026, 0, 1);

function setup() {
  vi.clearAllMocks();
  localStorage.clear();
  // Far enough on that the last test's quit is over.
  vi.setSystemTime((now += 10 * 60_000));
  const details = new Map<string, Atom.Atom<Detail | null>>();
  const readers = new Map<string, () => void>();
  const turns = new Map<string, Turn[]>();
  const shell = Atom.make({ source: { activeRunId: null, latestRunStopRequested: false } });
  const snapshot = (id: string): Detail => ({
    projection: {
      ...empty.projection,
      runs: (turns.get(id) ?? []).map((turn) => ({
        id: "run-" + turn.messageId,
        userMessageId: turn.messageId,
        status: turn.status,
      })),
      messages: (turns.get(id) ?? []).map((turn) => ({
        id: turn.messageId,
        runId: "run-" + turn.messageId,
        role: "user",
        context: turn.context,
      })),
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
                status: "ready",
                auth: { status: "authenticated" },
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
    turns.set(ref.threadId, [
      ...(turns.get(ref.threadId) ?? []).filter((turn) => turn.messageId !== messageId),
      { messageId, status: "running", context },
    ]);
    publish(ref.threadId);
  });
  return {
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

/** What the desktop does on Quit: it asks for running installs, then ends the turns. */
function quit() {
  const names: string[] = [];
  window.dispatchEvent(new CustomEvent(CHECK_INSTALLS_EVENT, { detail: { names } }));
  return names;
}
const launcher = () => ({ router: {} as never, host: { currentConfig: () => null } as never });
const reopen = () => resumeInstalls(local, launcher);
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
    revision: installRevision("excalidraw", "excalidraw:one"),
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
    revision: installRevision(id, undefined),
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
