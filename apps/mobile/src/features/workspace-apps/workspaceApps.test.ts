import { describe, expect, it, vi } from "vite-plus/test";

import { openAppLink } from "./appLink";
import { closeCompanion, getCompanion, setCompanionMode, showCompanion } from "./companionStore";
import { getPhoneApps } from "./mobileApps";
import { createThreadPaneHost, registerGuest, reportLoaded } from "./paneRegistry";
import { runPaneRequest, type PaneGuest, type PaneHost } from "./paneRequest";
import { createWebViewEvaluator } from "./webViewEvaluator";
import {
  googleAuthJsonUrl,
  isGoogleAuthStart,
  isGoogleConsent,
  parseOAuthCallback,
  isSessionPromoteUrl,
  sessionPromoteUrl,
} from "./oauthCallback";

const BASE = "https://labs.example/tasks-2";
const input = { app: "tasks", baseUrl: BASE };

const snapshot = (overrides: Record<string, unknown> = {}) => ({
  url: `${BASE}/home`,
  title: "Tasks",
  screen: "<untrusted_app_content>\nlistitem: [demo] one\n</untrusted_app_content>",
  contentKey: "one",
  busy: false,
  signIn: false,
  textLength: 200,
  ...overrides,
});

const hostFor = (guest: PaneGuest | null, mounted: PaneGuest | null = guest): PaneHost => ({
  show: async () => guest,
  mounted: () => mounted,
});

const guestReturning = (...snapshots: ReadonlyArray<ReturnType<typeof snapshot>>): PaneGuest => {
  let reads = 0;
  return {
    evaluate: async (expression) =>
      expression.includes(".screen(")
        ? snapshots[Math.min(reads++, snapshots.length - 1)]
        : undefined,
  };
};

describe("runPaneRequest", () => {
  it("answers with the page's screen", async () => {
    const result = await runPaneRequest(input, "Tasks", hostFor(guestReturning(snapshot())));
    expect(result).toMatchObject({ app: "tasks", url: `${BASE}/home`, title: "Tasks" });
    expect("screen" in result && result.screen).toContain("[demo] one");
  });

  it("names the typed error when the page is the sign-in form", async () => {
    const guest = guestReturning(snapshot({ url: `${BASE}/sign-in`, signIn: true }));
    expect(await runPaneRequest(input, "Tasks", hostFor(guest))).toMatchObject({
      status: "error",
      code: "sign_in_required",
    });
  });

  it("waits for a busy page and fails when it never renders", async () => {
    const busy = snapshot({ busy: true, textLength: 3 });
    expect(await runPaneRequest(input, "Tasks", hostFor(guestReturning(busy)))).toMatchObject({
      code: "navigation_failed",
    });
    expect(
      await runPaneRequest(input, "Tasks", hostFor(guestReturning(busy, snapshot()))),
    ).toMatchObject({ url: `${BASE}/home` });
  });

  it("refuses clicks, paths outside the app, and a refresh with nothing mounted", async () => {
    const host = { ...hostFor(guestReturning(snapshot()), null), show: vi.fn(async () => null) };
    expect(
      await runPaneRequest({ ...input, operation: "readContext" }, "Tasks", host),
    ).toMatchObject({
      code: "pane_not_available",
    });
    expect(host.show).not.toHaveBeenCalled();
    expect(await runPaneRequest({ ...input, click: "Add" }, "Tasks", host)).toMatchObject({
      code: "invalid_request",
    });
    expect(
      await runPaneRequest({ ...input, path: "https://evil.example/x" }, "Tasks", host),
    ).toMatchObject({ code: "invalid_request" });
    expect(await runPaneRequest({ ...input, toolDone: "add_task" }, "Tasks", host)).toMatchObject({
      code: "pane_not_available",
    });
  });

  it("refreshes a mounted page after a write", async () => {
    const evaluate = vi.fn(async (expression: string) =>
      expression.includes(".screen(") ? snapshot() : undefined,
    );
    const result = await runPaneRequest(
      { ...input, toolDone: "add_task" },
      "Tasks",
      hostFor({ evaluate }),
    );
    expect(result).toMatchObject({ app: "tasks" });
    expect(evaluate.mock.calls.some(([expression]) => expression.includes("toolDone("))).toBe(true);
  });
});

