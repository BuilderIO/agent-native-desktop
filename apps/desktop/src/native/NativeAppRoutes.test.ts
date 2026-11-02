import { registerAppSession } from "@agent-native/shell/authPolicy";
import { describe, expect, it, vi } from "vite-plus/test";
import {
  DESKTOP_WORKSPACES,
  DESKTOP_ORIGIN_ALLOWLIST,
  resolveWorkspaceApps,
} from "@agent-native/shell/appProfile";
import { createNativeAppRoutes } from "./NativeAppRoutes.ts";
import type { Session } from "electron";

describe("native workspace routing", () => {
  it("routes app actions and cookies to the shared session without mixing app paths", async () => {
    const routes = createNativeAppRoutes(
      resolveWorkspaceApps(DESKTOP_WORKSPACES, DESKTOP_ORIGIN_ALLOWLIST).entries,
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
      "https://beta.clips.agent-native.com/record",
    );
  });
});
