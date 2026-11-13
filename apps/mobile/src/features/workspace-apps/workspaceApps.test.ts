import { describe, expect, it, vi } from "vite-plus/test";

import { closeCompanion, getCompanion } from "./companionStore";
import { createThreadPaneHost, registerGuest, reportLoaded } from "./paneRegistry";
import { runPaneRequest, type PaneGuest, type PaneHost } from "./paneRequest";
import { createWebViewEvaluator } from "./webViewEvaluator";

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
    const host = hostFor(guestReturning(snapshot()), null);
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
    const href = vi.fn(async () => `${BASE}/home`);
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

  it("loads again for a different page of the app", async () => {
    const host = createThreadPaneHost(key, 1000);
    const unregister = registerGuest(key, { evaluate: async () => `${BASE}/home` });
    const first = host.show(target);
    reportLoaded(key, getCompanion(key)!.loadId);
    await first;
    const loadId = getCompanion(key)!.loadId;
    const second = host.show({ ...target, url: `${BASE}/issue/1`, wholeApp: false });
    await vi.waitFor(() => expect(getCompanion(key)!.loadId).toBeGreaterThan(loadId));
    reportLoaded(key, getCompanion(key)!.loadId);
    expect(await second).not.toBeNull();
    unregister();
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
