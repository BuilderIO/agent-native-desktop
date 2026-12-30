// oxlint-disable effecttsgo/node-builtin-import -- Verify the guest preference file across independent temporary homes.
import * as NodeEvents from "node:events";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it, vi } from "vite-plus/test";
import {
  createGuestTheme,
  flushAppearance,
  readAppearance,
  saveAppearance,
  t3Appearance,
} from "./T3Appearance.ts";
import { localModWorkActive } from "./LocalModActivity.ts";
import { shouldAutoApplyUpdate } from "../updates/autoApply.ts";
import { createT3AppearanceStore, drainT3Writes } from "./T3AppearanceStore.ts";
import { readDrafts, saveDrafts, t3Drafts } from "./T3Drafts.ts";

it("restores the independent guest theme on pop-out, including a change made while docked", () => {
  const values = new Map([
    ["t3code:theme-appearance-mode", "light"],
    ["t3code:theme", "palette"],
    ["t3code:theme-halves:v1", "custom mix"],
  ]);
  const storage = {
    getItem: (k: string) => values.get(k) ?? null,
    setItem: (k: string, v: string) => values.set(k, v),
    removeItem: (k: string) => values.delete(k),
  };
  const emit = vi.fn();
  const theme = createGuestTheme(storage, emit);
  theme.match("dark");
  expect(values.get("t3code:theme-appearance-mode")).toBe("dark");
  expect(theme.choice()).toBe("light");
  theme.match(null);
  expect(values.get("t3code:theme-appearance-mode")).toBe("light");
  theme.match("dark");
  storage.setItem("t3code:theme-appearance-mode", "system");
  expect(theme.choice()).toBe("system");
  theme.match(null);
  expect(values.get("t3code:theme-appearance-mode")).toBe("system");
  expect(values.get("t3code:theme")).toBe("palette");
  expect(values.get("t3code:theme-halves:v1")).toBe("custom mix");
  storage.removeItem("t3code:theme-appearance-mode");
  theme.match("light");
  theme.match(null);
  expect(values.has("t3code:theme-appearance-mode")).toBe(false);
  expect(t3Appearance({ guestMode: "system" })).toBe('{"guestMode":"system"}');
  expect(t3Appearance({ guestMode: "unknown" })).toBeNull();
});

const sample = {
  onboardingCompletedAt: "2026-12-12T10:20:30.000Z",
  sidebarWorkingShelfEnabled: false,
  sidebarThreadSortOrder: "created_at",
};
function guest(port: number) {
  const origin = "http://127.0.0.1:" + port;
  const contents = Object.assign(new NodeEvents.EventEmitter(), {
    mainFrame: { url: origin + "/welcome" },
    ipc: new NodeEvents.EventEmitter(),
    isDestroyed: () => false,
    send: vi.fn(),
  });
  return {
    contents,
    bind: (store: ReturnType<typeof createT3AppearanceStore>) =>
      store.bind(contents as unknown as Electron.WebContents, origin),
    read(frame = contents.mainFrame) {
      const event = { senderFrame: frame, returnValue: undefined };
      contents.ipc.emit(readAppearance, event);
      return event.returnValue;
    },
    save(text: string, frame = contents.mainFrame) {
      contents.ipc.emit(saveAppearance, { senderFrame: frame }, text);
    },
    readDrafts(frame = contents.mainFrame) {
      const event = { senderFrame: frame, returnValue: undefined };
      contents.ipc.emit(readDrafts, event);
      return event.returnValue;
    },
    saveDrafts(text: string, frame = contents.mainFrame) {
      contents.ipc.emit(saveDrafts, { senderFrame: frame }, text);
    },
  };
}

it("copies only supported display settings and a valid setup date", () => {
  expect(t3Appearance({ ...sample, extra: true, provider: "test", runtimeMode: "test" })).toBe(
    JSON.stringify(sample),
  );
  for (const invalid of [
    null,
    [],
    true,
    {},
    { onboardingCompletedAt: "not a timestamp" },
    { onboardingCompletedAt: "2026-99-99T00:00:00.000Z" },
    { sidebarProjectSortOrder: "arbitrary string", boringSidebarEnabled: 1 },
  ])
    expect(t3Appearance(invalid)).toBeNull();
});