describe("thread pane host", () => {
  const key = "env\u0000thread";
  const target = { app: "tasks", name: "Tasks", baseUrl: BASE, url: BASE, wholeApp: true };

  it("loads the app once, then keeps the page that is already inside it", async () => {
    const href = vi.fn(async (_script: string) => `${BASE}/home`);
    const host = createThreadPaneHost(key, 1000);
    const unregister = registerGuest(key, { evaluate: href });
    const first = host.show(target);
    reportLoaded(key, getCompanion(key)!.loadId);
    expect(await first).not.toBeNull();
    expect(host.mounted(BASE)).not.toBeNull();
    const loadId = getCompanion(key)!.loadId;
    await host.show(target);
    expect(getCompanion(key)!.loadId).toBe(loadId);
    unregister();
    closeCompanion(key);
  });

  it("navigates a different page in place while keeping the mounted app", async () => {
    const host = createThreadPaneHost(key, 1000);
    const evaluate = vi.fn(async (_script: string) => `${BASE}/home`);
    const unregister = registerGuest(key, { evaluate });
    const first = host.show(target);
    reportLoaded(key, getCompanion(key)!.loadId);
    await first;
    const loadId = getCompanion(key)!.loadId;
    const second = host.show({ ...target, url: `${BASE}/issue/1`, wholeApp: false });
    expect(await second).not.toBeNull();
    expect(getCompanion(key)!.loadId).toBe(loadId);
    expect(evaluate.mock.calls.some(([script]) => script?.includes("history.pushState"))).toBe(
      true,
    );
    unregister();
    closeCompanion(key);
  });
});

describe("links tapped in chat", () => {
  const key = "env\u0000links";
  const mail = getPhoneApps().find((app) => app.app === "mail")!;

  it("opens a closed app on the link's page", () => {
    expect(openAppLink(key, "/mail-2/home?thread=1&account=a")).toBe(true);
    expect(getCompanion(key)).toMatchObject({
      app: "mail",
      mode: "app",
      url: `${mail.baseUrl}/home?thread=1&account=a`,
    });
    closeCompanion(key);
  });

  it.each([
    ["home?account=a", "home?account=b"],
    ["home?cv=1", "home?cv=2"],
    ["home?thread=1", "home"],
  ])("moves an open app from /%s to /%s in place", async (from, to) => {
    const evaluate = vi.fn(async (_script: string) => `${mail.baseUrl}/${from}`);
    const unregister = registerGuest(key, { evaluate });
    const { loadId } = showCompanion(key, { ...mail, url: mail.baseUrl });
    reportLoaded(key, loadId);
    setCompanionMode(key, "chat");
    expect(openAppLink(key, `${mail.baseUrl}/${to}`)).toBe(true);
    await vi.waitFor(() => expect(getCompanion(key)!.mode).toBe("app"));
    expect(evaluate.mock.lastCall![0]).toContain(
      `target = ${JSON.stringify(`${mail.baseUrl}/${to}`)}`,
    );
    expect(getCompanion(key)!.loadId).toBe(loadId);
    unregister();
    closeCompanion(key);
  });

  it("loads the page when the open app cannot be moved", async () => {
    const unregister = registerGuest(key, { evaluate: () => Promise.reject(new Error("gone")) });
    const { loadId } = showCompanion(key, { ...mail, url: mail.baseUrl });
    reportLoaded(key, loadId);
    setCompanionMode(key, "chat");
    openAppLink(key, `${mail.baseUrl}/thread/1`);
    await vi.waitFor(() =>
      expect(getCompanion(key)).toMatchObject({ mode: "app", url: `${mail.baseUrl}/thread/1` }),
    );
    expect(getCompanion(key)!.loadId).toBeGreaterThan(loadId);
    unregister();
    closeCompanion(key);
  });

  it("keeps an open item when the agent, not a tap, asks for the page under it", async () => {
    const evaluate = vi.fn(async (_script: string) => `${mail.baseUrl}/home?thread=1`);
    const unregister = registerGuest(key, { evaluate });
    reportLoaded(key, showCompanion(key, { ...mail, url: mail.baseUrl }).loadId);
    await createThreadPaneHost(key).show({
      ...mail,
      url: `${mail.baseUrl}/home`,
      wholeApp: false,
    });
    expect(evaluate).toHaveBeenCalledExactlyOnceWith("location.href");
    unregister();
    closeCompanion(key);
  });

  it.each([
    "https://example.com/mail-2/home",
    "/design/LICENSE",
    "/design/notes.md",
    "/mail-2/src/index.ts:12",
  ])("leaves %s to the browser or file viewer", (href) => {
    expect(openAppLink(key, href)).toBe(false);
    expect(getCompanion(key)).toBeNull();
  });
});

