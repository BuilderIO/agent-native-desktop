import { describe, expect, it, vi } from "vite-plus/test";
import type { AppIntentRouteResult } from "@t3tools/contracts";

import {
  planRouteResult,
  previousTurnText,
  routeResultFromTransportError,
  runAppIntentRoute,
  withDispatchApproval,
  type AppRouteRun,
} from "./appIntentRoute";

const installed = (app: string) =>
  ({ mail: "mail", calendar: "calendar", tasks: "tasks", "content-2": "content" })[app] ?? null;

const run = (
  result: AppIntentRouteResult | Promise<AppIntentRouteResult>,
  overrides: Partial<AppRouteRun> = {},
) => {
  const open = vi.fn();
  const call = vi.fn(async () => result);
  const promise = runAppIntentRoute({
    request: { message: "anything" },
    call,
    keywordApp: () => null,
    shownApp: () => null,
    installedApp: installed,
    isCurrent: () => true,
    open,
    now: () => 0,
    ...overrides,
  });
  return { open, call, promise };
};

describe("route outcomes", () => {
  it.each([
    ["ok with an app", { status: "ok", app: "mail" }, "mail", "opened"],
    ["ok with none", { status: "ok", app: "none" }, null, "chat_only"],
    ["not_configured", { status: "not_configured", reason: "x" }, null, "skipped"],
    ["failed", { status: "failed", reason: "x" }, null, "skipped"],
    ["an app that is not installed", { status: "ok", app: "crm-2" }, null, "skipped"],
    ["a Labs catalog id", { status: "ok", app: "content-2" }, "content", "opened"],
  ] as const)("%s", async (_name, result, opened, kind) => {
    const { open, promise } = run(result);
    const record = await promise;
    expect(record.disposition.kind).toBe(kind);
    if (opened === null) expect(open).not.toHaveBeenCalled();
    else expect(open).toHaveBeenCalledExactlyOnceWith(opened);
  });

  it("never guesses an app when the route has no answer", async () => {
    const { open, promise } = run({ status: "failed", reason: "x" });
    expect(await promise).toMatchObject({ route: "unrouted", outcome: "failed" });
    expect(open).not.toHaveBeenCalled();
  });

  it("treats a rejected call as failed", async () => {
    const open = vi.fn();
    const record = await runAppIntentRoute({
      request: { message: "x" },
      call: () => Promise.reject(new Error("socket closed")),
      keywordApp: () => null,
      shownApp: () => null,
      installedApp: installed,
      isCurrent: () => true,
      open,
      now: () => 0,
    });
    expect(record).toMatchObject({ outcome: "failed", disposition: { reason: "failed" } });
    expect(open).not.toHaveBeenCalled();
  });

  it("carries the hosted timing into the record", async () => {
    const ticks = [100, 340];
    const { promise } = run(
      { status: "ok", app: "none", cached: true, latencyMs: 12, model: "m" },
      { now: () => ticks.shift()! },
    );
    expect(await promise).toMatchObject({
      route: "none",
      latencyMs: 240,
      cached: true,
      hostedLatencyMs: 12,
      model: "m",
    });
  });
});

describe("parallel start", () => {
  it("calls the route before returning and without waiting on it", async () => {
    let answer!: (result: AppIntentRouteResult) => void;
    const { call, promise, open } = run(
      new Promise<AppIntentRouteResult>((resolve) => {
        answer = resolve;
      }),
    );
    expect(call).toHaveBeenCalledTimes(1);
    expect(open).not.toHaveBeenCalled();
    answer({ status: "ok", app: "calendar" });
    await promise;
    expect(open).toHaveBeenCalledWith("calendar");
  });
});

