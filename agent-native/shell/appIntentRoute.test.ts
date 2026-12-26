import { describe, expect, it, vi } from "vite-plus/test";
import type { AppIntentRouteResult } from "@t3tools/contracts/agentNativeApps";

import {
  planRouteResult,
  previousTurnText,
  routeResultFromTransportError,
  runAppIntentRoute,
  type AppRouteRun,
  type AppRouteRequest,
} from "./appIntentRoute";

const installed = (app: string) =>
  ({ mail: "mail", calendar: "calendar", tasks: "tasks", "content-2": "content" })[app] ?? null;

const run = (
  result: AppIntentRouteResult | Promise<AppIntentRouteResult>,
  overrides: Partial<AppRouteRun> = {},
) => {
  const open = vi.fn();
  const call = vi.fn(async (_request: AppRouteRequest) => result);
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
    ["ok with an app", { status: "ok", app: "mail", paneChoice: true }, "mail", "opened"],
    ["ok with none", { status: "ok", app: "none" }, null, "chat_only"],
    ["not_configured", { status: "not_configured", reason: "x" }, null, "skipped"],
    ["failed", { status: "failed", reason: "x" }, null, "skipped"],
    [
      "an app that is not installed",
      { status: "ok", app: "crm-2", paneChoice: true },
      null,
      "skipped",
    ],
    [
      "a Labs catalog id",
      { status: "ok", app: "content-2", paneChoice: true },
      "content",
      "opened",
    ],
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

  it("records a hosted proposal without switching the visible pane", async () => {
    const { open, promise } = run(
      { status: "ok", app: "calendar" },
      { request: { message: "am I free tomorrow?", openApp: "mail" }, shownApp: () => "mail" },
    );
    expect(await promise).toMatchObject({
      route: "calendar",
      disposition: { kind: "kept", app: "mail" },
    });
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
    answer({ status: "ok", app: "calendar", paneChoice: true });
    await promise;
    expect(open).toHaveBeenCalledWith("calendar");
  });
});

describe("switch on disagreement", () => {
  it("switches from the keyword guess to the route's app", async () => {
    const { open, promise } = run(
      { status: "ok", app: "calendar", paneChoice: true },
      { keywordApp: () => "mail", shownApp: () => "mail" },
    );
    expect((await promise).disposition).toEqual({ kind: "switched", from: "mail", to: "calendar" });
    expect(open).toHaveBeenCalledExactlyOnceWith("calendar");
  });

  it("leaves the pane alone when the route agrees with it", async () => {
    const { open, promise } = run(
      { status: "ok", app: "mail", paneChoice: true },
      { keywordApp: () => "mail", shownApp: () => "mail" },
    );
    expect((await promise).disposition).toEqual({ kind: "kept", app: "mail" });
    expect(open).not.toHaveBeenCalled();
  });

  it("does not move a pane the agent or person changed meanwhile", async () => {
    const { open, promise } = run(
      { status: "ok", app: "calendar", paneChoice: true },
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

describe("context-aware routes", () => {
  it.each([
    ["open my design review notes", "design"],
    ["search my notes for pricing", "content-2"],
    ["pull up my voice notes", "voice"],
    ["dictionary add Kubernetes", "content-2"],
    ["what meetings did i have", "calendar"],
    ["show what i dictated", "voice"],
    ["how's indexing going", "automations"],
    ["show my saved insights", "product-analytics"],
  ])("%s can record an implicit proposal without opening it", async (message, hosted) => {
    const { open, promise } = run(
      { status: "ok", app: hosted },
      { request: { message }, installedApp: (id) => id, shownApp: () => null },
    );
    expect((await promise).route).toBe(hosted);
    expect(open).not.toHaveBeenCalled();
  });

  it("opens only the destination committed by the routing service", async () => {
    const { open, promise } = run(
      { status: "ok", app: "calendar", paneChoice: true },
      { request: { message: "open calendar", openApp: "mail" }, shownApp: () => "mail" },
    );
    expect((await promise).disposition).toEqual({ kind: "switched", from: "mail", to: "calendar" });
    expect(open).toHaveBeenCalledExactlyOnceWith("calendar");
  });
});

describe("follow-up context", () => {
  it("leaves the pane alone when the routing service defers", async () => {
    const { open, promise } = run(
      { status: "ok", app: "none" },
      { request: { message: "add it there", openApp: "tasks" }, shownApp: () => "tasks" },
    );
    expect((await promise).disposition).toEqual({ kind: "chat_only" });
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
      { status: "ok", app: expected, paneChoice: true },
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

  it("retains three user turns across commentary and an intervening review denial", () => {
    const context = previousTurnText([
      { role: "user", text: "older unrelated request" },
      { role: "assistant", text: "Older answer" },
      { role: "user", text: "draft an announcement thread" },
      { role: "assistant", text: "Draft saved in Social." },
      { role: "user", text: "what's on my todo list" },
      { role: "assistant", text: "Checking." },
      { role: "assistant", text: "You have five tasks in Tasks." },
      { role: "user", text: "Denied create-event in calendar. Do not run it." },
      { role: "assistant", text: "Understood." },
      { role: "user", text: "ok thanks. add post the social post there" },
    ]);
    expect(context).toBe(
      "User: draft an announcement thread\nAssistant: Draft saved in Social.\n" +
        "User: what's on my todo list\nAssistant: You have five tasks in Tasks.\n" +
        "User: Denied create-event in calendar. Do not run it.\nAssistant: Understood.",
    );
  });

  it("bounds long exchanges and includes the visible app route in the hosted request", async () => {
    const originalDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
    Object.defineProperty(globalThis, "document", {
      configurable: true,
      value: {
        querySelector: () => ({
          getURL: () => "https://apps.example.invalid/tasks-2/my-issues?tab=assigned",
        }),
      },
    });
    using _document = {
      [Symbol.dispose]() {
        if (originalDocument) Object.defineProperty(globalThis, "document", originalDocument);
        else Reflect.deleteProperty(globalThis, "document");
      },
    };
    const previousTurn = previousTurnText(
      Array.from({ length: 8 }, (_, index) => ({
        role: index % 2 ? "assistant" : "user",
        text: "x".repeat(4000),
      })),
    );
    const { call, promise } = run(
      { status: "ok", app: "social", paneChoice: true },
      {
        request: { message: "add post the social post there", openApp: "tasks", previousTurn },
        shownApp: () => "tasks",
      },
    );
    await promise;
    const request = call.mock.calls[0]![0];
    expect(request.previousTurn).toContain(
      "Current pane: tasks; route: /tasks-2/my-issues?tab=assigned",
    );
    expect(request.previousTurn!.length).toBeLessThanOrEqual(2000);
    expect(request.openApp).toBe("tasks");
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
