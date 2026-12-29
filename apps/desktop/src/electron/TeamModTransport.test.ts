import { describe, expect, it, vi } from "vite-plus/test";
import { personalApps } from "./PersonalApps.ts";
import { reviewStatus, storeAccount } from "./StorePublication.ts";
import {
  createCommunityTransport,
  createLabsTeamTransport,
  teamFetchScript,
} from "./TeamModTransport.ts";

const PAGE = "https://labs.agent-native.com/dispatch/_agent-native/auth/session";

function fakeView(reply: unknown, url = PAGE, status = 200) {
  const close = vi.fn();
  const run = vi.fn(async () => reply);
  const webContents = {
    setWindowOpenHandler: vi.fn(),
    on(event: string, listener: (event: unknown, url: string, code: number) => void) {
      if (event === "did-navigate") listener({}, url, status);
    },
    loadURL: vi.fn(async () => undefined),
    getURL: () => url,
    executeJavaScriptInIsolatedWorld: run,
    isDestroyed: () => false,
    close,
  };
  return { view: { webContents: webContents as never }, close, run, load: webContents.loadURL };
}

describe("team mods Labs transport", () => {
  it("embeds variable data as JSON and never as code", () => {
    const script = teamFetchScript({
      method: "POST",
      path: "/submit",
      headers: { "X-Agent-Native-CSRF": "1" },
      body: { title: `"});alert(1);//` },
    });
    expect(script).toContain("/dispatch/_agent-native/team-mods/submit");
    expect(script).toContain(`credentials":"same-origin"`);
    expect(script).toContain(`redirect":"error"`);
    expect(script.match(/alert\(1\)/g)?.length).toBe(1);
    expect(script).toContain(JSON.stringify(JSON.stringify({ title: `"});alert(1);//` })));
  });

  it("returns the parsed reply and always closes the hidden view", async () => {
    const { view, close, run } = fakeView({ status: 201, text: `{"key":"k"}` });
    const transport = createLabsTeamTransport(
      async () => ({}) as never,
      () => view,
    );
    await expect(transport({ method: "GET", path: "/list" })).resolves.toEqual({
      status: 201,
      json: { key: "k" },
    });
    expect(run).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("keeps the original deadline for a first list that takes twelve seconds", async () => {
    vi.useFakeTimers();
    try {
      const slow = fakeView({ status: 200, text: '{"items":[]}' });
      const load = Promise.withResolvers<undefined>();
      slow.load.mockReturnValueOnce(load.promise);
      const create = vi.fn(() => slow.view);
      const transport = createLabsTeamTransport(async () => ({}) as never, create);
      const pending = transport({ method: "GET", path: "/list?app=t3" });
      await vi.advanceTimersByTimeAsync(12_000);
      load.resolve(undefined);
      expect((await pending).status).toBe(200);
      expect(create).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it("recovers a cold list once, but never replays a write", async () => {
    const cold = fakeView(undefined);
    cold.load.mockRejectedValueOnce(new Error("net::ERR_NETWORK_CHANGED"));
    const warm = fakeView({ status: 200, text: '{"items":[]}' });
    const create = vi.fn(() => warm.view).mockReturnValueOnce(cold.view);
    const transport = createLabsTeamTransport(async () => ({}) as never, create, true);
    const list = { method: "GET", path: "/list" } as const;
    await expect(transport(list)).resolves.toEqual({ status: 200, json: { items: [] } });
    expect(cold.close).toHaveBeenCalledOnce();
    expect(warm.close).toHaveBeenCalledOnce();
    warm.run.mockRejectedValueOnce(new Error("net::ERR_NETWORK_CHANGED"));
    await expect(transport({ method: "POST", path: "/save" })).rejects.toThrow("NETWORK_CHANGED");
    expect(create).toHaveBeenCalledTimes(3);
  });

  it("prompts for sign-in on a cold load failure followed by a signed-out list", async () => {
    const cold = fakeView(undefined);
    cold.load.mockRejectedValueOnce(new Error("net::ERR_TIMED_OUT"));
    const warm = fakeView(null);
    warm.run
      .mockResolvedValueOnce({ status: 401, text: "{}" })
      .mockResolvedValueOnce('{"error":"Not authenticated"}');
    const create = vi.fn(() => warm.view).mockReturnValueOnce(cold.view);
    const transport = createLabsTeamTransport(async () => ({}) as never, create, true);
    const reply = await personalApps(
      { environment: "local", operation: "list" },
      transport,
      vi.fn(),
      vi.fn(),
    );
    expect(reply.status).toBe("signed-out");
    expect(create).toHaveBeenCalledTimes(2);
  });

  it("rechecks a rejected list for a signed-in session and stops on expiry", async () => {
    const denied = fakeView({ status: 401, text: "{}" });
    const signedIn = fakeView({ status: 200, text: '{"items":[]}' });
    const create = vi.fn(() => signedIn.view).mockReturnValueOnce(denied.view);
    const transport = createLabsTeamTransport(async () => ({}) as never, create, true);
    const list = { method: "GET", path: "/list" } as const;
    denied.run
      .mockResolvedValueOnce({ status: 401, text: "{}" })
      .mockResolvedValueOnce('{"email":"qa@example.test"}');
    expect((await transport(list)).status).toBe(200);
    create.mockReturnValueOnce(denied.view);
    denied.run
      .mockResolvedValueOnce({ status: 401, text: "{}" })
      .mockResolvedValueOnce('{"error":"Not authenticated"}');
    expect((await transport(list)).status).toBe(401);
    expect(create).toHaveBeenCalledTimes(3);
  });

  it.each(["cold", "active", "unreadable", "unavailable"])(
    "never treats an unconfirmed list denial as sign-out (%s)",
    async (scenario) => {
      const denial = { status: 401, text: "{}" };
      const denied = fakeView(denial, PAGE, scenario === "unavailable" ? 503 : 200);
      if (scenario === "cold") denied.load.mockRejectedValueOnce(new Error("network changed"));
      for (let i = 0; i < 2; i++) {
        denied.run.mockResolvedValueOnce(denial);
        if (scenario === "unreadable") denied.run.mockRejectedValueOnce(new Error("view closed"));
        else if (scenario !== "unavailable")
          denied.run.mockResolvedValueOnce('{"email":"qa@example.test"}');
      }
      const transport = createLabsTeamTransport(
        async () => ({}) as never,
        () => denied.view,
        true,
      );
      expect((await transport({ method: "GET", path: "/list" })).status).toBe(503);
      expect(denied.close).toHaveBeenCalledTimes(2);
    },
  );

  it("refuses a page that was redirected off the first-party page, and a traversal path", async () => {
    const off = fakeView({ status: 200, text: "{}" }, "https://example.com/");
    const transport = createLabsTeamTransport(
      async () => ({}) as never,
      () => off.view,
    );
    await expect(transport({ method: "GET", path: "/list" })).rejects.toThrow();
    expect(off.run).not.toHaveBeenCalled();
    expect(off.close).toHaveBeenCalledTimes(1);
    await expect(transport({ method: "GET", path: "/../x" })).rejects.toThrow("Bad path");
  });
});

describe("community listings", () => {
  it.each([
    ["POST", 60_000],
    ["DELETE", 60_000],
    ["GET", 20_000],
  ] as const)("bounds %s without replaying a slow listing request", async (method, deadline) => {
    vi.useFakeTimers();
    try {
      const reply = Promise.withResolvers<unknown>();
      const slow = fakeView(reply.promise);
      const transport = createCommunityTransport(
        async () => ({}) as never,
        () => slow.view,
      );
      const path = "/_agent-native/community-mod-review";
      const pending = transport({ method, path: method === "POST" ? path : path + "?id=one" });
      const result =
        method === "POST"
          ? expect(pending).resolves.toMatchObject({ status: 200 })
          : expect(pending).rejects.toThrow("too long");
      await vi.advanceTimersByTimeAsync(deadline - 1);
      expect(slow.close).not.toHaveBeenCalled();
      if (method === "POST") reply.resolve({ status: 200, text: "{}" });
      await vi.advanceTimersByTimeAsync(1);
      await result;
      expect(slow.run).toHaveBeenCalledOnce();
      expect(slow.close).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it("reads the embedded account again after sign-in and refuses an account change", async () => {
    const session = { fetch: vi.fn() };
    const account = "a".repeat(64);
    const signedIn = fakeView({ status: 200, text: JSON.stringify({ account }) });
    const create = vi
      .fn(() => signedIn.view)
      .mockReturnValueOnce(fakeView({ status: 401, text: "{}" }).view);
    const transport = createCommunityTransport(async () => session as never, create);
    const refresh = () =>
      reviewStatus(transport, async () => undefined, true, "", "app", "owner/app");
    await expect(refresh()).resolves.toMatchObject({ signInRequired: "store" });
    await expect(refresh()).resolves.toMatchObject({ destination: { account, repo: "owner/app" } });
    expect(create).toHaveBeenCalledWith(session);
    expect(signedIn.load).toHaveBeenCalledWith(PAGE, expect.anything());
    expect(signedIn.run).toHaveBeenCalledWith(1002, [
      { code: expect.stringContaining("/dispatch/_agent-native/community-apps?account=1") },
    ]);
    expect(session.fetch).not.toHaveBeenCalled();
    await expect(storeAccount(transport, "b".repeat(64))).rejects.toThrow("account changed");
    signedIn.run.mockResolvedValueOnce({ status: 503, text: "{}" });
    await expect(refresh()).resolves.toMatchObject({
      receiptError: expect.stringContaining("Try again"),
    });
  });

  it.each(["community-apps", "community-mod-review"])(
    "keeps %s receipts and writes first-party, without replaying submissions",
    async (route) => {
      const path = "/_agent-native/" + route;
      const view = fakeView({ status: 200, text: "{}" });
      const create = vi.fn(() => view.view);
      const fetch = vi.fn(async () => new Response("{}"));
      const transport = createCommunityTransport(async () => ({ fetch }) as never, create);
      await transport({ method: "GET", path: path + "?id=a%2Fb" });
      expect(view.run).toHaveBeenCalledWith(1002, [
        { code: expect.stringContaining("/dispatch" + path + "?id=a%2Fb") },
      ]);
      view.run.mockRejectedValueOnce(new Error("offline"));
      await expect(
        transport({
          method: "POST",
          path,
          headers: { "X-Agent-Native-Store-Account": "account" },
          body: { title: "local" },
        }),
      ).rejects.toThrow("offline");
      expect(view.run).toHaveBeenLastCalledWith(1002, [
        {
          code: expect.stringMatching(
            /"X-Agent-Native-Store-Account":"account".*"X-Agent-Native-CSRF":"1"/,
          ),
        },
      ]);
      expect(view.close).toHaveBeenCalledTimes(2);
      await transport({ method: "GET", path });
      await transport({ method: "GET", path: path + "/revocations" });
      await expect(
        transport({ method: "GET", path: "/_agent-native/other?account=1" }),
      ).rejects.toThrow("Unknown");
      expect(fetch).toHaveBeenCalledTimes(2);
      expect(create).toHaveBeenCalledTimes(2);
    },
  );
});