describe("switch on disagreement", () => {
  it("switches from the keyword guess to the route's app", async () => {
    const { open, promise } = run(
      { status: "ok", app: "calendar" },
      { keywordApp: () => "mail", shownApp: () => "mail" },
    );
    expect((await promise).disposition).toEqual({ kind: "switched", from: "mail", to: "calendar" });
    expect(open).toHaveBeenCalledExactlyOnceWith("calendar");
  });

  it("leaves the pane alone when the route agrees with it", async () => {
    const { open, promise } = run(
      { status: "ok", app: "mail" },
      { keywordApp: () => "mail", shownApp: () => "mail" },
    );
    expect((await promise).disposition).toEqual({ kind: "kept", app: "mail" });
    expect(open).not.toHaveBeenCalled();
  });

  it("does not move a pane the agent or person changed meanwhile", async () => {
    const { open, promise } = run(
      { status: "ok", app: "calendar" },
      { keywordApp: () => "mail", isCurrent: () => false },
    );
    expect((await promise).disposition).toEqual({ kind: "skipped", reason: "stale" });
    expect(open).not.toHaveBeenCalled();
  });

  it("keeps the keyword guess open when the route says none", () => {
    expect(planRouteResult({ status: "ok", app: "none" }, "mail", "mail", installed)).toEqual({
      open: null,
      disposition: { kind: "chat_only" },
    });
  });
});

describe("firm keyword routes", () => {
  it.each([
    ["open my design review notes", "design", "meeting-notes"],
    ["search my notes for pricing", "content-2", "meeting-notes"],
    ["pull up my voice notes", "voice", "clips"],
    ["dictionary add Kubernetes", "content-2", "voice"],
    ["what meetings did i have", "calendar", "clips"],
    ["show what i dictated", "voice", "clips"],
    ["show my automations", "analytics", "automations"],
    ["how's indexing going", "automations", "brain"],
    ["show my saved insights", "crm", "product-analytics"],
  ])("%s outranks the hosted pick %s", async (message, hosted, app) => {
    const { open, promise } = run(
      { status: "ok", app: hosted },
      {
        request: { message },
        installedApp: (id) => ({ [hosted]: hosted, [app]: app })[id] ?? null,
        shownApp: () => "crm",
      },
    );
    expect((await promise).route).toBe(app);
    expect(open).toHaveBeenCalledExactlyOnceWith(app);
  });

  it.each(["what apps do I have", "show my apps", "list the apps in this workspace"])(
    "%s stays in chat even when the hosted pick is CRM",
    async (message) => {
      const { open, promise } = run(
        { status: "ok", app: "crm" },
        { request: { message }, installedApp: (id) => id },
      );
      expect((await promise).disposition).toEqual({ kind: "chat_only" });
      expect(open).not.toHaveBeenCalled();
    },
  );
});

describe("follow-up context", () => {
  it.each([
    ["reply to that: thanks, tomorrow", "mail", "mail"],
    ["what is the task called now?", "tasks", "tasks"],
    ["draft a reply to the first email saying thanks", "mail", "mail"],
    ["write back, ill check tomorrow", "mail", "mail"],
    ["write up a launch plan doc", "content", "content"],
    ["new doc: launch plan", "content", "content"],
    ["whats my last few meetings", "meeting-notes", "meeting-notes"],
    ["show my lists", "crm", "crm"],
    ["find my draft about pricing", "social", "social"],
    ["what's open right now", "mail", "mail"],
    ["which meeting is this", "meeting-notes", "meeting-notes"],
    ["tell me about this meeting", "calendar", "calendar"],
    ["my tasks", "crm", "crm"],
    ["recent voice notes", "clips", "clips"],
    ["show my saved insights", "clips", "clips"],
    ["show my recent projects", "analytics", "analytics"],
    ["open the schedule", "social", "social"],
    ["followup draft pls", "mail", "mail"],
    ["email everyone in my first meeting tmrw", "mail", "mail"],
    ["email myself the monthly orders", "mail", "mail"],
  ])("keeps %s in %s despite the hosted guess", async (message, app, expected) => {
    const { open, promise } = run(
      { status: "ok", app: "tasks" },
      {
        request: { message, openApp: app },
        shownApp: () => app,
        installedApp: (id) => id,
      },
    );
    expect((await promise).route).toBe(expected);
    expect(open).not.toHaveBeenCalled();
  });
  it.each([
    ["open Voice history", "clips", "voice"],
    ["show me my saved insights", "crm", "product-analytics"],
    ["how's indexing going", "automations", "brain"],
    ["open Clips dictations", "voice", "clips"],
    ["open Tasks", "crm", "tasks"],
    ["open my mail inbox", "social", "mail"],
    ["my tasks", "mail", "tasks"],
    ["the schedule", "crm", "calendar"],
    ["open Calendar for this meeting", "meeting-notes", "calendar"],
    ["open Analytics", "mail", "analytics"],
    ["show my calendar tomorrow", "meeting-notes", "calendar"],
    ["search my docs for onboarding", "mail", "content-2"],
    ["write an email to Avery about the renewal", "crm", "mail"],
  ])("allows a clear switch: %s", async (message, app, expected) => {
    const { open, promise } = run(
      { status: "ok", app: expected },
      {
        request: { message, openApp: app },
        shownApp: () => app,
        installedApp: (id) => id,
      },
    );
    expect((await promise).route).toBe(expected);
    expect(open).toHaveBeenCalledWith(expected);
  });
});