it("keeps completed setup through preview, server replacement and cold restart", async () => {
  await using temp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "t3-view-"));
  const store = createT3AppearanceStore(temp.path);
  const first = guest(4010);
  await first.bind(store);
  expect(first.read()).toBeNull();
  first.contents.emit("did-navigate-in-page", {}, first.contents.mainFrame.url, true);
  expect(first.contents.send).toHaveBeenCalledWith(flushAppearance);
  const contents = JSON.stringify(sample);
  first.save(JSON.stringify({ ...sample, projectPath: "unshared" }));
  const second = guest(5010);
  await second.bind(store);
  expect(second.read()).toBe(contents);
  expect(first.read()).toBeNull();
  first.save('{"boringSidebarEnabled":true}');
  second.save("not json");
  second.save(" ".repeat(1025));
  second.save('{"boringSidebarEnabled":true}', { ...second.contents.mainFrame });
  second.contents.mainFrame.url = "http://127.0.0.1:50101/";
  expect(second.read()).toBeNull();
  second.save('{"boringSidebarEnabled":true}');
  await store.drain();
  const cold = guest(6000);
  await cold.bind(createT3AppearanceStore(temp.path));
  expect(cold.read()).toBe(contents);
  const separate = await NodeFSP.mkdtemp(NodePath.join(temp.path, "other-"));
  const other = guest(6000);
  await other.bind(createT3AppearanceStore(separate));
  expect(other.read()).toBeNull();
});

it("recovers only unsent text in the original T3 profile and forgets a cleared draft", async () => {
  await using temp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "t3-view-"));
  const profile = NodePath.join(temp.path, "profile");
  await NodeFSP.mkdir(profile);
  const store = createT3AppearanceStore(temp.path);
  const first = guest(4100);
  await first.bind(store);
  const id = "d12d33e1-75c7-4318-b0f5-7aa6daccedac";
  const route = "/draft/" + id;
  const thread = {
    threadId: "scratch-thread",
    environmentId: "local",
    projectId: "p1",
    logicalProjectKey: "local:p1",
    createdAt: "2026-12-11T00:00:00.000Z",
    envMode: "local",
    runtimeMode: "full-access",
    promotedTo: null,
  };
  const saved = (prompt: string) =>
    JSON.stringify({
      path: route,
      store: {
        version: 9,
        state: {
          draftsByThreadKey: {
            [id]: {
              prompt,
              attachments: [{ id: "excluded" }],
              files: [{ name: "excluded" }],
              activeProvider: "excluded",
            },
            "queued-edit:local:existing:run": { prompt: "excluded" },
            "local:existing": {
              prompt: "Existing conversation",
              attachments: [],
              interactionMode: "plan",
            },
            "local:sent": { prompt: "", attachments: [] },
          },
          draftThreadsByThreadKey: { [id]: thread },
          logicalProjectDraftThreadKeyByLogicalProjectKey: { "local:p1": id },
          stickyActiveProvider: "excluded",
        },
      },
    });
  first.saveDrafts(saved("Keep this thought"));
  first.saveDrafts(saved("wrong frame"), { ...first.contents.mainFrame });
  const second = guest(4101);
  await second.bind(store);
  expect(second.readDrafts()).toEqual(expect.stringContaining("Keep this thought"));
  first.saveDrafts(saved("old port"));
  expect(first.readDrafts()).toBeNull();
  second.saveDrafts("invalid");
  second.saveDrafts(JSON.stringify({ store: { version: 10, state: { draftsByThreadKey: {} } } }));
  second.saveDrafts(" ".repeat(1_048_577));
  await store.drain();
  const freshStore = createT3AppearanceStore(temp.path);
  const cold = guest(4102);
  await cold.bind(freshStore);
  const raw = cold.readDrafts();
  expect(raw).toEqual(second.readDrafts());
  expect(raw).not.toContain("excluded");
  expect(raw).not.toContain("full-access");
  const data = JSON.parse(String(raw));
  expect(data.path).toBe(route);
  expect(data.store.state.draftThreadsByThreadKey[id]).toMatchObject({
    projectId: "p1",
    environmentSelection: "manual",
    runtimeMode: "approval-required",
  });
  expect(data.store.state.logicalProjectDraftThreadKeyByLogicalProjectKey).toEqual({
    "local:p1": id,
  });
  expect(data.store.state.draftsByThreadKey[id]).toEqual({
    prompt: "Keep this thought",
    runtimeMode: "approval-required",
    attachments: [],
  });
  expect(data.store.state.draftsByThreadKey["local:existing"]).toMatchObject({
    prompt: "Existing conversation",
    interactionMode: "plan",
  });
  expect(data.store.state.draftsByThreadKey["local:sent"]).toBeUndefined();
  const file = NodePath.join(profile, "launcher-drafts.json");
  expect((await NodeFSP.stat(file)).mode & 0o077).toBe(0);
  const other = guest(4102);
  await other.bind(
    createT3AppearanceStore(await NodeFSP.mkdtemp(NodePath.join(temp.path, "other-"))),
  );
  expect(other.readDrafts()).toBeNull();
  cold.saveDrafts(
    JSON.stringify({ path: route, store: { version: 9, state: { draftsByThreadKey: {} } } }),
  );
  await freshStore.drain();
  expect(await NodeFSP.readdir(profile)).toEqual([]);
  const reopened = guest(4103);
  await reopened.bind(createT3AppearanceStore(temp.path));
  expect(reopened.readDrafts()).toBeNull();
});

