// oxlint-disable effecttsgo/node-builtin-import -- Guards the shipped native host's catalog origin configuration.
import * as NodeEvents from "node:events";
import * as NodeFS from "node:fs";
import { registerAppSession } from "@agent-native/shell/authPolicy";
import { describe, expect, it, vi } from "vite-plus/test";
import {
  DESKTOP_NATIVE_WORKSPACES,
  DESKTOP_ORIGIN_ALLOWLIST,
  resolveWorkspaceApps,
} from "@agent-native/shell/appProfile";
import {
  createNativeAppRoutes,
  navigateAppGuest,
  observeNativeAppContents,
  readVisibleAppGuestIds,
} from "./NativeAppRoutes.ts";
import type { Session } from "electron";

it("releases a destroyed guest immediately and keeps listening to its replacement", () => {
  const restore = vi.fn();
  const shortcut = vi.fn();
  const listeners = observeNativeAppContents({
    changed: restore,
    watchesFocus: () => false,
    focused: vi.fn(),
    beforeInput: shortcut,
  });
  const makeGuest = () =>
    Object.assign(new NodeEvents.EventEmitter(), {
      getType: () => "webview" as const,
      isDestroyed: () => false,
    });
  const first = makeGuest();
  const second = makeGuest();
  const releaseFirst = vi.spyOn(first, "removeListener");
  listeners.track(first);
  listeners.track(first);
  first.emit("did-finish-load");
  expect(restore.mock.calls).toEqual([[first]]);
  first.emit("destroyed");
  expect(first.eventNames()).toEqual([]);
  const released = releaseFirst.mock.calls.length;

  listeners.track(second);
  second.emit("did-navigate-in-page");
  second.emit("before-input-event", {}, { key: "n" });
  expect(restore.mock.calls).toEqual([[first], [first], [second]]);
  expect(shortcut).toHaveBeenCalledExactlyOnceWith(second, {}, { key: "n" });
  listeners.dispose();
  expect(releaseFirst).toHaveBeenCalledTimes(released);
  expect(second.eventNames()).toEqual([]);
});

describe("native workspace routing", () => {
  it("routes app actions and cookies to the shared session without mixing app paths", async () => {
    const routes = createNativeAppRoutes(
      resolveWorkspaceApps(DESKTOP_NATIVE_WORKSPACES, DESKTOP_ORIGIN_ALLOWLIST).entries,
    );
    const fetch = vi.fn(async () => new Response("{}"));
    const get = vi.fn(async () => []);
    const raw = { fetch, cookies: { get } } as unknown as Session;
    const origin = "https://beta.calendar-2.agent-native.com";
    const legacySession = {};
    registerAppSession(raw, "https://labs.agent-native.com");
    registerAppSession(legacySession, "https://beta.clips.agent-native.com");
    expect(routes.ownsGuest("https://labs.agent-native.com/calendar-2/home", origin, raw)).toBe(
      true,
    );
    expect(routes.ownsGuest("https://labs.agent-native.com/mail-2/home", origin, raw)).toBe(false);
    expect(
      routes.ownsGuest("https://labs.agent-native.com/calendar-2/home", origin, legacySession),
    ).toBe(false);
    expect(routes.ownsGuest("https://labs.agent-native.com/calendar-2/home", origin, {})).toBe(
      false,
    );
    const calendar = routes.session(raw, origin);
    expect(routes.session(raw, origin)).toBe(calendar);
    expect(routes.session(raw, "https://beta.meeting-notes-2.agent-native.com")).not.toBe(calendar);
    await calendar.fetch(`${origin}/_agent-native/actions/list-events?date=1`);
    expect(fetch).toHaveBeenCalledWith(
      "https://labs.agent-native.com/calendar-2/_agent-native/actions/list-events?date=1",
      undefined,
    );
    expect(() =>
      calendar.cookies.set({ url: origin, name: "qa_test", value: "synthetic" }),
    ).toThrow("cookie writes are unsupported");
    expect(() => calendar.cookies.remove(origin, "qa_test")).toThrow(
      "cookie writes are unsupported",
    );
    await calendar.cookies.get({ url: origin });
    expect(get).toHaveBeenCalledWith({ url: "https://labs.agent-native.com/calendar-2/" });
    expect(() => calendar.fetch("https://evil.example/")).toThrow("crossed its origin");
    expect(routes.matches("https://labs.agent-native.com/calendar-2/home", origin)).toBe(true);
    expect(routes.matches("https://labs.agent-native.com/mail-2/home", origin)).toBe(false);
    expect(routes.matches("https://labs.agent-native.com/calendar-2-evil/home", origin)).toBe(
      false,
    );
    expect(
      routes.route(new URL("https://beta.meeting-notes-2.agent-native.com/meeting/123")).href,
    ).toBe("https://labs.agent-native.com/meeting-notes-2/meeting/123");
    expect(routes.route(new URL("https://beta.clips.agent-native.com/record")).href).toBe(
      "https://labs.agent-native.com/clips/record",
    );
  });
});