describe("previousTurnText", () => {
  it("pairs the last reply with the message before it", () => {
    expect(
      previousTurnText([
        { role: "user", text: "show my calendar" },
        { role: "assistant", text: "You have 3 meetings." },
      ]),
    ).toBe("User: show my calendar\nAssistant: You have 3 meetings.");
  });

  it("is undefined for a first message", () => {
    expect(previousTurnText([{ role: "user", text: "hi" }])).toBeUndefined();
  });
});

describe("routeResultFromTransportError", () => {
  it("reads a server without the route as not deployed", () => {
    expect(
      routeResultFromTransportError(new Error("Unknown request tag: appIntent.route")),
    ).toEqual({ status: "not_configured", reason: "server_without_route" });
  });

  it("reads any other error as failed", () => {
    expect(routeResultFromTransportError(new Error("boom"))).toEqual({
      status: "failed",
      reason: "boom",
    });
  });
});

describe("withDispatchApproval", () => {
  const needsApproval: AppIntentRouteResult = {
    status: "not_configured",
    reason: "dispatch_not_connected",
    approvalUrl: "https://labs.example.test/dispatch/mcp/connect?user_code=ABCD-1234",
  };
  const routed: AppIntentRouteResult = { status: "ok", app: "calendar" };

  it("approves with the person's session and routes the same message again", async () => {
    const call = vi.fn().mockResolvedValueOnce(needsApproval).mockResolvedValueOnce(routed);
    const approve = vi.fn(async () => true);
    const request = { message: "whats on my calendar tomorrow" };
    await expect(withDispatchApproval(call, approve)(request)).resolves.toEqual(routed);
    expect(approve).toHaveBeenCalledWith(needsApproval.approvalUrl);
    expect(call).toHaveBeenCalledTimes(2);
    expect(call).toHaveBeenLastCalledWith(request);
  });

  it.each([
    ["no signed-in page can approve", vi.fn(async () => false)],
    [
      "the approval throws",
      vi.fn(async () => {
        throw new Error("webview gone");
      }),
    ],
  ])("keeps the original answer when %s", async (_name, approve) => {
    const call = vi.fn(async () => needsApproval);
    await expect(withDispatchApproval(call, approve)({ message: "hi" })).resolves.toEqual(
      needsApproval,
    );
    expect(call).toHaveBeenCalledTimes(1);
  });

  it("leaves every other answer alone", async () => {
    const approve = vi.fn(async () => true);
    for (const result of [
      routed,
      { status: "not_configured", reason: "dispatch_not_connected" },
      { status: "failed", reason: "x", approvalUrl: "https://labs.example.test/x" },
    ] as const) {
      const call = vi.fn(async () => result);
      await expect(withDispatchApproval(call, approve)({ message: "hi" })).resolves.toEqual(result);
      expect(call).toHaveBeenCalledTimes(1);
    }
    expect(approve).not.toHaveBeenCalled();
  });
});
