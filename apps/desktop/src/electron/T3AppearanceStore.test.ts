// @effect-diagnostics nodeBuiltinImport:off -- Verify the guest preference file across independent temporary homes.
import * as NodeEvents from "node:events";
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
import { createT3AppearanceStore } from "./T3AppearanceStore.ts";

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
