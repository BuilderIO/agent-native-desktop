import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  classifyDispatchLoadFailure,
  DISPATCH_STARTER_SETUP_IDS,
  requestDispatchStarterSetup,
} from "./workspaceAppStarterSetup";

const origin = "https://workspace.example.test";
const change = { operation: "apply", id: "mail-split-pane", enabled: false } as const;

function guest(href = `${origin}/dispatch/apps`) {
  const fetch = vi.fn<typeof globalThis.fetch>();
  vi.stubGlobal("location", { href });
  vi.stubGlobal("window", {});
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

afterEach(() => vi.unstubAllGlobals());

describe("desktop Dispatch starter setup", () => {
  it.each([
    change,
    { operation: "apply", id: "tasks-meeting-follow-ups", enabled: true },
    { operation: "apply", id: "tasks-meeting-follow-ups", enabled: false },
  ] as const)("writes $id=$enabled with a same-origin cookie session", async (change) => {
    const fetch = guest();
    fetch
      .mockResolvedValueOnce(Response.json({ ok: true }))
      .mockResolvedValueOnce(Response.json({ id: change.id, enabled: change.enabled }));
    const run = new Function(
      `return (${requestDispatchStarterSetup.toString()})`,
    )() as typeof requestDispatchStarterSetup;

    expect(await run(origin, DISPATCH_STARTER_SETUP_IDS, change)).toEqual({
      status: "applied",
      id: change.id,
      enabled: change.enabled,
    });
    const [capability, action] = fetch.mock.calls;
    expect(capability).toEqual([
      "/dispatch/_agent-native/ui-capability",
      expect.objectContaining({ credentials: "same-origin", redirect: "error" }),
    ]);
    expect(action).toEqual([
      "/dispatch/_agent-native/actions/apply-starter-setup?frontend=1",
      expect.objectContaining({
        method: "POST",
        credentials: "same-origin",
        mode: "same-origin",
        redirect: "error",
        body: JSON.stringify({ id: change.id, enabled: change.enabled }),
      }),
    ]);
    expect(new Headers(action?.[1]?.headers).has("authorization")).toBe(false);
  });

  it.each([{ id: change.id, enabled: true }, {}, { id: "mail-compose-dock", enabled: false }])(
    "rejects a successful HTTP response without the requested value (%j)",
    async (result) => {
      guest()
        .mockResolvedValueOnce(Response.json({ ok: true }))
        .mockResolvedValueOnce(Response.json(result));
      await expect(
        requestDispatchStarterSetup(origin, DISPATCH_STARTER_SETUP_IDS, change),
      ).resolves.toEqual({ status: "unavailable", failure: { code: "invalid-response" } });
    },
  );

  it.each(["https://different.example.test/dispatch", `${origin}/dispatch-other`])(
    "sends no request from an unexpected page (%s)",
    async (href) => {
      const fetch = guest(href);
      await expect(
        requestDispatchStarterSetup(origin, DISPATCH_STARTER_SETUP_IDS, change),
      ).resolves.toEqual({ status: "sign-in-required" });
      expect(fetch).not.toHaveBeenCalled();
    },
  );

  it("does not write if the app session has expired", async () => {
    const fetch = guest().mockResolvedValue(Response.json({}, { status: 401 }));
    await expect(
      requestDispatchStarterSetup(origin, DISPATCH_STARTER_SETUP_IDS, change),
    ).resolves.toEqual({ status: "sign-in-required" });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    [() => Promise.resolve(new Response(null, { status: 503 })), { code: "http", httpStatus: 503 }],
    [
      () => Promise.resolve(Response.json({ error: "Forbidden" }, { status: 403 })),
      { code: "http", httpStatus: 403 },
    ],
    [() => Promise.reject(new TypeError("Failed to fetch")), { code: "network" }],
    [
      () => Promise.reject(Object.assign(new Error("timed out"), { name: "TimeoutError" })),
      { code: "timeout" },
    ],
  ] as const)("reports a failed settings read with structured detail", async (respond, failure) => {
    guest().mockImplementationOnce(respond);
    await expect(
      requestDispatchStarterSetup(origin, DISPATCH_STARTER_SETUP_IDS, { operation: "read" }),
    ).resolves.toEqual({ status: "unavailable", failure });
  });

  it("treats a 403 signed_in_browser_required response as sign-in-required", async () => {
    guest().mockResolvedValueOnce(
      Response.json({ errorCode: "signed_in_browser_required" }, { status: 403 }),
    );
    await expect(
      requestDispatchStarterSetup(origin, DISPATCH_STARTER_SETUP_IDS, { operation: "read" }),
    ).resolves.toEqual({ status: "sign-in-required" });
  });

  it("classifies Chromium load errors without leaking URLs or raw messages", () => {
    expect(
      classifyDispatchLoadFailure(
        new Error(
          "ERR_INTERNET_DISCONNECTED (-106) loading 'https://labs.agent-native.com/secret'",
        ),
      ),
    ).toEqual({ code: "network", netError: "ERR_INTERNET_DISCONNECTED" });
    expect(classifyDispatchLoadFailure({ code: "ERR_CONNECTION_TIMED_OUT" })).toEqual({
      code: "timeout",
      netError: "ERR_CONNECTION_TIMED_OUT",
    });
    expect(
      classifyDispatchLoadFailure("ERR_CERT_AUTHORITY_INVALID for https://internal.invalid/token"),
    ).toEqual({ code: "load-failed", netError: "ERR_CERT_AUTHORITY_INVALID" });
    expect(classifyDispatchLoadFailure("something unexpected")).toEqual({ code: "load-failed" });
  });

  it("only advertises workflow switches the client knows", async () => {
    guest().mockResolvedValueOnce(
      Response.json({
        available: ["calendar-focus-blocks", "unknown-setup", "meetings-to-tasks"],
        overrides: { "calendar-focus-blocks": true },
      }),
    );
    await expect(
      requestDispatchStarterSetup(origin, DISPATCH_STARTER_SETUP_IDS, { operation: "read" }),
    ).resolves.toEqual({
      status: "ready",
      available: ["calendar-focus-blocks", "meetings-to-tasks"],
      overrides: { "calendar-focus-blocks": true },
    });
  });

  it("preserves an explicit opt-out and the absence of an override", async () => {
    const fetch = guest().mockResolvedValueOnce(
      Response.json({ overrides: { "mail-priority-inbox": false } }),
    );
    await expect(
      requestDispatchStarterSetup(origin, DISPATCH_STARTER_SETUP_IDS, { operation: "read" }),
    ).resolves.toEqual({ status: "ready", overrides: { "mail-priority-inbox": false } });
    expect(fetch).toHaveBeenCalledExactlyOnceWith(
      "/dispatch/_agent-native/actions/get-starter-setup-overrides",
      expect.objectContaining({
        method: "GET",
        credentials: "same-origin",
        headers: expect.objectContaining({ "X-Agent-Native-Frontend": "1" }),
      }),
    );
  });
});
