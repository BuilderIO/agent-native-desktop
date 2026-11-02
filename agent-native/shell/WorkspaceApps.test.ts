import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import {
  DESKTOP_ORIGIN_ALLOWLIST,
  DESKTOP_WORKSPACES,
  appSessionProfileId,
  encodeAppProfileId,
  resolveWorkspaceApps,
  type ShellAppEntry,
} from "./appProfile";

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    useSyncExternalStore: <T>(
      _subscribe: (onStoreChange: () => void) => () => void,
      getSnapshot: () => T,
    ): T => getSnapshot(),
  };
});

afterEach(() => vi.unstubAllGlobals());

async function setup(close?: () => Promise<boolean>, seed?: { key: string; value: string }) {
  vi.resetModules();
  const stored = new Map<string, string>();
  if (seed) stored.set(seed.key, seed.value);
  vi.stubGlobal("window", {
    localStorage: {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => stored.set(key, value),
      removeItem: (key: string) => stored.delete(key),
    },
  });
  vi.stubGlobal("desktopBridge", close ? { native: { closeWorkspaceApps: close } } : undefined);
  const apps = await import("./WorkspaceApps");
  const entries = resolveWorkspaceApps(DESKTOP_WORKSPACES, DESKTOP_ORIGIN_ALLOWLIST).entries;
  const selection = () => stored.get("agent-native.workspace-app");
  return { ...apps, entries, selection };
}

describe("workspace selection close protection", () => {
  it("preserves browser-only close and switch behavior", async () => {
    const app = await setup();
    await app.openWorkspaceApp(app.entries[0]!);
    await app.openWorkspaceApp(app.entries[1]!);
    expect(app.selection()).toBe(JSON.stringify(["beta", "calendar"]));
    await app.closeWorkspaceApp();
    expect(app.selection()).toBeUndefined();
  });

  it("keeps the current selection when the native page vetoes close or switching", async () => {
    const app = await setup(async () => false);
    await app.openWorkspaceApp(app.entries[0]!);
    await app.openWorkspaceApp(app.entries[1]!);
    await app.closeWorkspaceApp();
    expect(app.selection()).toBe(JSON.stringify(["beta", "mail"]));
  });

  it("does not apply an older switch after a newer intent", async () => {
    const resolves: ((value: boolean) => void)[] = [];
    const app = await setup(() => new Promise((resolve) => resolves.push(resolve)));
    await app.openWorkspaceApp(app.entries[0]!);
    const older = app.openWorkspaceApp(app.entries[1]!);
    const latest = app.openWorkspaceApp(app.entries[2]!);
    resolves[1]!(true);
    await latest;
    resolves[0]!(true);
    await older;
    expect(app.selection()).toBe(JSON.stringify(["beta", "content"]));
  });

  it("fails closed when a desktop bridge exists but its close API is unavailable", async () => {
    const app = await setup();
    vi.stubGlobal("desktopBridge", { native: {} });
    await app.openWorkspaceApp(app.entries[0]!);
    await app.closeWorkspaceApp();
    expect(app.selection()).toBe(JSON.stringify(["beta", "mail"]));
  });
});

describe("workspace selection upgrade compatibility", () => {
  const storageKey = "agent-native.workspace-app";
  const findEntry = (entries: readonly ShellAppEntry[], appId: string) =>
    entries.find((entry) => entry.workspaceId === "beta" && entry.appId === appId)!;

  it("boots from seeded localStorage using the current catalog entry", async () => {
    const app = await setup(undefined, {
      key: storageKey,
      value: JSON.stringify(["beta", "mail"]),
    });
    const currentMail = findEntry(app.entries, "mail");
    const selected = app.useWorkspaceApp();
    expect(selected?.workspaceId).toBe("beta");
    expect(selected?.appId).toBe("mail");
    expect(selected?.url).toBe(currentMail.url);
    expect(selected?.url).toBe("https://labs.agent-native.com/mail-2");
    expect(selected?.profileId).toBe(currentMail.profileId);
    expect(appSessionProfileId(selected!.profileId)).toBe(
      encodeAppProfileId("beta", "labs-session"),
    );
    expect(app.selection()).toBe(JSON.stringify(["beta", "mail"]));
  });

  it("canonicalizes a stale descriptor to the current catalog entry", async () => {
    const app = await setup(undefined, {
      key: storageKey,
      value: JSON.stringify(["beta", "mail"]),
    });
    const currentMail = findEntry(app.entries, "mail");
    const staleMail = {
      ...currentMail,
      url: "https://beta.mail-2.agent-native.com/mail",
      profileId: "stale-profile",
    };

    expect(app.useWorkspaceApp()?.url).toBe(currentMail.url);
    await app.closeWorkspaceApp();
    expect(app.useWorkspaceApp()).toBeNull();
    await app.openWorkspaceApp(staleMail);

    const selected = app.useWorkspaceApp();
    expect(selected?.workspaceId).toBe("beta");
    expect(selected?.appId).toBe("mail");
    expect(selected?.url).toBe(currentMail.url);
    expect(selected?.url).toBe("https://labs.agent-native.com/mail-2");
    expect(selected?.url).not.toBe(staleMail.url);
    expect(selected?.profileId).toBe(currentMail.profileId);
    expect(appSessionProfileId(selected!.profileId)).toBe(
      encodeAppProfileId("beta", "labs-session"),
    );
    expect(selected?.profileId).not.toBe(staleMail.profileId);
    expect(app.selection()).toBe(JSON.stringify(["beta", "mail"]));
  });

  it("uses current Calendar and Content entries from seeded localStorage", async () => {
    for (const appId of ["calendar", "content"]) {
      const app = await setup(undefined, {
        key: storageKey,
        value: JSON.stringify(["beta", appId]),
      });
      const currentEntry = findEntry(app.entries, appId);
      const selected = app.useWorkspaceApp();
      expect(selected?.workspaceId).toBe("beta");
      expect(selected?.appId).toBe(appId);
      expect(selected?.url).toBe(currentEntry.url);
      expect(selected?.url).toBe(
        `https://labs.agent-native.com/${appId === "calendar" ? "calendar-2" : "content-2"}`,
      );
      expect(selected?.profileId).toBe(currentEntry.profileId);
      expect(appSessionProfileId(selected!.profileId)).toBe(
        encodeAppProfileId("beta", "labs-session"),
      );
      expect(app.selection()).toBe(JSON.stringify(["beta", appId]));
    }
  });
});