it("restores a route only for the matching local draft without reviving a checkout or a sent draft", () => {
  const id = "c6515d10-a916-429a-936e-aabff397ad36";
  const thread = {
    threadId: "t1",
    environmentId: "local",
    projectId: "p1",
    logicalProjectKey: "local:p1",
    createdAt: "2026-12-11T00:00:00.000Z",
    envMode: "local",
  };
  function restore(metadata: unknown, path = "/draft/" + id) {
    return t3Drafts({
      path,
      store: {
        version: 9,
        state: {
          draftsByThreadKey: { [id]: { prompt: "My next message" } },
          draftThreadsByThreadKey: { [id]: metadata },
        },
      },
    });
  }
  for (const route of ["/settings", "/draft/" + id + "?q=1", "/draft/other"]) {
    expect(JSON.parse(String(restore(thread, route))).path).toBeNull();
  }
  expect(restore(undefined)).toBeNull();
  for (const extra of [
    { promotedTo: { threadId: "existing" } },
    { envMode: "worktree" },
    { worktreePath: "other" },
    { checkoutPullRequest: 42 },
    { worktreeRepositories: ["other"] },
  ]) {
    expect(restore({ ...thread, ...extra })).toBeNull();
  }
});

it("ignores unreadable settings and creates a fresh file only after a valid update", async () => {
  await using temp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "t3-view-"));
  const file = NodePath.join(temp.path, "appearance.json");
  await NodeFSP.writeFile(file, "{");
  const view = guest(5000);
  const store = createT3AppearanceStore(temp.path);
  await view.bind(store);
  expect(view.read()).toBeNull();
  view.save("{}");
  await store.drain();
  expect(await NodeFSP.readFile(file, "utf8")).toBe("{");
  view.save(JSON.stringify(sample));
  view.save(JSON.stringify({ ...sample, sidebarThreadSortOrder: "updated_at" }));
  await store.drain();
  expect(await NodeFSP.readFile(file, "utf8")).toBe(view.read());
  expect(await NodeFSP.readdir(temp.path)).toEqual(["appearance.json"]);
});

