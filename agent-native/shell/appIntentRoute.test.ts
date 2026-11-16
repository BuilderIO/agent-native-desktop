import { describe, expect, it, vi } from "vite-plus/test";
import type { AppIntentRouteResult } from "@t3tools/contracts";

import {
  planRouteResult,
  previousTurnText,
  routeResultFromTransportError,
  runAppIntentRoute,
  type AppRouteRun,
} from "./appIntentRoute";

const installed = (app: string) => ["mail", "calendar", "tasks"].includes(app);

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
    isInstalled: installed,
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
      isInstalled: installed,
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
