import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, expect, it } from "vitest";
import { createPreferencesStore, defaultPreferences } from "./preferences.ts";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => NodeFSP.rm(dir, { recursive: true, force: true })));
});
async function temp() {
  const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "voice-preferences-"));
  dirs.push(dir);
  return dir;
}

it("defaults and persists preferences separately for each owner", async () => {
  const dir = await temp();
  const first = createPreferencesStore(dir, { workspaceId: "workspace", accountId: "one" });
  const second = createPreferencesStore(dir, { workspaceId: "workspace", accountId: "two" });
  expect(await first.load()).toEqual(defaultPreferences());
  const changed = {
    ...defaultPreferences(),
    mode: "cloud" as const,
    holdShortcut: "control+space" as const,
    microphoneId: "qa-device-uid",
    dictionary: [{ spoken: "foo", replacement: "Foo", appId: "editor" }],
  };
  await first.save(changed);
  expect(await first.load()).toEqual(changed);
  expect(await second.load()).toEqual(defaultPreferences());
  const files = await NodeFSP.readdir(dir);
  expect(files).toHaveLength(1);
  expect((await NodeFSP.stat(NodePath.join(dir, files[0]!))).mode & 0o777).toBe(0o600);
});

it("rejects invalid values without replacing existing preferences", async () => {
  const dir = await temp();
  const store = createPreferencesStore(dir, { workspaceId: "w", accountId: "a" });
  await store.save(defaultPreferences());
  await expect(store.save({ ...defaultPreferences(), modelId: "unknown" })).rejects.toThrow();
  await expect(
    store.save({
      ...defaultPreferences(),
      dictionary: [{ spoken: "x".repeat(201), replacement: "x" }],
    }),
  ).rejects.toThrow();
  expect(await store.load()).toEqual(defaultPreferences());
});

it("reports corrupt preferences without overwriting them", async () => {
  const dir = await temp();
  const store = createPreferencesStore(dir, { workspaceId: "w", accountId: "a" });
  await store.save(defaultPreferences());
  const file = NodePath.join(dir, (await NodeFSP.readdir(dir))[0]!);
  await NodeFSP.writeFile(file, "bad json");
  await expect(store.load()).rejects.toThrow();
  await expect(store.save(defaultPreferences())).rejects.toThrow();
  expect(await NodeFSP.readFile(file, "utf8")).toBe("bad json");
});

it("refuses an empty workspace or account scope", () => {
  expect(() =>
    createPreferencesStore("unused", { workspaceId: "", accountId: "account" }),
  ).toThrow();
  expect(() =>
    createPreferencesStore("unused", { workspaceId: "workspace", accountId: " " }),
  ).toThrow();
});