it("blocks idle install immediately and drains drafts accepted during quit", async () => {
  await using temp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "t3-drain-"));
  const store = createT3AppearanceStore(temp.path);
  await NodeFSP.mkdir(NodePath.join(temp.path, "profile"));
  const writer = guest(4100);
  await writer.bind(store);
  const canInstall = () =>
    shouldAutoApplyUpdate({ enabled: true, idleSeconds: 600, busy: localModWorkActive() });
  const save = (a: string, b?: string) =>
    writer.saveDrafts(
      JSON.stringify({
        store: {
          version: 9,
          state: {
            draftsByThreadKey: { "local:a": { prompt: a }, ...(b && { "local:b": { prompt: b } }) },
          },
        },
      }),
    );
  save("original");
  await store.drain();
  expect(canInstall()).toBe(true);
  save("revision");
  const eligibleAtEnqueue = canInstall();
  const readSaved = () =>
    NodeFS.readFileSync(NodePath.join(temp.path, "profile", "launcher-drafts.json"), "utf8");
  const quit = store.drain().then(readSaved);
  const update = drainT3Writes().then(readSaved);
  save("revision", "unsent B");
  const eligibleDuringQuit = canInstall();
  const [onQuit, onUpdate] = await Promise.all([quit, update]);
  expect(onUpdate).toBe(writer.readDrafts());
  expect({ eligibleAtEnqueue, eligibleDuringQuit, onQuit }).toEqual({
    eligibleAtEnqueue: false,
    eligibleDuringQuit: false,
    onQuit: writer.readDrafts(),
  });
  expect(canInstall()).toBe(true);
  const cold = guest(4101);
  await cold.bind(createT3AppearanceStore(temp.path));
  expect(cold.readDrafts()).toBe(writer.readDrafts());
  expect(cold.readDrafts()).toContain("revision");
  expect(cold.readDrafts()).toContain("unsent B");
});

it("opens settings only for a focused, trusted guest with a confirmed block", async () => {
  const { bindBanners } = await import("./T3BannerSettings.ts");
  const { readBanners, openBanners, bannerState } = await import("./T3BannerChannels.ts");
  const { contents } = guest(7138);
  let focused = true;
  let enabled: boolean | null = null;
  const open = vi.fn(async () => undefined);
  const event = { reply: vi.fn() };
  const read = vi.fn(async () => enabled);
  bindBanners(
    Object.assign(contents, { isFocused: () => focused }) as unknown as Electron.WebContents,
    (request) => request.reply === event.reply,
    read,
    open,
  );
  const refresh = async () => {
    const result = Promise.withResolvers<boolean>();
    event.reply.mockImplementationOnce((channel, off) => {
      expect(channel).toBe(bannerState);
      result.resolve(off);
    });
    contents.ipc.emit(readBanners, event);
    return result.promise;
  };
  contents.ipc.emit(readBanners, {});
  expect(read).not.toHaveBeenCalled();
  for (enabled of [null, false, true, false, null]) {
    expect(await refresh()).toBe(enabled === false);
    contents.ipc.emit(openBanners, {});
    focused = false;
    contents.ipc.emit(openBanners, event);
    focused = true;
    expect(open).not.toHaveBeenCalled();
    contents.ipc.emit(openBanners, event);
    expect(open).toHaveBeenCalledTimes(enabled === false ? 1 : 0);
    open.mockClear();
  }
});

it("corrects a stale macOS banner setting once after a quick return from Settings", async () => {
  const { refreshBannersOnFocus } = await import("./T3BannerChannels.ts");
  const guestWindow = new EventTarget();
  let enabled = true;
  const read = vi.fn(() => enabled);
  vi.useFakeTimers();
  try {
    refreshBannersOnFocus(Object.assign(guestWindow, { setTimeout, clearTimeout }), read);
    guestWindow.dispatchEvent(new Event("focus"));
    expect(read).toHaveLastReturnedWith(true);
    enabled = false;
    vi.advanceTimersByTime(1_000);
    expect(read).toHaveLastReturnedWith(false);
    guestWindow.dispatchEvent(new Event("focus"));
    guestWindow.dispatchEvent(new Event("blur"));
    vi.advanceTimersByTime(5_000);
    expect(read).toHaveBeenCalledTimes(3);
  } finally {
    vi.useRealTimers();
  }
});
