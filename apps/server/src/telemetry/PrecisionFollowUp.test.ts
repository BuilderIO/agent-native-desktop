import { MessageId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { type OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Scope from "effect/Scope";
import * as TestClock from "effect/testing/TestClock";

import {
  AgentNativeAppsToolkit,
  AppImageToolkit,
  PosthogChartToolkit,
} from "../mcp/toolkits/agentNativeApps/tools.ts";
import { CustomAppsToolkit } from "../mcp/toolkits/customApps/tools.ts";
import type * as AnalyticsService from "./AnalyticsService.ts";
import * as PrecisionFollowUp from "./PrecisionFollowUp.ts";

const WORKTREES = "/home/.t3/custom-apps/worktrees";

const fileChange = (fields: Record<string, unknown> = {}) =>
  ({
    type: "file_change",
    status: "completed",
    fileName: "/work/src/index.ts",
    diffStr: "-a\n+b\n",
    ...fields,
  }) as unknown as OrchestrationV2TurnItem;

const tool = (toolName: string, input: unknown = {}) =>
  ({
    type: "dynamic_tool",
    status: "completed",
    toolName,
    input,
  }) as unknown as OrchestrationV2TurnItem;

const describeWork = (turnItems: ReadonlyArray<OrchestrationV2TurnItem>, originApp?: string) =>
  PrecisionFollowUp.describeWork({ turnItems, worktreesDir: WORKTREES, originApp });

describe("follow-up labels", () => {
  it.each([
    ["a workspace app chat", '["beta","mail"]', "mail-2"],
    ["a Store editor chat", '["editor","figcraft"]', "figcraft"],
    ["a plain public app id", "excalidraw", "excalidraw"],
    ["a private workspace app", '["beta","acme-payroll"]', "other"],
    ["a connected workspace's app of a public name", '["ws-acme","mail"]', "other"],
    ["the browser", "browser", "other"],
    ["a broken key", "[not json", "other"],
    ["a plain chat", undefined, "other"],
  ])("names only public Store apps: %s", (_name, originApp, expected) => {
    expect(describeWork([fileChange()], originApp).workApp).toBe(expected);
  });

  const inMail = '["beta","mail"]';
  const worktree = (app: string) => fileChange({ fileName: `${WORKTREES}/${app}/src/page.tsx` });

  it.each([
    ["the app whose copy changed, over the chat's", [worktree("design")], "design"],
    ["an app a tool named", [tool("t3-code.app_get_state", { app: "zed" })], "zed"],
    [
      "one public mod",
      [tool("mcp__t3-code__custom_app_install_mod", { appId: "clips", modId: "figcraft-classic" })],
      "figcraft-classic",
    ],
    [
      "several mods of one app as the app",
      [
        tool("t3-code.app_install_mod", {
          app: "figcraft",
          mods: ["figcraft-classic", "figcraft-merge-shades"],
        }),
      ],
      "figcraft",
    ],
    [
      "a private mod as its public app",
      [tool("custom_app_install_mod", { appId: "clips", modId: "our-secret-mod" })],
      "clips",
    ],
    ["a custom app", [tool("custom_app_prepare", { appId: "acme-payroll" })], "other"],
    ["a custom app's copy", [worktree("acme-payroll")], "other"],
    ["two apps", [worktree("design"), worktree("clips")], "other"],
    ["another server's tool", [tool("mcp__acme__app_get", { app: "zed" })], "mail-2"],
  ])("reports %s", (_name, turnItems, expected) => {
    expect(describeWork(turnItems, inMail).workApp).toBe(expected);
  });

  it.each([
    ["publish", [fileChange(), tool("t3-code.app_open_publish_mod")]],
    ["install", [tool("mcp__t3-code__agent_native_app_import_github")]],
    ["install", [tool("agent_native_app_get", { app: "zed", action: "get" })]],
    ["other", [tool("agent_native_app_get", { app: "zed", action: "open" })]],
    ["mod", [fileChange(), tool("custom_app_prepare", { appId: "mail-2" })]],
    ["mod", [worktree("clips")]],
    ["create", [fileChange({ diffStr: "--- /dev/null\n+++ b/a.ts\n" })]],
    ["create", [fileChange({ changes: [{ operation: "add", path: "/work/a.ts" }] })]],
    ["edit", [fileChange()]],
    ["edit", [fileChange(), tool("mcp__acme__app_open_publish_mod")]],
    ["other", [tool("web_fetch")]],
  ])("reports %s from the run's own tools", (activity, turnItems) => {
    expect(describeWork(turnItems).activity).toBe(activity);
  });

  it("reads this app's own tools under OpenCode's server prefix, and no other server's", () => {
    const run = (toolName: string) =>
      describeWork([tool(toolName, { app: "zed", mods: ["figcraft-classic"] })]);
    for (const server of ["t3-code", "t3-code-c26f2f1fb6fbbcc2"]) {
      expect(run(`${server}_app_install_mod`)).toEqual({
        workApp: "figcraft-classic",
        activity: "mod",
      });
      expect(run(`${server}_app_open_publish_app`).activity).toBe("publish");
    }
    for (const toolName of [
      "t3-code-web_app_install_mod",
      "my-t3-code_app_install_mod",
      "acme_app_install_mod",
      "t3-code-c26f2f1fb6fbbcc2_app_delete_everything",
    ]) {
      expect(run(toolName)).toEqual({ workApp: "other", activity: "other" });
    }
    const defined = [
      AgentNativeAppsToolkit,
      AppImageToolkit,
      PosthogChartToolkit,
      CustomAppsToolkit,
    ].flatMap((toolkit) => Object.keys(toolkit.tools));
    expect([...PrecisionFollowUp.OWN_APP_TOOLS].toSorted()).toEqual(
      defined.filter((name) => /^(?:app|custom_app|agent_native)_/u.test(name)).toSorted(),
    );
  });

  it("finds an app's copy under a Windows path", () => {
    const windows = PrecisionFollowUp.describeWork({
      turnItems: [fileChange({ fileName: "C:\\t3\\custom-apps\\worktrees\\clips\\a.ts" })],
      worktreesDir: "C:\\t3/custom-apps/worktrees",
    });
    expect(windows.workApp).toBe("clips");
  });

  it("lists the public Store and nothing typed by a person", () => {
    expect(PrecisionFollowUp.PUBLIC_STORE_APPS).toContain("mail-2");
    expect(PrecisionFollowUp.PUBLIC_STORE_MODS).toContain("figcraft-classic");
    expect(PrecisionFollowUp.PUBLIC_STORE_APPS).not.toContain("other");
    for (const id of [
      ...PrecisionFollowUp.PUBLIC_STORE_APPS,
      ...PrecisionFollowUp.PUBLIC_STORE_MODS,
    ]) {
      expect(id).toMatch(/^[a-z0-9][a-z0-9-]*$/);
    }
  });
});

describe("waiting for the next step", () => {
  const threadId = ThreadId.make("thread:one");
  const elsewhere = ThreadId.make("thread:two");
  const followUpRunId = RunId.make("run:follow-up");

  const signal = (followUpModel = "model-a"): PrecisionFollowUp.FollowUpSignal => ({
    threadId,
    priorRunId: RunId.make("run:prior"),
    priorUserMessageId: MessageId.make("msg:prior"),
    nextMessageText: "That is not what I asked for.",
    loadPriorRun: () => Effect.succeed({ messages: [], turnItems: [fileChange()] }),
    followUpRunId,
    followUpModel,
    priorModel: "model-a",
    originApp: '["beta","mail"]',
  });

  const setup = Effect.gen(function* () {
    const sent: Array<Record<string, unknown>> = [];
    const analytics = {
      isEnabled: Effect.succeed(true),
      record: (_event: string, properties: Record<string, unknown>, options: unknown) =>
        Effect.sync(() => {
          sent.push({ ...properties, options });
          return true;
        }),
    } as unknown as AnalyticsService.AnalyticsService["Service"];
    const followUps = yield* PrecisionFollowUp.make({ analytics, worktreesDir: WORKTREES });
    const review = (value = signal()) =>
      followUps.review(value, ({ analytics, candidate }) =>
        candidate
          .loadPriorRun("file_change")
          .pipe(Effect.andThen(analytics.record("reviewed", { outcome: "abstain" }))),
      );
    const finish = TestClock.adjust(PrecisionFollowUp.NEXT_STEP_LIMIT_MS);
    return { sent, followUps, review, finish };
  });

  const message = (thread: ThreadId, model = "model-a") => ({
    runId: RunId.make("run:next"),
    threadId: thread,
    model,
  });

  it.effect.each([
    { next: "other", after: "none" },
    { next: "kept_chatting", after: "same" },
    { next: "kept_chatting", after: "steer" },
    { next: "switched_model", after: "switch" },
    { next: "switched_model", after: "switched-follow-up" },
    { next: "stopped", after: "interrupt" },
    { next: "kept_chatting", after: "interrupt-then-same" },
    { next: "moved_on", after: "elsewhere" },
  ])("reports $next after $after", ({ next, after }) =>
    Effect.gen(function* () {
      const { sent, followUps, review, finish } = yield* setup;
      yield* review(signal(after === "switched-follow-up" ? "model-b" : undefined));
      // The follow-up's own run is not a next step.
      yield* followUps.personStartedRun({ ...message(threadId), runId: followUpRunId });
      if (after === "steer") yield* followUps.personSteeredRun(followUpRunId);
      if (after.startsWith("interrupt")) {
        yield* followUps.runSettled({ runId: followUpRunId, status: "interrupted" });
      }
      if (after.endsWith("same")) yield* followUps.personStartedRun(message(threadId));
      if (after === "switch") yield* followUps.personStartedRun(message(threadId, "model-b"));
      if (after === "elsewhere") yield* followUps.personStartedRun(message(elsewhere));
      yield* finish;
      expect(sent).toEqual([
        {
          outcome: "abstain",
          workApp: "mail-2",
          activity: "edit",
          nextStep: next,
          options: { anonymous: true },
        },
      ]);
      expect(PrecisionFollowUp.NEXT_STEPS).toContain(next);
    }),
  );

  it.effect("waits no longer than its limit", () =>
    Effect.gen(function* () {
      const { sent, review } = yield* setup;
      yield* review();
      yield* TestClock.adjust(PrecisionFollowUp.NEXT_STEP_LIMIT_MS - 1);
      expect(sent).toHaveLength(0);
      yield* TestClock.adjust(1);
      expect(sent).toHaveLength(1);
    }),
  );

  it.effect("gives all waiting signals one shared time limit at quit", () =>
    Effect.gen(function* () {
      const app = yield* Scope.make();
      let started = 0;
      const analytics = {
        isEnabled: Effect.succeed(true),
        record: () =>
          Effect.suspend(() => {
            started += 1;
            return Effect.never;
          }),
      } as unknown as AnalyticsService.AnalyticsService["Service"];
      const followUps = yield* PrecisionFollowUp.make({
        analytics,
        worktreesDir: WORKTREES,
      }).pipe(Effect.provideService(Scope.Scope, app));
      for (let index = 0; index < 4; index++) {
        yield* followUps.review(signal(), ({ analytics, candidate }) =>
          candidate
            .loadPriorRun("file_change")
            .pipe(Effect.andThen(analytics.record("reviewed", { outcome: "abstain" }))),
        );
      }
      yield* TestClock.adjust("1 minute");
      expect(started).toBe(0);
      const quit = yield* Scope.close(app, Exit.void).pipe(Effect.forkChild);
      yield* TestClock.adjust("250 millis");
      expect(started).toBeGreaterThan(0);
      expect(quit.pollUnsafe()).toBeDefined();
      yield* Fiber.join(quit);
    }),
  );

  it.effect("holds no more than its limit and frees the room once sent", () =>
    Effect.gen(function* () {
      const { sent, review, finish } = yield* setup;
      for (let index = 0; index <= PrecisionFollowUp.MAX_WAITING_FOLLOW_UPS; index++) {
        yield* review();
      }
      yield* finish;
      expect(sent).toHaveLength(PrecisionFollowUp.MAX_WAITING_FOLLOW_UPS);
      yield* review();
      yield* finish;
      expect(sent).toHaveLength(PrecisionFollowUp.MAX_WAITING_FOLLOW_UPS + 1);
    }),
  );

  it.effect("sends nothing when the app closes first", () =>
    Effect.gen(function* () {
      const sent = yield* Effect.scoped(
        Effect.gen(function* () {
          const harness = yield* setup;
          yield* harness.review();
          return harness.sent;
        }),
      );
      yield* TestClock.adjust("1 day");
      expect(sent).toEqual([]);
    }),
  );
});
