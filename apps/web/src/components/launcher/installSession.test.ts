import {
  EnvironmentId,
  ProviderInstanceId,
  ThreadId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { closeConnectAi, completeConnectAi, readConnectAi } from "~/lib/connectAi";
import { acquireFromChat, claimInstallMod, isInstallThread, startAppInstall } from "./installChat";
import { installVersion, sessionForThread, subscribeInstalls } from "./installSession";

const api = vi.hoisted(() => ({
  connected: false,
  createThread: vi.fn(),
  sendTurn: vi.fn(),
  acquireById: vi.fn(),
}));
vi.mock("./modJobGateway", () => ({ modJobGateway: api }));
vi.mock("./modAppChat", () => ({ openModChat: vi.fn() }));
vi.mock("./library", () => ({ editors: [], acquireById: api.acquireById }));
vi.mock("./sourceAgent", () => ({
  choices: () => (api.connected ? [{ selection: { instanceId: "codex", model: "test" } }] : []),
}));
vi.mock("~/lib/appLauncher", () => ({
  exploringWithoutAI: () => false,
  setExploringWithoutAI: vi.fn(),
}));
vi.mock("~/launcherThreadTabs", () => ({ threadSelection: { current: null } }));
vi.mock("~/state/environments", () => ({ readPrimaryEnvironmentId: () => "local" }));
vi.mock("~/rpc/atomRegistry", () => ({
  appAtomRegistry: { get: () => new Map([["local", { settings: {} }]]) },
}));
vi.mock("~/state/server", () => ({ environmentServerConfigsAtom: "accounts" }));
vi.mock("~/state/threads", () => ({
  environmentThreadDetails: { quietThreadAtom: () => "detail" },
}));
vi.mock("~/state/waitForAtomValue", () => ({ waitForAtomValue: async () => true }));
vi.mock("./useLocalTab", () => ({ localTabPlaced: vi.fn() }));
vi.mock("./nativeExternalClient", () => ({ isExternalNativeApp: () => false }));

const scope = (id: string) => ({
  environmentId: EnvironmentId.make("local"),
  threadId: ThreadId.make(id),
});
const here = () => true;

it("withdraws the entire pending selection on dismiss before any tool or thread starts", async () => {
  api.connected = false;
  const resume = vi.fn();
  const first = startAppInstall("art", here);
  const sibling = startAppInstall("art", here, { modId: "color" });
  expect(readConnectAi()).toBeTruthy();
  const running = first.run(resume);
  closeConnectAi();
  expect(await running).toBe(false);
  expect(sibling.signal.aborted).toBe(true);
  expect(resume).not.toHaveBeenCalled();
  expect(api.createThread).not.toHaveBeenCalled();
});

it("resumes once after connection, serializes exact claims and never transfers an old finish", async () => {
  const thread = scope("new");
  api.createThread.mockResolvedValueOnce(thread);
  api.connected = false;
  const before = installVersion();
  const seen = vi.fn();
  const unsubscribe = subscribeInstalls(seen);
  const app = startAppInstall("art", here);
  const mod = startAppInstall("art", here, { modId: "color" });
  const resume = vi.fn(async () => ({ status: "superseded" as const, detail: "Art" }));
  api.sendTurn
    .mockImplementationOnce(async (ref: ScopedThreadRef) => {
      expect(ref).toEqual(thread);
      expect(await acquireFromChat(ref, "other", "get", here)).toMatchObject({
        status: "unavailable",
      });
      expect(await acquireFromChat(ref, "art", "get", here)).toMatchObject({
        status: "superseded",
      });
      expect(await acquireFromChat(ref, "art", "get", here)).toMatchObject({
        status: "unavailable",
      });
    })
    .mockImplementationOnce(async () => {
      expect(claimInstallMod(thread, "art", "other")).toBe(false);
      expect(claimInstallMod(thread, "art", "color")).toBe(true);
      expect(claimInstallMod(thread, "art", "color")).toBe(false);
    });
  const a = app.run(resume);
  const b = mod.run();
  expect(app.thread).toBe(mod.thread);
  expect(api.sendTurn).not.toHaveBeenCalled();
  api.connected = true;
  completeConnectAi("chatgpt", { instanceId: ProviderInstanceId.make("codex"), model: "test" });
  expect(await a).toBe(true);
  app.finish("installed");
  expect(await b).toBe(true);
  expect(isInstallThread(thread)).toBe(true);
  expect(sessionForThread(thread)?.items).toHaveLength(2);
  mod.finish("installed");
  expect(claimInstallMod(thread, "art", "color")).toBe(false);
  expect(api.acquireById).not.toHaveBeenCalled();
  expect(api.sendTurn).toHaveBeenCalledTimes(2);
  expect(resume).toHaveBeenCalledOnce();
  api.createThread.mockResolvedValueOnce(scope("later"));
  const later = startAppInstall("art", here);
  app.finish("cancelled");
  expect(startAppInstall("art", here, { modId: "next" }).thread).toBe(later.thread);
  expect(await later.thread).toEqual(scope("later"));
  for (const item of sessionForThread(scope("later"))!.items) item.cancel();
  expect(seen).toHaveBeenCalled();
  expect(installVersion()).toBeGreaterThan(before);
  unsubscribe();
});