it("maps every saved Labs app profile to its catalog URL instead of a beta host", () => {
  const entries = resolveWorkspaceApps(DESKTOP_NATIVE_WORKSPACES, DESKTOP_ORIGIN_ALLOWLIST).entries;
  const routes = createNativeAppRoutes(entries);
  for (const entry of entries.filter(
    (candidate) => new URL(candidate.url).origin === "https://labs.agent-native.com",
  )) {
    expect(routes.originForProfile(entry.profileId)).toBe(entry.url);
    expect(new URL(routes.originForProfile(entry.profileId)!).origin).toBe(
      "https://labs.agent-native.com",
    );
  }
});

it("uses explicit catalog paths for native actions, cookies and navigation on the shared origin", async () => {
  const entries = resolveWorkspaceApps(DESKTOP_NATIVE_WORKSPACES, DESKTOP_ORIGIN_ALLOWLIST).entries;
  const routes = createNativeAppRoutes(entries);
  const fetch = vi.fn(async () => new Response("{}"));
  const get = vi.fn(async () => []);
  const raw = { fetch, cookies: { get } } as unknown as Session;
  registerAppSession(raw, "https://labs.agent-native.com");
  for (const appId of ["voice", "meeting-notes", "calendar"]) {
    const entry = entries.find((candidate) => candidate.appId === appId)!;
    const address = routes.appUrl(appId);
    expect(address).toBe(entry.url);
    const owned = routes.session(raw, address);
    await owned.fetch("https://labs.agent-native.com/_agent-native/auth/session");
    expect(fetch).toHaveBeenLastCalledWith(`${address}/_agent-native/auth/session`, undefined);
    await owned.cookies.get({ url: address });
    expect(get).toHaveBeenLastCalledWith({ url: address });
    expect(routes.ownsGuest(`${address}/home`, address, raw)).toBe(true);
    expect(routes.route(new URL("/settings", address), appId).href).toBe(`${address}/settings`);
    expect(() =>
      owned.fetch("https://labs.agent-native.com/mail-2/_agent-native/auth/session"),
    ).toThrow("crossed its app path");
    expect(() => owned.cookies.set({ url: address, name: "qa_test", value: "synthetic" })).toThrow(
      "cookie writes are unsupported",
    );
  }
  expect(routes.appUrl("clips")).toBe("https://labs.agent-native.com/clips");
});

it("brokers native fetches through the supplied factory and never falls back to raw fetch", async () => {
  const entries = resolveWorkspaceApps(DESKTOP_NATIVE_WORKSPACES, DESKTOP_ORIGIN_ALLOWLIST).entries;
  const rawFetch = vi.fn(async () => new Response("raw"));
  const brokerFetch = vi.fn(async () => new Response("brokered"));
  const disposeBroker = vi.fn();
  const createCookieFetch = vi.fn(() => ({ fetch: brokerFetch, dispose: disposeBroker }));
  const routes = createNativeAppRoutes(entries, { createCookieFetch });
  const raw = { fetch: rawFetch, cookies: { get: vi.fn(async () => []) } } as unknown as Session;
  registerAppSession(raw, "https://labs.agent-native.com");
  const origin = routes.appUrl("calendar");
  const owned = routes.session(raw, origin);
  expect(routes.session(raw, origin)).toBe(owned);
  const response = await owned.fetch(`${origin}/_agent-native/actions/list-events`);
  expect(await response.text()).toBe("brokered");
  expect(createCookieFetch).toHaveBeenCalledTimes(1);
  expect(brokerFetch).toHaveBeenCalledWith(
    `${origin}/_agent-native/actions/list-events`,
    undefined,
  );
  expect(rawFetch).not.toHaveBeenCalled();
  const other = routes.session(raw, routes.appUrl("voice"));
  await other.fetch(`${routes.appUrl("voice")}/_agent-native/actions/list`);
  expect(createCookieFetch).toHaveBeenCalledTimes(2);
  expect(rawFetch).not.toHaveBeenCalled();
  routes.dispose();
  expect(disposeBroker).toHaveBeenCalledTimes(2);
  await expect(owned.fetch(`${origin}/_agent-native/actions/list-events`)).rejects.toThrow(
    /closed/,
  );
  await expect(other.fetch(`${routes.appUrl("voice")}/_agent-native/actions/list`)).rejects.toThrow(
    /closed/,
  );
  expect(createCookieFetch).toHaveBeenCalledTimes(2);
  expect(rawFetch).not.toHaveBeenCalled();
});