describe("companion view", () => {
  const key = "env\u0000view";
  const app = { app: "tasks", name: "Tasks", baseUrl: BASE, url: BASE };

  it("opens on the app, keeps the chat view across a reload, and opens the app again on a new launch", () => {
    expect(showCompanion(key, app).mode).toBe("app");
    setCompanionMode(key, "chat");
    expect(showCompanion(key, app, { reload: true }).mode).toBe("chat");
    expect(showCompanion(key, { ...app, url: `${BASE}/home` }).mode).toBe("app");
    closeCompanion(key);
  });
});

describe("web view evaluator", () => {
  it("resolves with the page's answer and rejects with its error", async () => {
    const sent: string[] = [];
    const evaluator = createWebViewEvaluator();
    evaluator.attach((script) => sent.push(script));
    const ok = evaluator.evaluate("1 + 1");
    expect(
      evaluator.handleMessage(JSON.stringify({ t: "an-eval", id: 1, ok: true, value: 2 })),
    ).toBe(true);
    expect(await ok).toBe(2);
    const bad = evaluator.evaluate("boom()");
    evaluator.handleMessage(JSON.stringify({ t: "an-eval", id: 2, ok: false, message: "nope" }));
    await expect(bad).rejects.toThrow("nope");
    expect(evaluator.handleMessage("not ours")).toBe(false);
    expect(sent[0]).toContain("1 + 1");
  });
});

describe("google sign-in hand-off", () => {
  const start = `${BASE.replace("/tasks-2", "")}/tasks-2/_agent-native/google/auth-url?return=%2Ftasks-2%2Fhome&redirect=1`;
  it("recognises the app's start address and Google's page, and nothing else", () => {
    const origin = "https://labs.example";
    expect(isGoogleAuthStart(start, origin)).toBe(true);
    expect(isGoogleAuthStart("https://evil.example/_agent-native/google/auth-url", origin)).toBe(
      false,
    );
    expect(isGoogleAuthStart(`${origin}/tasks-2/home`, origin)).toBe(false);
    expect(isGoogleConsent("https://accounts.google.com/o/oauth2/v2/auth?state=a")).toBe(true);
    expect(isGoogleConsent("https://accounts.google.com.evil.example/")).toBe(false);
  });

  it("asks for the mobile form without the redirect flag", () => {
    expect(googleAuthJsonUrl(start)).toBe(
      "https://labs.example/tasks-2/_agent-native/google/auth-url?return=%2Ftasks-2%2Fhome&mobile=1",
    );
  });

  it("accepts a token only for the state this device started", () => {
    const done = "agentnative://oauth-complete?token=abc&state=s1";
    expect(parseOAuthCallback(done, "s1")).toBe("abc");
    expect(parseOAuthCallback(done, "other")).toBeNull();
    expect(parseOAuthCallback(done, null)).toBeNull();
    expect(parseOAuthCallback("https://evil.example/?token=abc&state=s1", "s1")).toBeNull();
    expect(sessionPromoteUrl(BASE, "a b")).toBe(
      `${BASE}/_agent-native/auth/session?_session=a%20b`,
    );
    expect(isSessionPromoteUrl(sessionPromoteUrl(BASE, "x"))).toBe(true);
    expect(isSessionPromoteUrl(`${BASE}/home`)).toBe(false);
  });
});