it("tombstones disposed routes and never resurrects a broker or raw fallback", async () => {
  const entries = resolveWorkspaceApps(DESKTOP_NATIVE_WORKSPACES, DESKTOP_ORIGIN_ALLOWLIST).entries;
  const rawFetch = vi.fn(async () => new Response("raw"));
  const disposeBroker = vi.fn();
  const createCookieFetch = vi.fn(() => ({
    fetch: vi.fn(async () => new Response("brokered")),
    dispose: disposeBroker,
  }));
  const routes = createNativeAppRoutes(entries, { createCookieFetch });
  const raw = { fetch: rawFetch, cookies: { get: vi.fn(async () => []) } } as unknown as Session;
  registerAppSession(raw, "https://labs.agent-native.com");
  const origin = routes.appUrl("calendar");
  const owned = routes.session(raw, origin);
  await owned.fetch(`${origin}/_agent-native/actions/list-events`);
  expect(createCookieFetch).toHaveBeenCalledTimes(1);
  routes.dispose();
  await expect(owned.fetch(`${origin}/_agent-native/actions/list-events`)).rejects.toThrow(
    /closed/,
  );
  expect(createCookieFetch).toHaveBeenCalledTimes(1);
  expect(rawFetch).not.toHaveBeenCalled();
});

it("keeps the native host free of per-app beta URLs for every Labs catalog app", () => {
  const host = NodeFS.readFileSync(new URL("./DesktopNative.ts", import.meta.url), "utf8");
  const entries = resolveWorkspaceApps(DESKTOP_NATIVE_WORKSPACES, DESKTOP_ORIGIN_ALLOWLIST).entries;
  for (const entry of entries.filter(
    (app) => new URL(app.url).origin === "https://labs.agent-native.com",
  )) {
    expect(host).not.toContain(`https://beta.${entry.catalogId}.agent-native.com`);
  }
});

it("classifies menu activation separately from note and event deep links", () => {
  const routes = createNativeAppRoutes(
    resolveWorkspaceApps(DESKTOP_NATIVE_WORKSPACES, DESKTOP_ORIGIN_ALLOWLIST).entries,
  );
  for (const appId of ["voice", "meeting-notes", "calendar", "clips"]) {
    const home = routes.route(new URL(routes.appUrl(appId)), appId);
    expect(routes.activationOnly(appId, home)).toBe(true);
    const deep = routes.route(new URL("/home?date=2026-11-02", routes.appUrl(appId)), appId);
    expect(routes.activationOnly(appId, deep)).toBe(false);
  }
  const note = routes.route(
    new URL("/meeting/qa-test", routes.appUrl("meeting-notes")),
    "meeting-notes",
  );
  expect(note.href).toBe("https://labs.agent-native.com/meeting-notes-2/meeting/qa-test");
  expect(routes.activationOnly("meeting-notes", note)).toBe(false);
});

it("hands a window the raw session behind an app adapter", () => {
  const routes = createNativeAppRoutes(
    resolveWorkspaceApps(DESKTOP_NATIVE_WORKSPACES, DESKTOP_ORIGIN_ALLOWLIST).entries,
  );
  const raw = { cookies: {} } as unknown as Session;
  const adapter = routes.session(raw, routes.appUrl("meeting-notes"));
  expect(adapter).not.toBe(raw);
  expect(routes.raw(adapter)).toBe(raw);
  expect(() => routes.raw(raw)).toThrow("Unknown native app session");
});

describe("app guest navigation", () => {
  it.each([
    ["routes in place", true],
    ["loads a guest that cannot run script", false],
  ])("%s", async (_name, scriptRuns) => {
    const href = "https://labs.agent-native.com/calendar-2/home?eventId=1";
    const contents = {
      executeJavaScript: vi.fn(async () => {
        if (!scriptRuns) throw new Error("Script failed to execute");
      }),
      loadURL: vi.fn(async () => {}),
    };
    await navigateAppGuest(contents, href);
    expect(contents.executeJavaScript).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining(`history.pushState(null, "", ${JSON.stringify(href)})`),
    );
    expect(contents.loadURL.mock.calls).toEqual(scriptRuns ? [] : [[href]]);
  });

  it("reloads via loadURL when the guest document is a crashed server error page", async () => {
    const href = "https://labs.agent-native.com/clips/r/WvlBJt3weZpz?t=0&panel=transcript";
    const contents = {
      executeJavaScript: vi.fn(async () => false),
      loadURL: vi.fn(async () => {}),
    };
    await navigateAppGuest(contents, href);
    expect(contents.loadURL).toHaveBeenCalledExactlyOnceWith(href);
  });
});

it("bounds a renderer that never answers the visible guest probe", async () => {
  vi.useFakeTimers();
  try {
    const contents = { executeJavaScript: vi.fn(() => new Promise<unknown>(() => {})) };
    const settled = vi.fn();
    void readVisibleAppGuestIds(contents).then(settled);
    await vi.advanceTimersByTimeAsync(1_999);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toHaveBeenCalledExactlyOnceWith(undefined);
    expect(vi.getTimerCount()).toBe(0);

    const reply = { executeJavaScript: vi.fn(async () => [7]) };
    await expect(readVisibleAppGuestIds(reply)).resolves.toEqual([7]);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

it("rechecks on focus only for the main window and owned meeting guests", () => {
  const contents = () =>
    Object.assign(new NodeEvents.EventEmitter(), { isDestroyed: () => false, role: "other" });
  const main = contents();
  main.role = "main";
  const guest = contents();
  const unrelated = contents();
  const focused = vi.fn();
  const observer = observeNativeAppContents({
    changed: vi.fn(),
    watchesFocus: (content: typeof main) => content.role === "main" || content.role === "meeting",
    focused,
  });
  try {
    for (const content of [main, guest, unrelated]) observer.track(content);
    expect(main.listenerCount("focus")).toBe(1);
    expect(guest.listenerCount("focus")).toBe(0);
    expect(unrelated.listenerCount("focus")).toBe(0);
    main.emit("focus");
    expect(focused).toHaveBeenCalledTimes(1);

    guest.role = "meeting";
    guest.emit("did-finish-load");
    expect(guest.listenerCount("focus")).toBe(1);
    guest.emit("focus");
    expect(focused).toHaveBeenCalledTimes(2);

    guest.role = "other";
    guest.emit("did-navigate-in-page");
    expect(guest.listenerCount("focus")).toBe(0);
  } finally {
    observer.dispose();
  }
});

it("releases destroyed guest listeners before the desktop host shuts down", () => {
  let destroyed = false;
  const guest = Object.assign(new NodeEvents.EventEmitter(), { isDestroyed: () => destroyed });
  const remove = vi.spyOn(guest, "removeListener");
  const changed = vi.fn();
  const observer = observeNativeAppContents({
    changed,
    watchesFocus: (content) => !content.isDestroyed(),
    focused: vi.fn(),
  });
  observer.track(guest);
  destroyed = true;
  guest.emit("destroyed");
  expect(changed).toHaveBeenCalledExactlyOnceWith(guest);
  expect(guest.listenerCount("focus")).toBe(0);
  expect(guest.listenerCount("did-finish-load")).toBe(0);
  expect(guest.listenerCount("did-navigate-in-page")).toBe(0);
  remove.mockClear();
  observer.dispose();
  expect(remove).not.toHaveBeenCalled();
});

it("uses direct session fetch only for the configured QA app", async () => {
  const entries = resolveWorkspaceApps(DESKTOP_NATIVE_WORKSPACES, DESKTOP_ORIGIN_ALLOWLIST).entries;
  const brokerFetch = vi.fn(async () => new Response("broker"));
  const createCookieFetch = vi.fn(() => ({ fetch: brokerFetch, dispose() {} }));
  const raw = {
    cookies: {},
    fetch: vi.fn(async () => new Response("direct")),
  } as unknown as Session;
  const qa = createNativeAppRoutes(entries, {
    createCookieFetch,
    directSessionFetchAppId: "meeting-notes",
  });
  const meeting = qa.appUrl("meeting-notes");
  const calendar = qa.appUrl("calendar");

  expect(await (await qa.session(raw, meeting).fetch(meeting)).text()).toBe("direct");
  expect(createCookieFetch).not.toHaveBeenCalled();
  expect(await (await qa.session(raw, calendar).fetch(calendar)).text()).toBe("broker");
  expect(createCookieFetch).toHaveBeenCalledExactlyOnceWith(raw, calendar);

  const normal = createNativeAppRoutes(entries, { createCookieFetch });
  expect(await (await normal.session(raw, meeting).fetch(meeting)).text()).toBe("broker");
  expect(createCookieFetch).toHaveBeenLastCalledWith(raw, meeting);
});
